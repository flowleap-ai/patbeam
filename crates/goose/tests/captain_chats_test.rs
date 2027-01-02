#![recursion_limit = "256"]
#[allow(dead_code)]
mod captain_fixtures;
#[allow(dead_code)]
#[path = "acp_fixtures/mod.rs"]
mod fixtures;

use agent_client_protocol::schema::v1::StopReason;
use captain_fixtures::client::{eventually, AppWindow};
use captain_fixtures::scripted_ai::{Reply, ScriptedAi};
use fixtures::{run_test, start_test_acp_server, TestAcpServer};
use goose::captain::{CaptainState, ChatStatus, NewChat};
use goose::config::GooseMode;
use goose_test_support::TEST_MODEL;
use std::path::Path;
use std::time::Duration;

const CAPTAIN: &str = "Prepare the response to the office action";
const PRIOR_ART: &str = "Search prior art for claim 1";
const CLAIMS: &str = "Draft amended claims";
const PRIOR_ART_REPORT: &str = "D1 anticipates claim 1, see patbeam://open?doc=D1&page=4";
const LONG_COMMAND: &str = if cfg!(windows) {
    "ping -n 60 127.0.0.1"
} else {
    "sleep 60"
};
const CLAIMS_REPORT: &str = "Claim 1 now names the valve";

async fn start_server(ai: &ScriptedAi, data: &Path, mode: GooseMode) -> TestAcpServer {
    start_test_acp_server(
        ai.url(),
        &["developer".to_string()],
        data,
        mode,
        None,
        TEST_MODEL,
        true,
    )
    .await
}

async fn start_chat(server: &TestAcpServer, captain: &str, task: &str) -> String {
    server
        .services
        .captains
        .start_chat(
            &server.services,
            captain,
            NewChat {
                title: format!("Chat: {task}"),
                task: task.to_string(),
            },
        )
        .await
        .unwrap()
}

async fn state(server: &TestAcpServer, captain: &str) -> CaptainState {
    let session = server
        .services
        .session_manager
        .get_session(captain, false)
        .await
        .unwrap();
    CaptainState::of(&session).unwrap()
}

async fn status(server: &TestAcpServer, captain: &str, chat: &str) -> ChatStatus {
    state(server, captain).await.chat(chat).unwrap().status
}

/// The automatic messages that the captain got, oldest first.
async fn wakes(server: &TestAcpServer, captain: &str) -> Vec<String> {
    server
        .services
        .session_manager
        .get_session(captain, true)
        .await
        .unwrap()
        .conversation
        .unwrap()
        .messages()
        .iter()
        .map(|message| message.as_concat_text())
        .filter(|text| text.starts_with("This is an automatic message"))
        .collect()
}

