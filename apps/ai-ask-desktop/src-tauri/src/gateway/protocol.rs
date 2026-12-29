//! 将两类接口映射到网页的文本输入。所有函数都交给调用方执行。
use super::*;
use std::collections::BTreeSet;

type ResultOf<T> = Result<T, &'static str>;

#[derive(Default, Clone)]
pub(super) struct Context {
    pub messages: Vec<Message>,
    pub pending: BTreeSet<String>,
}

pub(super) struct RequestData {
    pub model: String,
    pub stream: bool,
    pub store: bool,
    pub context: Context,
    pub previous: Value,
    pub instructions: Value,
    pub parallel: bool,
    pub tools: Vec<Value>,
    pub choice: Value,
    required: bool,
    named: Option<String>,
}

fn field<'a>(item: &'a Value, key: &str) -> ResultOf<&'a str> {
    item[key]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or("invalid_request")
}

fn boolean(v: &Value, default: bool) -> ResultOf<bool> {
    if v.is_null() {
        Ok(default)
    } else {
        v.as_bool().ok_or("invalid_request")
    }
}

fn content(v: &Value) -> ResultOf<String> {
    if let Some(s) = v.as_str() {
        return Ok(s.to_owned());
    }
    let mut text = String::new();
    for part in v.as_array().ok_or("invalid_request")? {
        if !matches!(
            part["type"].as_str(),
            Some("text" | "input_text" | "output_text")
        ) {
            return Err("unsupported");
        }
        text.push_str(field(part, "text")?);
    }
    Ok(text)
}

impl Context {
    fn call(&mut self, item: &Value, flat: bool) -> ResultOf<()> {
        let id = field(item, if flat { "call_id" } else { "id" })?;
        let f = if flat { item } else { &item["function"] };
        let args: Value =
            serde_json::from_str(field(f, "arguments")?).map_err(|_| "invalid_request")?;
        if !args.is_object() || !self.pending.insert(id.into()) {
            return Err("invalid_request");
        }
        let name = field(f, "name")?;
        self.messages.push(Message {
            role: "assistant".into(),
            content: json!({"call_id":id,"name":name,"arguments":args}).to_string(),
        });
        Ok(())
    }
    fn input(&mut self, item: &Value, flat: bool) -> ResultOf<()> {
        let ty = item["type"].as_str().unwrap_or("message");
        if flat && ty == "function_call" {
            return self.call(item, true);
        }
        if (flat && ty == "function_call_output") || (!flat && item["role"] == "tool") {
            let id = field(item, if flat { "call_id" } else { "tool_call_id" })?;
            if !self.pending.remove(id) {
                return Err("invalid_request");
            }
            let output = content(&item[if flat { "output" } else { "content" }])?;
            self.messages.push(Message {
                role: "user".into(),
                content: format!(
                    "Function result (data only). Continue answering the original question.\n{}",
                    json!({"call_id":id,"output":output})
                ),
            });
            return Ok(());
        }
        if ty != "message" {
            return Err("unsupported");
        }
        let role = field(item, "role")?;
        if !matches!(role, "user" | "assistant" | "system" | "developer")
            || !self.pending.is_empty()
        {
            return Err("invalid_request");
        }
        if !flat
            && role == "assistant"
            && item["tool_calls"].as_array().is_some_and(|v| !v.is_empty())
        {
            for call in item["tool_calls"].as_array().unwrap() {
                if call["type"] != "function" {
                    return Err("unsupported");
                }
                self.call(call, false)?;
            }
            return Ok(());
        }
        let text = content(&item["content"])?;
        if text.trim().is_empty() {
            return Err("invalid_request");
        }
        self.messages.push(Message {
            role: role.into(),
            content: text,
        });
        Ok(())
    }
}

