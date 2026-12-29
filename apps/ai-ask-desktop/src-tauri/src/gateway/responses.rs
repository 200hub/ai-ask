//! Responses 的会话缓存随本机接口关闭销毁。网页仅接收本次所需的上下文。
use super::*;
use protocol::{Context, RequestData};
use std::collections::VecDeque;

pub(super) type History = VecDeque<(Value, Context, usize)>;

pub(super) fn lookup(server: &Server, id: &str, delete: bool) -> Response<Body> {
    let Ok(mut history) = server.history.lock() else {
        return error("upstream");
    };
    let Some(index) = history.iter().position(|row| row.0["id"] == id) else {
        return error("response_not_found");
    };
    if delete {
        history.remove(index);
        json_response(
            200,
            json!({"object":"response.deleted","deleted":true,"id":id}),
        )
    } else {
        json_response(200, history[index].0.clone())
    }
}

struct Output {
    request: RequestData,
    seq: usize,
    response: Value,
    id: String,
    text: String,
}

impl Output {
    fn new(chat: &Chat, request: RequestData) -> Self {
        let response = json!({"id":chat.id,"object":"response","created_at":chat.created,"status":"in_progress",
            "model":chat.model,"output":[],"error":null,"incomplete_details":null,"usage":null,
            "tools":request.tools,"tool_choice":request.choice,"parallel_tool_calls":request.parallel,
            "previous_response_id":request.previous,"instructions":request.instructions,"store":request.store,
            "metadata":{},"text":{"format":{"type":"text"}}});
        Self {
            request,
            seq: 0,
            response,
            id: format!("msg_{}", Uuid::new_v4().simple()),
            text: String::new(),
        }
    }
    fn event(&mut self, name: &str, mut data: Value) -> String {
        data["sequence_number"] = json!(self.seq);
        data["type"] = json!(name);
        self.seq += 1;
        format!("event: {name}\ndata: {data}\n\n")
    }
    fn start(&mut self) -> String {
        let mut out = self.event("response.created", json!({"response":self.response}));
        out += &self.event("response.in_progress", json!({"response":self.response}));
        out
    }
    fn item(&self, end: bool) -> Value {
        let mut item = json!({"id":self.id,"type":"message","role":"assistant","status":"in_progress","content":[]});
        if end {
            item["status"] = json!("completed");
            item["content"] =
                json!([{"type":"output_text","text":self.text,"annotations":[],"logprobs":[]}]);
        }
        item
    }
    fn open_text(&mut self) -> String {
        let mut out = self.start();
        out += &self.event(
            "response.output_item.added",
            json!({"output_index":0,"item":self.item(false)}),
        );
        out += &self.event(
            "response.content_part.added",
            json!({"item_id":self.id,"output_index":0,"content_index":0,
            "part":{"type":"output_text","text":"","annotations":[],"logprobs":[]}}),
        );
        out
    }
    fn delta(&mut self, part: &str) -> String {
        self.text.push_str(part);
        self.event("response.output_text.delta",json!({"item_id":self.id,"output_index":0,"content_index":0,"delta":part,"logprobs":[]}))
    }
    fn failure(&mut self, code: &str) -> String {
        self.response["status"] = json!("failed");
        self.response["error"] = error_body(code)["error"].take();
        self.event("response.failed", json!({"response":self.response}))
    }
    fn finish(&mut self, chat: &Chat, calls: Vec<Value>) -> String {
        let mut out = String::new();
        let mut items = vec![];
        if calls.is_empty() {
            let item = self.item(true);
            if self.request.stream {
                out+=&self.event("response.output_text.done",json!({"item_id":self.id,"output_index":0,"content_index":0,"text":self.text,"logprobs":[]}));
                out+=&self.event("response.content_part.done",json!({"item_id":self.id,"output_index":0,"content_index":0,"part":item["content"][0]}));
                out += &self.event(
                    "response.output_item.done",
                    json!({"output_index":0,"item":item}),
                );
            }
            items.push(item);
        }
        for (idx, call) in calls.iter().enumerate() {
            let id = format!("fc_{}", Uuid::new_v4().simple());
            let f = &call["function"];
            let mut item = json!({"type":"function_call","id":id,"call_id":call["id"],"name":f["name"],"status":"in_progress","arguments":""});
            if self.request.stream {
                out += &self.event(
                    "response.output_item.added",
                    json!({"output_index":idx,"item":item}),
                );
                out += &self.event(
                    "response.function_call_arguments.delta",
                    json!({"output_index":idx,"item_id":id,"delta":f["arguments"]}),
                );
                out+=&self.event("response.function_call_arguments.done",json!({"output_index":idx,"item_id":id,"arguments":f["arguments"],"name":f["name"]}));
            }
            item["status"] = json!("completed");
            item["arguments"] = f["arguments"].clone();
            if self.request.stream {
                out += &self.event(
                    "response.output_item.done",
                    json!({"output_index":idx,"item":item}),
                );
            }
            items.push(item);
        }
        self.response["output"] = Value::Array(items);
        self.response["status"] = json!("completed");
        self.response["completed_at"] = json!(SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs());
        if self.request.store {
            let mut context = std::mem::take(&mut self.request.context);
            for call in &calls {
                if let Some(id) = call["id"].as_str() {
                    context.pending.insert(id.into());
                }
            }
            context.messages.push(Message {
                role: "assistant".into(),
                content: if calls.is_empty() {
                    std::mem::take(&mut self.text)
                } else {
                    json!({"tool_calls":calls}).to_string()
                },
            });
            let size = context
                .messages
                .iter()
                .map(|m| m.content.len())
                .sum::<usize>()
                + self.response.to_string().len();
            if let Ok(mut history) = chat.server.history.lock() {
                history.push_back((self.response.clone(), context, size));
                while history.len() > 32
                    || history.iter().map(|row| row.2).sum::<usize>() > 4 * 1024 * 1024
                {
                    history.pop_front();
                }
            }
        }
        if self.request.stream {
            out += &self.event("response.completed", json!({"response":self.response}))
        }
        out
    }
}

