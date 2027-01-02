//! Builds the workspace snapshot and per-terminal sharing checks exposed to
//! paired remote devices, honoring the per-terminal `remoteShared` flag.

use serde_json::{json, Value};
use std::collections::HashMap;
use tauri::{AppHandle, Manager};

use super::appearance::projects_document;

/// Opt-in: a terminal is only visible/controllable remotely once explicitly
/// marked shared. Everything else — including terminals that predate this
/// flag — stays private by default.
fn tab_is_shared(terminal: &Value) -> bool {
    terminal.get("remoteShared").and_then(Value::as_bool) != Some(false)
}

pub(crate) struct SharedTab {
    pub pty_id: String,
    pub agent: String,
    pub cwd: String,
    pub session_id: Option<String>,
}

fn shared_tabs(app: &AppHandle) -> Vec<SharedTab> {
    let document = projects_document(app);
    let mut tabs: Vec<SharedTab> = Vec::new();
    for project in document
        .get("projects")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
    {
        for terminal in project
            .get("terminals")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
        {
            if !tab_is_shared(&terminal) {
                continue;
            }
            let terminal_cwd = terminal.get("cwd").and_then(Value::as_str).unwrap_or("");
            for tab in terminal
                .get("tabs")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default()
            {
                let Some(pty_id) = tab.get("ptyId").and_then(Value::as_str) else {
                    continue;
                };
                let cwd = tab
                    .get("cwd")
                    .and_then(Value::as_str)
                    .filter(|value| !value.trim().is_empty())
                    .unwrap_or(terminal_cwd);
                tabs.push(SharedTab {
                    pty_id: pty_id.to_string(),
                    agent: tab
                        .get("type")
                        .and_then(Value::as_str)
                        .unwrap_or("shell")
                        .to_string(),
                    cwd: cwd.to_string(),
                    session_id: tab
                        .get("sessionId")
                        .and_then(Value::as_str)
                        .filter(|value| !value.trim().is_empty())
                        .map(ToOwned::to_owned),
                });
            }
        }
    }
    tabs
}

pub(crate) fn pty_agent(app: &AppHandle, pty_id: &str) -> Option<String> {
    shared_tab(app, pty_id).map(|tab| tab.agent)
}

pub(crate) fn shared_tab(app: &AppHandle, pty_id: &str) -> Option<SharedTab> {
    shared_tabs(app)
        .into_iter()
        .find(|tab| tab.pty_id == pty_id)
}

pub(crate) fn pty_is_shared(app: &AppHandle, pty_id: &str) -> bool {
    shared_tabs(app).iter().any(|tab| tab.pty_id == pty_id)
}

pub(crate) fn chat_is_shared(app: &AppHandle, conv_id: &str) -> bool {
    let document = projects_document(app);
    document
        .get("projects")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .flat_map(|project| {
            project
                .get("terminals")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
        })
        .any(|terminal| {
            tab_is_shared(terminal)
                && terminal.get("kind").and_then(Value::as_str) == Some("chat")
                && terminal.get("chatConversationId").and_then(Value::as_str) == Some(conv_id)
        })
}

fn document_has_project(document: &Value, project_id: &str) -> bool {
    document
        .get("projects")
        .and_then(Value::as_array)
        .is_some_and(|projects| {
            projects
                .iter()
                .any(|project| project.get("id").and_then(Value::as_str) == Some(project_id))
        })
}

pub(crate) fn project_exists(app: &AppHandle, project_id: &str) -> bool {
    document_has_project(&projects_document(app), project_id)
}

/// Folders of projects that share at least one terminal: the only places whose orchestrator
/// workers a paired device may see.
pub(crate) fn shared_project_roots(document: &Value) -> Vec<String> {
    let mut roots = Vec::new();
    for project in document
        .get("projects")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let terminals: Vec<&Value> = project
            .get("terminals")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter(|terminal| tab_is_shared(terminal))
            .collect();
        if terminals.is_empty() {
            continue;
        }
        let folders = project
            .get("defaultCwd")
            .into_iter()
            .chain(terminals.iter().filter_map(|terminal| terminal.get("cwd")));
        for folder in folders.filter_map(Value::as_str) {
            let folder = normalize_folder(folder);
            if !folder.is_empty() && !roots.contains(&folder) {
                roots.push(folder);
            }
        }
    }
    roots
}

fn normalize_folder(path: &str) -> String {
    path.trim()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_lowercase()
}

fn within_roots(cwd: &str, roots: &[String]) -> bool {
    let cwd = normalize_folder(cwd);
    roots
        .iter()
        .any(|root| cwd == *root || cwd.starts_with(&format!("{root}/")))
}

fn clip(text: &str, max_chars: usize) -> String {
    match text.char_indices().nth(max_chars) {
        Some((cut, _)) => format!("{}…", &text[..cut]),
        None => text.to_string(),
    }
}

