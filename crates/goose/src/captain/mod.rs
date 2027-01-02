//! Chats that run on their own for a captain chat, and report to it when they end.

mod run;
mod service;
mod state;

pub use run::RunClient;
pub(crate) use service::Loading;
pub use service::{Captains, NewChat};
pub use state::{CaptainChat, CaptainState, ChatStatus, Wake};
