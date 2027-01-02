use std::collections::HashMap;
use std::num::NonZeroUsize;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, Weak};
use std::time::Duration;

use anyhow::{bail, Context, Result};
use fs_err as fs;
use oi_kit_acp::client::McpServer;
use oi_kit_providers::model::ModelConfig;
use tokio::sync::Semaphore;
use tracing::warn;
use uuid::Uuid;

use super::agent_limits::can_be_limited;
use super::documents::{in_matter, overlap};
use super::run::{
    ids, run, saved_conversation, show_missing, Input, Outcome, RunClient, RunGuard, RunView,
};
use super::state::{
    interruption_report, is_from_user, wake_message, CaptainChat, CaptainState, CaptainStatus,
    ChatStatus, Progress, Wake,
};
use super::tool_server::ToolServer;
use crate::agents::state_machine::{
    has_unapplied_tool_confirmation_response, pending_tool_confirmations,
};
use crate::agents::StateMachineServices;
use crate::config::Config;
use crate::conversation::message::Message;
use crate::conversation::Conversation;
use crate::model_config::resolve_provider_and_model_config;
use crate::providers::provider_registry::ProviderEntry;
use crate::session::{EnabledExtensionsState, ExtensionData, ExtensionState, Session, SessionType};

const DEFAULT_CONCURRENT_CHATS: NonZeroUsize = NonZeroUsize::new(5).unwrap();
const LOCK_ATTEMPTS: usize = 10;
const LOCK_RETRY: Duration = Duration::from_millis(20);

/// The setting that lets people start captains.
const CAPTAINS_KEY: &str = "PATBEAM_CAPTAINS_ENABLED";

#[derive(Default)]
pub struct NewChat {
    pub title: String,
    pub task: String,
    /// The documents that the chat may change.
    pub documents: Vec<String>,
    /// The captain's own when `None`.
    pub provider: Option<String>,
    pub model: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Sent {
    /// The chat was working and gets the message before its next step.
    WhileWorking,
    Restarted,
}

/// Held by everything that works for a captain. Its lock file keeps a second app window,
/// which has a server of its own, from taking the chats that run here for interrupted ones.
struct Desk {
    captain_id: String,
    slots: Semaphore,
    mail: tokio::sync::Mutex<()>,
    /// Held to start a run or to end one, so that no document gets two chats and no
    /// message reaches a chat that is just ending.
    rota: tokio::sync::Mutex<()>,
    _lock: std::fs::File,
}

#[derive(Default)]
struct Runs {
    by_session: HashMap<String, Arc<RunView>>,
    /// Sessions whose conversation is being sent to a client. Their runs show nothing until
    /// the client has it, so that it gets every message once and in order.
    loading: Vec<String>,
}

/// A client is being sent the session's conversation.
pub(crate) struct Loading<'a> {
    captains: &'a Captains,
    session_id: String,
}

impl Drop for Loading<'_> {
    fn drop(&mut self) {
        let mut runs = self.captains.runs();
        if let Some(index) = runs.loading.iter().position(|id| *id == self.session_id) {
            runs.loading.swap_remove(index);
        }
    }
}

#[derive(Default)]
pub struct Captains {
    desks: tokio::sync::Mutex<HashMap<String, Weak<Desk>>>,
    runs: Mutex<Runs>,
    clients: Mutex<HashMap<u64, Weak<dyn RunClient>>>,
    services: OnceLock<Weak<StateMachineServices>>,
    tool_server: tokio::sync::OnceCell<ToolServer>,
    /// Held to save a captain's state and tell the client, so that the client gets the
    /// changes in the order in which they were saved.
    announcements: tokio::sync::Mutex<()>,
}

impl Captains {
    pub(crate) fn set_services(&self, services: Weak<StateMachineServices>) {
        let _ = self.services.set(services);
    }

    /// Where an agent that runs its own tool loop finds the tools of this captain.
    pub(crate) async fn tools_for(&self, captain_id: &str) -> Result<McpServer> {
        let server = self
            .tool_server
            .get_or_try_init(|| ToolServer::start(self.services.get().cloned().unwrap_or_default()))
            .await?;
        Ok(server.for_captain(captain_id))
    }

