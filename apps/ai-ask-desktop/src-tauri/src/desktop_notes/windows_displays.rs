use std::{
    collections::HashMap,
    iter::once,
    mem::size_of,
    sync::atomic::{AtomicU64, Ordering},
};

use tauri::WebviewWindow;
use windows::{
    core::{PCWSTR, PWSTR},
    Win32::{
        Devices::Display::{
            DisplayConfigGetDeviceInfo, GetDisplayConfigBufferSizes, QueryDisplayConfig,
            DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME, DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME,
            DISPLAYCONFIG_DEVICE_INFO_HEADER, DISPLAYCONFIG_MODE_INFO, DISPLAYCONFIG_PATH_INFO,
            DISPLAYCONFIG_SOURCE_DEVICE_NAME, DISPLAYCONFIG_TARGET_DEVICE_NAME,
            QDC_ONLY_ACTIVE_PATHS,
        },
        Foundation::{ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS, HWND, LPARAM, LRESULT, WPARAM},
        Graphics::Gdi::{EnumDisplayDevicesW, DISPLAY_DEVICEW, DISPLAY_DEVICE_ACTIVE},
        System::RemoteDesktop::{
            WTSClientProtocolType, WTSFreeMemory, WTSQuerySessionInformationW,
            WTSRegisterSessionNotification, WTSUnRegisterSessionNotification,
            NOTIFY_FOR_THIS_SESSION, WTS_CURRENT_SESSION,
        },
        UI::{
            Shell::{
                DefSubclassProc, GetWindowSubclass, RemoveWindowSubclass, SetWindowSubclass,
                SUBCLASSPROC,
            },
            WindowsAndMessaging::{
                GetSystemMetrics, EDD_GET_DEVICE_INTERFACE_NAME, SM_REMOTESESSION,
                WM_DISPLAYCHANGE, WM_NCDESTROY, WM_WTSSESSION_CHANGE, WTS_CONSOLE_CONNECT,
                WTS_CONSOLE_DISCONNECT, WTS_REMOTE_CONNECT, WTS_REMOTE_DISCONNECT,
                WTS_SESSION_UNLOCK,
            },
        },
    },
};

const QUERY_ATTEMPTS: usize = 3;
const TOPOLOGY_SUBCLASS_ID: usize = 1;
// Win32 已定义该通知，但当前 windows crate 未导出此常量。
const WTS_SESSION_DESKTOP_READY: u32 = 0xF;
static TOPOLOGY_GENERATION: AtomicU64 = AtomicU64::new(0);

pub(super) fn remote_session() -> bool {
    match session_protocol() {
        Some(0) => false,
        Some(2) => true,
        // SAFETY: 读取当前进程的会话指标，不涉及外部指针。
        _ => unsafe { GetSystemMetrics(SM_REMOTESESSION) != 0 },
    }
}

fn session_protocol() -> Option<u16> {
    let mut buffer = PWSTR::null();
    let mut length = 0;
    // SAFETY: 只查询当前会话，两个输出地址有效，由 WTS 分配结果缓冲区。
    let result = unsafe {
        WTSQuerySessionInformationW(
            None,
            WTS_CURRENT_SESSION,
            WTSClientProtocolType,
            &mut buffer,
            &mut length,
        )
    };
    if buffer.is_null() {
        return None;
    }
    // SAFETY: 成功返回且长度足够时，客户端协议类型是一个 USHORT。
    let protocol = (result.is_ok() && length >= size_of::<u16>() as u32)
        .then(|| unsafe { buffer.0.read_unaligned() });
    // SAFETY: 释放本次调用返回的缓冲区一次，不保留其中的指针。
    unsafe { WTSFreeMemory(buffer.0.cast()) };
    protocol
}

pub(super) fn topology_generation() -> u64 {
    TOPOLOGY_GENERATION.load(Ordering::Relaxed)
}

