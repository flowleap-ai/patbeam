//! Chats that run on their own for a captain chat, and report to it when they end.

mod documents;
mod run;
mod service;
mod state;

pub use run::RunClient;
pub(crate) use service::Loading;
pub(crate) use service::{ensure_can_lead, ensure_runs_our_tools};
pub use service::{Captains, NewChat, Sent};
pub(crate) use state::{is_hidden_in_wake, turn_is_hidden};
pub use state::{CaptainChat, CaptainState, CaptainStatus, ChatStatus, Progress, Wake};