    /// Starts a chat that runs on its own, and reports to the captain when it ends.
    pub async fn start_chat(
        &self,
        services: &Arc<StateMachineServices>,
        captain_id: &str,
        chat: NewChat,
    ) -> Result<String> {
        let desk = self.open_desk(services, captain_id).await?;
        let captain = services
            .session_manager
            .get_session(captain_id, false)
            .await?;
        if CaptainState::of(&captain).is_none() {
            bail!("Only a captain can start chats");
        }
        let documents = chat
            .documents
            .iter()
            .map(|document| in_matter(&captain.working_dir, document))
            .collect::<Result<Vec<_>>>()?;
        let ai = chat_ai(&captain, chat.provider, chat.model).await?;

        let _rota = desk.rota.lock().await;
        check_free(&state_of(services, captain_id).await?, &documents, None)?;
        let session = create_chat_session(services, &captain, &chat.title, ai).await?;
        let guard = self
            .start_run(services, &session.id, captain_id)
            .context("The new chat is already running")?;
        let task = format!("{}\n\n{}", chat.task, document_rule(&documents));
        update(services, captain_id, |state| {
            state.chats.push(CaptainChat {
                session_id: session.id.clone(),
                title: chat.title,
                status: ChatStatus::Queued,
                documents,
                report: None,
            })
        })
        .await?;
        spawn_chat(
            services,
            &desk,
            guard,
            Input::Say(Box::new(Message::user().with_text(task))),
        );
        Ok(session.id)
    }

    /// Gives a chat another message, and starts it again when it has ended.
    pub async fn send_to_chat(
        &self,
        services: &Arc<StateMachineServices>,
        captain_id: &str,
        session_id: &str,
        text: &str,
    ) -> Result<Sent> {
        let desk = self.open_desk(services, captain_id).await?;
        let _rota = desk.rota.lock().await;
        let state = state_of(services, captain_id).await?;
        let chat = find_chat(&state, session_id)?;
        let message = Message::user().with_text(text);

        if self.has_run(session_id) {
            services.steer(session_id, message).await?;
            return Ok(Sent::WhileWorking);
        }
        check_free(&state, &chat.documents, Some(session_id))?;
        let guard = self
            .start_run(services, session_id, captain_id)
            .context("The user is talking to this chat themselves. Try again when it is free")?;
        update(services, captain_id, |state| {
            state.forget_wake_report(session_id);
            if let Some(chat) = state.chat_mut(session_id) {
                chat.status = ChatStatus::Queued;
            }
        })
        .await?;
        spawn_chat(services, &desk, guard, Input::Say(Box::new(message)));
        Ok(Sent::Restarted)
    }

    /// Sends the user a message from a turn that they do not see. `false` when they do.
    pub async fn message_user(
        &self,
        services: &StateMachineServices,
        captain_id: &str,
        text: &str,
    ) -> Result<bool> {
        match self.run_of(captain_id) {
            Some(view) => view.tell(services, text).await,
            None => Ok(false),
        }
    }

    pub async fn set_status(
        &self,
        services: &StateMachineServices,
        captain_id: &str,
        status: CaptainStatus,
    ) -> Result<()> {
        update(services, captain_id, |state| state.status = Some(status)).await
    }

    /// A message from the user answers what the captain waits for, also when the captain
    /// does not update its status itself.
    pub(crate) async fn heard(
        &self,
        services: &StateMachineServices,
        session_id: &str,
        message: &Message,
    ) -> Result<()> {
        if !is_from_user(message) {
            return Ok(());
        }
        let session = services
            .session_manager
            .get_session(session_id, false)
            .await?;
        let waits = CaptainState::of(&session)
            .and_then(|state| state.status)
            .is_some_and(|status| status.progress == Progress::WaitingForUser);
        if waits {
            update(services, session_id, |state| state.status = None).await?;
        }
        Ok(())
    }

