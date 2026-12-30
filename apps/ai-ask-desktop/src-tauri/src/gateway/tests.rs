use super::*;

#[test]
fn unified_chat_requires_an_explicit_local_opt_in() {
    assert!(!enabled(None));
    assert!(!enabled(Some(&json!({}))));
    for value in [json!(null), json!("true"), json!(1), json!(false)] {
        assert!(!enabled(Some(&json!({"gatewayEnabled": value}))));
    }
    assert!(enabled(Some(&json!({"gatewayEnabled": true}))));
}

struct Mock {
    client: reqwest::Client,
    server: Arc<Server>,
    events: mpsc::UnboundedReceiver<Event>,
    _stop: watch::Sender<()>,
}

impl Mock {
    async fn new() -> Self {
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let (tx, events) = mpsc::unbounded_channel();
        let (stop, rx) = watch::channel(());
        let server = Arc::new(Server {
            port: listener.local_addr().unwrap().port(),
            key: "fixture".into(),
            pending: Pending::default(),
            history: Mutex::default(),
            send: Arc::new(move |event| tx.send(event).is_ok()),
        });
        tokio::spawn(serve(listener, server.clone(), rx));
        Self {
            client: reqwest::Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(6))
                .build()
                .unwrap(),
            server,
            events,
            _stop: stop,
        }
    }
    fn url(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}/v1/{path}", self.server.port)
    }

    async fn begin(
        &mut self,
        stream: bool,
    ) -> (
        mpsc::Sender<Reply>,
        tokio::task::JoinHandle<reqwest::Response>,
    ) {
        let request = self.client.post(self.url("chat/completions")).bearer_auth("fixture")
            .json(&json!({"model":"deepseek","stream":stream,"messages":[{"role":"user","content":[{"type":"text","text":"问题"}]}]}));
        let task = tokio::spawn(async move { request.send().await.unwrap() });
        let Some(Event::Request { id, messages, .. }) =
            timeout(Duration::from_secs(3), self.events.recv())
                .await
                .unwrap()
        else {
            panic!("Missing job");
        };
        assert_eq!(messages[0].content, "问题");
        let sender = self.server.pending.lock().unwrap()[&id].clone();
        (sender, task)
    }
}