pub(super) fn watch_session(window: &WebviewWindow) {
    let watched = window.clone();
    if let Err(error) = window.run_on_main_thread(move || {
        let hwnd = match watched.hwnd() {
            Ok(hwnd) => hwnd,
            Err(error) => {
                log::debug!("Could not obtain the display topology watcher window: {error}");
                return;
            }
        };
        // SAFETY: 只在窗口所属的 GUI 线程操作有效 HWND，回调参数不引用 Rust 对象。
        unsafe {
            let handler: SUBCLASSPROC = Some(on_topology_message);
            let mut reference_data = 0;
            if GetWindowSubclass(
                hwnd,
                handler,
                TOPOLOGY_SUBCLASS_ID,
                Some(&mut reference_data),
            )
            .as_bool()
            {
                return;
            }
            let registered = match WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION) {
                Ok(()) => true,
                Err(error) => {
                    log::debug!("Could not watch Windows session changes: {error}");
                    false
                }
            };
            if !SetWindowSubclass(hwnd, handler, TOPOLOGY_SUBCLASS_ID, usize::from(registered))
                .as_bool()
            {
                if registered {
                    let _ = WTSUnRegisterSessionNotification(hwnd);
                }
                log::debug!("Could not watch Windows display topology messages");
            }
        }
    }) {
        log::debug!("Could not schedule the display topology watcher: {error}");
    }
}

fn is_topology_change(message: u32, event: u32) -> bool {
    message == WM_DISPLAYCHANGE
        || (message == WM_WTSSESSION_CHANGE
            && matches!(
                event,
                WTS_CONSOLE_CONNECT
                    | WTS_CONSOLE_DISCONNECT
                    | WTS_REMOTE_CONNECT
                    | WTS_REMOTE_DISCONNECT
                    | WTS_SESSION_UNLOCK
                    | WTS_SESSION_DESKTOP_READY
            ))
}

unsafe extern "system" fn on_topology_message(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    subclass_id: usize,
    session_registered: usize,
) -> LRESULT {
    if is_topology_change(message, wparam.0 as u32) {
        TOPOLOGY_GENERATION.fetch_add(1, Ordering::Relaxed);
    }
    // SAFETY: 当前调用在原 HWND 的消息线程，注册成功的会话通知在窗口销毁时成对解除。
    unsafe {
        if message == WM_NCDESTROY {
            if session_registered != 0 {
                let _ = WTSUnRegisterSessionNotification(hwnd);
            }
            let _ = RemoveWindowSubclass(hwnd, Some(on_topology_message), subclass_id);
        }
        DefSubclassProc(hwnd, message, wparam, lparam)
    }
}

pub(super) fn monitor_identities() -> HashMap<String, String> {
    let mut targets = HashMap::<String, Vec<Option<String>>>::new();
    for path in active_paths() {
        let Some(source) = source_name(&path) else {
            continue;
        };
        targets.entry(source).or_default().push(target_name(&path));
    }
    targets
        .into_iter()
        .filter_map(|(source, targets)| {
            let targets = targets.into_iter().collect::<Option<Vec<_>>>()?;
            physical_id(targets).map(|id| (source, id))
        })
        .collect()
}

pub(super) fn fallback_monitor_identity(source_name: &str) -> Option<String> {
    let source: Vec<_> = source_name.encode_utf16().chain(once(0)).collect();
    let mut targets = Vec::new();
    for index in 0.. {
        let mut monitor = DISPLAY_DEVICEW {
            cb: size_of::<DISPLAY_DEVICEW>() as u32,
            ..Default::default()
        };
        // SAFETY: The UTF-16 source name is NUL terminated and the output is
        // writable with cb set to the full size of the structure.
        let found = unsafe {
            EnumDisplayDevicesW(
                PCWSTR(source.as_ptr()),
                index,
                &mut monitor,
                EDD_GET_DEVICE_INTERFACE_NAME,
            )
        };
        if !found.as_bool() {
            break;
        }
        if monitor.StateFlags.contains(DISPLAY_DEVICE_ACTIVE) {
            targets.push(device_name(&monitor.DeviceID)?);
        }
    }
    physical_id(targets)
}

fn physical_id(mut targets: Vec<String>) -> Option<String> {
    targets.sort_unstable();
    targets.dedup();
    // A cloned GDI surface has its own profile, independent of each panel.
    match targets.as_slice() {
        [] => None,
        [target] => Some(format!("windows:{target}")),
        _ => Some(format!("windows:clone:{}", targets.join("|"))),
    }
}

