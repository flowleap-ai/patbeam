use std::collections::HashMap;
use std::num::NonZeroUsize;
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::Duration;

use anyhow::{bail, Context, Result};
use fs_err as fs;
use tokio::sync::Semaphore;
use tracing::warn;
use uuid::Uuid;

use super::run::{
    ids, run, saved_conversation, show_missing, Input, Outcome, RunClient, RunGuard, RunView,
};
use super::state::{
    interruption_report, wake_message, CaptainChat, CaptainState, ChatStatus, Wake,
};
use crate::agents::state_machine::{
    has_unapplied_tool_confirmation_response, pending_tool_confirmations,
};
use crate::agents::StateMachineServices;
use crate::config::Config;
use crate::conversation::message::Message;
use crate::conversation::Conversation;
use crate::session::{EnabledExtensionsState, ExtensionData, ExtensionState, Session, SessionType};

const DEFAULT_CONCURRENT_CHATS: NonZeroUsize = NonZeroUsize::new(5).unwrap();
const LOCK_ATTEMPTS: usize = 10;
const LOCK_RETRY: Duration = Duration::from_millis(20);

pub struct NewChat {
    pub title: String,
    pub task: String,
}

/// Held by everything that works for a captain. Its lock file keeps a second app window,
/// which has a server of its own, from taking the chats that run here for interrupted ones.
struct Desk {
    captain_id: String,
    slots: Semaphore,
    mail: tokio::sync::Mutex<()>,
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
}

impl Captains {
    /// Starts a chat that runs on its own, and reports to the captain when it ends.
    pub async fn start_chat(
        &self,
        services: &Arc<StateMachineServices>,
        captain_id: &str,
        chat: NewChat,
    ) -> Result<String> {
        let desk = self
            .desk(services, captain_id)
            .await?
            .context("This captain is at work in another window")?;
        let captain = services
            .session_manager
            .get_session(captain_id, false)
            .await?;
        let session = create_chat_session(services, &captain, &chat.title).await?;
        update(services, captain_id, |state| {
            state.chats.push(CaptainChat {
                session_id: session.id.clone(),
                title: chat.title,
                status: ChatStatus::Queued,
                report: None,
            })
        })
        .await?;
        let input = Input::Say(Box::new(Message::user().with_text(chat.task)));
        self.spawn_chat(services, desk, &session.id, input)?;
        Ok(session.id)
    }

    /// Stops a chat, which then reports to its captain that it was stopped.
    pub fn stop_chat(&self, captain_id: &str, session_id: &str) -> Result<()> {
        match self.run_of(session_id) {
            Some(view) if view.captain_id == captain_id => view.cancel.cancel(),
            _ => bail!("No chat {session_id} is running for this captain"),
        }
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
            services
                .runtime
                .latest_connection(&view.session_id)
                .or_else(|| services.runtime.latest_connection(&view.captain_id))
                .and_then(|connection| {
                    self.clients
                        .lock()
                        .expect("captain clients poisoned")
                        .get(&connection)
                        .cloned()
                })
        };
        let view = Arc::new(view.with_client(client));
        runs.by_session
            .insert(view.session_id.clone(), Arc::clone(&view));
        RunGuard {
            services: Arc::clone(services),
            view,
        }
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
            let resumed = conversation.as_ref().is_some_and(awaits_approval)
                && self
                    .spawn_chat(services, Arc::clone(desk), &chat.session_id, Input::Resume)
                    .is_ok();
            if !resumed {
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

    fn spawn_chat(
        &self,
        services: &Arc<StateMachineServices>,
        desk: Arc<Desk>,
        session_id: &str,
        input: Input,
    ) -> Result<()> {
        let run = self
            .start_run(services, session_id, &desk.captain_id)
            .with_context(|| format!("Chat {session_id} is already running"))?;
        let services = Arc::clone(services);
        tokio::spawn(async move {
            work(&services, &desk, run, input).await;
            deliver(&services, &desk, false).await;
        });
        Ok(())
    }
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
    let (status, report) = if slot.is_none() {
        (
            ChatStatus::Stopped,
            "This chat was stopped before it started.".to_string(),
        )
    } else {
        save(services, &desk.captain_id, |state| {
            if let Some(chat) = state.chat_mut(&view.session_id) {
                chat.status = ChatStatus::Running;
            }
        })
        .await;
        match run(services, &view, input).await {
            Outcome::Finished(text) if text.trim().is_empty() => (
                ChatStatus::Finished,
                "This chat ended without a written result.".to_string(),
            ),
            Outcome::Finished(text) => (ChatStatus::Finished, text),
            Outcome::Failed(error) => (ChatStatus::Failed, error),
            Outcome::Stopped => (ChatStatus::Stopped, "This chat was stopped.".to_string()),
            Outcome::NothingToResume => (ChatStatus::Interrupted, interruption_report(None)),
        }
    };
    drop(slot);
    save(services, &desk.captain_id, |state| {
        end_chat(state, &view.session_id, status, report)
    })
    .await;
    close_run(services, guard).await;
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
    let view = RunView::new(captain_id, captain_id);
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
        chat.report = Some(report);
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

async fn update<R>(
    services: &StateMachineServices,
    captain_id: &str,
    change: impl FnOnce(&mut CaptainState) -> R,
) -> Result<R> {
    services
        .session_manager
        .update_extension_state(captain_id, |state: &mut CaptainState| {
            state.claim(captain_id);
            change(state)
        })
        .await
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

async fn create_chat_session(
    services: &StateMachineServices,
    captain: &Session,
    title: &str,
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
    if let Some(provider_name) = &captain.provider_name {
        chat = chat.provider_name(provider_name);
    }
    if let Some(model_config) = &captain.model_config {
        chat = chat.model_config(model_config.clone());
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