/// The orchestrator board, cut down to what a phone needs and to shared projects only.
fn orchestration_for_device(snapshot: &Value, roots: &[String]) -> Value {
    let jobs: Vec<Value> = snapshot
        .get("jobs")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|job| job.get("supersededBy").is_none_or(Value::is_null))
        .filter(|job| within_roots(job.get("cwd").and_then(Value::as_str).unwrap_or(""), roots))
        .map(|job| {
            let text = |key: &str| job.get(key).and_then(Value::as_str).unwrap_or("");
            json!({
                "id": job.get("id"),
                "agent": job.get("agent"),
                "status": job.get("status"),
                "outcome": job.get("outcome"),
                "seconds": job.get("seconds"),
                "costUsd": job.get("costUsd"),
                "needsApproval": job.get("pendingApproval").is_some_and(|value| !value.is_null()),
                "task": clip(text("spec").lines().next().unwrap_or(""), 160),
                "summary": clip(text("summary"), 600),
            })
        })
        .collect();
    json!({ "jobs": jobs })
}

pub(crate) fn orchestration_snapshot(app: &AppHandle, board: &Value) -> Value {
    orchestration_for_device(board, &shared_project_roots(&projects_document(app)))
}

fn planner_stats(board: &Value, planner_id: &str) -> Option<Value> {
    let mut total = 0usize;
    let mut done = 0usize;
    let mut running = 0usize;
    for job in board
        .get("jobs")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        if job.get("plannerId").and_then(Value::as_str) != Some(planner_id) {
            continue;
        }
        if job.get("supersededBy").is_some_and(|v| !v.is_null()) {
            continue;
        }
        let status = job.get("status").and_then(Value::as_str).unwrap_or("");
        if status == "released" {
            continue;
        }
        total += 1;
        if status == "done" {
            done += 1;
        } else if status == "running" || status == "queued" {
            running += 1;
        }
    }
    if total == 0 {
        None
    } else {
        Some(json!({ "done": done, "total": total, "running": running }))
    }
}

fn chat_conversations_map(app: &AppHandle) -> HashMap<String, Value> {
    let mut map = HashMap::new();
    let Ok(Some(raw)) = crate::chat::store::chat_store_load(app.clone(), None) else {
        return map;
    };
    let Ok(doc) = serde_json::from_str::<Value>(&raw) else {
        return map;
    };
    for conv in doc
        .get("conversations")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        if let Some(id) = conv.get("id").and_then(Value::as_str) {
            map.insert(id.to_string(), conv.clone());
        }
    }
    map
}

fn collect_claude_emails(document: &Value) -> HashMap<String, String> {
    let mut dirs: Vec<String> = vec![String::new()];
    for project in document
        .get("projects")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        for terminal in project
            .get("terminals")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            for tab in terminal
                .get("tabs")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                if let Some(dir) = tab.get("claudeConfigDir").and_then(Value::as_str) {
                    let trimmed = dir.trim();
                    if !trimmed.is_empty() && !dirs.iter().any(|d| d == trimmed) {
                        dirs.push(trimmed.to_string());
                    }
                }
            }
        }
    }
    crate::agents::claude_accounts::read_claude_account_emails(dirs)
}

