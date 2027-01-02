use super::*;
use crate::agents::AgentEvent;
use crate::captain::{CaptainState, Loading, RunClient};

impl AcpConnection {
    pub(super) fn receive_captain_runs(self: &Arc<Self>) {
        let client: Arc<dyn RunClient> = Arc::clone(self) as _;
        self.services
            .captains
            .connect(self.connection_id, Arc::downgrade(&client));
    }

    pub(super) async fn on_stop_captain(
        &self,
        req: StopCaptainRequest,
    ) -> Result<EmptyResponse, agent_client_protocol::Error> {
        self.services
            .captains
            .stop_all(&self.services, &req.session_id)
            .await
            .invalid_params_err()?;
        Ok(EmptyResponse {})
    }

    pub(super) async fn join_captain_run(
        self: &Arc<Self>,
        session: &Session,
        loading: Loading<'_>,
        replayed: Option<&Conversation>,
    ) {
        let client: Arc<dyn RunClient> = Arc::clone(self) as _;
        if let Err(error) = self
            .services
            .captains
            .opened(
                &self.services,
                session,
                &client,
                loading,
                replayed.unwrap_or(&Conversation::empty()),
            )
            .await
        {
            warn!(session_id = %session.id, %error, "Could not pick up the captain's chats");
        }
    }
}

/// A client that went away cannot be told anything, and the run goes on without it, so
/// failures to send are ignored here.
#[async_trait::async_trait]
impl RunClient for AcpConnection {
    fn run_changed(&self, session_id: &str, run_id: Option<&str>) {
        if let Some(cx) = self.client_cx.get() {
            let _ = Self::send_active_run_update(cx, &SessionId::new(session_id), run_id);
        }
    }

    async fn show(
        &self,
        session_id: &str,
        event: &AgentEvent,
        tool_requests: &HashMap<String, ToolRequest>,
        cancel: Option<&CancellationToken>,
    ) {
        let Some(cx) = self.client_cx.get() else {
            return;
        };
        let acp_session_id = SessionId::new(session_id);
        match event {
            AgentEvent::Message(message) => {
                let target = SessionTarget {
                    session_id: session_id.to_string(),
                    cancel_token: cancel.cloned(),
                };
                for content in &message.content {
                    let _ = self
                        .handle_message_content(
                            content,
                            message,
                            &acp_session_id,
                            &target,
                            tool_requests,
                            cx,
                        )
                        .await;
                }
            }
            AgentEvent::McpNotification((request_id, notification)) => {
                if let Some(update) = tool_notifications::tool_notification_update(
                    request_id.clone(),
                    notification.clone(),
                ) {
                    let _ = ToolCallNotifier::new(cx, &acp_session_id).send_update(update);
                }
            }
            AgentEvent::MessageUsage { message_id, usage } => {
                if self.supports_goose_custom_notifications() {
                    let _ = cx.send_notification(GooseSessionNotification {
                        session_id: session_id.to_string(),
                        update: GooseSessionUpdate::MessageUsage(message_usage_update(
                            message_id.clone(),
                            usage,
                        )),
                    });
                }
            }
            AgentEvent::Usage(_) | AgentEvent::HistoryReplaced(_) => {
                self.usage_changed(session_id).await
            }
        }
    }

    fn captain_changed(&self, captain_id: &str, state: &CaptainState) {
        if !self.supports_goose_custom_notifications() {
            return;
        }
        if let Some(cx) = self.client_cx.get() {
            let _ = cx.send_notification(GooseSessionNotification {
                session_id: captain_id.to_string(),
                update: GooseSessionUpdate::CaptainUpdate(state.into()),
            });
        }
    }

    async fn usage_changed(&self, session_id: &str) {
        if let Some(cx) = self.client_cx.get() {
            let _ = self
                .send_session_usage_updates(cx, &SessionId::new(session_id), session_id, &mut None)
                .await;
        }
    }
}
