//! Serves a captain's tools on this computer, to agents that run their own tool loop.

use axum::extract::{Request, State};
use axum::http::{header::AUTHORIZATION, StatusCode};
use axum::middleware::{from_fn_with_state, Next};
use axum::response::{IntoResponse, Response};
use oi_kit_acp::client::McpServer;
use rand::{distr::Alphanumeric, RngExt};
use rmcp::model::{
    CallToolRequestParams, CallToolResponse, InitializeResult, ListToolsResult,
    PaginatedRequestParams,
};
use rmcp::service::RequestContext;
use rmcp::transport::streamable_http_server::{
    session::local::LocalSessionManager, StreamableHttpServerConfig, StreamableHttpService,
};
use rmcp::{ErrorData, RoleServer, ServerHandler};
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
        let mut config = StreamableHttpServerConfig::default();
        config.legacy_session_mode = false;
        config.json_response = true;
        let tools = StreamableHttpService::new(
            move || Ok(Tools(services.clone())),
            Arc::new(LocalSessionManager::default()),
            config,
        );
        let router = axum::Router::new()
            .nest_service("/mcp", tools)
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

struct Tools(Weak<StateMachineServices>);

impl ServerHandler for Tools {
    fn get_info(&self) -> InitializeResult {
        captain::server_info()
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        Ok(ListToolsResult::with_all_items(captain::tools()))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let captain = context
            .extensions
            .get::<axum::http::request::Parts>()
            .and_then(|parts| parts.extensions.get::<CaptainId>())
            .ok_or_else(|| ErrorData::internal_error("no captain", None))?;
        let services = self
            .0
            .upgrade()
            .ok_or_else(|| ErrorData::internal_error("PatBeam is closing", None))?;
        Ok(
            captain::call_tool(&services, &captain.0, &request.name, request.arguments)
                .await
                .into(),
        )
    }
}
