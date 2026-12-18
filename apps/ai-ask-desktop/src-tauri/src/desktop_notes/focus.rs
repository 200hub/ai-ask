//! 只显示主窗口选中的一项；提醒窗不读取便签存储，也不参与编辑器退出回执。
use super::{available_displays, Display};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, Webview, WebviewUrl,
    WebviewWindowBuilder,
};
use tokio::sync::{Mutex, Notify};

#[cfg(target_os = "windows")]
mod taskbar;

const LABEL: &str = "todo-focus";
const CHANGED: &str = "todo-focus:changed";

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Position {
    Taskbar,
    Top,
    Bottom,
    Left,
    Right,
}

#[derive(Clone, Deserialize)]
pub struct Presentation {
    position: Position,
    monitor: String,
    offset: u8,
    view: View,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct View {
    token: String,
    text: String,
    detail: String,
    open: String,
    next: String,
    pause: String,
    tone: String,
    counter: String,
    background: String,
    transparency: u8,
    theme: String,
}

#[derive(Default)]
struct Current {
    requested: Option<Presentation>,
    ready: bool,
    placed: Option<Placement>,
}

#[derive(Default)]
pub struct FocusState {
    current: Mutex<Current>,
    changed: Notify,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Placement {
    position: Position,
    origin: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
}

fn require(webview: &Webview, label: &str) -> Result<(), String> {
    if webview.label() != label {
        return Err("Invalid reminder window".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn todo_focus_displays(
    app: AppHandle,
    webview: Webview,
) -> Result<Vec<(String, String)>, String> {
    require(&webview, "main")?;
    let displays = available_displays(&app).map_err(|e| e.to_string())?;
    Ok(displays
        .into_iter()
        .map(|d| (d.id, d.name.unwrap_or_default()))
        .collect())
}

#[tauri::command]
pub async fn set_todo_focus(
    app: AppHandle,
    webview: Webview,
    state: State<'_, FocusState>,
    payload: Option<Presentation>,
) -> Result<(), String> {
    require(&webview, "main")?;
    let mut current = state.current.lock().await;
    current.ready = false;
    current.requested = payload;
    let result = (|| -> tauri::Result<()> {
        if current.requested.is_none() {
            current.placed = None;
            if let Some(window) = app.get_webview_window(LABEL) {
                window.hide()?;
                window.emit_to(LABEL, CHANGED, ())?;
            }
        } else if app.get_webview_window(LABEL).is_some() {
            app.emit_to(LABEL, CHANGED, ())?;
        } else {
            WebviewWindowBuilder::new(
                &app,
                LABEL,
                WebviewUrl::App("index.html#/todo-focus".into()),
            )
            .title("AI Ask · Todo")
            .inner_size(248.0, 42.0)
            .decorations(false)
            .resizable(false)
            .transparent(true)
            .shadow(false)
            .skip_taskbar(true)
            .always_on_top(true)
            .focusable(false)
            .focused(false)
            .visible(false)
            .build()?;
        }
        Ok(())
    })();
    if result.is_err() {
        current.requested = None;
        if let Some(w) = app.get_webview_window(LABEL) {
            let _ = w.hide();
        }
    }
    state.changed.notify_one();
    result.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_todo_focus(
    webview: Webview,
    state: State<'_, FocusState>,
) -> Result<Option<View>, String> {
    require(&webview, LABEL)?;
    Ok(state
        .current
        .lock()
        .await
        .requested
        .as_ref()
        .map(|p| p.view.clone()))
}

#[tauri::command]
pub async fn present_todo_focus(
    webview: Webview,
    state: State<'_, FocusState>,
    token: String,
) -> Result<(), String> {
    require(&webview, LABEL)?;
    let mut current = state.current.lock().await;
    if current
        .requested
        .as_ref()
        .is_some_and(|p| p.view.token == token)
    {
        current.ready = true;
        state.changed.notify_one();
    }
    Ok(())
}

fn edge(display: &Display, position: Position, offset: u8) -> Placement {
    let px = |v: f64| (v * display.scale).round() as i32;
    let margin = px(10.0);
    let width = px(412.0).min((display.size.width as i32 - margin * 2).max(1));
    let height = px(42.0);
    let dx = (display.size.width as i32 - width - margin * 2).max(0);
    let dy = (display.size.height as i32 - height - margin * 2).max(0);
    let along = |space: i32| space * i32::from(offset.min(100)) / 100;
    let (x, y) = match position {
        Position::Left => (0, along(dy)),
        Position::Right => (dx, along(dy)),
        Position::Top => (along(dx), 0),
        _ => (along(dx), dy),
    };
    Placement {
        position,
        origin: PhysicalPosition::new(display.origin.x + margin + x, display.origin.y + margin + y),
        size: PhysicalSize::new(width as u32, height as u32),
    }
}

fn resolve(app: &AppHandle, request: &Presentation) -> tauri::Result<Option<Placement>> {
    #[cfg(target_os = "windows")]
    if taskbar::suppress() {
        return Ok(None);
    }
    let displays = available_displays(app)?;
    let Some(primary) = displays.iter().find(|d| d.primary).or(displays.first()) else {
        return Ok(None);
    };
    if request.position == Position::Taskbar {
        #[cfg(target_os = "windows")]
        if let Some(layout) = taskbar::measure(primary) {
            return Ok(Some(layout));
        }
        return Ok(Some(edge(primary, Position::Bottom, 50)));
    }
    let display = displays
        .iter()
        .find(|d| d.id == request.monitor)
        .unwrap_or(primary);
    Ok(Some(edge(display, request.position, request.offset)))
}

// 系统布局探测可能较慢。探测期间不持锁，发布新状态和退出账号均可立即隐藏窗口。
pub fn watch(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let state = app.state::<FocusState>();
        loop {
            let request = {
                let current = state.current.lock().await;
                current.requested.clone().filter(|_| current.ready)
            };
            let Some(request) = request else {
                state.changed.notified().await;
                continue;
            };
            let handle = app.clone();
            let token = request.view.token.clone();
            let layout =
                tauri::async_runtime::spawn_blocking(move || resolve(&handle, &request)).await;
            let mut current = state.current.lock().await;
            if !current.ready
                || current
                    .requested
                    .as_ref()
                    .is_none_or(|p| p.view.token != token)
            {
                continue;
            }
            let Some(window) = app.get_webview_window(LABEL) else {
                current.ready = false;
                continue;
            };
            let result = (|| -> tauri::Result<()> {
                let Ok(Ok(Some(next))) = layout else {
                    if current.placed.take().is_some() {
                        window.hide()?;
                        app.emit_to("main", "todo-focus:position", "hidden")?;
                    }
                    return Ok(());
                };
                if current.placed != Some(next)
                    || window.outer_size()? != next.size
                    || window.outer_position()? != next.origin
                {
                    window.set_position(next.origin)?;
                    window.set_size(next.size)?;
                    current.placed = Some(next);
                    app.emit_to("main", "todo-focus:position", next.position)?;
                }
                if !window.is_visible()? {
                    window.show()?;
                }
                #[cfg(target_os = "windows")]
                if next.position == Position::Taskbar {
                    taskbar::restore_layer(&window, next);
                }
                Ok(())
            })();
            if let Err(e) = result {
                log::warn!("Could not place Todo reminder: {e}");
                let _ = window.hide();
                current.placed = None;
            }
            drop(current);
            tokio::select! {
                _ = state.changed.notified()=>{},
                _ = tokio::time::sleep(Duration::from_millis(1800))=>{},
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn edge_uses_work_area_scale_and_clamps_offset() {
        let display = Display {
            id: "test".into(),
            name: None,
            persistable: false,
            remote: false,
            primary: true,
            position: PhysicalPosition::new(-1920, 0),
            origin: PhysicalPosition::new(-1920, 60),
            size: PhysicalSize::new(1920, 1020),
            scale: 1.5,
        };
        let p = edge(&display, Position::Right, 255);
        assert_eq!(p.origin.x + p.size.width as i32, -15);
        assert_eq!(p.origin.y + p.size.height as i32, 1065);
        assert_eq!(
            edge(&display, Position::Top, 0).origin,
            PhysicalPosition::new(-1905, 75)
        );
    }
}
