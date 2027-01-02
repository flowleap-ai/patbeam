use super::super::fixtures::{map_permission_response, DuplexTransport, TestAcpServer};
use agent_client_protocol::schema::v1::{
    ClientCapabilities, CloseSessionRequest, ContentBlock, InitializeRequest, LoadSessionRequest,
    NewSessionRequest, PromptRequest, RequestPermissionRequest, RequestPermissionResponse,
    SessionId, SessionNotification, SessionUpdate, StopReason, TextContent,
};
use agent_client_protocol::schema::ProtocolVersion;
use agent_client_protocol::{Agent, Client, ConnectionTo, Responder};
use goose::acp::PermissionDecision;
use goose::custom_notifications::{CaptainUpdate, GooseSessionNotification, GooseSessionUpdate};
use goose::custom_requests::StopCaptainRequest;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::task::JoinHandle;

type Approval = (
    RequestPermissionRequest,
    Responder<RequestPermissionResponse>,
);

/// An app window that answers approvals only when the test says so.
pub struct AppWindow {
    cx: ConnectionTo<Agent>,
    updates: Arc<Mutex<Vec<SessionNotification>>>,
    captains: Arc<Mutex<HashMap<String, CaptainUpdate>>>,
    approvals: Arc<Mutex<Vec<Approval>>>,
    tasks: [JoinHandle<()>; 2],
}

impl AppWindow {
    pub async fn open(server: &TestAcpServer) -> Self {
        let (transport, server_task) = server.serve_client().await;
        Self::connect(transport, server_task).await
    }

    async fn connect(transport: DuplexTransport, server_task: JoinHandle<()>) -> Self {
        let updates = Arc::new(Mutex::new(Vec::new()));
        let captains = Arc::new(Mutex::new(HashMap::new()));
        let approvals = Arc::new(Mutex::new(Vec::new()));
        let (ready_tx, ready_rx) = tokio::sync::oneshot::channel();
        let client_task = tokio::spawn({
            let (updates, approvals) = (Arc::clone(&updates), Arc::clone(&approvals));
            let captains = Arc::clone(&captains);
            async move {
                let (outgoing, incoming) = transport.into_parts();
                let _ = Client
                    .builder()
                    .on_receive_notification(
                        async move |notification: SessionNotification, _cx| {
                            updates.lock().unwrap().push(notification);
                            Ok(())
                        },
                        agent_client_protocol::on_receive_notification!(),
                    )
                    .on_receive_notification(
                        async move |notification: GooseSessionNotification, _cx| {
                            if let GooseSessionUpdate::CaptainUpdate(update) = notification.update {
                                let mut captains = captains.lock().unwrap();
                                captains.insert(notification.session_id, update);
                            }
                            Ok(())
                        },
                        agent_client_protocol::on_receive_notification!(),
                    )
                    .on_receive_request(
                        async move |request: RequestPermissionRequest, responder, _cx| {
                            approvals.lock().unwrap().push((request, responder));
                            Ok(())
                        },
                        agent_client_protocol::on_receive_request!(),
                    )
                    .connect_with(
                        agent_client_protocol::ByteStreams::new(outgoing, incoming),
                        async move |cx: ConnectionTo<Agent>| {
                            let capabilities = json!({"goose": {"customNotifications": true}});
                            let capabilities = ClientCapabilities::new()
                                .meta(capabilities.as_object().unwrap().clone());
                            let initialize = InitializeRequest::new(ProtocolVersion::V1)
                                .client_capabilities(capabilities);
                            cx.send_request(initialize).block_task().await?;
                            let _ = ready_tx.send(cx.clone());
                            std::future::pending::<Result<(), agent_client_protocol::Error>>().await
                        },
                    )
                    .await;
            }
        });
        Self {
            cx: ready_rx.await.unwrap(),
            updates,
            captains,
            approvals,
            tasks: [client_task, server_task],
        }
    }

    /// Loses the connection, as an app does when its computer sleeps.
    pub async fn lose(self) {
        let [client_task, server_task] = self.tasks;
        client_task.abort();
        let _ = client_task.await;
        let _ = server_task.await;
    }

    pub async fn new_captain(&self, folder: &Path) -> String {
        self.try_new_captain(folder, json!({})).await.unwrap()
    }

    pub async fn try_new_captain(
        &self,
        folder: &Path,
        mut meta: Value,
    ) -> Result<String, agent_client_protocol::Error> {
        meta["captain"] = json!(true);
        let request = NewSessionRequest::new(folder).meta(meta.as_object().unwrap().clone());
        let response = self.cx.send_request(request).block_task().await?;
        Ok(response.session_id.0.to_string())
    }

    pub async fn load(&self, session_id: &str, folder: &Path) {
        self.cx
            .send_request(LoadSessionRequest::new(SessionId::new(session_id), folder))
            .block_task()
            .await
            .unwrap();
    }

    pub async fn close_chat(&self, session_id: &str) {
        self.cx
            .send_request(CloseSessionRequest::new(SessionId::new(session_id)))
            .block_task()
            .await
            .unwrap();
    }

    pub async fn say(&self, session_id: &str, text: &str) -> StopReason {
        self.cx
            .send_request(PromptRequest::new(
                SessionId::new(session_id),
                vec![ContentBlock::Text(TextContent::new(text))],
            ))
            .block_task()
            .await
            .unwrap()
            .stop_reason
    }

    /// What the window was last told about the captain.
    pub fn captain(&self, captain_id: &str) -> Option<CaptainUpdate> {
        self.captains.lock().unwrap().get(captain_id).cloned()
    }

    pub async fn stop_captain(&self, captain_id: &str) {
        let session_id = captain_id.to_string();
        self.cx
            .send_request(StopCaptainRequest { session_id })
            .block_task()
            .await
            .unwrap();
    }

    /// The agent's words that this window got for the session.
    pub fn agent_text(&self, session_id: &str) -> String {
        self.updates
            .lock()
            .unwrap()
            .iter()
            .filter(|notification| notification.session_id.0.as_ref() == session_id)
            .filter_map(|notification| match &notification.update {
                SessionUpdate::AgentMessageChunk(chunk) => match &chunk.content {
                    ContentBlock::Text(text) => Some(text.text.as_str()),
                    _ => None,
                },
                _ => None,
            })
            .collect()
    }

    /// Waits until the window has exactly this text from the agent.
    pub async fn shows(&self, session_id: &str, text: &str) {
        for _ in 0..500 {
            if self.agent_text(session_id) == text {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(self.agent_text(session_id), text);
    }

    pub async fn approve(&self, session_id: &str) {
        eventually("an approval to be asked", || {
            self.open_approvals(session_id) > 0
        })
        .await;
        let mut approvals = self.approvals.lock().unwrap();
        let index = approvals
            .iter()
            .position(|(request, _)| request.session_id.0.as_ref() == session_id)
            .unwrap();
        let (request, responder) = approvals.remove(index);
        responder
            .respond(map_permission_response(
                &request,
                PermissionDecision::AllowOnce,
            ))
            .unwrap();
    }

    pub fn open_approvals(&self, session_id: &str) -> usize {
        self.approvals
            .lock()
            .unwrap()
            .iter()
            .filter(|(request, _)| request.session_id.0.as_ref() == session_id)
            .count()
    }
}

pub async fn eventually(what: &str, condition: impl Fn() -> bool) {
    tokio::time::timeout(Duration::from_secs(20), async {
        while !condition() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("timed out waiting for {what}"));
}