async fn all_reported(server: &TestAcpServer, captain: &str) {
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let state = state(server, captain).await;
            if state.wake.is_none()
                && state
                    .chats
                    .iter()
                    .all(|chat| !chat.status.is_working() && chat.report.is_none())
            {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("timed out waiting for the reports to arrive");
}

fn count(wakes: &[String], text: &str) -> usize {
    wakes.iter().map(|wake| wake.matches(text).count()).sum()
}

#[test]
fn each_chat_reports_once_after_the_captains_turn_ended() {
    run_test(async {
        let ai = ScriptedAi::start(vec![
            (
                CAPTAIN,
                vec![
                    Reply::text("I started two chats."),
                    Reply::text("The search is done."),
                    Reply::text("The claims are done."),
                ],
            ),
            (PRIOR_ART, vec![Reply::text(PRIOR_ART_REPORT).held()]),
            (CLAIMS, vec![Reply::text(CLAIMS_REPORT).held()]),
        ])
        .await;
        let data = tempfile::tempdir().unwrap();
        let server = start_server(&ai, data.path(), GooseMode::Auto).await;
        let window = AppWindow::open(&server).await;
        let captain = window.new_chat(data.path()).await;
        let search = start_chat(&server, &captain, PRIOR_ART).await;
        let claims = start_chat(&server, &captain, CLAIMS).await;
        ai.requested(PRIOR_ART, 1).await;
        ai.requested(CLAIMS, 1).await;

        assert_eq!(window.say(&captain, CAPTAIN).await, StopReason::EndTurn);
        assert_eq!(
            status(&server, &captain, &search).await,
            ChatStatus::Running
        );
        assert!(wakes(&server, &captain).await.is_empty());

        ai.release(PRIOR_ART);
        ai.requested(CAPTAIN, 2).await;
        ai.release(CLAIMS);
        ai.requested(CAPTAIN, 3).await;
        all_reported(&server, &captain).await;

        let wakes = wakes(&server, &captain).await;
        assert_eq!(wakes.len(), 2);
        assert_eq!(count(&wakes, PRIOR_ART_REPORT), 1);
        assert_eq!(count(&wakes, CLAIMS_REPORT), 1);
        assert_eq!(
            status(&server, &captain, &search).await,
            ChatStatus::Finished
        );
        assert_eq!(
            status(&server, &captain, &claims).await,
            ChatStatus::Finished
        );
        window
            .shows(
                &captain,
                "I started two chats.The search is done.The claims are done.",
            )
            .await;
        assert_eq!(window.agent_text(&search), PRIOR_ART_REPORT);
    });
}

#[test]
fn reports_that_arrive_while_the_captain_is_busy_go_in_together() {
    run_test(async {
        let ai = ScriptedAi::start(vec![
            (
                CAPTAIN,
                vec![
                    Reply::text("I started two chats.").held(),
                    Reply::text("Both are done."),
                ],
            ),
            (PRIOR_ART, vec![Reply::text(PRIOR_ART_REPORT)]),
            (CLAIMS, vec![Reply::text(CLAIMS_REPORT)]),
        ])
        .await;
        let data = tempfile::tempdir().unwrap();
        let server = start_server(&ai, data.path(), GooseMode::Auto).await;
        let window = AppWindow::open(&server).await;
        let captain = window.new_chat(data.path()).await;

        let turn = window.say(&captain, CAPTAIN);
        let chats = async {
            ai.requested(CAPTAIN, 1).await;
            let search = start_chat(&server, &captain, PRIOR_ART).await;
            let claims = start_chat(&server, &captain, CLAIMS).await;
            for chat in [&search, &claims] {
                while status(&server, &captain, chat).await != ChatStatus::Finished {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            }
            assert!(wakes(&server, &captain).await.is_empty());
            ai.release(CAPTAIN);
        };
        tokio::join!(turn, chats);
        all_reported(&server, &captain).await;

        let wakes = wakes(&server, &captain).await;
        assert_eq!(wakes.len(), 1);
        assert_eq!(count(&wakes, PRIOR_ART_REPORT), 1);
        assert_eq!(count(&wakes, CLAIMS_REPORT), 1);
    });
}

#[test]
fn after_a_restart_each_report_still_arrives_once() {
    run_test(async {
        let ai = ScriptedAi::start(vec![
            (
                CAPTAIN,
                vec![
                    Reply::text("Never sent.").held(),
                    Reply::text("The search is done, the draft was interrupted. Continue it?"),
                ],
            ),
            (PRIOR_ART, vec![Reply::text(PRIOR_ART_REPORT)]),
            (CLAIMS, vec![Reply::shell(LONG_COMMAND)]),
        ])
        .await;
        let data = tempfile::tempdir().unwrap();

        let app = tokio::runtime::Runtime::new().unwrap();
        let (captain, claims) = app
            .spawn({
                let (ai, data) = (ai.clone(), data.path().to_path_buf());
                async move {
                    let server = start_server(&ai, &data, GooseMode::Auto).await;
                    let window = AppWindow::open(&server).await;
                    let captain = window.new_chat(&data).await;
                    tokio::spawn({
                        let captain = captain.clone();
                        async move { window.say(&captain, CAPTAIN).await }
                    });
                    ai.requested(CAPTAIN, 1).await;
                    let search = start_chat(&server, &captain, PRIOR_ART).await;
                    let claims = start_chat(&server, &captain, CLAIMS).await;
                    while status(&server, &captain, &search).await != ChatStatus::Finished {
                        tokio::time::sleep(Duration::from_millis(10)).await;
                    }
                    loop {
                        let chat = server
                            .services
                            .session_manager
                            .get_session(&claims, true)
                            .await
                            .unwrap();
                        if chat
                            .conversation
                            .unwrap()
                            .messages()
                            .iter()
                            .any(|message| message.is_tool_call())
                        {
                            break;
                        }
                        tokio::time::sleep(Duration::from_millis(10)).await;
                    }
                    (captain, claims)
                }
            })
            .await
            .unwrap();
        app.shutdown_background();

        let server = start_server(&ai, data.path(), GooseMode::Auto).await;
        let window = AppWindow::open(&server).await;
        window.load(&captain, data.path()).await;
        all_reported(&server, &captain).await;
        window.load(&captain, data.path()).await;
        all_reported(&server, &captain).await;

        let wakes = wakes(&server, &captain).await;
        assert_eq!(wakes.len(), 1);
        assert_eq!(count(&wakes, PRIOR_ART_REPORT), 1);
        assert_eq!(count(&wakes, "not known whether they were done: shell"), 1);
        assert_eq!(
            status(&server, &captain, &claims).await,
            ChatStatus::Interrupted
        );
        assert_eq!(ai.requests(CLAIMS), 1);
    });
}

#[test]
fn a_report_that_arrived_before_a_crash_is_not_sent_again() {
    run_test(async {
        let ai = ScriptedAi::start(vec![
            (
                CAPTAIN,
                vec![
                    Reply::text("I started a chat."),
                    Reply::text("Never sent.").held(),
                    Reply::text("The app closed. Shall I go on?"),
                ],
            ),
            (PRIOR_ART, vec![Reply::text(PRIOR_ART_REPORT)]),
        ])
        .await;
        let data = tempfile::tempdir().unwrap();

        let app = tokio::runtime::Runtime::new().unwrap();
        let captain = app
            .spawn({
                let (ai, data) = (ai.clone(), data.path().to_path_buf());
                async move {
                    let server = start_server(&ai, &data, GooseMode::Auto).await;
                    let window = AppWindow::open(&server).await;
                    let captain = window.new_chat(&data).await;
                    window.say(&captain, CAPTAIN).await;
                    start_chat(&server, &captain, PRIOR_ART).await;
                    ai.requested(CAPTAIN, 2).await;
                    captain
                }
            })
            .await
            .unwrap();
        app.shutdown_background();

        let server = start_server(&ai, data.path(), GooseMode::Auto).await;
        let window = AppWindow::open(&server).await;
        window.load(&captain, data.path()).await;
        ai.requested(CAPTAIN, 3).await;
        all_reported(&server, &captain).await;

        let wakes = wakes(&server, &captain).await;
        assert_eq!(wakes.len(), 2);
        assert_eq!(count(&wakes, PRIOR_ART_REPORT), 1);
        eventually("the captain's answer", || {
            window.agent_text(&captain).contains("Shall I go on?")
        })
        .await;
    });
}

#[test]
fn a_chat_goes_on_without_the_app_and_shows_the_rest_when_it_reconnects() {
    run_test(async {
        let ai = ScriptedAi::start(vec![
            (
                CAPTAIN,
                vec![
                    Reply::text("I started two chats."),
                    Reply::text("The search is done."),
                    Reply::text("The claims are done."),
                ],
            ),
            (PRIOR_ART, vec![Reply::text(PRIOR_ART_REPORT).held()]),
            (
                CLAIMS,
                vec![
                    Reply::shell("echo draft").held(),
                    Reply::text(CLAIMS_REPORT).held(),
                ],
            ),
        ])
        .await;
        let data = tempfile::tempdir().unwrap();
        let server = start_server(&ai, data.path(), GooseMode::Auto).await;
        let window = AppWindow::open(&server).await;
        let captain = window.new_chat(data.path()).await;
        window.say(&captain, CAPTAIN).await;
        let search = start_chat(&server, &captain, PRIOR_ART).await;
        let claims = start_chat(&server, &captain, CLAIMS).await;
        ai.requested(PRIOR_ART, 1).await;
        ai.requested(CLAIMS, 1).await;
        window.lose().await;

        ai.release(PRIOR_ART);
        ai.release(CLAIMS);
        ai.requested(CAPTAIN, 2).await;
        ai.requested(CLAIMS, 2).await;

        let window = AppWindow::open(&server).await;
        window.load(&captain, data.path()).await;
        window.load(&claims, data.path()).await;
        window.load(&search, data.path()).await;
        ai.release(CLAIMS);
        ai.requested(CAPTAIN, 3).await;
        all_reported(&server, &captain).await;

        window
            .shows(
                &captain,
                "I started two chats.The search is done.The claims are done.",
            )
            .await;
        assert_eq!(window.agent_text(&search), PRIOR_ART_REPORT);
        assert_eq!(window.agent_text(&claims), CLAIMS_REPORT);
        let wakes = wakes(&server, &captain).await;
        assert_eq!(count(&wakes, PRIOR_ART_REPORT), 1);
        assert_eq!(count(&wakes, CLAIMS_REPORT), 1);
    });
}

#[test]
fn closing_a_chat_does_not_stop_it() {
    run_test(async {
        let ai = ScriptedAi::start(vec![
            (
                CAPTAIN,
                vec![
                    Reply::text("I started a chat."),
                    Reply::text("The search is done."),
                ],
            ),
            (PRIOR_ART, vec![Reply::text(PRIOR_ART_REPORT).held()]),
        ])
        .await;
        let data = tempfile::tempdir().unwrap();
        let server = start_server(&ai, data.path(), GooseMode::Auto).await;
        let window = AppWindow::open(&server).await;
        let captain = window.new_chat(data.path()).await;
        window.say(&captain, CAPTAIN).await;
        let search = start_chat(&server, &captain, PRIOR_ART).await;
        ai.requested(PRIOR_ART, 1).await;
        window.load(&search, data.path()).await;
        window.close_chat(&search).await;

        ai.release(PRIOR_ART);
        ai.requested(CAPTAIN, 2).await;
        all_reported(&server, &captain).await;
        assert_eq!(
            status(&server, &captain, &search).await,
            ChatStatus::Finished
        );
    });
}

#[test]
fn an_open_approval_survives_a_reconnect_and_a_restart() {
    run_test(async {
        let ai = ScriptedAi::start(vec![
            (
                CAPTAIN,
                vec![
                    Reply::text("I started a chat."),
                    Reply::text("The claims are done."),
                ],
            ),
            (
                CLAIMS,
                vec![Reply::shell("echo draft"), Reply::text(CLAIMS_REPORT)],
            ),
        ])
        .await;
        let data = tempfile::tempdir().unwrap();

        let app = tokio::runtime::Runtime::new().unwrap();
        let (captain, claims) = app
            .spawn({
                let (ai, data) = (ai.clone(), data.path().to_path_buf());
                async move {
                    let server = start_server(&ai, &data, GooseMode::Approve).await;
                    let window = AppWindow::open(&server).await;
                    let captain = window.new_chat(&data).await;
                    window.say(&captain, CAPTAIN).await;
                    let claims = start_chat(&server, &captain, CLAIMS).await;
                    eventually("the approval", || window.open_approvals(&claims) == 1).await;
                    window.lose().await;

                    let window = AppWindow::open(&server).await;
                    window.load(&captain, &data).await;
                    eventually("the approval after a reconnect", || {
                        window.open_approvals(&claims) == 1
                    })
                    .await;
                    assert_eq!(
                        status(&server, &captain, &claims).await,
                        ChatStatus::Running
                    );
                    (captain, claims)
                }
            })
            .await
            .unwrap();
        app.shutdown_background();

        let server = start_server(&ai, data.path(), GooseMode::Approve).await;
        let window = AppWindow::open(&server).await;
        window.load(&captain, data.path()).await;
        window.approve(&claims).await;
        all_reported(&server, &captain).await;

        assert_eq!(
            status(&server, &captain, &claims).await,
            ChatStatus::Finished
        );
        assert_eq!(count(&wakes(&server, &captain).await, CLAIMS_REPORT), 1);
    });
}

#[test]
fn a_chat_that_loses_the_ai_service_continues_once() {
    run_test(async {
        let ai = ScriptedAi::start(vec![
            (
                CAPTAIN,
                vec![
                    Reply::text("Done."),
                    Reply::text("Noted."),
                    Reply::text("It failed."),
                ],
            ),
            (
                PRIOR_ART,
                vec![Reply::cut_off("D1 antic"), Reply::text(PRIOR_ART_REPORT)],
            ),
            (CLAIMS, vec![Reply::cut_off("Claim"), Reply::cut_off("Cl")]),
        ])
        .await;
        let data = tempfile::tempdir().unwrap();
        let server = start_server(&ai, data.path(), GooseMode::Auto).await;
        let window = AppWindow::open(&server).await;
        let captain = window.new_chat(data.path()).await;
        window.say(&captain, CAPTAIN).await;

        let search = start_chat(&server, &captain, PRIOR_ART).await;
        all_reported(&server, &captain).await;
        assert_eq!(
            status(&server, &captain, &search).await,
            ChatStatus::Finished
        );
        assert_eq!(count(&wakes(&server, &captain).await, PRIOR_ART_REPORT), 1);

        let claims = start_chat(&server, &captain, CLAIMS).await;
        ai.requested(CLAIMS, 2).await;
        all_reported(&server, &captain).await;
        assert_eq!(status(&server, &captain, &claims).await, ChatStatus::Failed);
        assert_eq!(ai.requests(CLAIMS), 2);
    });
}

#[test]
fn a_stopped_chat_and_a_waiting_one_report_too() {
    run_test(async {
        std::env::set_var("GOOSE_MAX_CONCURRENT_SUBAGENTS", "1");
        let ai = ScriptedAi::start(vec![
            (
                CAPTAIN,
                vec![
                    Reply::text("I started two chats."),
                    Reply::text("One was stopped."),
                    Reply::text("Both were stopped."),
                ],
            ),
            (PRIOR_ART, vec![Reply::text("Never sent.").held()]),
            (CLAIMS, vec![]),
        ])
        .await;
        let data = tempfile::tempdir().unwrap();
        let server = start_server(&ai, data.path(), GooseMode::Auto).await;
        let window = AppWindow::open(&server).await;
        let captain = window.new_chat(data.path()).await;
        window.say(&captain, CAPTAIN).await;
        let search = start_chat(&server, &captain, PRIOR_ART).await;
        ai.requested(PRIOR_ART, 1).await;
        let claims = start_chat(&server, &captain, CLAIMS).await;
        std::env::remove_var("GOOSE_MAX_CONCURRENT_SUBAGENTS");
        assert_eq!(status(&server, &captain, &claims).await, ChatStatus::Queued);

        let captains = &server.services.captains;
        captains.stop_chat(&captain, &claims).unwrap();
        ai.requested(CAPTAIN, 2).await;
        captains.stop_chat(&captain, &search).unwrap();
        ai.requested(CAPTAIN, 3).await;
        all_reported(&server, &captain).await;

        assert_eq!(
            status(&server, &captain, &search).await,
            ChatStatus::Stopped
        );
        assert_eq!(
            status(&server, &captain, &claims).await,
            ChatStatus::Stopped
        );
        assert_eq!(ai.requests(CLAIMS), 0);
        assert!(captains.stop_chat(&captain, &search).is_err());
    });
}

#[test]
fn a_second_app_window_does_not_take_running_chats_for_interrupted_ones() {
    run_test(async {
        let ai = ScriptedAi::start(vec![
            (
                CAPTAIN,
                vec![
                    Reply::text("I started a chat."),
                    Reply::text("The search is done."),
                ],
            ),
            (PRIOR_ART, vec![Reply::text(PRIOR_ART_REPORT).held()]),
        ])
        .await;
        let data = tempfile::tempdir().unwrap();
        let first = start_server(&ai, data.path(), GooseMode::Auto).await;
        let window = AppWindow::open(&first).await;
        let captain = window.new_chat(data.path()).await;
        window.say(&captain, CAPTAIN).await;
        let search = start_chat(&first, &captain, PRIOR_ART).await;
        ai.requested(PRIOR_ART, 1).await;

        let second = start_server(&ai, data.path(), GooseMode::Auto).await;
        let other_window = AppWindow::open(&second).await;
        other_window.load(&captain, data.path()).await;
        assert_eq!(
            status(&second, &captain, &search).await,
            ChatStatus::Running
        );

        ai.release(PRIOR_ART);
        ai.requested(CAPTAIN, 2).await;
        all_reported(&first, &captain).await;
        assert_eq!(count(&wakes(&first, &captain).await, PRIOR_ART_REPORT), 1);
    });
}
