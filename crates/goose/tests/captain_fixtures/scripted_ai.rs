use axum::body::Body;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures::StreamExt;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{Notify, Semaphore};

/// An OpenAI-compatible service that plays a script for each chat. Chats run at the same
/// time in any order, so a request is matched to its script by the chat's first message.
#[derive(Clone)]
pub struct ScriptedAi {
    url: String,
    scripts: Arc<Vec<Script>>,
}

struct Script {
    opening: &'static str,
    replies: Mutex<VecDeque<Reply>>,
    requests: Mutex<Vec<Value>>,
    requested: Notify,
    released: Semaphore,
}

enum Content {
    Text(&'static str),
    Call(&'static str, Arguments),
    CutOff(&'static str),
}

/// Makes a call's arguments from the request that the reply answers.
type Arguments = Box<dyn Fn(&Value) -> Value + Send + Sync>;

pub struct Reply {
    content: Content,
    held: bool,
}

impl Reply {
    pub fn text(text: &'static str) -> Self {
        Self::new(Content::Text(text))
    }

    pub fn shell(command: &'static str) -> Self {
        Self::call("shell", move |_| json!({"command": command}))
    }

    pub fn call(
        tool: &'static str,
        arguments: impl Fn(&Value) -> Value + Send + Sync + 'static,
    ) -> Self {
        Self::new(Content::Call(tool, Box::new(arguments)))
    }

    /// Sends the text and then drops the connection.
    pub fn cut_off(text: &'static str) -> Self {
        Self::new(Content::CutOff(text))
    }

    /// Waits for `ScriptedAi::release`.
    pub fn held(self) -> Self {
        Self { held: true, ..self }
    }

    fn new(content: Content) -> Self {
        Self {
            content,
            held: false,
        }
    }
}

impl ScriptedAi {
    pub async fn start(scripts: Vec<(&'static str, Vec<Reply>)>) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let ai = Self {
            url: format!("http://{}", listener.local_addr().unwrap()),
            scripts: Arc::new(
                scripts
                    .into_iter()
                    .map(|(opening, replies)| Script {
                        opening,
                        replies: Mutex::new(replies.into()),
                        requests: Default::default(),
                        requested: Notify::new(),
                        released: Semaphore::new(0),
                    })
                    .collect(),
            ),
        };
        let router = Router::new()
            .route("/v1/models", get(models))
            .route("/v1/chat/completions", post(complete))
            .with_state(ai.clone());
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        ai
    }

    pub fn url(&self) -> &str {
        &self.url
    }

    /// Lets the chat's next held reply go.
    pub fn release(&self, opening: &str) {
        self.script(opening).released.add_permits(1);
    }

    /// Waits until the chat has asked `count` times.
    pub async fn requested(&self, opening: &str, count: usize) {
        let script = self.script(opening);
        loop {
            let requested = script.requested.notified();
            if script.requests.lock().unwrap().len() >= count {
                return;
            }
            requested.await;
        }
    }

    pub fn requests(&self, opening: &str) -> usize {
        self.script(opening).requests.lock().unwrap().len()
    }

    /// The last thing that the chat asked.
    pub fn last_request(&self, opening: &str) -> Value {
        let requests = self.script(opening).requests.lock().unwrap();
        requests.last().unwrap().clone()
    }

    fn script(&self, opening: &str) -> &Script {
        self.scripts
            .iter()
            .find(|script| script.opening == opening)
            .unwrap()
    }
}

async fn models() -> Response {
    (
        [("content-type", "application/json")],
        include_str!("../acp_test_data/openai_models.json"),
    )
        .into_response()
}

async fn complete(State(ai): State<ScriptedAi>, Json(request): Json<Value>) -> Response {
    let first_message = request["messages"]
        .as_array()
        .unwrap()
        .iter()
        .find(|message| message["role"] == "user")
        .map(|message| message["content"].to_string())
        .unwrap_or_default();
    let Some(script) = ai
        .scripts
        .iter()
        .find(|script| first_message.contains(script.opening))
    else {
        return unexpected(format!("No script for the chat {first_message}"));
    };
    let reply = script.replies.lock().unwrap().pop_front();
    script.requests.lock().unwrap().push(request.clone());
    script.requested.notify_waiters();
    let Some(reply) = reply else {
        return unexpected(format!("The script of {} has ended", script.opening));
    };
    if reply.held {
        script.released.acquire().await.unwrap().forget();
    }

    let (delta, finish_reason, complete) = match reply.content {
        Content::Text(text) => (json!({"content": text}), "stop", true),
        Content::CutOff(text) => (json!({"content": text}), "stop", false),
        Content::Call(tool, arguments) => (
            json!({"tool_calls": [{
                "index": 0,
                "id": format!("call_{}", uuid::Uuid::new_v4()),
                "type": "function",
                "function": {
                    "name": tool,
                    "arguments": arguments(&request).to_string(),
                },
            }]}),
            "tool_calls",
            true,
        ),
    };
    let id = format!("chatcmpl-{}", uuid::Uuid::new_v4());
    let mut events = vec![Ok(event(&id, delta, None))];
    if complete {
        events.push(Ok(event(&id, json!({}), Some(finish_reason))));
        events.push(Ok("data: [DONE]\n\n".to_string()));
    } else {
        events.push(Err(std::io::Error::other("cut off")));
    }
    // The client must have the first event before the connection drops, or it asks again.
    let events = futures::stream::iter(events).then(|event| async {
        if event.is_err() {
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        event
    });
    (
        [("content-type", "text/event-stream")],
        Body::from_stream(events),
    )
        .into_response()
}

fn event(id: &str, delta: Value, finish_reason: Option<&str>) -> String {
    let chunk = json!({
        "id": id,
        "object": "chat.completion.chunk",
        "created": 1766229303,
        "model": "gpt-5-nano",
        "choices": [{"index": 0, "delta": delta, "finish_reason": finish_reason}],
    });
    format!("data: {chunk}\n\n")
}

fn unexpected(message: String) -> Response {
    (
        StatusCode::EXPECTATION_FAILED,
        Json(json!({"error": {"message": message}})),
    )
        .into_response()
}