    /// Stops a chat, which then reports to its captain that it was stopped.
    pub fn stop_chat(&self, captain_id: &str, session_id: &str) -> Result<()> {
        match self.run_of(session_id) {
            Some(view) if view.captain_id == captain_id => view.cancel.cancel(),
            _ => bail!("No chat {session_id} is running for this captain"),
        }
        Ok(())
    }

    /// Stops the captain and its chats for the user, and leaves the captain asleep.
    pub(crate) async fn stop_all(
        &self,
        services: &Arc<StateMachineServices>,
        captain_id: &str,
    ) -> Result<()> {
        let desk = self.open_desk(services, captain_id).await?;
        state_of(services, captain_id).await?;
        if let Some(turn) = services.runtime.runs.agent_cancel_token(captain_id) {
            turn.cancel();
        }
        // A chat that the captain is just starting has its run once this lock is free.
        let _rota = desk.rota.lock().await;
        for view in self.runs().by_session.values() {
            if view.captain_id == captain_id {
                view.stopped_with_captain.store(true, Ordering::Relaxed);
            }
        }
        self.stop_chats(captain_id);
        Ok(())
    }

    pub(crate) fn stop_chats(&self, captain_id: &str) {
        for view in self.runs().by_session.values() {
            if view.captain_id == captain_id {
                view.cancel.cancel();
            }
        }
    }

    pub(crate) fn has_run(&self, session_id: &str) -> bool {
        self.run_of(session_id).is_some()
    }

    /// Whether the session's run goes on after this error, because only its client left.
    pub(crate) fn outlives(&self, session_id: &str, error: &agent_client_protocol::Error) -> bool {
        agent_client_protocol::is_incoming_transport_closed(error) && self.has_run(session_id)
    }

    pub(crate) fn connect(&self, connection: u64, client: Weak<dyn RunClient>) {
        self.clients
            .lock()
            .expect("captain clients poisoned")
            .insert(connection, client);
    }

    pub(crate) fn disconnect(&self, connection: u64) {
        self.clients
            .lock()
            .expect("captain clients poisoned")
            .remove(&connection);
    }