fn active_paths() -> Vec<DISPLAYCONFIG_PATH_INFO> {
    for _ in 0..QUERY_ATTEMPTS {
        let mut path_count = 0;
        let mut mode_count = 0;
        // SAFETY: Both output counts point to initialized writable values.
        let result = unsafe {
            GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut path_count, &mut mode_count)
        };
        if result != ERROR_SUCCESS || path_count == 0 || mode_count == 0 {
            break;
        }
        let mut paths = vec![DISPLAYCONFIG_PATH_INFO::default(); path_count as usize];
        let mut modes = vec![DISPLAYCONFIG_MODE_INFO::default(); mode_count as usize];
        // SAFETY: Buffers are sized using the corresponding API and remain writable. Win32
        // reports ERROR_INSUFFICIENT_BUFFER when the topology changes before this query.
        let result = unsafe {
            QueryDisplayConfig(
                QDC_ONLY_ACTIVE_PATHS,
                &mut path_count,
                paths.as_mut_ptr(),
                &mut mode_count,
                modes.as_mut_ptr(),
                None,
            )
        };
        if result == ERROR_SUCCESS {
            paths.truncate(path_count as usize);
            return paths;
        }
        if result != ERROR_INSUFFICIENT_BUFFER {
            break;
        }
    }
    Vec::new()
}

fn source_name(path: &DISPLAYCONFIG_PATH_INFO) -> Option<String> {
    let mut source = DISPLAYCONFIG_SOURCE_DEVICE_NAME {
        header: DISPLAYCONFIG_DEVICE_INFO_HEADER {
            r#type: DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,
            size: size_of::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>() as u32,
            adapterId: path.sourceInfo.adapterId,
            id: path.sourceInfo.id,
        },
        ..Default::default()
    };
    // SAFETY: The repr(C) buffer begins with the matching header and its size
    // covers the complete writable structure.
    if unsafe { DisplayConfigGetDeviceInfo(&mut source.header) } != 0 {
        return None;
    }
    device_name(&source.viewGdiDeviceName)
}

fn target_name(path: &DISPLAYCONFIG_PATH_INFO) -> Option<String> {
    let mut target = DISPLAYCONFIG_TARGET_DEVICE_NAME {
        header: DISPLAYCONFIG_DEVICE_INFO_HEADER {
            r#type: DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME,
            size: size_of::<DISPLAYCONFIG_TARGET_DEVICE_NAME>() as u32,
            adapterId: path.targetInfo.adapterId,
            id: path.targetInfo.id,
        },
        ..Default::default()
    };
    // SAFETY: The repr(C) buffer begins with the matching header and its size
    // covers the complete writable structure.
    if unsafe { DisplayConfigGetDeviceInfo(&mut target.header) } != 0 {
        return None;
    }
    device_name(&target.monitorDevicePath)
}

fn device_name(buffer: &[u16]) -> Option<String> {
    let end = buffer
        .iter()
        .position(|&code| code == 0)
        .unwrap_or(buffer.len());
    (end > 0).then(|| String::from_utf16_lossy(&buffer[..end]).to_ascii_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn display_and_session_transition_messages_invalidate_topology() {
        assert!(is_topology_change(WM_DISPLAYCHANGE, 0));
        for event in [
            WTS_CONSOLE_CONNECT,
            WTS_CONSOLE_DISCONNECT,
            WTS_REMOTE_CONNECT,
            WTS_REMOTE_DISCONNECT,
            WTS_SESSION_UNLOCK,
            WTS_SESSION_DESKTOP_READY,
        ] {
            assert!(is_topology_change(WM_WTSSESSION_CHANGE, event));
        }
        assert!(!is_topology_change(WM_WTSSESSION_CHANGE, 0));
        assert!(!is_topology_change(WM_NCDESTROY, 0));
    }

    #[test]
    fn cloned_surfaces_have_a_stable_identity_separate_from_each_target() {
        assert_eq!(
            physical_id(vec!["panel-b".into(), "panel-a".into(), "panel-b".into()]).as_deref(),
            Some("windows:clone:panel-a|panel-b")
        );
        assert_eq!(
            physical_id(vec!["panel-a".into()]).as_deref(),
            Some("windows:panel-a")
        );
        assert_eq!(physical_id(Vec::new()), None);
    }
}