pub(super) fn complete(
    chat: &Chat,
    request: RequestData,
    text: String,
    calls: Vec<Value>,
) -> Response<Body> {
    let mut output = Output::new(chat, request);
    if !output.request.stream {
        output.text = text;
        output.finish(chat, calls);
        return json_response(200, output.response);
    }
    let mut out = if calls.is_empty() {
        output.open_text() + &output.delta(&text)
    } else {
        output.text = text;
        output.start()
    };
    out += &output.finish(chat, calls);
    protocol::sse(out)
}

pub(super) fn stream_text(chat: Chat, request: RequestData, text: String) -> Response<Body> {
    let mut output = Output::new(&chat, request);
    let first = output.open_text() + &output.delta(&text);
    let frames = stream::unfold(Some((chat, output, Some(first))), |state| async move {
        let (mut chat, mut output, start) = state?;
        let mut done = false;
        let frame = if let Some(first) = start {
            first
        } else {
            match chat.read().await {
                Reply::Delta { text } if output.text.len() + text.len() <= 4 * LIMIT => {
                    output.delta(&text)
                }
                Reply::Done => {
                    done = true;
                    output.finish(&chat, vec![])
                }
                Reply::Error { code } => {
                    done = true;
                    output.failure(&code)
                }
                _ => {
                    done = true;
                    output.failure("too_large")
                }
            }
        };
        Some((
            Ok::<_, Infallible>(Frame::data(Bytes::from(frame))),
            (!done).then_some((chat, output, None)),
        ))
    });
    response(
        200,
        "text/event-stream; charset=utf-8",
        StreamBody::new(frames).boxed_unsync(),
    )
}