    /// Comes before a client is sent the session's conversation, and `opened` after it.
    pub(crate) async fn loading(&self, session_id: &str) -> Loading<'_> {
        let run = {
            let mut runs = self.runs();
            runs.loading.push(session_id.to_string());
            runs.by_session.get(session_id).cloned()
        };
        if let Some(view) = run {
            view.pause().await;
        }
        Loading {
            captains: self,
            session_id: session_id.to_string(),
        }
    }

    /// Picks up what the last process left when a captain or one of its chats is opened,
    /// and shows the runs under way on `client`.
    pub(crate) async fn opened(
        &self,
        services: &Arc<StateMachineServices>,
        session: &Session,
        client: &Arc<dyn RunClient>,
        loading: Loading<'_>,
        replayed: &Conversation,
    ) -> Result<()> {
        let Some(captain_id) = captain_of(services, session).await? else {
            return Ok(());
        };
        let _desk = self.desk(services, &captain_id).await?;

        drop(loading);
        if let Some(view) = self.run_of(&session.id) {
            view.move_to(services, client, Some(replayed)).await?;
        } else {
            // A run may have ended since the client was sent the conversation.
            let saved = saved_conversation(services, &session.id).await?;
            show_missing(client, &session.id, &saved, &ids(replayed)).await;
            if !services.runtime.runs.is_active(&session.id) {
                client.run_changed(&session.id, None);
            }
        }
        if session.id == captain_id {
            client.captain_changed(&captain_id, &state_of(services, &captain_id).await?);
            let chats = self
                .runs()
                .by_session
                .values()
                .filter(|view| view.captain_id == captain_id && view.session_id != captain_id)
                .filter(|view| !services.runtime.is_open(&view.session_id))
                .cloned()
                .collect::<Vec<_>>();
            for view in chats {
                view.move_to(services, client, None).await?;
            }
        }
        Ok(())
    }

    fn run_of(&self, session_id: &str) -> Option<Arc<RunView>> {
        self.runs().by_session.get(session_id).cloned()
    }

    fn runs(&self) -> MutexGuard<'_, Runs> {
        self.runs.lock().expect("captain runs poisoned")
    }

    pub(super) fn remove_run(&self, view: &RunView) {
        let runs = &mut self.runs().by_session;
        if runs
            .get(&view.session_id)
            .is_some_and(|current| current.run_id == view.run_id)
        {
            runs.remove(&view.session_id);
        }
    }

    /// `None` when the session has another run.
    fn start_run(
        &self,
        services: &Arc<StateMachineServices>,
        session_id: &str,
        captain_id: &str,
    ) -> Option<RunGuard> {
        let view = RunView::new(session_id, captain_id);
        services
            .runtime
            .runs
            .start_prompt_run(session_id, view.run_id.clone(), view.cancel.clone())
            .ok()?;
        Some(self.register(services, view))
    }

    fn register(&self, services: &Arc<StateMachineServices>, view: RunView) -> RunGuard {
        let mut runs = self.runs();
        let client = if runs.loading.contains(&view.session_id) {
            None
        } else {
            self.client_of(services, [&view.session_id, &view.captain_id])
        };
        let view = Arc::new(view.with_client(client));
        runs.by_session
            .insert(view.session_id.clone(), Arc::clone(&view));
        RunGuard {
            services: Arc::clone(services),
            view,
        }
    }

    /// The client that has one of the sessions open, in this order.
    fn client_of<'a>(
        &self,
        services: &StateMachineServices,
        sessions: impl IntoIterator<Item = &'a String>,
    ) -> Option<Weak<dyn RunClient>> {
        let connection = sessions
            .into_iter()
            .find_map(|session_id| services.runtime.latest_connection(session_id))?;
        self.clients
            .lock()
            .expect("captain clients poisoned")
            .get(&connection)
            .cloned()
    }

    async fn open_desk(
        &self,
        services: &Arc<StateMachineServices>,
        captain_id: &str,
    ) -> Result<Arc<Desk>> {
        self.desk(services, captain_id)
            .await?
            .context("This captain is at work in another window")
    }

    /// `None` when another process works for the captain.
    async fn desk(
        &self,
        services: &Arc<StateMachineServices>,
        captain_id: &str,
    ) -> Result<Option<Arc<Desk>>> {
        let mut desks = self.desks.lock().await;
        if let Some(desk) = desks.get(captain_id).and_then(Weak::upgrade) {
            return Ok(Some(desk));
        }
        let Some(lock) = lock_captain(services, captain_id).await? else {
            return Ok(None);
        };
        let desk = Arc::new(Desk {
            captain_id: captain_id.to_string(),
            slots: Semaphore::new(
                Config::global()
                    .get_param::<NonZeroUsize>("GOOSE_MAX_CONCURRENT_SUBAGENTS")
                    .unwrap_or(DEFAULT_CONCURRENT_CHATS)
                    .get(),
            ),
            mail: Default::default(),
            rota: Default::default(),
            _lock: lock,
        });
        self.recover(services, &desk).await?;
        desks.retain(|_, desk| desk.strong_count() > 0);
        desks.insert(captain_id.to_string(), Arc::downgrade(&desk));
        Ok(Some(desk))
    }

    async fn recover(&self, services: &Arc<StateMachineServices>, desk: &Arc<Desk>) -> Result<()> {
        let captain = services
            .session_manager
            .get_session(&desk.captain_id, true)
            .await?;
        let Some(state) = CaptainState::of(&captain) else {
            return Ok(());
        };

        let mut interrupted = Vec::new();
        for chat in state.chats.iter().filter(|chat| chat.status.is_working()) {
            let conversation = services
                .session_manager
                .get_session(&chat.session_id, true)
                .await
                .ok()
                .and_then(|session| session.conversation);
            let resumed = conversation
                .as_ref()
                .filter(|conversation| awaits_approval(conversation))
                .and_then(|_| self.start_run(services, &chat.session_id, &desk.captain_id));
            if let Some(guard) = resumed {
                spawn_chat(services, desk, guard, Input::Resume);
            } else {
                interrupted.push((
                    chat.session_id.clone(),
                    interruption_report(conversation.as_ref()),
                ));
            }
        }

        let conversation = captain.conversation.unwrap_or_default();
        let wake_arrived = state
            .wake
            .as_ref()
            .is_some_and(|wake| has_message(&conversation, &wake.message_id));
        if interrupted.is_empty() && state.wake.is_none() && state.unreported().next().is_none() {
            return Ok(());
        }
        update(services, &desk.captain_id, |state| {
            if wake_arrived {
                state.mark_reported();
            }
            state.wake = None;
            for (session_id, report) in interrupted {
                end_chat(state, &session_id, ChatStatus::Interrupted, report);
            }
        })
        .await?;

        // An approval that the captain itself waits for comes before any new report.
        let resumed = if awaits_approval(&conversation) {
            self.start_run(services, &desk.captain_id, &desk.captain_id)
        } else {
            None
        };
        let cut_off = wake_arrived && resumed.is_none();
        let services = Arc::clone(services);
        let desk = Arc::clone(desk);
        tokio::spawn(async move {
            if let Some(guard) = resumed {
                guard.view.started().await;
                run(&services, &guard.view, Input::Resume).await;
                close_run(&services, guard).await;
            }
            deliver(&services, &desk, cut_off).await
        });
        Ok(())
    }
}

