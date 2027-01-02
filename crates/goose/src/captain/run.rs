use std::collections::{HashMap, HashSet};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Weak};

use anyhow::Result;
use futures::StreamExt;
use rmcp::model::Role;
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use super::state::{is_from_user, is_hidden_in_wake, CaptainState};
use crate::agents::state_machine::pending_tool_confirmations;
use crate::agents::{AgentEvent, SessionConfig, StateMachineServices};
use crate::conversation::message::{
    ActionRequiredData, Message, MessageContent, MessageErrorKind, ToolRequest,
};
use crate::conversation::Conversation;

const CONTINUE_INSTRUCTION: &str = concat!(
    "This is an automatic message, not one from the user. ",
    "An error of the AI service cut off your last reply. ",
    "Continue from where you stopped, and do not repeat steps that are done."
);

/// A connection that can show a run to the user.
#[async_trait::async_trait]
pub trait RunClient: Send + Sync {
    fn run_changed(&self, session_id: &str, run_id: Option<&str>);

    /// Cancelling `cancel` is what an approval that cannot be passed on does.
    async fn show(
        &self,
        session_id: &str,
        event: &AgentEvent,
        tool_requests: &HashMap<String, ToolRequest>,
        cancel: Option<&CancellationToken>,
    );

    async fn usage_changed(&self, session_id: &str);

    fn captain_changed(&self, captain_id: &str, state: &CaptainState);
}

#[derive(Default)]
struct Shown {
    client: Option<Weak<dyn RunClient>>,
    messages: Conversation,
    tool_requests: HashMap<String, ToolRequest>,
    /// Messages that the client has in full although the run may still report them,
    /// because a message is saved before it is reported.
    complete: HashSet<String>,
    /// Only the captain sees this turn, except for what it sends with `tell`.
    hidden: bool,
    told: bool,
}

impl Shown {
    fn client(&self) -> Option<Arc<dyn RunClient>> {
        self.client.as_ref().and_then(Weak::upgrade)
    }

    fn remember(&mut self, message: &Message) {
        for content in &message.content {
            if let MessageContent::ToolRequest(request) = content {
                self.tool_requests
                    .insert(request.id.clone(), request.clone());
            }
        }
        self.messages.push(message.clone());
    }
}

/// What a run has shown, kept apart from any connection so that a client that connects
/// while the run goes on gets what it missed and then the rest, each once.
pub(crate) struct RunView {
    pub(super) session_id: String,
    pub(super) captain_id: String,
    pub(super) run_id: String,
    pub(super) cancel: CancellationToken,
    /// The user stopped the captain too, so it must not be woken for this chat.
    pub(super) stopped_with_captain: AtomicBool,
    shown: Mutex<Shown>,
}

impl RunView {
    pub(super) fn new(session_id: &str, captain_id: &str) -> Self {
        Self {
            session_id: session_id.to_string(),
            captain_id: captain_id.to_string(),
            run_id: format!("run_{}", Uuid::new_v4()),
            cancel: CancellationToken::new(),
            stopped_with_captain: Default::default(),
            shown: Default::default(),
        }
    }

    pub(super) fn with_client(mut self, client: Option<Weak<dyn RunClient>>) -> Self {
        self.shown.get_mut().client = client;
        self
    }

    pub(super) fn hidden(mut self) -> Self {
        self.shown.get_mut().hidden = true;
        self
    }

    /// Whether the user got a message, or joined in and so sees the turn.
    pub(super) async fn has_told(&self) -> bool {
        let shown = self.shown.lock().await;
        shown.told || !shown.hidden
    }

    /// Sends the user a message from a hidden turn. `false` when the turn is not hidden.
    pub(super) async fn tell(&self, services: &StateMachineServices, text: &str) -> Result<bool> {
        let mut shown = self.shown.lock().await;
        if !shown.hidden {
            return Ok(false);
        }
        let message = Message::assistant()
            .with_text(text)
            .with_visibility(true, false)
            .with_generated_id_if_missing();
        services
            .session_manager
            .add_message(&self.session_id, &message)
            .await?;
        shown.told = true;
        shown.remember(&message);
        if let Some(client) = shown.client() {
            let event = AgentEvent::Message(message);
            client
                .show(&self.session_id, &event, &shown.tool_requests, None)
                .await;
        }
        Ok(true)
    }

    /// Shows the run to nobody until `move_to`.
    pub(super) async fn pause(&self) {
        self.shown.lock().await.client = None;
    }

