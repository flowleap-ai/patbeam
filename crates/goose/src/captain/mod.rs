//! Chats that run on their own for a captain chat, and report to it when they end.

mod agent_limits;
mod documents;
mod run;
mod service;
mod state;
mod tool_server;

pub(crate) use agent_limits::{limits_for, AgentLimits};
pub use run::RunClient;
pub(crate) use service::Loading;
pub(crate) use service::{can_lead, ensure_can_lead, no_captain_on};
pub use service::{Captains, NewChat, Sent};
pub(crate) use state::{is_hidden_in_wake, turn_is_hidden};
pub use state::{CaptainChat, CaptainState, CaptainStatus, ChatStatus, Progress, Wake};