fn spawn_chat(
    services: &Arc<StateMachineServices>,
    desk: &Arc<Desk>,
    guard: RunGuard,
    input: Input,
) {
    let (services, desk) = (Arc::clone(services), Arc::clone(desk));
    tokio::spawn(async move {
        work(&services, &desk, guard, input).await;
        deliver(&services, &desk, false).await;
    });
}

/// Runs the chat to its end and saves its report.
async fn work(services: &Arc<StateMachineServices>, desk: &Desk, guard: RunGuard, input: Input) {
    let view = Arc::clone(&guard.view);
    view.started().await;
    let slot = tokio::select! {
        biased;
        _ = view.cancel.cancelled() => None,
        slot = desk.slots.acquire() => slot.ok(),
    };
    let (status, report, rota) = if slot.is_none() {
        (
            ChatStatus::Stopped,
            "This chat was stopped before it started.".to_string(),
            desk.rota.lock().await,
        )
    } else {
        save(services, &desk.captain_id, |state| {
            if let Some(chat) = state.chat_mut(&view.session_id) {
                chat.status = ChatStatus::Running;
            }
        })
        .await;
        let (outcome, rota) = run_to_end(services, desk, &view, input).await;
        drop(slot);
        let (status, report) = match outcome {
            Outcome::Finished(text) if text.trim().is_empty() => (
                ChatStatus::Finished,
                "This chat ended without a written result.".to_string(),
            ),
            Outcome::Finished(text) => (ChatStatus::Finished, text),
            Outcome::Failed(error) => (ChatStatus::Failed, error),
            Outcome::Stopped => (ChatStatus::Stopped, "This chat was stopped.".to_string()),
            Outcome::NothingToResume => (ChatStatus::Interrupted, interruption_report(None)),
        };
        (status, report, rota)
    };
    save(services, &desk.captain_id, |state| {
        end_chat(state, &view.session_id, status, report);
        if view.stopped_with_captain.load(Ordering::Relaxed) {
            if let Some(chat) = state.chat_mut(&view.session_id) {
                chat.report = None;
            }
        }
    })
    .await;
    close_run(services, guard).await;
    drop(rota);
}

/// Goes on for as long as the chat gets messages, and then keeps others from sending it
/// one until its end is saved.
async fn run_to_end<'a>(
    services: &Arc<StateMachineServices>,
    desk: &'a Desk,
    view: &RunView,
    mut input: Input,
) -> (Outcome, tokio::sync::MutexGuard<'a, ()>) {
    loop {
        let outcome = run(services, view, input).await;
        let rota = desk.rota.lock().await;
        let late = match &outcome {
            Outcome::Finished(_) => services.take_pending_steers(&view.session_id).await,
            _ => None,
        };
        match late {
            Some(message) => input = Input::Say(Box::new(message)),
            None => return (outcome, rota),
        }
    }
}

