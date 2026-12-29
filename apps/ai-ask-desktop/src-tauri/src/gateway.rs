//! 仅在用户开启时运行的本机文本对话接口。网页会话留在桌面主窗口。
use std::{
    collections::HashMap,
    convert::Infallible,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use futures_util::stream;
use http_body_util::{combinators::UnsyncBoxBody, BodyExt, Full, Limited, StreamBody};
use hyper::{
    body::{Bytes, Frame, Incoming},
    server::conn::http1,
    service::service_fn,
    Request, Response, StatusCode,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{ipc::Channel, State, Webview};
use tokio::{
    net::TcpListener,
    sync::{mpsc, watch, Semaphore},
    time::timeout,
};
use uuid::Uuid;

const MODELS: [&str; 3] = ["deepseek", "qianwen", "doubao"];
const LIMIT: usize = 256 * 1024;
const IDLE: Duration = Duration::from_secs(125);
type Body = UnsyncBoxBody<Bytes, Infallible>;
type SendEvent = Arc<dyn Fn(Event) -> bool + Send + Sync>;
type Pending = Arc<Mutex<HashMap<String, mpsc::Sender<Reply>>>>;

#[derive(Default)]
pub(crate) struct Gateway(tokio::sync::Mutex<Option<Running>>);

struct Running {
    stop: watch::Sender<()>,
    task: tauri::async_runtime::JoinHandle<()>,
    pending: Pending,
}

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(crate) enum Event {
    Request {
        id: String,
        model: String,
        messages: Vec<Message>,
    },
    Cancel {
        id: String,
    },
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(crate) enum Reply {
    Delta { text: String },
    Done,
    Error { code: String },
}

#[derive(Serialize, Clone)]
pub(crate) struct Message {
    role: String,
    content: String,
}

#[derive(Serialize)]
pub(crate) struct Endpoint {
    port: u16,
    key: String,
}

struct Server {
    port: u16,
    key: String,
    pending: Pending,
    send: SendEvent,
}

fn authorize(view: &Webview) -> Result<(), String> {
    if view.label() != "main" {
        return Err("Forbidden".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn gateway_start(
    view: Webview,
    gateway: State<'_, Gateway>,
    port: u16,
    events: Channel<Event>,
) -> Result<Endpoint, String> {
    authorize(&view)?;
    if port < 1024 {
        return Err("Invalid port".into());
    }
    let mut guard = gateway.0.lock().await;
    if guard.is_some() {
        return Err("Already running".into());
    }
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port))
        .await
        .map_err(|_| "Port unavailable")?;
    let key = format!("sk-ask-{}", Uuid::new_v4().simple());
    let (stop, rx) = watch::channel(());
    let pending = Pending::default();
    let server = Arc::new(Server {
        key: key.clone(),
        port,
        pending: pending.clone(),
        send: Arc::new(move |event| events.send(event).is_ok()),
    });
    let task = tauri::async_runtime::spawn(serve(listener, server, rx));
    *guard = Some(Running {
        stop,
        task,
        pending,
    });
    Ok(Endpoint { key, port })
}

#[tauri::command]
pub(crate) async fn gateway_stop(view: Webview, gateway: State<'_, Gateway>) -> Result<(), String> {
    authorize(&view)?;
    let mut guard = gateway.0.lock().await;
    if let Some(running) = guard.take() {
        let _ = running.stop.send(());
        let _ = running.task.await;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn gateway_reply(
    view: Webview,
    gateway: State<'_, Gateway>,
    id: String,
    reply: Reply,
) -> Result<(), String> {
    authorize(&view)?;
    let sender = gateway
        .0
        .lock()
        .await
        .as_ref()
        .and_then(|running| running.pending.lock().ok()?.get(&id).cloned())
        .ok_or("Request closed")?;
    timeout(Duration::from_secs(10), sender.send(reply))
        .await
        .map_err(|_| "Slow consumer")?
        .map_err(|_| "Request closed".into())
}

async fn serve(listener: TcpListener, server: Arc<Server>, mut stop: watch::Receiver<()>) {
    let permits = Arc::new(Semaphore::new(16));
    loop {
        let accepted = tokio::select! {
            biased;
            _ = stop.changed() => break,
            result = listener.accept() => result,
        };
        let Ok((socket, _)) = accepted else { break };
        let Ok(permit) = permits.clone().try_acquire_owned() else {
            continue;
        };
        let _ = socket.set_nodelay(true);
        let server = server.clone();
        let mut shutdown = stop.clone();
        tokio::spawn(async move {
            let _permit = permit;
            let service = service_fn(move |req| {
                let server = server.clone();
                async move { Ok::<_, Infallible>(handle(req, server).await) }
            });
            let mut builder = http1::Builder::new();
            builder
                .timer(TokioTimer::new())
                .header_read_timeout(Duration::from_secs(8))
                .max_buf_size(32 * 1024)
                .keep_alive(false);
            tokio::select! {
                _ = shutdown.changed() => {},
                _ = timeout(Duration::from_secs(180), builder.serve_connection(TokioIo::new(socket), service)) => {},
            }
        });
    }
}

fn response(status: u16, mime: &str, body: Body) -> Response<Body> {
    Response::builder()
        .status(status)
        .header("content-type", mime)
        .header("cache-control", "no-store")
        .header("x-content-type-options", "nosniff")
        .body(body)
        .expect("Static response headers are valid")
}

fn json_response(status: u16, value: Value) -> Response<Body> {
    response(
        status,
        "application/json; charset=utf-8",
        Full::new(Bytes::from(value.to_string())).boxed_unsync(),
    )
}

fn error_body(code: &str) -> Value {
    let (kind, message) = match code {
        "unauthorized" => ("authentication_error", "A valid local API key is required."),
        "forbidden" => (
            "permission_error",
            "Only local non-browser clients are allowed.",
        ),
        "model_not_found" => ("invalid_request_error", "Unknown web model."),
        "invalid_request" => (
            "invalid_request_error",
            "Expected text messages ending with a user message.",
        ),
        "unsupported" => (
            "invalid_request_error",
            "Only text chat is supported. Tools and structured output are unavailable.",
        ),
        "not_found" => ("invalid_request_error", "Unknown endpoint or method."),
        "too_large" => (
            "invalid_request_error",
            "Request exceeds the text chat limit.",
        ),
        "busy" => ("rate_limit_error", "This model is busy. Try again later."),
        "limit" => (
            "rate_limit_error",
            "The provider has reached its usage limit.",
        ),
        "login" => (
            "authentication_error",
            "Sign in on the provider page in AI Ask.",
        ),
        "challenge" => (
            "permission_error",
            "Complete verification on the provider page in AI Ask.",
        ),
        "timeout" => ("api_error", "The provider timed out."),
        "draft" => (
            "api_error",
            "The provider has an existing draft. It was not changed.",
        ),
        _ => ("api_error", "The provider did not return a usable answer."),
    };
    json!({"error":{"type":kind,"code":code,"message":message,"param":null}})
}

fn error(code: &str) -> Response<Body> {
    let status = match code {
        "unauthorized" => 401,
        "forbidden" => 403,
        "not_found" | "model_not_found" => 404,
        "too_large" => 413,
        "invalid_request" | "unsupported" => 400,
        "busy" | "limit" => 429,
        "timeout" => 504,
        _ => 502,
    };
    json_response(status, error_body(code))
}

fn parse_message(value: &Value) -> Result<Message, &'static str> {
    let role = value["role"].as_str().ok_or("invalid_request")?;
    if !matches!(role, "system" | "developer" | "user" | "assistant")
        || !value["tool_calls"].is_null()
    {
        return Err("unsupported");
    }
    let content = match &value["content"] {
        Value::String(s) => s.clone(),
        Value::Array(parts) => {
            let mut text = String::new();
            for part in parts {
                if part["type"] != "text" {
                    return Err("unsupported");
                }
                text.push_str(part["text"].as_str().ok_or("invalid_request")?);
            }
            text
        }
        _ => return Err("invalid_request"),
    };
    if content.trim().is_empty() {
        return Err("invalid_request");
    }
    Ok(Message {
        role: role.into(),
        content,
    })
}

fn parse_request(data: &[u8]) -> Result<(String, Vec<Message>, bool), &'static str> {
    let body: Value = serde_json::from_slice(data).map_err(|_| "invalid_request")?;
    let model = body["model"].as_str().ok_or("invalid_request")?;
    if !MODELS.contains(&model) {
        return Err("model_not_found");
    }
    if (!body["tools"].is_null() && body["tools"] != json!([]))
        || !body["functions"].is_null()
        || (!body["response_format"].is_null() && body["response_format"]["type"] != "text")
        || (!body["n"].is_null() && body["n"] != 1)
    {
        return Err("unsupported");
    }
    let stream = match body.get("stream") {
        None | Some(Value::Null) => false,
        Some(Value::Bool(flag)) => *flag,
        _ => return Err("invalid_request"),
    };
    let values = body["messages"].as_array().ok_or("invalid_request")?;
    if values.last().is_none_or(|value| value["role"] != "user") {
        return Err("invalid_request");
    }
    if values.len() > 128 {
        return Err("too_large");
    }
    let messages = values
        .iter()
        .map(parse_message)
        .collect::<Result<Vec<_>, _>>()?;
    Ok((model.to_string(), messages, stream))
}

async fn handle(req: Request<Incoming>, server: Arc<Server>) -> Response<Body> {
    let headers = req.headers();
    let host = headers
        .get("host")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if (host != format!("127.0.0.1:{}", server.port)
        && host != format!("localhost:{}", server.port))
        || headers.contains_key("origin")
        || headers.contains_key("sec-fetch-site")
    {
        return error("forbidden");
    }
    if headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        != Some(&server.key)
    {
        return error("unauthorized");
    }
    match (req.method().as_str(), req.uri().path()) {
        ("GET", "/v1/models") => {
            let models: Vec<_> = MODELS
                .iter()
                .map(|model| json!({"id":model,"object":"model","created":0,"owned_by":"ai-ask"}))
                .collect();
            return json_response(200, json!({"object":"list","data":models}));
        }
        ("POST", "/v1/chat/completions") => {}
        _ => return error("not_found"),
    }
    let data = match timeout(
        Duration::from_secs(10),
        Limited::new(req.into_body(), LIMIT).collect(),
    )
    .await
    {
        Ok(Ok(bytes)) => bytes.to_bytes(),
        Ok(Err(_)) => return error("too_large"),
        Err(_) => return error("timeout"),
    };
    let (model, messages, streamed) = match parse_request(&data) {
        Ok(params) => params,
        Err(code) => return error(code),
    };
    let id = format!("chatcmpl-{}", Uuid::new_v4().simple());
    let (tx, rx) = mpsc::channel(12);
    if let Ok(mut pending) = server.pending.lock() {
        pending.insert(id.clone(), tx);
    } else {
        return error("upstream");
    }
    let mut chat = Chat {
        id: id.clone(),
        model: model.clone(),
        server: server.clone(),
        rx,
        finished: false,
        created: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs(),
    };
    if !(server.send)(Event::Request {
        id,
        model,
        messages,
    }) {
        return error("upstream");
    }
    // 第一段之前的失败仍用标准 HTTP 错误码返回，不能提前发出 200。
    let mut text = match chat.read().await {
        Reply::Error { code } => return error(&code),
        Reply::Done => return error("upstream"),
        Reply::Delta { text } => text,
    };
    if streamed {
        return chat.stream(text);
    }
    loop {
        match chat.read().await {
            Reply::Error { code } => return error(&code),
            Reply::Delta { text: part } => {
                if text.len() + part.len() > 4 * LIMIT {
                    return error("upstream");
                }
                text.push_str(&part);
            }
            Reply::Done => {
                return json_response(
                    200,
                    json!({
                        "id":chat.id, "created":chat.created, "model":chat.model, "object":"chat.completion",
                        "choices":[{"index":0,"message":{"role":"assistant","content":text},"finish_reason":"stop"}]
                    }),
                )
            }
        }
    }
}

struct Chat {
    id: String,
    created: u64,
    model: String,
    rx: mpsc::Receiver<Reply>,
    server: Arc<Server>,
    finished: bool,
}

impl Drop for Chat {
    fn drop(&mut self) {
        if let Ok(mut pending) = self.server.pending.lock() {
            pending.remove(&self.id);
        }
        if !self.finished {
            let _ = (self.server.send)(Event::Cancel {
                id: self.id.clone(),
            });
        }
    }
}

impl Chat {
    async fn read(&mut self) -> Reply {
        match timeout(IDLE, self.rx.recv()).await {
            Ok(Some(reply)) => {
                self.finished = !matches!(reply, Reply::Delta { .. });
                reply
            }
            _ => Reply::Error {
                code: "timeout".into(),
            },
        }
    }

    fn chunk(&self, delta: Value, reason: Option<&str>) -> String {
        let value = json!({
            "id":self.id,"object":"chat.completion.chunk","created":self.created,"model":self.model,
            "choices":[{"index":0,"delta":delta,"finish_reason":reason}]
        });
        format!("data: {value}\n\n")
    }

    fn stream(self, text: String) -> Response<Body> {
        let first = self.chunk(json!({"role":"assistant","content":text}), None);
        let frames = stream::unfold((self, Some(first)), |(mut chat, start)| async move {
            if chat.finished {
                return None;
            }
            let event = if let Some(first) = start {
                first
            } else {
                match chat.read().await {
                    Reply::Delta { text } => chat.chunk(json!({"content":text}), None),
                    Reply::Done => chat.chunk(json!({}), Some("stop")) + "data: [DONE]\n\n",
                    Reply::Error { code } => {
                        if !chat.finished {
                            chat.rx.close();
                        }
                        format!("data: {}\n\ndata: [DONE]\n\n", error_body(&code))
                    }
                }
            };
            let done = chat.finished || chat.rx.is_closed();
            if done && !chat.finished {
                let _ = (chat.server.send)(Event::Cancel {
                    id: chat.id.clone(),
                });
                chat.finished = true;
            }
            Some((
                Ok::<_, Infallible>(Frame::data(Bytes::from(event))),
                (chat, None),
            ))
        });
        response(
            StatusCode::OK.as_u16(),
            "text/event-stream; charset=utf-8",
            StreamBody::new(frames).boxed_unsync(),
        )
    }
}

#[cfg(test)]
mod tests;
