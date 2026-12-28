use super::{Display, Placement, Position};
use crate::windows_uia::with_automation;
use std::time::Duration;
use tauri::{PhysicalPosition, PhysicalSize, WebviewWindow};
use tokio::sync::Semaphore;
use windows::{
    core::{w, PCWSTR},
    Win32::{
        Foundation::{HWND, POINT, RECT},
        UI::{
            Accessibility::{
                AutomationElementMode_None, TreeScope_Descendants, UIA_BoundingRectanglePropertyId,
                UIA_ButtonControlTypeId, UIA_ControlTypePropertyId, UIA_GroupControlTypeId,
                UIA_IsOffscreenPropertyId, UIA_ListControlTypeId, UIA_PaneControlTypeId,
                UIA_ToolBarControlTypeId, UIA_WindowControlTypeId,
            },
            Shell::{
                SHQueryUserNotificationState, QUNS_NOT_PRESENT, QUNS_PRESENTATION_MODE,
                QUNS_RUNNING_D3D_FULL_SCREEN,
            },
            WindowsAndMessaging::{
                FindWindowW, GetAncestor, GetWindowRect, SetWindowPos, WindowFromPoint, GA_ROOT,
                HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
            },
        },
    },
};

pub(super) fn suppress() -> bool {
    // 此查询只读取当前交互会话的系统通知状态。
    unsafe {
        matches!(
            SHQueryUserNotificationState(),
            Ok(QUNS_PRESENTATION_MODE | QUNS_RUNNING_D3D_FULL_SCREEN | QUNS_NOT_PRESENT)
        )
    }
}

// 仅查询外壳主任务栏的可见控件边界。通过缓存一次取回，避免逐项跨进程读取。
fn occupied(tray: HWND) -> windows::core::Result<Vec<(i32, i32)>> {
    with_automation(|automation| unsafe {
        let root = automation.ElementFromHandle(tray)?;
        let cache = automation.CreateCacheRequest()?;
        cache.SetAutomationElementMode(AutomationElementMode_None)?;
        for prop in [
            UIA_ControlTypePropertyId,
            UIA_IsOffscreenPropertyId,
            UIA_BoundingRectanglePropertyId,
        ] {
            cache.AddProperty(prop)?;
        }
        let all = root.FindAllBuildCache(
            TreeScope_Descendants,
            &automation.CreateTrueCondition()?,
            &cache,
        )?;
        let mut ranges = Vec::new();
        let mut buttons = 0;
        for index in 0..all.Length()? {
            let el = all.GetElement(index)?;
            let kind = el.CachedControlType()?;
            if [
                UIA_PaneControlTypeId,
                UIA_GroupControlTypeId,
                UIA_ToolBarControlTypeId,
                UIA_ListControlTypeId,
                UIA_WindowControlTypeId,
            ]
            .contains(&kind)
                || el.CachedIsOffscreen()?.as_bool()
            {
                continue;
            }
            let r = el.CachedBoundingRectangle()?;
            if r.right > r.left && r.bottom > r.top {
                if kind == UIA_ButtonControlTypeId {
                    buttons += 1;
                }
                ranges.push((r.left, r.right));
            }
        }
        if buttons < 2 {
            ranges.clear();
        }
        Ok(ranges)
    })
}

fn gap(left: i32, right: i32, width: i32, margin: i32, ranges: &mut [(i32, i32)]) -> Option<i32> {
    if ranges.is_empty() {
        return None;
    }
    ranges.sort_unstable();
    let mut cursor = left + margin;
    for &(start, end) in ranges.iter() {
        if end <= left || start >= right {
            continue;
        }
        if start - cursor >= width + margin {
            return Some(cursor);
        }
        cursor = cursor.max(end + margin);
    }
    None
}

static PROBE_SLOT: Semaphore = Semaphore::const_new(1);

pub(super) fn measure(display: &Display) -> Option<Placement> {
    let display = display.clone();
    probe(Duration::from_millis(500), move || {
        measure_taskbar(&display)
    })
}

// UIA 超时针对单次请求。提醒布局在后台等待本次探测，超时后丢弃迟到结果。
fn probe<T: Send + 'static>(
    budget: Duration,
    read: impl FnOnce() -> Option<T> + Send + 'static,
) -> Option<T> {
    let permit = PROBE_SLOT.try_acquire().ok()?;
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("taskbar-probe".into())
        .spawn(move || {
            // 调用方即使已超时，仍由实际查询线程持有许可，防止下次轮询堆积。
            let _permit = permit;
            let _ = sender.send(read());
        })
        .ok()?;
    receiver.recv_timeout(budget).ok()?
}

fn measure_taskbar(display: &Display) -> Option<Placement> {
    let mut r = RECT::default();
    // 获取矩形时使用实时外壳窗口句柄；自动隐藏、纵向或布局切换期间退回工作区。
    let tray = unsafe {
        let tray = FindWindowW(w!("Shell_TrayWnd"), PCWSTR::null()).ok()?;
        GetWindowRect(tray, &mut r).ok()?;
        tray
    };
    let px = |v: f64| (v * display.scale).round() as i32;
    let height = px(42.0);
    let width = px(248.0);
    if r.bottom - r.top < height
        || r.right - r.left < px(600.0)
        || (r.top - display.origin.y - display.size.height as i32).abs() > px(2.0)
    {
        return None;
    }
    let mut ranges = occupied(tray).ok()?;
    let x = gap(r.left, r.right, width, px(10.0), &mut ranges)?;
    Some(Placement {
        position: Position::Taskbar,
        origin: PhysicalPosition::new(x, r.top + (r.bottom - r.top - height) / 2),
        size: PhysicalSize::new(width as u32, height as u32),
    })
}

pub(super) fn restore_layer(window: &WebviewWindow, layout: Placement) {
    let Ok(hwnd) = window.hwnd() else { return };
    let pt = POINT {
        x: layout.origin.x + layout.size.width as i32 / 2,
        y: layout.origin.y + layout.size.height as i32 / 2,
    };
    // 仅在外壳本身重新盖住提示时恢复层级，避免覆盖弹出菜单。
    unsafe {
        if let Ok(tray) = FindWindowW(w!("Shell_TrayWnd"), PCWSTR::null()) {
            if GetAncestor(WindowFromPoint(pt), GA_ROOT) == tray {
                let _ = SetWindowPos(
                    HWND(hwnd.0),
                    Some(HWND_TOPMOST),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn late_probe_is_discarded_and_does_not_overlap_the_next_probe() {
        let (release, wait) = std::sync::mpsc::channel();
        assert_eq!(
            probe(Duration::from_millis(20), move || {
                let _ = wait.recv_timeout(Duration::from_secs(3));
                Some(1)
            }),
            None
        );
        assert_eq!(probe(Duration::from_secs(1), || Some(2)), None);
        release.send(()).unwrap();
        let released = tokio::time::timeout(Duration::from_secs(2), PROBE_SLOT.acquire())
            .await
            .unwrap()
            .unwrap();
        drop(released);
        assert_eq!(probe(Duration::from_secs(1), || Some(3)), Some(3));
    }

    #[test]
    fn requires_confirmed_space_between_controls() {
        assert_eq!(
            gap(0, 1560, 248, 10, &mut [(550, 600), (1400, 1560)]),
            Some(10)
        );
        assert_eq!(
            gap(0, 1560, 248, 10, &mut [(550, 600), (0, 184)]),
            Some(194)
        );
        assert_eq!(gap(0, 900, 248, 10, &mut [(0, 430), (597, 900)]), None);
        assert_eq!(gap(0, 900, 248, 10, &mut []), None);
    }
}
