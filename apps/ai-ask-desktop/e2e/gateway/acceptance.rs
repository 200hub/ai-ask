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
            let mode = std::env::var("GATEWAY_QA_MODE").unwrap_or_default();
            let isolated = matches!(mode.as_str(), "Check" | "Knowledge");
            if pid <= 0 || isolated == same {
                return Err("Runtime".into());
            }
            Ok(json!(mode))
        }
        "fixture" => {
            let path =
                std::path::PathBuf::from(std::env::var("GATEWAY_QA_DIR").map_err(|_| "Path")?)
                    .join(format!("Library-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&path).map_err(|_| "fixture")?;
            std::env::set_var("ASK_LIBRARY_TEST", &path);
            for (name,text) in [
                ("项目周报模板","本周进展与下一步计划"),
                ("产品设计例会","把讨论结论、待确认项和负责人分开记录。"),
                ("读书笔记 · 深度工作","留出连续的时间完成一件重要的事。"),
                ("智能体协作清单","约定工作范围与文件目录，确认修改前后的差异。"),
                ("常用 Markdown 写法","标题、列表、引用和代码示例。"),
                ("知识库整理指南","用普通的 **Markdown 文件** 保存笔记，方便自己检索，也方便桌面智能体按需阅读。\n\n## 每周整理\n\n1. 从快速记收集本周的灵感和问题。\n2. 将相关记录归为一篇文档，补上结论和背景。\n3. 把正在跟进的文档钉到桌面。\n\n> 需要外部工具同步时，先关闭知识库的应用云同步。\n\n## 文件约定\n\n| 内容 | 存放方式 |\n| --- | --- |\n| 工作笔记 | 一篇一个 Markdown 文件 |\n| 待办事项 | 在 Todo 便签中跟进 |"),
            ]{std::fs::write(path.join(format!("{name}.md")),text).map_err(|_|"write")?;}
            Ok(json!(path))
        }
        "file" => {
            let path =
                std::path::PathBuf::from(std::env::var("ASK_LIBRARY_TEST").map_err(|_| "path")?);
            let note = path.join("双向同步测试.md");
            match args.as_str() {
                Some("external") => {
                    std::fs::write(note, "来自外部编辑器").map_err(|_| "edit")?;
                    Ok(Value::Null)
                }
                Some("many") => {
                    for i in 0..1000 {
                        std::fs::write(
                            path.join(format!("资料-{i:04}.md")),
                            format!("Test fixture {i}"),
                        )
                        .map_err(|_| "bulk")?;
                    }
                    Ok(Value::Null)
                }
                _ => Ok(json!(std::fs::read_to_string(note).unwrap_or_default())),
            }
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
            let view = if name == "07-sticky" {
                view.app_handle()
                    .webviews()
                    .into_iter()
                    .find(|(key, _)| key.starts_with("desktop-note-"))
                    .ok_or("missing-sticky")?
                    .1
            } else {
                view
            };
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
    if args["tools"] == true {
        let post = |body: Value| {
            client
                .post(format!("{base}/responses"))
                .bearer_auth(key)
                .json(&body)
        };
        let ask = json!({"model":"deepseek","tools":[{"type":"function","name":"read_sample","description":"Get the sample number for a color.","parameters":{"type":"object","properties":{"color":{"type":"string","enum":["blue"]}},"required":["color"],"additionalProperties":false}}],"tool_choice":"required",
            "input":"请调用 read_sample 获取 blue 对应的样例数字。首次回复只返回约定的 tool_calls JSON，不要自行猜测结果。拿到工具结果后，第一行输出该数字，再用六行分别介绍六种不同的蓝色，每行至少20字。"});
        let response = post(ask)
            .send()
            .await
            .map_err(|_| "request")?
            .json::<Value>()
            .await
            .map_err(|_| "json")?;
        if response["error"].is_object() {
            println!("Provider failure {}", response["error"]["code"]);
            return Err("provider".into());
        }
        let call = &response["output"][0];
        if call["type"] != "function_call"
            || call["name"] != "read_sample"
            || call["arguments"] != "{\"color\":\"blue\"}"
        {
            return Err("arguments".into());
        }
        println!("Responses function name and arguments verified");
        let code = format!("{:08}", Uuid::new_v4().as_u128() % 90000000 + 10000000);
        let follow = json!({"model":"deepseek","stream":true,"previous_response_id":response["id"],"input":[{"type":"function_call_output","call_id":call["call_id"],"output":code}]});
        let start = Instant::now();
        let mut reply = post(follow).send().await.map_err(|_| "followup")?;
        let mut chunks = 0;
        let mut first = 0;
        let mut bytes = Vec::new();
        while let Some(part) = reply.chunk().await.map_err(|_| "read")? {
            if chunks == 0 {
                first = start.elapsed().as_millis()
            }
            bytes.extend(part);
            chunks += 1;
        }
        let decoded = String::from_utf8(bytes).map_err(|_| "utf8")?;
        let mut text = String::new();
        let mut count = 0;
        for data in decoded.lines().filter_map(|v| v.strip_prefix("data: ")) {
            let event = serde_json::from_str::<Value>(data).map_err(|_| "event")?;
            if event["type"] == "response.output_text.delta" {
                count += 1;
                text.push_str(event["delta"].as_str().unwrap_or_default());
            }
        }
        println!("Responses chunks={chunks} deltas={count} first_ms={first} total_ms={} echoed={} complete={}",start.elapsed().as_millis(),text.contains(&code),decoded.contains("response.completed"));
        if !text.contains(&code)
            || chunks < 2
            || count < 2
            || !decoded.contains("response.completed")
        {
            return Err("stream".into());
        }
        return Ok(Value::Null);
    }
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