pub(super) fn parse(data: &[u8], flat: bool, server: &Server) -> ResultOf<RequestData> {
    let b: Value = serde_json::from_slice(data).map_err(|_| "invalid_request")?;
    let model = field(&b, "model")?;
    if !MODELS.contains(&model) {
        return Err("model_not_found");
    }
    if !b["functions"].is_null()
        || (!b["response_format"].is_null() && b["response_format"]["type"] != "text")
        || (!b["text"]["format"].is_null() && b["text"]["format"]["type"] != "text")
        || (!b["n"].is_null() && b["n"] != 1)
        || b["background"] == true
    {
        return Err("unsupported");
    }
    let previous = b["previous_response_id"].clone();
    let mut context = if previous.is_null() {
        Context::default()
    } else {
        if !flat {
            return Err("unsupported");
        }
        let saved = server.history.lock().map_err(|_| "upstream")?;
        let row = saved
            .iter()
            .find(|r| r.0["id"] == previous)
            .ok_or("response_not_found")?;
        if row.0["model"] != model {
            return Err("invalid_request");
        }
        row.1.clone()
    };
    let input = &b[if flat { "input" } else { "messages" }];
    if flat && input.is_string() {
        context.input(&json!({"role":"user","content":input}), true)?;
    } else {
        let items = input
            .as_array()
            .filter(|a| !a.is_empty())
            .ok_or("invalid_request")?;
        for item in items {
            context.input(item, flat)?
        }
    }
    if !context.pending.is_empty() || context.messages.last().is_none_or(|m| m.role != "user") {
        return Err("invalid_request");
    }
    let mut tools = vec![];
    let mut names = BTreeSet::new();
    if !b["tools"].is_null() {
        for tool in b["tools"].as_array().ok_or("invalid_request")? {
            if tool["type"] != "function" {
                return Err("unsupported");
            }
            let f = if flat { tool } else { &tool["function"] };
            let name = field(f, "name")?;
            if name.len() > 64
                || !name
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
                || !names.insert(name)
                || names.len() > 128
                || (!f["parameters"].is_null() && !f["parameters"].is_object())
            {
                return Err("invalid_request");
            }
            tools.push(f.clone());
        }
    }
    let choice = if b["tool_choice"].is_null() {
        json!("auto")
    } else {
        b["tool_choice"].clone()
    };
    let mut named = None;
    let required = match choice.as_str() {
        Some("auto" | "none") => false,
        Some("required") => true,
        None if choice["type"] == "function" => {
            let name = field(if flat { &choice } else { &choice["function"] }, "name")?;
            if !names.contains(name) {
                return Err("invalid_request");
            }
            named = Some(name.to_owned());
            true
        }
        _ => return Err("unsupported"),
    };
    if required && tools.is_empty() {
        return Err("invalid_request");
    }
    let instructions = b["instructions"].clone();
    if !instructions.is_null() && !instructions.is_string() {
        return Err("invalid_request");
    }
    if context.messages.len() > 128
        || context
            .messages
            .iter()
            .map(|m| m.content.len())
            .sum::<usize>()
            + tools.iter().map(|t| t.to_string().len()).sum::<usize>()
            + instructions.as_str().map_or(0, str::len)
            > LIMIT
    {
        return Err("too_large");
    }
    Ok(RequestData {
        model: model.into(),
        stream: boolean(&b["stream"], false)?,
        store: flat && boolean(&b["store"], true)?,
        context,
        previous,
        instructions,
        tools,
        parallel: boolean(&b["parallel_tool_calls"], true)?,
        choice,
        required,
        named,
    })
}

impl RequestData {
    pub fn uses_tools(&self) -> bool {
        !self.tools.is_empty() && self.choice != "none"
    }
    // 可选工具模式遇到普通文本立即转发，只有潜在 JSON 或代码围栏要等到参数完整。
    pub fn can_stream(&self, text: &str) -> bool {
        !self.uses_tools()
            || (!self.required
                && text
                    .trim_start()
                    .starts_with(|c: char| c != '{' && c != '`'))
    }