#[tokio::test]
async fn local_only_auth_and_models() {
    let mock = Mock::new().await;
    let get = || mock.client.get(mock.url("models"));
    assert_eq!(get().send().await.unwrap().status(), 401);
    assert_eq!(
        get()
            .bearer_auth("fixture")
            .header("Origin", "http://example.org")
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert_eq!(
        get()
            .bearer_auth("fixture")
            .header("Host", "example.org")
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    let data = get()
        .bearer_auth("fixture")
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(data["data"].as_array().unwrap().len(), 3);
    let post = || {
        mock.client
            .post(mock.url("chat/completions"))
            .bearer_auth("fixture")
    };
    assert_eq!(
        post()
            .body("x".repeat(LIMIT + 1))
            .send()
            .await
            .unwrap()
            .status(),
        413
    );
    assert_eq!(
        post()
            .json(&json!({"model":"unknown"}))
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    assert_eq!(
        post()
            .json(&json!({"model":"deepseek","tools":[{}]}))
            .send()
            .await
            .unwrap()
            .status(),
        400
    );
    assert!(mock.server.pending.lock().unwrap().is_empty());
}

#[tokio::test]
async fn stream_reaches_client_before_next_delta() {
    let mut mock = Mock::new().await;
    let (sender, task) = mock.begin(true).await;
    sender
        .send(Reply::Delta { text: "你".into() })
        .await
        .unwrap();
    let mut response = task.await.unwrap();
    assert_eq!(response.status(), 200);
    assert!(response.headers()["content-type"]
        .to_str()
        .unwrap()
        .contains("text/event-stream"));
    let chunk = response.chunk().await.unwrap().unwrap();
    assert!(std::str::from_utf8(&chunk).unwrap().contains("你"));
    sender
        .send(Reply::Delta { text: "好".into() })
        .await
        .unwrap();
    sender.send(Reply::Done).await.unwrap();
    let text = response.text().await.unwrap();
    assert!(text.contains("好") && text.contains("\"finish_reason\":\"stop\""));
    assert!(text.ends_with("data: [DONE]\n\n"));
    assert!(mock.server.pending.lock().unwrap().is_empty());
}

#[tokio::test]
async fn non_stream_and_upstream_error() {
    let mut mock = Mock::new().await;
    let (sender, task) = mock.begin(false).await;
    for part in ["hello", " world"] {
        sender
            .send(Reply::Delta { text: part.into() })
            .await
            .unwrap();
    }
    sender.send(Reply::Done).await.unwrap();
    assert_eq!(
        task.await.unwrap().json::<Value>().await.unwrap()["choices"][0]["message"]["content"],
        "hello world"
    );
    let (sender, task) = mock.begin(true).await;
    sender
        .send(Reply::Error {
            code: "limit".into(),
        })
        .await
        .unwrap();
    assert_eq!(task.await.unwrap().status(), 429);
}

#[tokio::test]
async fn disconnect_cancels_the_page() {
    let mut mock = Mock::new().await;
    let (sender, task) = mock.begin(true).await;
    sender
        .send(Reply::Delta { text: "ok".into() })
        .await
        .unwrap();
    drop(task.await.unwrap());
    // 下一次写会观察到对端断开。页面此后不能继续消费额度。
    for _ in 0..10 {
        tokio::time::sleep(Duration::from_millis(30)).await;
        if sender
            .send(Reply::Delta {
                text: "more".into(),
            })
            .await
            .is_err()
        {
            break;
        }
    }
    let event = timeout(Duration::from_secs(2), mock.events.recv())
        .await
        .unwrap();
    assert!(matches!(event, Some(Event::Cancel { .. })));
    assert!(mock.server.pending.lock().unwrap().is_empty());
}

impl Mock {
    async fn ask(
        &mut self,
        path: &str,
        body: Value,
    ) -> (
        Vec<Message>,
        mpsc::Sender<Reply>,
        tokio::task::JoinHandle<reqwest::Response>,
    ) {
        let req = self
            .client
            .post(self.url(path))
            .bearer_auth("fixture")
            .json(&body);
        let task = tokio::spawn(async move { req.send().await.unwrap() });
        let Some(Event::Request { id, messages, .. }) =
            timeout(Duration::from_secs(2), self.events.recv())
                .await
                .unwrap()
        else {
            panic!("Missing request")
        };
        let sender = self.server.pending.lock().unwrap()[&id].clone();
        (messages, sender, task)
    }
}

async fn answer(sender: mpsc::Sender<Reply>, text: &str) {
    sender
        .send(Reply::Delta {
            text: text.to_owned(),
        })
        .await
        .unwrap();
    sender.send(Reply::Done).await.unwrap();
}

#[tokio::test]
async fn response_streams_and_forgets_on_request() {
    let mut mock = Mock::new().await;
    let (_, tx, http) = mock
        .ask(
            "responses",
            json!({"model":"deepseek","input":"test","stream":true,"store":false}),
        )
        .await;
    tx.send(Reply::Delta {
        text: "hello".into(),
    })
    .await
    .unwrap();
    let mut r = http.await.unwrap();
    let first = String::from_utf8(r.chunk().await.unwrap().unwrap().to_vec()).unwrap();
    assert!(
        first.contains("response.created")
            && first.contains("response.output_text.delta")
            && first.contains("hello")
    );
    answer(tx, " world").await;
    let rest = r.text().await.unwrap();
    assert!(rest.contains("response.completed") && rest.contains("hello world"));
    assert!(mock.server.history.lock().unwrap().is_empty());
}

fn tool() -> Value {
    json!({"type":"function","name":"lookup","parameters":{"type":"object","required":["key"],"properties":{"key":{"type":"string"}},"additionalProperties":false}})
}

#[tokio::test]
async fn function_call_roundtrip_and_delete() {
    let mut mock = Mock::new().await;
    let body = json!({"model":"deepseek","input":"test","instructions":"Use the function","tools":[tool()],"tool_choice":"required"});
    let (messages, tx, http) = mock.ask("responses", body.clone()).await;
    assert!(messages[1].content.contains("lookup"));
    answer(
        tx,
        r#"{"tool_calls":[{"name":"lookup","arguments":{"key":"demo"}}]}"#,
    )
    .await;
    let r = http.await.unwrap().json::<Value>().await.unwrap();
    assert_eq!(r["output"][0]["type"], "function_call");
    let id = r["id"].as_str().unwrap();
    let url = mock.url(&format!("responses/{id}"));
    assert_eq!(
        mock.client
            .get(&url)
            .bearer_auth("fixture")
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap(),
        r
    );
    let next = json!({"model":"deepseek","input":[{"type":"function_call_output","call_id":r["output"][0]["call_id"],"output":"sample"}],"previous_response_id":id});
    let (messages, tx, http) = mock.ask("responses", next.clone()).await;
    assert_eq!(messages[0].content, "test");
    assert!(messages.last().unwrap().content.contains("sample"));
    answer(tx, "OK").await;
    let r = http.await.unwrap().json::<Value>().await.unwrap();
    assert_eq!(r["output"][0]["content"][0]["text"], "OK");
    assert_eq!(
        mock.client
            .delete(url)
            .bearer_auth("fixture")
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    assert_eq!(
        mock.client
            .post(mock.url("responses"))
            .bearer_auth("fixture")
            .json(&next)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    for bad in [
        "plain",
        r#"{"tool_calls":[{"name":"unknown","arguments":{}}]}"#,
        r#"{"tool_calls":[{"name":"lookup","arguments":{"key":4}}]}"#,
    ] {
        let (_, tx, http) = mock.ask("responses", body.clone()).await;
        answer(tx, bad).await;
        assert_eq!(http.await.unwrap().status(), 502);
    }
}

#[tokio::test]
async fn tool_streams_and_chat_history() {
    let mut mock = Mock::new().await;
    let (_, tx, http) = mock
        .ask(
            "responses",
            json!({"model":"qianwen","input":"test","tools":[tool()],"stream":true}),
        )
        .await;
    let sample = r#"{"tool_calls":[{"name":"lookup","arguments":{"key":"a"}}]}"#;
    answer(tx, sample).await;
    let events = http.await.unwrap().text().await.unwrap();
    assert!(
        events.contains("response.function_call_arguments.delta")
            && events.contains("response.function_call_arguments.done")
    );
    let msg = json!({"role":"user","content":"test"});
    let mut body = json!({"model":"doubao","messages":[msg],"tools":[{"type":"function","function":tool()}],"tool_choice":{"type":"function","function":{"name":"lookup"}}});
    let (_, tx, http) = mock.ask("chat/completions", body.clone()).await;
    answer(tx, sample).await;
    let r = http.await.unwrap().json::<Value>().await.unwrap();
    assert_eq!(r["choices"][0]["finish_reason"], "tool_calls");
    let reply = &r["choices"][0]["message"];
    let result = json!({"role":"tool","tool_call_id":reply["tool_calls"][0]["id"],"content":"42"});
    let (messages, tx, http) = mock
        .ask(
            "chat/completions",
            json!({"model":"doubao","messages":[msg,reply,result]}),
        )
        .await;
    assert!(messages.last().unwrap().content.contains("42"));
    answer(tx, "42").await;
    assert_eq!(http.await.unwrap().status(), 200);
    body["stream"] = json!(true);
    let (_, tx, http) = mock.ask("chat/completions", body).await;
    answer(tx, sample).await;
    let r = http.await.unwrap().text().await.unwrap();
    assert!(r.contains("\"tool_calls\"") && r.contains("data: [DONE]"));
}
