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
use goose::conversation::message::Message;
use goose::custom_notifications::CaptainChatStatusDto;
use goose_test_support::TEST_MODEL;
use serde_json::{json, Value};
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
    std::env::set_var("PATBEAM_CAPTAINS_ENABLED", "true");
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
                ..Default::default()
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
        let captain = window.new_captain(data.path()).await;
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
            .shows(&captain, "I started two chats.The claims are done.")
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
        let captain = window.new_captain(data.path()).await;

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
                    let captain = window.new_captain(&data).await;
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
                    let captain = window.new_captain(&data).await;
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
        let captain = window.new_captain(data.path()).await;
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
            .shows(&captain, "I started two chats.The claims are done.")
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
        let captain = window.new_captain(data.path()).await;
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
                    let captain = window.new_captain(&data).await;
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
        let captain = window.new_captain(data.path()).await;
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
        let captain = window.new_captain(data.path()).await;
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
fn stopping_everything_leaves_the_captain_asleep() {
    run_test(async {
        let ai = ScriptedAi::start(vec![
            (
                CAPTAIN,
                vec![
                    Reply::text("I started two chats."),
                    Reply::text("Never sent.").held(),
                ],
            ),
            (PRIOR_ART, vec![Reply::text("Never sent.").held()]),
            (CLAIMS, vec![Reply::text("Never sent.").held()]),
        ])
        .await;
        let data = tempfile::tempdir().unwrap();
        let server = start_server(&ai, data.path(), GooseMode::Auto).await;
        let window = AppWindow::open(&server).await;
        let captain = window.new_captain(data.path()).await;
        window.say(&captain, CAPTAIN).await;
        start_chat(&server, &captain, PRIOR_ART).await;
        start_chat(&server, &captain, CLAIMS).await;
        ai.requested(PRIOR_ART, 1).await;
        ai.requested(CLAIMS, 1).await;
        let has = |status| {
            let chats = window.captain(&captain).unwrap().chats;
            chats.len() == 2 && chats.iter().all(|chat| chat.status == status)
        };
        eventually("both chats to be shown as running", || {
            has(CaptainChatStatusDto::Running)
        })
        .await;

        let asked = tokio::join!(window.say(&captain, "How far are you?"), async {
            ai.requested(CAPTAIN, 2).await;
            window.stop_captain(&captain).await;
        });
        assert_eq!(asked.0, StopReason::Cancelled);
        eventually("both chats to be shown as stopped", || {
            has(CaptainChatStatusDto::Stopped)
        })
        .await;
        all_reported(&server, &captain).await;
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(ai.requests(CAPTAIN), 2);
        assert!(wakes(&server, &captain).await.is_empty());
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
        let captain = window.new_captain(data.path()).await;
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

fn tool_names(request: &Value) -> Vec<&str> {
    request["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["function"]["name"].as_str().unwrap())
        .collect()
}

/// What the tools answered in the request, oldest first.
fn tool_answers(request: &Value) -> Vec<String> {
    request["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|message| message["role"] == "tool")
        .map(|message| message["content"].to_string())
        .collect()
}

/// The chat that the first `start_chat` in the request started.
fn first_chat(request: &Value) -> String {
    tool_answers(request)
        .iter()
        .find_map(|answer| {
            let id = answer.split("Started chat ").nth(1)?;
            Some(id.split('.').next().unwrap().to_string())
        })
        .unwrap()
}

fn start(task: &'static str, documents: &'static [&'static str]) -> Reply {
    Reply::call(
        "start_chat",
        move |_| json!({"title": task, "task": task, "documents": documents}),
    )
}

#[test]
fn a_captain_has_only_its_own_tools() {
    run_test(async {
        let ai = ScriptedAi::start(vec![(
            CAPTAIN,
            vec![
                Reply::shell("echo done > proof.txt"),
                Reply::call("load_skill", |_| json!({"name": "claim-chart"})),
                Reply::call("delegate", |_| json!({"instructions": "Read the claims"})),
                Reply::call(
                    "set_status",
                    |_| json!({"progress": "waiting_for_user", "summary": "Which claims?"}),
                ),
                Reply::text("Which claims?"),
                Reply::text("I will look at claim 1."),
            ],
        )])
        .await;
        let data = tempfile::tempdir().unwrap();
        let server = start_server(&ai, data.path(), GooseMode::Approve).await;
        let window = AppWindow::open(&server).await;
        let captain = window.new_captain(data.path()).await;
        assert_eq!(
            window.say(&captain, CAPTAIN).await,
            StopReason::EndTurn,
            "the captain's tools need no approval"
        );

        let request = ai.last_request(CAPTAIN);
        let mut tools = tool_names(&request);
        tools.sort();
        assert_eq!(
            tools,
            [
                "list_chats",
                "message_user",
                "read_chat",
                "send_to_chat",
                "set_status",
                "start_chat",
                "stop_chat"
            ]
        );
        let system = request["messages"][0].to_string();
        assert!(system.contains("You are a captain"));
        assert!(!system.contains("# Skills"));
        let answers = tool_answers(&request);
        assert_eq!(answers.len(), 4);
        assert!(answers[3].contains("Status saved."));
        assert!(!data.path().join("proof.txt").exists());
        assert_eq!(window.agent_text(&captain), "Which claims?");
        let status = state(&server, &captain).await.status.unwrap();
        assert_eq!(status.summary, "Which claims?");

        window.say(&captain, "Claim 1").await;
        assert_eq!(state(&server, &captain).await.status, None);
    });
}

#[test]
fn a_source_link_reaches_the_user_unchanged() {
    const ANSWER: &str = "Claim 1 is not new: patbeam://open?doc=D1&page=4";
    run_test(async {
        let ai = ScriptedAi::start(vec![
            (
                CAPTAIN,
                vec![
                    start(PRIOR_ART, &[]),
                    Reply::text("I started a search."),
                    Reply::call("message_user", |_| json!({"message": ANSWER})),
                    Reply::text("The user knows."),
                ],
            ),
            (PRIOR_ART, vec![Reply::text(PRIOR_ART_REPORT).held()]),
        ])
        .await;
        let data = tempfile::tempdir().unwrap();
        let server = start_server(&ai, data.path(), GooseMode::Approve).await;
        let window = AppWindow::open(&server).await;
        let captain = window.new_captain(data.path()).await;
        window.say(&captain, CAPTAIN).await;
        ai.release(PRIOR_ART);
        ai.requested(CAPTAIN, 4).await;
        all_reported(&server, &captain).await;

        assert_eq!(
            count(&wakes(&server, &captain).await, PRIOR_ART_REPORT),
            1,
            "the captain gets the link as the chat wrote it"
        );
        let shown = format!("I started a search.{ANSWER}");
        window.shows(&captain, &shown).await;

        let other_window = AppWindow::open(&server).await;
        other_window.load(&captain, data.path()).await;
        other_window.shows(&captain, &shown).await;
    });
}

#[test]
fn a_document_has_one_working_chat() {
    run_test(async {
        let ai = ScriptedAi::start(vec![
            (
                CAPTAIN,
                vec![
                    start(CLAIMS, &["claims.docx"]),
                    start(PRIOR_ART, &["drafts/../Claims.docx"]),
                    start(PRIOR_ART, &["../other.docx"]),
                    Reply::text("The claims are being drafted."),
                    start(PRIOR_ART, &["claims.docx"]),
                    Reply::text("Now the search."),
                    Reply::text("All done."),
                ],
            ),
            (CLAIMS, vec![Reply::text(CLAIMS_REPORT).held()]),
            (PRIOR_ART, vec![Reply::text(PRIOR_ART_REPORT)]),
        ])
        .await;
        let data = tempfile::tempdir().unwrap();
        std::fs::create_dir(data.path().join("drafts")).unwrap();
        let server = start_server(&ai, data.path(), GooseMode::Auto).await;
        let window = AppWindow::open(&server).await;
        let captain = window.new_captain(data.path()).await;
        window.say(&captain, CAPTAIN).await;

        let answers = tool_answers(&ai.last_request(CAPTAIN));
        assert!(answers[1].contains("is working on"), "{}", answers[1]);
        assert!(answers[2].contains("not a document in"), "{}", answers[2]);
        assert_eq!(state(&server, &captain).await.chats.len(), 1);
        let task = ai.last_request(CLAIMS)["messages"].to_string();
        assert!(task.contains("Change only these documents"));

        ai.release(CLAIMS);
        ai.requested(CAPTAIN, 7).await;
        all_reported(&server, &captain).await;
        assert_eq!(state(&server, &captain).await.chats.len(), 2);
        window
            .shows(&captain, "The claims are being drafted.All done.")
            .await;
    });
}

#[test]
fn a_captain_sends_a_chat_more_work_while_it_runs_and_after() {
    run_test(async {
        let send = |message: &'static str| {
            Reply::call(
                "send_to_chat",
                move |request| json!({"chat_id": first_chat(request), "message": message}),
            )
        };
        let ai = ScriptedAi::start(vec![
            (
                CAPTAIN,
                vec![
                    start(CLAIMS, &["claims.docx"]),
                    send("Name the valve too"),
                    Reply::text("Drafting."),
                    send("Now claim 2"),
                    Reply::call(
                        "read_chat",
                        |request| json!({"chat_id": first_chat(request)}),
                    ),
                    Reply::text("Claim 2 is next."),
                    Reply::text("Both claims are done."),
                ],
            ),
            (
                CLAIMS,
                vec![
                    Reply::text("Claim 1 is amended").held(),
                    Reply::text(CLAIMS_REPORT),
                    Reply::text("Claim 2 is amended").held(),
                ],
            ),
        ])
        .await;
        let data = tempfile::tempdir().unwrap();
        let server = start_server(&ai, data.path(), GooseMode::Auto).await;
        let window = AppWindow::open(&server).await;
        let captain = window.new_captain(data.path()).await;
        window.say(&captain, CAPTAIN).await;

        ai.release(CLAIMS);
        ai.requested(CAPTAIN, 6).await;
        let read = tool_answers(&ai.last_request(CAPTAIN)).pop().unwrap();
        assert!(read.contains("Name the valve too"), "{read}");
        assert!(read.contains(CLAIMS_REPORT), "{read}");
        ai.release(CLAIMS);
        ai.requested(CAPTAIN, 7).await;
        all_reported(&server, &captain).await;

        let wakes = wakes(&server, &captain).await;
        assert_eq!(wakes.len(), 2);
        assert_eq!(count(&wakes, CLAIMS_REPORT), 1);
        assert_eq!(count(&wakes, "Claim 2 is amended"), 1);
        window
            .shows(&captain, "Drafting.Both claims are done.")
            .await;
    });
}

#[test]
fn a_continued_chat_does_not_repeat_the_step_it_was_cut_off_in() {
    run_test(async {
        let ai = ScriptedAi::start(vec![
            (
                CAPTAIN,
                vec![
                    start(CLAIMS, &[]),
                    Reply::text("Drafting."),
                    Reply::text("It was interrupted. Continue?"),
                    Reply::call(
                        "send_to_chat",
                        |request| json!({"chat_id": first_chat(request), "message": "Go on"}),
                    ),
                    Reply::text("Continuing."),
                    Reply::text("The draft is done."),
                ],
            ),
            (
                CLAIMS,
                vec![
                    Reply::shell(if cfg!(windows) {
                        "echo run>> steps.txt && ping -n 60 127.0.0.1"
                    } else {
                        "echo run >> steps.txt && sleep 60"
                    }),
                    Reply::text(CLAIMS_REPORT),
                ],
            ),
        ])
        .await;
        let data = tempfile::tempdir().unwrap();
        let steps = data.path().join("steps.txt");

        let app = tokio::runtime::Runtime::new().unwrap();
        let captain = app
            .spawn({
                let (ai, data, steps) = (ai.clone(), data.path().to_path_buf(), steps.clone());
                async move {
                    let server = start_server(&ai, &data, GooseMode::Auto).await;
                    let window = AppWindow::open(&server).await;
                    let captain = window.new_captain(&data).await;
                    window.say(&captain, CAPTAIN).await;
                    eventually("the step to start", || steps.exists()).await;
                    captain
                }
            })
            .await
            .unwrap();
        app.shutdown_background();

        let server = start_server(&ai, data.path(), GooseMode::Auto).await;
        let window = AppWindow::open(&server).await;
        window.load(&captain, data.path()).await;
        window
            .shows(&captain, "Drafting.It was interrupted. Continue?")
            .await;
        all_reported(&server, &captain).await;
        window.say(&captain, "Yes").await;
        ai.requested(CAPTAIN, 6).await;
        all_reported(&server, &captain).await;

        assert_eq!(count(&wakes(&server, &captain).await, CLAIMS_REPORT), 1);
        let steps = std::fs::read_to_string(steps).unwrap();
        assert_eq!(steps.matches("run").count(), 1);
    });
}

#[test]
fn the_user_sees_a_wake_that_they_join() {
    run_test(async {
        let ai = ScriptedAi::start(vec![
            (
                CAPTAIN,
                vec![
                    start(PRIOR_ART, &[]),
                    Reply::text("Searching."),
                    Reply::text("Thinking about D1.").held(),
                    Reply::text("Yes, D1 is from 2019."),
                ],
            ),
            (PRIOR_ART, vec![Reply::text(PRIOR_ART_REPORT)]),
        ])
        .await;
        let data = tempfile::tempdir().unwrap();
        let server = start_server(&ai, data.path(), GooseMode::Auto).await;
        let window = AppWindow::open(&server).await;
        let captain = window.new_captain(data.path()).await;
        window.say(&captain, CAPTAIN).await;
        ai.requested(CAPTAIN, 3).await;
        let question = Message::user().with_text("Is D1 old enough?");
        server.services.steer(&captain, question).await.unwrap();
        ai.release(CAPTAIN);
        ai.requested(CAPTAIN, 4).await;
        all_reported(&server, &captain).await;

        let shown = "Searching.Yes, D1 is from 2019.";
        window.shows(&captain, shown).await;
        let other_window = AppWindow::open(&server).await;
        other_window.load(&captain, data.path()).await;
        other_window.shows(&captain, shown).await;
    });
}

#[test]
fn one_captain_runs_chats_on_different_ai_services() {
    run_test(async {
        let start_on = |service: &'static str| {
            Reply::call("start_chat", move |_| {
                json!({
                    "title": PRIOR_ART,
                    "task": PRIOR_ART,
                    "service": service,
                    "model": "qwen3",
                })
            })
        };
        let ai = ScriptedAi::start(vec![
            (
                CAPTAIN,
                vec![
                    start_on("no-such-service"),
                    start_on("ollama"),
                    start(CLAIMS, &[]),
                    Reply::text("Both are at work."),
                    Reply::text("One is done."),
                    Reply::text("All done."),
                ],
            ),
            (CLAIMS, vec![Reply::text(CLAIMS_REPORT).held()]),
        ])
        .await;
        let local_ai = ScriptedAi::start(vec![(
            PRIOR_ART,
            vec![Reply::text(PRIOR_ART_REPORT).held()],
        )])
        .await;
        std::env::set_var("OLLAMA_HOST", local_ai.url());
        let data = tempfile::tempdir().unwrap();
        let server = start_server(&ai, data.path(), GooseMode::Auto).await;
        let window = AppWindow::open(&server).await;
        let captain = window.new_captain(data.path()).await;
        window.say(&captain, CAPTAIN).await;
        let answers = tool_answers(&ai.last_request(CAPTAIN));
        assert!(answers[0].contains("is not set up"), "{}", answers[0]);
        assert!(answers[1].contains("Started chat"), "{}", answers[1]);

        local_ai.release(PRIOR_ART);
        ai.requested(CAPTAIN, 5).await;
        ai.release(CLAIMS);
        ai.requested(CAPTAIN, 6).await;
        all_reported(&server, &captain).await;
        std::env::remove_var("OLLAMA_HOST");

        assert_eq!(local_ai.last_request(PRIOR_ART)["model"], "qwen3");
        let wakes = wakes(&server, &captain).await;
        assert_eq!(count(&wakes, PRIOR_ART_REPORT), 1);
        assert_eq!(count(&wakes, CLAIMS_REPORT), 1);
    });
}

#[test]
fn a_captain_needs_the_setting_and_a_service_without_tools_of_its_own() {
    run_test(async {
        let ai = ScriptedAi::start(vec![]).await;
        let data = tempfile::tempdir().unwrap();
        let server = start_server(&ai, data.path(), GooseMode::Auto).await;
        let window = AppWindow::open(&server).await;

        let on_agent = json!({"provider": "antigravity-acp", "model": "current"});
        let error = window
            .try_new_captain(data.path(), on_agent)
            .await
            .unwrap_err();
        assert!(
            format!("{error:?}").contains("cannot be a captain"),
            "{error:?}"
        );

        std::env::remove_var("PATBEAM_CAPTAINS_ENABLED");
        let error = window
            .try_new_captain(data.path(), json!({}))
            .await
            .unwrap_err();
        assert!(
            format!("{error:?}").contains("Captains are off"),
            "{error:?}"
        );
    });
}

const TWO_SOURCES_REPORT: &str = concat!(
    "Claim 1 lacks novelty over D1: column 4 shows the valve ",
    "([D1, p. 4](patbeam://open?doc=D1.pdf&page=4&quote=a%20spring-loaded%20valve)). ",
    "D2 does not show the spring, only the housing ",
    "([D2, p. 11](patbeam://open?doc=D2%20(EP3477840B1).pdf&page=11&quote=the%20housing)) [review]."
);
const SOURCES: [&str; 2] = [
    "patbeam://open?doc=D1.pdf&page=4&quote=a%20spring-loaded%20valve",
    "patbeam://open?doc=D2%20(EP3477840B1).pdf&page=11&quote=the%20housing",
];

/// Has the captain on `service` pass on a fixed report, and checks that the user gets its
/// links and no others.
async fn passes_on_every_source(ai: &ScriptedAi, service: Value) {
    let data = tempfile::tempdir().unwrap();
    let server = start_server(ai, data.path(), GooseMode::Auto).await;
    let window = AppWindow::open(&server).await;
    let captain = window.try_new_captain(data.path(), service).await.unwrap();
    let chat = NewChat {
        title: "Prior art".to_string(),
        task: PRIOR_ART.to_string(),
        provider: Some("openai".to_string()),
        model: Some(TEST_MODEL.to_string()),
        ..Default::default()
    };
    server
        .services
        .captains
        .start_chat(&server.services, &captain, chat)
        .await
        .unwrap();
    for _ in 0..180 {
        let state = state(&server, &captain).await;
        if state.wake.is_none()
            && state.chats[0].report.is_none()
            && !state.chats[0].status.is_working()
        {
            break;
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }

    let told = window.agent_text(&captain);
    for source in SOURCES {
        assert!(told.contains(source), "{source} is missing from: {told}");
    }
    let others = SOURCES
        .iter()
        .fold(told.clone(), |text, source| text.replace(source, ""));
    assert!(
        !others.contains("patbeam://"),
        "changed or invented: {told}"
    );
}

#[test]
fn every_source_in_a_report_reaches_the_user() {
    run_test(async {
        let ai = ScriptedAi::start(vec![
            (
                "This is an automatic message",
                vec![
                    Reply::call("message_user", |_| json!({"message": TWO_SOURCES_REPORT})),
                    Reply::text("Done."),
                ],
            ),
            (PRIOR_ART, vec![Reply::text(TWO_SOURCES_REPORT)]),
        ])
        .await;
        passes_on_every_source(&ai, json!({})).await;
    });
}

/// Costs a little, so it only runs with a key, as the live provider tests do.
#[test]
fn live_model_passes_on_every_source() {
    if std::env::var("ANTHROPIC_API_KEY").is_err() {
        println!("Skipping: ANTHROPIC_API_KEY is not set");
        return;
    }
    run_test(async {
        let ai = ScriptedAi::start(vec![(PRIOR_ART, vec![Reply::text(TWO_SOURCES_REPORT)])]).await;
        let service = json!({"provider": "anthropic", "model": "claude-haiku-4-5"});
        passes_on_every_source(&ai, service).await;
    });
}