/// Wakes the captain with every report it does not have, once it has no other turn.
async fn deliver(services: &Arc<StateMachineServices>, desk: &Desk, cut_off: bool) {
    let _mail = desk.mail.lock().await;
    let mut cut_off = cut_off;
    loop {
        match wake(services, &desk.captain_id, cut_off).await {
            Ok(true) => cut_off = false,
            Ok(false) => return,
            Err(error) => {
                warn!(captain_id = desk.captain_id, %error, "Could not wake the captain");
                return;
            }
        }
    }
}

/// Whether there was something to tell the captain.
async fn wake(
    services: &Arc<StateMachineServices>,
    captain_id: &str,
    cut_off: bool,
) -> Result<bool> {
    if !cut_off && !has_reports(services, captain_id).await? {
        return Ok(false);
    }
    let captains = &services.captains;
    let view = RunView::new(captain_id, captain_id).hidden();
    services
        .runtime
        .runs
        .start_run_when_free(captain_id, &view.run_id, &view.cancel)
        .await;
    let guard = captains.register(services, view);

    let message_id = format!("msg_{}", Uuid::new_v4());
    let message = update(services, captain_id, |state| {
        let chats = state.unreported().cloned().collect::<Vec<_>>();
        state.wake = Some(Wake {
            message_id: message_id.clone(),
            chats: chats.iter().map(|chat| chat.session_id.clone()).collect(),
        });
        wake_message(&message_id, chats.iter())
    })
    .await?;

    guard.view.started().await;
    let outcome = run(services, &guard.view, Input::Say(Box::new(message))).await;
    if let Outcome::Finished(text) = &outcome {
        let untold = !text.trim().is_empty() && !guard.view.has_told().await;
        if untold && needs_telling(&state_of(services, captain_id).await?) {
            guard.view.tell(services, text).await?;
        }
    }
    let arrived = services
        .session_manager
        .get_session(captain_id, true)
        .await?
        .conversation
        .is_some_and(|conversation| has_message(&conversation, &message_id));
    update(services, captain_id, |state| {
        if arrived {
            state.mark_reported();
        }
        state.wake = None;
    })
    .await?;
    close_run(services, guard).await;
    match outcome {
        Outcome::Failed(error) if !arrived => bail!(error),
        _ if !arrived => bail!("The captain was stopped"),
        _ => Ok(true),
    }
}

/// Whether the user must hear of this wake even if the captain did not use `message_user`:
/// when a chat did not finish, or when nothing is left that would wake the captain again.
fn needs_telling(state: &CaptainState) -> bool {
    let in_wake = |chat: &CaptainChat| {
        let wake = state.wake.as_ref();
        wake.is_some_and(|wake| wake.chats.contains(&chat.session_id))
    };
    let unfinished = state.chats.iter().any(|chat| {
        in_wake(chat) && !chat.status.is_working() && chat.status != ChatStatus::Finished
    });
    let wakes_again = state
        .chats
        .iter()
        .any(|chat| chat.status.is_working() || (chat.report.is_some() && !in_wake(chat)));
    unfinished || !wakes_again
}

async fn close_run(services: &Arc<StateMachineServices>, guard: RunGuard) {
    let view = Arc::clone(&guard.view);
    drop(guard);
    view.ended().await;
    services.release_session_if_closed(&view.session_id).await;
}

/// An archived captain is not woken; it gets the reports when it is opened again.
async fn has_reports(services: &StateMachineServices, captain_id: &str) -> Result<bool> {
    let captain = services
        .session_manager
        .get_session(captain_id, false)
        .await?;
    Ok(captain.archived_at.is_none()
        && CaptainState::of(&captain).is_some_and(|state| state.unreported().next().is_some()))
}

fn end_chat(state: &mut CaptainState, session_id: &str, status: ChatStatus, report: String) {
    if let Some(chat) = state.chat_mut(session_id) {
        chat.status = status;
        // The captain may have sent the chat on before it got the last report.
        chat.report = Some(match chat.report.take() {
            Some(earlier) => format!("{earlier}\n\n{report}"),
            None => report,
        });
    }
}

