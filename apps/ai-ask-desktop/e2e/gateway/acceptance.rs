//! 只编译进隔离的验收宿主。截图直接来自应用主 WebView，禁止复制网页凭据和聊天历史。
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use tauri::Manager;
use uuid::Uuid;
pub static TEST_KEY: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
use webview2_com::{
    CapturePreviewCompletedHandler,
    Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
};
use windows::{
    core::HSTRING,
    Win32::{
        System::Com::{STGM_CREATE, STGM_SHARE_EXCLUSIVE, STGM_WRITE},
        UI::Shell::SHCreateStreamOnFileEx,
    },
};

#[tauri::command]
pub async fn gateway_acceptance(
    view: tauri::Webview,
    action: String,
    args: Value,
) -> Result<Value, String> {
    if view.label() != "main" {
        return Err("Forbidden".into());
    }
    match action.as_str() {
        "start" => {
            let (tx, rx) = tokio::sync::oneshot::channel();
            view.with_webview(move |web| unsafe {
                let mut pid = 0;
                let _ = web
                    .controller()
                    .CoreWebView2()
                    .and_then(|core| core.BrowserProcessId(&mut pid));
                let _ = tx.send(pid);
            })
            .map_err(|_| "WebView")?;
            let pid = rx.await.map_err(|_| "Runtime")?;
            let same = std::env::var("GATEWAY_QA_PID").unwrap_or_default() == pid.to_string();
            println!("Runtime pid={pid} shared={same}");
            if !same {
                return Err("Runtime".into());
            }
            Ok(json!(std::env::var("GATEWAY_QA_MODE").unwrap_or_default()))
        }
        "record" => {
            println!("Result {args}");
            Ok(Value::Null)
        }
        "resize" => {
            let size = tauri::LogicalSize::new(900.0, 600.0);
            view.window().set_size(size).map_err(|_| "Size")?;
            Ok(Value::Null)
        }
        "screenshot" => {
            let name = args.as_str().ok_or("Name")?;
            if !name
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == '-')
            {
                return Err("Name".into());
            }
            let path =
                std::path::PathBuf::from(std::env::var("GATEWAY_QA_DIR").map_err(|_| "Path")?)
                    .join(format!("{name}.png"));
            let (tx, rx) = tokio::sync::oneshot::channel();
            view.with_webview(move |web| unsafe {
                let stream = SHCreateStreamOnFileEx(
                    &HSTRING::from(path.as_os_str()),
                    (STGM_CREATE | STGM_WRITE | STGM_SHARE_EXCLUSIVE).0,
                    0,
                    true,
                    None,
                )
                .unwrap();
                let handler = CapturePreviewCompletedHandler::create(Box::new(move |status| {
                    let _ = tx.send(status.is_ok());
                    Ok(())
                }));
                web.controller()
                    .CoreWebView2()
                    .unwrap()
                    .CapturePreview(
                        COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
                        &stream,
                        &handler,
                    )
                    .unwrap();
            })
            .map_err(|_| "WebView")?;
            if !rx.await.map_err(|_| "Preview")? {
                return Err("Preview".into());
            }
            println!("Screenshot {name}");
            Ok(Value::Null)
        }
        "http" => http(args).await,
        "closed" => {
            let port = args["port"].as_u64().ok_or("Port")? as u16;
            let address = (std::net::Ipv4Addr::LOCALHOST, port);
            let socket = tokio::net::TcpListener::bind(address)
                .await
                .map_err(|_| "PortInUse")?;
            drop(socket);
            println!("Local API port released");
            Ok(Value::Null)
        }
        "finish" => {
            let ok = args.as_bool() == Some(true);
            println!("Completed ok={ok}");
            let app = view.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(150)).await;
                app.exit(if ok { 0 } else { 1 });
            });
            Ok(Value::Null)
        }
        _ => Err("Unknown".into()),
    }
}

async fn http(args: Value) -> Result<Value, String> {
    let port = args["port"].as_u64().ok_or("Port")?;
    let secret = TEST_KEY.lock().unwrap().clone().ok_or("Key")?;
    let key = secret.as_str();
    let base = format!("http://127.0.0.1:{port}/v1");
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(125))
        .build()
        .map_err(|_| "Client")?;
    let models = || client.get(format!("{base}/models"));
    if models().send().await.map_err(|_| "Connect")?.status() != 401 {
        return Err("Auth".into());
    }
    let start = Instant::now();
    for _ in 0..20 {
        let value = models()
            .bearer_auth(key)
            .send()
            .await
            .map_err(|_| "List")?
            .json::<Value>()
            .await
            .map_err(|_| "JSON")?;
        if value["data"].as_array().map(Vec::len) != Some(3) {
            return Err("Models".into());
        }
    }
    println!(
        "Models count=3 unauthenticated=401 requests=20 micros={}",
        start.elapsed().as_micros()
    );
    if args["live"] != true {
        return Ok(Value::Null);
    }
    let code = format!("{:08}", Uuid::new_v4().as_u128() % 90000000 + 10000000);
    let first =
        format!("请记住数字{code}，第一行仅写这八位数字，再分十行介绍十种颜色，每行约二十字。");
    let mut messages = vec![json!({"role":"user","content":first})];
    for turn in 1..=2 {
        let began = Instant::now();
        let mut res = client
            .post(format!("{base}/chat/completions"))
            .bearer_auth(key)
            .json(&json!({"model":"deepseek","messages":messages,"stream":turn==1}))
            .send()
            .await
            .map_err(|_| "Send")?;
        if !res.status().is_success() {
            let error = res.json::<Value>().await.map_err(|_| "Invalid error")?;
            println!("Provider failed code={}", error["error"]["code"]);
            return Err("Provider".into());
        }
        let mut answer = String::new();
        if turn == 1 {
            let mut received = Vec::new();
            let mut count = 0;
            let mut first_ms = 0;
            while let Some(part) = res.chunk().await.map_err(|_| "Read")? {
                if count == 0 {
                    first_ms = began.elapsed().as_millis();
                }
                count += 1;
                received.extend(part);
            }
            let wire = String::from_utf8(received).map_err(|_| "UTF8")?;
            if !wire.ends_with("data: [DONE]\n\n") {
                return Err("Done".into());
            }
            for line in wire.lines().filter_map(|s| s.strip_prefix("data: {")) {
                let frame: Value =
                    serde_json::from_str(&format!("{{{line}")).map_err(|_| "Event")?;
                if let Some(text) = frame["choices"][0]["delta"]["content"].as_str() {
                    answer.push_str(text)
                }
            }
            println!(
                "HTTP stream firstMs={first_ms} reads={count} lastMs={}",
                began.elapsed().as_millis()
            );
            if count < 2 {
                return Err("No stream".into());
            }
        } else {
            let value = res.json::<Value>().await.map_err(|_| "Reply")?;
            answer = value["choices"][0]["message"]["content"]
                .as_str()
                .unwrap_or_default()
                .to_string();
        }
        let matched = answer.trim().starts_with(&code);
        println!(
            "HTTP turn={turn} matched={matched} length={}",
            answer.chars().count()
        );
        if !matched {
            return Err("Wrong answer".into());
        }
        messages.push(json!({"role":"assistant","content":answer}));
        messages.push(json!({"role":"user","content":"刚才让你记住的数字是什么？只写八位数字。"}));
        tokio::time::sleep(Duration::from_millis(900)).await;
    }
    Ok(Value::Null)
}