    async fn show(&self, event: &AgentEvent) {
        let mut shown = self.shown.lock().await;
        if shown.hidden {
            match event {
                AgentEvent::Message(message) if is_from_user(message) => shown.hidden = false,
                AgentEvent::Message(message) if is_hidden_in_wake(message) => return,
                AgentEvent::McpNotification(_) | AgentEvent::MessageUsage { .. } => return,
                _ => {}
            }
        }
        if let AgentEvent::Message(message) = event {
            shown.remember(message);
        }
        let question;
        let event = match event {
            AgentEvent::Message(message) if is_known(message, &shown.complete) => {
                let mut message = message.clone();
                message
                    .content
                    .retain(|content| matches!(content, MessageContent::ActionRequired(_)));
                question = AgentEvent::Message(message);
                &question
            }
            event => event,
        };
        if let Some(client) = shown.client() {
            client
                .show(
                    &self.session_id,
                    event,
                    &shown.tool_requests,
                    Some(&self.cancel),
                )
                .await;
        }
    }

    pub(super) async fn started(&self) {
        if let Some(client) = self.shown.lock().await.client() {
            client.run_changed(&self.session_id, Some(&self.run_id));
        }
    }

    pub(super) async fn ended(&self) {
        let client = self.shown.lock().await.client();
        if let Some(client) = client {
            client.run_changed(&self.session_id, None);
            client.usage_changed(&self.session_id).await;
        }
    }

    /// Shows the run on `client` from now on. `replayed` are the messages that the client
    /// has, or `None` when it has not opened the session and only needs the open questions.
    pub(super) async fn move_to(
        &self,
        services: &StateMachineServices,
        client: &Arc<dyn RunClient>,
        replayed: Option<&Conversation>,
    ) -> Result<()> {
        let mut shown = self.shown.lock().await;
        shown.client = Some(Arc::downgrade(client));
        client.run_changed(&self.session_id, Some(&self.run_id));

        if let Some(replayed) = replayed {
            let saved = saved_conversation(services, &self.session_id).await?;
            shown.complete = ids(replayed);
            show_missing(client, &self.session_id, &saved, &shown.complete).await;
            shown.complete.extend(ids(&saved));
            show_missing(client, &self.session_id, &shown.messages, &shown.complete).await;
        }

        for question in open_questions(services, &self.session_id, &shown.messages).await? {
            client
                .show(
                    &self.session_id,
                    &AgentEvent::Message(question),
                    &shown.tool_requests,
                    None,
                )
                .await;
        }
        Ok(())
    }
}

/// The questions in `asked` that have no answer yet, one message each.
async fn open_questions(
    services: &StateMachineServices,
    session_id: &str,
    asked: &Conversation,
) -> Result<Vec<Message>> {
    let mut conversation = saved_conversation(services, session_id).await?;
    let saved = ids(&conversation);
    let unsaved = asked.messages().iter().filter(|m| !is_known(m, &saved));
    conversation.messages_mut().extend(unsaved.cloned());
    let approvals = pending_tool_confirmations(&conversation)
        .into_iter()
        .map(|request| request.id)
        .collect::<HashSet<_>>();

    let mut questions = Vec::new();
    for message in asked.messages() {
        for content in &message.content {
            let MessageContent::ActionRequired(action) = content else {
                continue;
            };
            let open = match &action.data {
                ActionRequiredData::ToolConfirmation { id, .. } => approvals.contains(id),
                ActionRequiredData::Elicitation { id, .. } => services
                    .session_manager
                    .action_required()
                    .pending_elicitation(session_id, id)
                    .await
                    .is_some(),
                _ => false,
            };
            if open {
                let mut question = message.clone();
                question.content = vec![content.clone()];
                questions.push(question);
            }
        }
    }
    Ok(questions)
}

pub(super) async fn saved_conversation(
    services: &StateMachineServices,
    session_id: &str,
) -> Result<Conversation> {
    Ok(services
        .session_manager
        .get_session(session_id, true)
        .await?
        .conversation
        .unwrap_or_default())
}

pub(super) fn ids(conversation: &Conversation) -> HashSet<String> {
    conversation
        .messages()
        .iter()
        .filter_map(|message| message.id.clone())
        .collect()
}

fn is_known(message: &Message, known: &HashSet<String>) -> bool {
    message.id.as_ref().is_some_and(|id| known.contains(id))
}