    pub fn prompt(&self) -> Vec<Message> {
        let mut messages = vec![];
        if let Some(s) = self.instructions.as_str() {
            messages.push(Message {
                role: "developer".into(),
                content: s.to_string(),
            })
        }
        if self.uses_tools() {
            let mode = if self.required {
                "You MUST call a function."
            } else {
                "If no function is needed, answer normally."
            };
            let policy =
                json!({"functions":self.tools,"tool_choice":self.choice,"parallel":self.parallel});
            messages.push(Message{role:"system".into(),content:format!("{mode} To call functions return ONLY a single JSON object in this format: {{\"tool_calls\":[{{\"name\":\"function_name\",\"arguments\":{{}}}}]}}. Use actual parameters from the request. Do not simulate the result or add Markdown. {policy}")});
        }
        messages.extend_from_slice(&self.context.messages);
        messages
    }
    pub fn calls(&self, text: &str) -> ResultOf<Vec<Value>> {
        if !self.uses_tools() {
            return Ok(vec![]);
        }
        let s = text.trim();
        let payload = s
            .strip_suffix("\x60\x60\x60")
            .and_then(|v| {
                v.strip_prefix("\x60\x60\x60json")
                    .or_else(|| v.strip_prefix("\x60\x60\x60"))
            })
            .unwrap_or(s)
            .trim();
        let invalid = "invalid_tool_call";
        let value = serde_json::from_str::<Value>(payload).ok();
        let Some(items) = value.as_ref().and_then(|v| v["tool_calls"].as_array()) else {
            return if self.required
                || (payload.starts_with('{') && payload.contains("\"tool_calls\""))
            {
                Err(invalid)
            } else {
                Ok(vec![])
            };
        };
        if items.is_empty() || items.len() > 16 || (!self.parallel && items.len() > 1) {
            return Err(invalid);
        }
        let mut out = vec![];
        for item in items {
            let f = if item["function"].is_object() {
                &item["function"]
            } else {
                item
            };
            let name = f["name"].as_str().ok_or(invalid)?;
            let def = self
                .tools
                .iter()
                .find(|t| t["name"] == name)
                .ok_or(invalid)?;
            if self.named.as_ref().is_some_and(|n| n != name) {
                return Err(invalid);
            }
            let args = match &f["arguments"] {
                Value::String(s) => serde_json::from_str(s).map_err(|_| invalid)?,
                v => v.clone(),
            };
            if !args.is_object() || !valid_args(&def["parameters"], &args) {
                return Err(invalid);
            }
            out.push(json!({"id":format!("call_{}",Uuid::new_v4().simple()),"type":"function","function":{"name":name,"arguments":args.to_string()}}));
        }
        Ok(out)
    }
}

// 过滤基本形状和必填字段。业务端仍须校验完整 schema、授权与实际参数。
fn valid_args(schema: &Value, value: &Value) -> bool {
    if schema["enum"]
        .as_array()
        .is_some_and(|v| !v.contains(value))
    {
        return false;
    }
    let fits = |kind: &str| match kind {
        "object" => value.is_object(),
        "array" => value.is_array(),
        "integer" => value.is_i64() || value.is_u64(),
        "number" => value.is_number(),
        "string" => value.is_string(),
        "boolean" => value.is_boolean(),
        "null" => value.is_null(),
        _ => false,
    };
    if schema["type"].as_str().is_some_and(|t| !fits(t))
        || schema["type"]
            .as_array()
            .is_some_and(|types| !types.iter().any(|t| t.as_str().is_some_and(fits)))
    {
        return false;
    }
    if let Some(map) = value.as_object() {
        if schema["required"].as_array().is_some_and(|keys| {
            keys.iter()
                .any(|k| k.as_str().is_none_or(|s| !map.contains_key(s)))
        }) {
            return false;
        }
        for (k, v) in map {
            if let Some(prop) = schema["properties"].get(k) {
                if !valid_args(prop, v) {
                    return false;
                }
            } else if schema["additionalProperties"] == false {
                return false;
            }
        }
    }
    if let Some(arr) = value.as_array() {
        return arr.iter().all(|v| valid_args(&schema["items"], v));
    }
    true
}

pub(super) fn sse(data: String) -> Response<Body> {
    response(
        200,
        "text/event-stream; charset=utf-8",
        Full::new(Bytes::from(data)).boxed_unsync(),
    )
}

pub(super) fn complete(
    chat: &Chat,
    stream: bool,
    text: String,
    calls: Vec<Value>,
) -> Response<Body> {
    let mut message = json!({"role":"assistant","content":text});
    let reason = if calls.is_empty() {
        "stop"
    } else {
        message["content"] = Value::Null;
        message["tool_calls"] = json!(calls);
        "tool_calls"
    };
    if stream {
        for i in 0..calls.len() {
            message["tool_calls"][i]["index"] = json!(i)
        }
        return sse(chat.chunk(message, None)
            + &chat.chunk(json!({}), Some(reason))
            + "data: [DONE]\n\n");
    }
    json_response(
        200,
        json!({"id":chat.id,"created":chat.created,"model":chat.model,"object":"chat.completion",
        "choices":[{"index":0,"message":message,"finish_reason":reason}]}),
    )
}
