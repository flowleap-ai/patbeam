//! Serves a captain's tools on this computer, to agents that run their own tool loop.

use axum::extract::{Request, State};
use axum::http::{header::AUTHORIZATION, StatusCode};
use axum::middleware::{from_fn_with_state, Next};
use axum::response::{IntoResponse, Response};
use axum::{routing::post, Extension, Json};
use futures::future::BoxFuture;
use oi_kit_acp::client::McpServer;
use rand::{distr::Alphanumeric, RngExt};
use rmcp::model::{CallToolRequestParams, CallToolResult, ErrorCode, ProtocolVersion};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, Weak};
use subtle::ConstantTimeEq;
use tokio::task::JoinHandle;

use crate::agents::platform_extensions::captain;
use crate::agents::StateMachineServices;

const KEY_LENGTH: usize = 48;

/// The key that each captain's agent has to send.
#[derive(Clone, Default)]
struct Keys(Arc<Mutex<HashMap<String, String>>>);

impl Keys {
    fn of(&self, captain_id: &str) -> String {
        self.0
            .lock()
            .unwrap()
            .entry(captain_id.to_string())
            .or_insert_with(|| {
                rand::rng()
                    .sample_iter(Alphanumeric)
                    .take(KEY_LENGTH)
                    .map(char::from)
                    .collect()
            })
            .clone()
    }

    fn captain(&self, sent: &str) -> Option<CaptainId> {
        self.0
            .lock()
            .unwrap()
            .iter()
            .find(|(_, key)| bool::from(key.as_bytes().ct_eq(sent.as_bytes())))
            .map(|(captain_id, _)| CaptainId(captain_id.clone()))
    }
}

#[derive(Clone)]
struct CaptainId(String);

pub(super) struct ToolServer {
    url: String,
    keys: Keys,
    task: JoinHandle<()>,
}

impl Drop for ToolServer {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl ToolServer {
    pub(super) async fn start(services: Weak<StateMachineServices>) -> std::io::Result<Self> {
        let keys = Keys::default();
        let router = axum::Router::new()
            .route("/mcp", post(answer))
            .with_state(services)
            .layer(from_fn_with_state(keys.clone(), admit));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let url = format!("http://{}/mcp", listener.local_addr()?);
        let task = tokio::spawn(async move {
            if let Err(error) = axum::serve(listener, router).await {
                tracing::error!(%error, "The captains' tool server stopped");
            }
        });
        Ok(Self { url, keys, task })
    }

    pub(super) fn for_captain(&self, captain_id: &str) -> McpServer {
        McpServer::Http {
            name: captain::EXTENSION_NAME.to_string(),
            url: self.url.clone(),
            headers: vec![(
                AUTHORIZATION.to_string(),
                format!("Bearer {}", self.keys.of(captain_id)),
            )],
        }
    }
}

async fn admit(State(keys): State<Keys>, mut request: Request, next: Next) -> Response {
    let captain = request
        .headers()
        .get(AUTHORIZATION)
        .and_then(|sent| sent.to_str().ok())
        .and_then(|sent| sent.strip_prefix("Bearer "))
        .and_then(|key| keys.captain(key));
    match captain {
        Some(captain) => {
            request.extensions_mut().insert(captain);
            next.run(request).await
        }
        None => StatusCode::UNAUTHORIZED.into_response(),
    }
}

/// Boxed because a tool can start a chat, which can start this server.
fn run(
    services: Arc<StateMachineServices>,
    captain_id: String,
    tool: CallToolRequestParams,
) -> BoxFuture<'static, CallToolResult> {
    Box::pin(
        async move { captain::call_tool(&services, &captain_id, &tool.name, tool.arguments).await },
    )
}

#[derive(Deserialize)]
struct Call {
    /// Missing in a notification, which gets no answer.
    id: Option<Value>,
    method: String,
    #[serde(default)]
    params: Value,
}

/// The part of MCP that a server with nothing but tools needs. The library's own server
/// would put the lean binary over its size budget.
async fn answer(
    State(services): State<Weak<StateMachineServices>>,
    Extension(CaptainId(captain_id)): Extension<CaptainId>,
    Json(call): Json<Call>,
) -> Response {
    let Some(id) = call.id else {
        return StatusCode::ACCEPTED.into_response();
    };
    let result = match call.method.as_str() {
        "initialize" => Ok(json!(
            captain::server_info().with_protocol_version(ProtocolVersion::V_2025_06_18)
        )),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": captain::tools() })),
        "tools/call" => match (
            serde_json::from_value::<CallToolRequestParams>(call.params),
            services.upgrade(),
        ) {
            (Ok(tool), Some(services)) => Ok(json!(run(services, captain_id, tool).await)),
            (Err(error), _) => Err((ErrorCode::INVALID_PARAMS, error.to_string())),
            (_, None) => Err((ErrorCode::INTERNAL_ERROR, "PatBeam is closing".to_string())),
        },
        method => Err((
            ErrorCode::METHOD_NOT_FOUND,
            format!("Unknown method: {method}"),
        )),
    };
    Json(match result {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err((code, message)) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": code.0, "message": message },
        }),
    })
    .into_response()
}