/// Shows the messages that are not `known`, without their questions, which may have been
/// answered.
pub(super) async fn show_missing(
    client: &Arc<dyn RunClient>,
    session_id: &str,
    conversation: &Conversation,
    known: &HashSet<String>,
) {
    let tool_requests = conversation
        .messages()
        .iter()
        .flat_map(|message| &message.content)
        .filter_map(MessageContent::as_tool_request)
        .map(|request| (request.id.clone(), request.clone()))
        .collect::<HashMap<_, _>>();
    for message in conversation.messages() {
        if !message.is_user_visible() || is_known(message, known) {
            continue;
        }
        let mut message = message.user_visible_content();
        message
            .content
            .retain(|content| !matches!(content, MessageContent::ActionRequired(_)));
        let event = AgentEvent::Message(message);
        client.show(session_id, &event, &tool_requests, None).await;
    }
}

pub(super) enum Input {
    Say(Box<Message>),
    /// Waits for the answer to an approval that was open when the app closed.
    Resume,
}

pub(super) enum Outcome {
    Finished(String),
    Failed(String),
    Stopped,
    NothingToResume,
}

/// Takes the run off the books, also when its task is dropped.
pub(super) struct RunGuard {
    pub(super) services: Arc<StateMachineServices>,
    pub(super) view: Arc<RunView>,
}

impl Drop for RunGuard {
    fn drop(&mut self) {
        let view = &self.view;
        view.cancel.cancel();
        self.services.captains.remove_run(view);
        if self
            .services
            .runtime
            .runs
            .remove_agent_run(&view.session_id, &view.run_id)
        {
            self.services.discard_pending_steers(&view.session_id);
        }
    }
}

enum TurnOutcome {
    Ended(Outcome),
    CutOff(String),
}

pub(super) async fn run(
    services: &Arc<StateMachineServices>,
    view: &RunView,
    input: Input,
) -> Outcome {
    let cut_off = match run_turn(services, view, input).await {
        Ok(TurnOutcome::Ended(outcome)) => return outcome,
        Ok(TurnOutcome::CutOff(error)) => error,
        Err(error) => return Outcome::Failed(error.to_string()),
    };
    tracing::warn!(
        session_id = view.session_id,
        error = cut_off,
        "Continuing a captain run once"
    );
    let message = Message::user().with_text(CONTINUE_INSTRUCTION).agent_only();
    let input = Input::Say(Box::new(message));
    match run_turn(services, view, input).await {
        Ok(TurnOutcome::Ended(outcome)) => outcome,
        Ok(TurnOutcome::CutOff(error)) => Outcome::Failed(error),
        Err(error) => Outcome::Failed(error.to_string()),
    }
}

async fn run_turn(
    services: &Arc<StateMachineServices>,
    view: &RunView,
    input: Input,
) -> Result<TurnOutcome> {
    let config = SessionConfig {
        id: view.session_id.clone(),
        schedule_id: None,
        max_turns: None,
    };
    let mut events = match input {
        Input::Say(message) => {
            let message = message.with_generated_id_if_missing();
            if message.is_user_visible() {
                view.show(&AgentEvent::Message(message.clone())).await;
            }
            services
                .reply(message, config, Some(view.cancel.clone()))
                .await?
        }
        Input::Resume => match services.resume_turn(config, view.cancel.clone()).await? {
            Some(events) => {
                // Only now is the turn ready for an answer.
                let saved = saved_conversation(services, &view.session_id).await?;
                for question in open_questions(services, &view.session_id, &saved).await? {
                    view.show(&AgentEvent::Message(question)).await;
                }
                events
            }
            None => return Ok(TurnOutcome::Ended(Outcome::NothingToResume)),
        },
    };

    let mut answer = Message::assistant();
    let mut error = None;
    while let Some(event) = events.next().await {
        if view.cancel.is_cancelled() {
            continue;
        }
        let event = event?;
        if let AgentEvent::Message(message) = &event {
            error = message.error_kind().map(|kind| (kind, error_text(message)));
            if message.role == Role::Assistant && message.is_user_visible() {
                let text = message.as_concat_text();
                if message.id != answer.id && !text.trim().is_empty() {
                    answer = Message::assistant();
                    answer.id = message.id.clone();
                }
                if message.id == answer.id {
                    answer = answer.with_text(text);
                }
            }
        }
        view.show(&event).await;
    }

    Ok(if view.cancel.is_cancelled() {
        TurnOutcome::Ended(Outcome::Stopped)
    } else {
        match error {
            Some((MessageErrorKind::Other, text)) => TurnOutcome::CutOff(text),
            Some((_, text)) => TurnOutcome::Ended(Outcome::Failed(text)),
            None => TurnOutcome::Ended(Outcome::Finished(
                answer
                    .content
                    .iter()
                    .filter_map(MessageContent::as_text)
                    .collect(),
            )),
        }
    })
}

fn error_text(message: &Message) -> String {
    message
        .error()
        .map(|error| error.message.clone())
        .unwrap_or_else(|| message.as_concat_text())
}