pub(crate) fn workspace_snapshot(app: &AppHandle) -> Result<Value, String> {
    let document = projects_document(app);
    let board = app
        .try_state::<crate::orchestrator::OrchestratorState>()
        .map(|state| state.board())
        .unwrap_or_else(|| json!({}));
    let chat_convs = chat_conversations_map(app);
    let claude_emails = collect_claude_emails(&document);
    let groups: Vec<Value> = document
        .get("groups")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|group| {
            json!({
                "id": group.get("id"),
                "name": group.get("name"),
                "color": group.get("color"),
            })
        })
        .collect();
    let mut projects = Vec::new();
    for project in document
        .get("projects")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
    {
        let project_cwd = project
            .get("defaultCwd")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let mut chats = Vec::new();
        for terminal in project
            .get("terminals")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
        {
            if !tab_is_shared(&terminal) {
                continue;
            }
            let terminal_id = terminal.get("id").cloned().unwrap_or(Value::Null);
            let terminal_name = terminal
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("Terminal");
            let custom_name = terminal
                .get("customName")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let terminal_cwd = terminal
                .get("cwd")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let is_chat_pane = terminal.get("kind").and_then(Value::as_str) == Some("chat");
            if is_chat_pane {
                if let Some(conv_id) = terminal
                    .get("chatConversationId")
                    .and_then(Value::as_str)
                    .filter(|id| !id.trim().is_empty())
                {
                    let conv = chat_convs.get(conv_id);
                    let conv_title = conv
                        .and_then(|c| c.get("title").and_then(Value::as_str))
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    let display_name = if custom_name {
                        terminal_name
                    } else {
                        conv_title.unwrap_or(terminal_name)
                    };
                    let agent = conv
                        .and_then(|c| c.get("agent").and_then(Value::as_str))
                        .unwrap_or("claude");
                    let conv_cwd = conv
                        .and_then(|c| {
                            c.get("cwd")
                                .or_else(|| c.get("projectPath"))
                                .and_then(Value::as_str)
                        })
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    let chat_cwd = conv_cwd.or(terminal_cwd).or(project_cwd).unwrap_or("");
                    let planner_id = format!("chat-{conv_id}");
                    let orch = planner_stats(&board, &planner_id);
                    let account_email = if agent == "claude" {
                        claude_emails.get("").cloned()
                    } else {
                        None
                    };
                    chats.push(json!({
                        "id": terminal_id,
                        "ptyId": format!("chat:{conv_id}"),
                        "kind": "chat",
                        "name": display_name,
                        "agent": agent,
                        "cwd": chat_cwd,
                        "terminalId": terminal_id,
                        "accountEmail": account_email,
                        "isOrchestrator": orch.is_some(),
                        "orchestrator": orch,
                    }));
                }
                continue;
            }
            for tab in terminal
                .get("tabs")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default()
            {
                let Some(pty_id) = tab.get("ptyId").and_then(Value::as_str) else {
                    continue;
                };
                let tab_name = tab
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let display_name = if custom_name {
                    terminal_name
                } else {
                    tab_name.unwrap_or(terminal_name)
                };
                let agent = tab
                    .get("type")
                    .and_then(Value::as_str)
                    .unwrap_or("shell");
                let tab_cwd = tab
                    .get("cwd")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .or(terminal_cwd)
                    .or(project_cwd)
                    .unwrap_or("");
                let config_dir = tab
                    .get("claudeConfigDir")
                    .and_then(Value::as_str)
                    .map(str::trim);
                let account_email = match config_dir {
                    Some(dir) => claude_emails.get(dir).cloned(),
                    None if agent == "claude" => claude_emails.get("").cloned(),
                    None => None,
                };
                let orch = planner_stats(&board, pty_id);
                chats.push(json!({
                    "id": tab.get("id"),
                    "ptyId": pty_id,
                    "kind": "terminal",
                    "name": display_name,
                    "agent": agent,
                    "cwd": tab_cwd,
                    "terminalId": terminal_id,
                    "accountEmail": account_email,
                    "isOrchestrator": orch.is_some(),
                    "orchestrator": orch,
                }));
            }
        }
        projects.push(json!({
            "id": project.get("id"),
            "name": project.get("name"),
            "groupId": project.get("groupId"),
            "color": project.get("color"),
            "defaultCwd": project_cwd.unwrap_or(""),
            "chats": chats,
        }));
    }
    let extra_dirs: Vec<String> = claude_emails
        .keys()
        .filter(|dir| !dir.is_empty())
        .cloned()
        .collect();
    let claude_accounts =
        crate::agents::claude_accounts::list_accounts_for_agent("claude".to_string(), extra_dirs);
    Ok(json!({
        "groups": groups,
        "projects": projects,
        "claudeAccounts": claude_accounts,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_lookup_matches_ids_only() {
        let document = json!({ "projects": [{ "id": "p1", "name": "p2" }] });
        assert!(document_has_project(&document, "p1"));
        assert!(!document_has_project(&document, "p2"));
        assert!(!document_has_project(&json!({}), "p1"));
    }

    #[test]
    fn orchestration_shows_only_workers_in_shared_projects() {
        let document = json!({ "projects": [
            { "id": "a", "defaultCwd": "C:\\Sites\\shop", "terminals": [{ "remoteShared": true }] },
            { "id": "b", "defaultCwd": "C:\\Private", "terminals": [{ "remoteShared": false }] },
        ] });
        let roots = shared_project_roots(&document);
        let board = json!({ "jobs": [
            { "id": "1", "cwd": "c:/sites/shop/.daedalus/worktrees/x", "spec": "Build the cart\nmore", "pendingApproval": { "kind": "exec" } },
            { "id": "2", "cwd": "C:\\Private", "spec": "secret" },
            { "id": "3", "cwd": "C:\\Sites\\shopping", "spec": "sibling folder" },
            { "id": "4", "cwd": "C:\\Sites\\shop", "spec": "old", "supersededBy": "1" },
        ] });
        let jobs = orchestration_for_device(&board, &roots)["jobs"].clone();
        let ids: Vec<&str> = jobs
            .as_array()
            .unwrap()
            .iter()
            .map(|job| job["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, ["1"]);
        assert_eq!(jobs[0]["task"], "Build the cart");
        assert_eq!(jobs[0]["needsApproval"], true);
    }

    #[test]
    fn clip_cuts_on_characters() {
        assert_eq!(clip("ééé", 2), "éé…");
        assert_eq!(clip("ok", 5), "ok");
    }
}
