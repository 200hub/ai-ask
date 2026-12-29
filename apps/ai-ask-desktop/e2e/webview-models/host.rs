//! 仅在验证目录中编译，沿用桌面版的 WebView 管理器。宿主不加载便签、同步或划词监听器。
#![allow(dead_code)]
mod proxy;
mod utils;
mod webview;

use tauri::Manager;

mod window_control {
    use tauri::Manager;

    pub fn resolve_main_window(app: &tauri::AppHandle) -> Option<tauri::Window> {
        app.get_window("main")
    }
}

#[tauri::command]
fn proof(view: tauri::Webview, data: serde_json::Value) -> Result<(), String> {
    if view.label() != "main" {
        return Err("Unexpected source".into());
    }
    println!("{}", data);
    Ok(())
}

#[tauri::command]
async fn runtime_pid(view: tauri::Webview, id: String) -> Result<u32, String> {
    if view.label() != "main" || (id != "main" && !id.starts_with("ai-chat-probe-")) {
        return Err("Unexpected source".into());
    }
    let (sender, receiver) = tokio::sync::oneshot::channel();
    view.app_handle()
        .get_webview(&id)
        .ok_or("Missing child")?
        .with_webview(move |web| {
            let mut pid = 0;
            // 只读取当前子页的 WebView2 运行时进程号。
            let _ = unsafe {
                web.controller()
                    .CoreWebView2()
                    .and_then(|core| core.BrowserProcessId(&mut pid))
            };
            let _ = sender.send(pid);
        })
        .map_err(|e| e.to_string())?;
    receiver.await.map_err(|e| e.to_string())
}

#[tauri::command]
fn finish(view: tauri::Webview, success: bool) {
    if view.label() == "main" {
        view.app_handle().exit(if success { 0 } else { 1 });
    }
}

pub fn run() {
    tauri::Builder::default()
        .manage(webview::ChildWebviewManager::default())
        .invoke_handler(tauri::generate_handler![
            proof,
            finish,
            runtime_pid,
            webview::ensure_child_webview,
            webview::show_child_webview,
            webview::close_child_webview,
            webview::wait_child_webview_ready,
            webview::run_selection_injection
        ])
        .run(tauri::generate_context!())
        .expect("Failed to launch isolated WebView2 host");
}
