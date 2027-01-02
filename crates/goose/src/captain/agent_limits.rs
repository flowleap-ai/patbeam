//! How each agent that runs its own tool loop is kept to a captain's tools.

use anyhow::{Context, Result};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use crate::agents::platform_extensions::captain;
use crate::providers::claude_acp::CLAUDE_ACP_PROVIDER_NAME;
use crate::providers::codex_acp::CODEX_ACP_PROVIDER_NAME;
use crate::providers::copilot_acp::COPILOT_ACP_PROVIDER_NAME;
use crate::providers::vibe_acp::VIBE_ACP_PROVIDER_NAME;

const CODEX_CONFIG: &str = "CODEX_CONFIG";

/// What an agent is started with so that it offers its model nothing but a captain's tools.
/// Every permission it still asks for is refused, so its own settings have to allow those.
#[derive(Debug, Default)]
pub(crate) struct AgentLimits {
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    pub session_meta: Option<Map<String, Value>>,
    pub mode: &'static str,
}

pub(crate) fn can_be_limited(provider: &str) -> bool {
    [
        CLAUDE_ACP_PROVIDER_NAME,
        CODEX_ACP_PROVIDER_NAME,
        COPILOT_ACP_PROVIDER_NAME,
        VIBE_ACP_PROVIDER_NAME,
    ]
    .contains(&provider)
}

pub(crate) fn limits_for(provider: &str, working_dir: &Path) -> Result<Option<AgentLimits>> {
    Ok(match provider {
        CLAUDE_ACP_PROVIDER_NAME => Some(claude()),
        CODEX_ACP_PROVIDER_NAME => Some(codex(
            std::env::var(CODEX_CONFIG).ok().as_deref(),
            &codex_config_files(working_dir),
        )?),
        COPILOT_ACP_PROVIDER_NAME => Some(copilot()),
        VIBE_ACP_PROVIDER_NAME => Some(vibe()),
        _ => None,
    })
}

fn claude() -> AgentLimits {
    let meta = json!({
        "claudeCode": { "options": {
            "tools": [],
            "allowedTools": [format!("mcp__{}", captain::EXTENSION_NAME)],
            // The user's and the matter's settings can bring hooks, which run commands.
            "settingSources": [],
            "strictMcpConfig": true,
        }}
    });
    AgentLimits {
        session_meta: meta.as_object().cloned(),
        mode: "default",
        ..Default::default()
    }
}

fn copilot() -> AgentLimits {
    AgentLimits {
        args: vec![
            format!("--available-tools={}", captain::EXTENSION_NAME),
            format!("--allow-tool={}", captain::EXTENSION_NAME),
        ],
        mode: crate::providers::copilot_acp::MODE_AGENT,
        ..Default::default()
    }
}

/// Vibe still lists its own tools, but runs only those that are enabled.
fn vibe() -> AgentLimits {
    let tools = captain::TOOL_NAMES.map(|tool| format!("{}_{tool}", captain::EXTENSION_NAME));
    let permissions = tools
        .iter()
        .map(|tool| (tool.clone(), json!({ "permission": "always" })))
        .collect::<Map<_, _>>();
    AgentLimits {
        env: vec![
            ("VIBE_ENABLED_TOOLS".to_string(), json!(tools).to_string()),
            (
                "VIBE_TOOLS".to_string(),
                Value::Object(permissions).to_string(),
            ),
        ],
        mode: "ask",
        ..Default::default()
    }
}