fn has_message(conversation: &Conversation, message_id: &str) -> bool {
    conversation
        .messages()
        .iter()
        .any(|message| message.id.as_deref() == Some(message_id))
}

fn awaits_approval(conversation: &Conversation) -> bool {
    !pending_tool_confirmations(conversation).is_empty()
        || has_unapplied_tool_confirmation_response(conversation)
}

async fn state_of(services: &StateMachineServices, captain_id: &str) -> Result<CaptainState> {
    let captain = services
        .session_manager
        .get_session(captain_id, false)
        .await?;
    CaptainState::of(&captain).context("This chat is not a captain")
}

fn find_chat<'a>(state: &'a CaptainState, session_id: &str) -> Result<&'a CaptainChat> {
    state
        .chat(session_id)
        .with_context(|| format!("This captain has no chat {session_id}"))
}

/// Refuses documents that another working chat may change.
fn check_free(state: &CaptainState, documents: &[PathBuf], own: Option<&str>) -> Result<()> {
    let others = state
        .chats
        .iter()
        .filter(|chat| chat.status.is_working() && Some(chat.session_id.as_str()) != own);
    for other in others {
        for document in documents {
            if other.documents.iter().any(|taken| overlap(taken, document)) {
                bail!(
                    "The chat \"{}\" ({}) is working on {}. Wait until it ends, or send it the work",
                    other.title,
                    other.session_id,
                    document.display()
                );
            }
        }
    }
    Ok(())
}

fn document_rule(documents: &[PathBuf]) -> String {
    if documents.is_empty() {
        return "Do not change any document for this task. If one has to change, say so in your answer.".to_string();
    }
    let documents = documents
        .iter()
        .map(|document| format!("- {}", document.display()))
        .collect::<Vec<_>>()
        .join("\n");
    format!(
        "Change only these documents, because other chats may be working on the rest:\n{documents}"
    )
}

async fn update<R>(
    services: &StateMachineServices,
    captain_id: &str,
    change: impl FnOnce(&mut CaptainState) -> R,
) -> Result<R> {
    let captains = &services.captains;
    let _announcement = captains.announcements.lock().await;
    let (result, state) = services
        .session_manager
        .update_extension_state(captain_id, |state: &mut CaptainState| {
            state.claim(captain_id);
            (change(state), state.clone())
        })
        .await?;
    let sessions = state.chats.iter().map(|chat| &chat.session_id);
    let captain_id = captain_id.to_string();
    let client = captains.client_of(services, std::iter::once(&captain_id).chain(sessions));
    if let Some(client) = client.as_ref().and_then(Weak::upgrade) {
        client.captain_changed(&captain_id, &state);
    }
    Ok(result)
}

/// For a captain that may have been deleted while its chat ran.
async fn save(
    services: &StateMachineServices,
    captain_id: &str,
    change: impl FnOnce(&mut CaptainState),
) {
    if let Err(error) = update(services, captain_id, change).await {
        warn!(captain_id, %error, "Could not save the state of a captain's chat");
    }
}

async fn captain_of(services: &StateMachineServices, session: &Session) -> Result<Option<String>> {
    if CaptainState::of(session).is_some() {
        return Ok(Some(session.id.clone()));
    }
    let Some(parent_id) = &session.parent_session_id else {
        return Ok(None);
    };
    let Ok(parent) = services.session_manager.get_session(parent_id, false).await else {
        return Ok(None);
    };
    Ok(CaptainState::of(&parent)
        .is_some_and(|state| state.chat(&session.id).is_some())
        .then_some(parent.id))
}

/// Whether a new chat on this AI service can be a captain.
pub(crate) async fn ensure_can_lead(provider: &str) -> Result<()> {
    if !Config::global()
        .get_param::<bool>(CAPTAINS_KEY)
        .unwrap_or(false)
    {
        bail!("Captains are off. Turn them on with the setting {CAPTAINS_KEY}");
    }
    let entry = crate::providers::get_from_registry(provider).await?;
    if !can_lead(&entry) {
        return Err(no_captain_on(provider));
    }
    Ok(())
}