/// Codex keeps its edit tool, which asks for permission in this sandbox.
fn codex(own_config: Option<&str>, config_files: &[PathBuf]) -> Result<AgentLimits> {
    let mut config: Map<String, Value> = match own_config.filter(|config| !config.is_empty()) {
        Some(config) => serde_json::from_str(config)
            .with_context(|| format!("{CODEX_CONFIG} is not a JSON object"))?,
        None => Map::new(),
    };
    let mut servers = codex_servers(config_files)?;
    servers.insert(
        captain::EXTENSION_NAME.to_string(),
        json!({ "default_tools_approval_mode": "approve" }),
    );
    let features = [
        "shell_tool",
        "unified_exec",
        "view_image",
        "multi_agent",
        "apps",
        "plugins",
        "code_mode",
        "js_repl",
        "image_generation",
    ]
    .map(|feature| (feature.to_string(), json!(false)));
    config.extend([
        ("features".to_string(), json!(BTreeMap::from(features))),
        ("mcp_servers".to_string(), json!(servers)),
        ("web_search".to_string(), json!("disabled")),
        ("sandbox_mode".to_string(), json!("read-only")),
        ("approval_policy".to_string(), json!("on-request")),
    ]);
    Ok(AgentLimits {
        env: vec![
            (CODEX_CONFIG.to_string(), Value::Object(config).to_string()),
            ("INITIAL_AGENT_MODE".to_string(), "read-only".to_string()),
        ],
        mode: "read-only",
        ..Default::default()
    })
}

/// Codex adds the servers of its config files to those of a session, so each has to be
/// switched off by name. It rejects an entry without the command or address.
fn codex_servers(config_files: &[PathBuf]) -> Result<BTreeMap<String, Value>> {
    let mut servers = BTreeMap::new();
    for file in config_files {
        let text = match std::fs::read_to_string(file) {
            Ok(text) => text,
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
                ) =>
            {
                continue
            }
            Err(error) => {
                return Err(error).with_context(|| format!("Could not read {}", file.display()))
            }
        };
        let config: toml::Table = text
            .parse()
            .with_context(|| format!("Could not read {}", file.display()))?;
        let Some(configured) = config.get("mcp_servers").and_then(toml::Value::as_table) else {
            continue;
        };
        for (name, server) in configured {
            let mut entry = Map::from_iter([("enabled".to_string(), json!(false))]);
            for key in ["command", "url"] {
                if let Some(value) = server.get(key).and_then(toml::Value::as_str) {
                    entry.insert(key.to_string(), json!(value));
                }
            }
            servers.entry(name.clone()).or_insert(Value::Object(entry));
        }
    }
    Ok(servers)
}

fn codex_config_files(working_dir: &Path) -> Vec<PathBuf> {
    let home = std::env::var_os("CODEX_HOME")
        .filter(|home| !home.is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|home| home.join(".codex")));
    let system = if cfg!(windows) {
        std::env::var_os("ProgramData").map(|data| PathBuf::from(data).join("OpenAI/Codex"))
    } else {
        Some(PathBuf::from("/etc/codex"))
    };
    home.into_iter()
        .chain(working_dir.ancestors().map(|folder| folder.join(".codex")))
        .chain(system)
        .map(|folder| folder.join("config.toml"))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config_of(limits: &AgentLimits) -> Value {
        let (_, config) = limits
            .env
            .iter()
            .find(|(name, _)| name == CODEX_CONFIG)
            .unwrap();
        serde_json::from_str(config).unwrap()
    }

    #[test]
    fn codex_gets_none_of_the_servers_that_its_user_set_up() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("config.toml");
        std::fs::write(
            &file,
            r#"
            [mcp_servers.files]
            command = "files-server"
            env = { TOKEN = "secret" }
            [mcp_servers.drive]
            url = "https://drive.example/mcp"
            "#,
        )
        .unwrap();

        let limits = codex(
            Some(r#"{"model":"gpt","mcp_servers":{"more":{"command":"more"}}}"#),
            &[folder.path().join("missing.toml"), file],
        )
        .unwrap();

        let config = config_of(&limits);
        assert_eq!(config["model"], "gpt");
        assert_eq!(
            config["mcp_servers"],
            json!({
                "captain": { "default_tools_approval_mode": "approve" },
                "drive": { "enabled": false, "url": "https://drive.example/mcp" },
                "files": { "enabled": false, "command": "files-server" },
            })
        );
    }

    #[test]
    fn codex_does_not_start_when_its_servers_cannot_be_read() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("config.toml");
        std::fs::write(&file, "[mcp_servers").unwrap();

        assert!(codex(None, &[file]).is_err());
        assert!(codex(Some("[]"), &[]).is_err());
    }
}