pub(crate) fn can_lead(service: &ProviderEntry) -> bool {
    !service.runs_own_tool_loop() || can_be_limited(&service.metadata().name)
}

/// A service that brings tools of its own could read and change client files by itself.
pub(crate) fn no_captain_on(provider: &str) -> anyhow::Error {
    anyhow::anyhow!("{provider} cannot be a captain, because PatBeam cannot switch off its own tools. It can still run a captain's chats")
}

/// The AI service and model for a chat, or `None` for those of its captain.
async fn chat_ai(
    captain: &Session,
    provider: Option<String>,
    model: Option<String>,
) -> Result<Option<(String, ModelConfig)>> {
    if provider.is_none() && model.is_none() {
        return Ok(None);
    }
    let provider = provider
        .or_else(|| captain.provider_name.clone())
        .context("This captain has no AI service")?;
    let available = available_services().await;
    if !available.contains(&provider) {
        bail!(
            "{provider} is not set up. These AI services are: {}",
            available.join(", ")
        );
    }
    if let Some(model) = &model {
        if !crate::config::model_is_selectable(&provider, model) {
            bail!("{provider} has no model {model}");
        }
    }
    resolve_provider_and_model_config(Config::global(), Some(provider), model, None)
        .await
        .map(Some)
}

async fn available_services() -> Vec<String> {
    let mut available = Vec::new();
    for (metadata, _) in crate::providers::providers().await {
        let Ok(entry) = crate::providers::get_from_registry(&metadata.name).await else {
            continue;
        };
        if entry.is_configured(entry.inventory_configured()) {
            available.push(metadata.name);
        }
    }
    available.sort();
    available
}

async fn create_chat_session(
    services: &StateMachineServices,
    captain: &Session,
    title: &str,
    ai: Option<(String, ModelConfig)>,
) -> Result<Session> {
    if captain.session_type == SessionType::SubAgent {
        bail!("A subagent cannot be a captain");
    }
    let sessions = &services.session_manager;
    let session = sessions
        .create_session(
            captain.working_dir.clone(),
            title.to_string(),
            captain.session_type,
            captain.goose_mode,
        )
        .await?;
    let mut extension_data = ExtensionData::default();
    if let Some(extensions) = EnabledExtensionsState::from_extension_data(&captain.extension_data) {
        extensions.to_extension_data(&mut extension_data)?;
    }
    let mut chat = sessions
        .update(&session.id)
        .user_provided_name(title)
        .parent_session_id(Some(captain.id.clone()))
        .project_id(captain.project_id.clone())
        .extension_data(extension_data);
    let (provider_name, model_config) = match ai {
        Some((provider_name, model_config)) => (Some(provider_name), Some(model_config)),
        None => (captain.provider_name.clone(), captain.model_config.clone()),
    };
    if let Some(provider_name) = provider_name {
        chat = chat.provider_name(provider_name);
    }
    if let Some(model_config) = model_config {
        chat = chat.model_config(model_config);
    }
    chat.apply().await?;
    Ok(session)
}

async fn lock_captain(
    services: &StateMachineServices,
    captain_id: &str,
) -> Result<Option<std::fs::File>> {
    let folder = services
        .session_manager
        .storage()
        .session_dir()
        .join("captains");
    fs::create_dir_all(&folder)?;
    let name = captain_id.replace(|c: char| !c.is_ascii_alphanumeric(), "_");
    let (file, path) = fs::File::create(folder.join(format!("{name}.lock")))?.into_parts();
    // A desk that was just dropped may still be letting go of the lock.
    for _ in 0..LOCK_ATTEMPTS {
        match file.try_lock() {
            Ok(()) => return Ok(Some(file)),
            Err(std::fs::TryLockError::WouldBlock) => tokio::time::sleep(LOCK_RETRY).await,
            Err(std::fs::TryLockError::Error(error)) => {
                return Err(error).with_context(|| format!("Could not lock {}", path.display()))
            }
        }
    }
    Ok(None)
}
