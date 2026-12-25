//! The app side of orchestrator shells: each one is a PTY with no view attached, which the board
//! controls and a terminal pane can attach to.

use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Deserialize;
use tauri::{AppHandle, Listener, Manager};

use crate::orchestrator::OrchestratorState;
use crate::orchestrator_core::{ShellHost, TerminalControlHost};
use crate::pty::{self, PtySessions};

/// How long Ctrl+C gets before the process tree is killed.
const STOP_GRACE: Duration = Duration::from_secs(5);
/// How long to wait, after a hard kill, for the old process's own `pty://exit` to land.
const EXIT_DRAIN: Duration = Duration::from_secs(3);
const HEADLESS_COLS: u16 = 120;
const HEADLESS_ROWS: u16 = 30;

#[derive(Deserialize)]
struct ExitPayload {
    code: Option<i32>,
}

pub struct PtyShellHost {
    app: AppHandle,
    /// PTYs whose process has ended, so `stop` knows Ctrl+C landed.
    exited: Arc<Mutex<HashSet<String>>>,
}

impl PtyShellHost {
    pub fn new(app: AppHandle) -> Self {
        Self {
            app,
            exited: Arc::default(),
        }
    }
}

fn shell_id_of(pty_id: &str) -> &str {
    pty_id.strip_prefix("orchestrator-").unwrap_or(pty_id)
}

fn forget_exit(exited: &Mutex<HashSet<String>>, pty_id: &str) {
    if let Ok(mut exited) = exited.lock() {
        exited.remove(pty_id);
    }
}

impl ShellHost for PtyShellHost {
    fn open(&self, pty_id: &str, run: u64, command_line: &str, cwd: &str) -> Result<(), String> {
        forget_exit(&self.exited, pty_id);
        let exited = Arc::clone(&self.exited);
        let app = self.app.clone();
        let id = pty_id.to_string();
        let exit_listener = self.app.once(format!("pty://exit/{pty_id}"), move |event| {
            let code = serde_json::from_str::<ExitPayload>(event.payload())
                .ok()
                .and_then(|payload| payload.code);
            if let Ok(mut exited) = exited.lock() {
                exited.insert(id.clone());
            }
            // Reported off the emitting thread: the core reads the final output back through this
            // host, and must not do that on the thread still tearing the PTY down.
            std::thread::spawn(move || {
                // On a natural exit the reader thread queues its final scrollback write and does
                // not wait for it (only a suspend does). Without this barrier, `shell_exited`'s
                // `host.output` can read the file before that write lands, or mid-truncation, and
                // report a shell's last output as empty or missing. This barrier only guarantees
                // writes queued before it are done, not this specific shell's write on its own, but
                // the writer processes one global queue in order, so waiting for it drains that
                // write too.
                let _ = pty::wait_for_scrollback_writer();
                let state = app.state::<OrchestratorState>();
                state.core().shell_exited(shell_id_of(&id), run, code);
            });
        });
        let spawned = tauri::async_runtime::block_on(pty::spawn_pty(
            self.app.clone(),
            self.app.state::<PtySessions>(),
            self.app.state::<Arc<crate::remote::RemoteHub>>(),
            HEADLESS_COLS,
            HEADLESS_ROWS,
            Some(pty_id.to_string()),
            None,
            Some(cwd.to_string()),
            None,
            None,
            None,
            None,
            Some(command_line.to_string()),
            None,
        ));
        if spawned.is_err() {
            self.app.unlisten(exit_listener);
        }
        spawned.map(|_| ())
    }

    fn output(&self, pty_id: &str, max_bytes: usize) -> Result<String, String> {
        tauri::async_runtime::block_on(pty::attach_pty(
            self.app.clone(),
            self.app.state::<PtySessions>(),
            pty_id.to_string(),
            Some(max_bytes),
        ))
    }

    fn stop(&self, pty_id: &str) -> Result<(), String> {
        let result = self.stop_and_drain(pty_id);
        forget_exit(&self.exited, pty_id);
        result
    }
}

fn scrollback_text(sb: &pty::ScrollbackBuffer) -> String {
    let bytes: Vec<u8> = sb.data.iter().copied().collect();
    String::from_utf8_lossy(&bytes).into_owned()
}

fn tail_clean_lines(raw: &str, max_lines: usize) -> String {
    let cleaned = crate::orchestrator_core::strip_ansi(raw);
    let lines: Vec<&str> = cleaned.lines().collect();
    let start = lines.len().saturating_sub(max_lines);
    lines[start..].join("\n")
}

fn sort_claude_accounts_by_quota(
    accounts: &mut [(String, String)],
    usage_for: impl Fn(&str) -> Option<crate::usage::claude::ClaudeUsage>,
) {
    let threshold = crate::usage::claude::QUOTA_FAILOVER_THRESHOLD;
    let mut keyed: Vec<((bool, f64), (String, String))> = accounts
        .iter()
        .cloned()
        .map(|entry| {
            let key = match usage_for(&entry.0) {
                Some(usage) if crate::usage::claude::is_usage_exhausted(&usage, threshold) => {
                    (true, crate::usage::claude::peak_utilization(&usage))
                }
                _ => (false, 0.0),
            };
            (key, entry)
        })
        .collect();
    keyed.sort_by(|(a, _), (b, _)| {
        a.0.cmp(&b.0)
            .then_with(|| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal))
    });
    for (slot, (_, entry)) in accounts.iter_mut().zip(keyed) {
        *slot = entry;
    }
}

impl TerminalControlHost for PtyShellHost {
    fn list_terminals(&self) -> Result<serde_json::Value, String> {
        let sessions = self.app.state::<PtySessions>();
        let guard = sessions
            .lock()
            .map_err(|_| "PTY sessions lock poisoned".to_string())?;
        let mut list = Vec::new();
        for (id, session) in guard.iter() {
            if id.starts_with("orchestrator-") {
                continue;
            }
            let preview = session
                .scrollback
                .lock()
                .ok()
                .map(|sb| tail_clean_lines(&scrollback_text(&sb), 8))
                .unwrap_or_default();
            list.push(serde_json::json!({
                "ptyId": id,
                "command": session.command,
                "cwd": session.cwd,
                "lastOutput": preview,
            }));
        }
        list.sort_by(|a, b| a["ptyId"].as_str().cmp(&b["ptyId"].as_str()));
        Ok(serde_json::json!({ "terminals": list }))
    }

    fn send_terminal(&self, pty_id: &str, text: &str, submit: bool) -> Result<(), String> {
        let payload = if submit {
            format!("{text}\r")
        } else {
            text.to_string()
        };
        tauri::async_runtime::block_on(pty::write_pty(
            self.app.state::<PtySessions>(),
            pty_id.to_string(),
            payload,
        ))
    }

    fn read_terminal(&self, pty_id: &str, lines: usize) -> Result<String, String> {
        let sessions = self.app.state::<PtySessions>();
        let guard = sessions
            .lock()
            .map_err(|_| "PTY sessions lock poisoned".to_string())?;
        let session = guard
            .get(pty_id)
            .ok_or_else(|| format!("PTY not found: {pty_id}"))?;
        let sb = session
            .scrollback
            .lock()
            .map_err(|_| "PTY scrollback lock poisoned".to_string())?;
        Ok(tail_clean_lines(&scrollback_text(&sb), lines))
    }

    fn list_accounts(&self) -> Result<serde_json::Value, String> {
        let claude = crate::agents::claude_accounts::list_accounts_for_agent(
            "claude".to_string(),
            Vec::new(),
        );
        let codex = crate::agents::claude_accounts::list_accounts_for_agent(
            "codex".to_string(),
            Vec::new(),
        );
        let antigravity = crate::agents::claude_accounts::list_accounts_for_agent(
            "antigravity".to_string(),
            Vec::new(),
        );
        Ok(serde_json::json!({
            "claude": claude,
            "codex": codex,
            "antigravity": antigravity,
        }))
    }

    fn claude_account_dirs(&self) -> Vec<(String, String)> {
        let mut accounts: Vec<(String, String)> =
            crate::agents::claude_accounts::list_accounts_for_agent(
                "claude".to_string(),
                Vec::new(),
            )
            .into_iter()
            .filter_map(|acc| acc.email.map(|email| (acc.config_dir, email)))
            .collect();
        sort_claude_accounts_by_quota(&mut accounts, crate::usage::claude::cached_account_usage);
        accounts
    }

    fn is_claude_account_exhausted(&self, config_dir: &str) -> bool {
        crate::usage::claude::is_account_exhausted(
            config_dir,
            crate::usage::claude::QUOTA_FAILOVER_THRESHOLD,
        )
    }

    fn list_chats(&self) -> Result<serde_json::Value, String> {
        let document = crate::remote::appearance::projects_document(&self.app);
        let mut chats = Vec::new();
        for project in document
            .get("projects")
            .and_then(serde_json::Value::as_array)
            .cloned()
            .unwrap_or_default()
        {
            let project_name = project
                .get("name")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            for terminal in project
                .get("terminals")
                .and_then(serde_json::Value::as_array)
                .cloned()
                .unwrap_or_default()
            {
                if terminal.get("kind").and_then(serde_json::Value::as_str) != Some("chat") {
                    continue;
                }
                let Some(conv_id) = terminal
                    .get("chatConversationId")
                    .and_then(serde_json::Value::as_str)
                else {
                    continue;
                };
                chats.push(serde_json::json!({
                    "conversationId": conv_id,
                    "title": terminal.get("name").and_then(serde_json::Value::as_str).unwrap_or("Chat"),
                    "project": project_name,
                    "cwd": terminal.get("cwd").and_then(serde_json::Value::as_str).unwrap_or(""),
                }));
            }
        }
        Ok(serde_json::json!({ "chats": chats }))
    }

    fn send_chat(&self, conversation_id: &str, text: &str) -> Result<(), String> {
        tauri::Emitter::emit(
            &self.app,
            "remote://chat-message",
            serde_json::json!({
                "conversationId": conversation_id,
                "text": text,
            }),
        )
        .map_err(|e| format!("Failed to dispatch chat message: {e}"))
    }

    fn read_chat(&self, conversation_id: &str, messages: usize) -> Result<serde_json::Value, String> {
        let raw = crate::chat::store::chat_store_load(
            self.app.clone(),
            Some(conversation_id.to_string()),
        )?
        .unwrap_or_else(|| "[]".to_string());
        let arr: Vec<serde_json::Value> = serde_json::from_str(&raw).unwrap_or_default();
        let start = arr.len().saturating_sub(messages);
        let tail_msgs: Vec<serde_json::Value> = arr[start..]
            .iter()
            .map(|m| {
                let role = m.get("role").and_then(serde_json::Value::as_str).unwrap_or("unknown");
                let text = m
                    .get("blocks")
                    .and_then(serde_json::Value::as_array)
                    .map(|blocks| {
                        blocks
                            .iter()
                            .filter_map(|b| b.get("text").and_then(serde_json::Value::as_str))
                            .collect::<Vec<_>>()
                            .join("\n")
                    })
                    .unwrap_or_default();
                serde_json::json!({ "role": role, "text": text })
            })
            .collect();
        Ok(serde_json::json!({
            "conversationId": conversation_id,
            "messages": tail_msgs,
        }))
    }
}

impl PtyShellHost {
    fn stop_and_drain(&self, pty_id: &str) -> Result<(), String> {
        // Ctrl+C lets `docker compose up` bring its containers down; killing its CLI outright
        // would leave them running under the Docker daemon.
        let ctrl_c_sent = tauri::async_runtime::block_on(pty::write_pty(
            self.app.state::<PtySessions>(),
            pty_id.to_string(),
            "\u{3}".to_string(),
        ))
        .is_ok();

        if !ctrl_c_sent {
            // No live PTY session to signal (the shell's `open` failed, or it was restored after
            // an app restart): there is nothing to wait out or drain, just release whatever
            // session state remains.
            return tauri::async_runtime::block_on(pty::kill_pty(
                self.app.clone(),
                self.app.state::<PtySessions>(),
                pty_id.to_string(),
            ));
        }

        let is_exited = |id: &str| {
            self.exited
                .lock()
                .map(|exited| exited.contains(id))
                .unwrap_or(false)
        };

        let deadline = Instant::now() + STOP_GRACE;
        while Instant::now() < deadline {
            if is_exited(pty_id) {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let exited_before_kill = is_exited(pty_id);

        // Also releases the session a finished process still holds, so the id can be reused.
        let result = tauri::async_runtime::block_on(pty::kill_pty(
            self.app.clone(),
            self.app.state::<PtySessions>(),
            pty_id.to_string(),
        ));

        if !exited_before_kill {
            // `kill_pty` returns as soon as the kill is issued; it does not wait for the reader
            // task to notice the process died and emit `pty://exit` (reason "killed"). If a
            // restart calls `open` before that stale event lands, its fresh `once` listener would
            // catch it instead and misreport the new run as already exited, consuming the
            // listener that should have caught the new process's real exit. Wait here for the old
            // exit to actually land, so the next `open` starts with a clean listener.
            let drain_deadline = Instant::now() + EXIT_DRAIN;
            while Instant::now() < drain_deadline && !is_exited(pty_id) {
                std::thread::sleep(Duration::from_millis(100));
            }
        }

        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::usage::claude::{ClaudeUsage, UsageWindow};

    fn usage(five_hour: f64, seven_day: f64) -> ClaudeUsage {
        ClaudeUsage {
            five_hour: UsageWindow {
                utilization: five_hour,
                resets_at: String::new(),
            },
            seven_day: UsageWindow {
                utilization: seven_day,
                resets_at: String::new(),
            },
            seven_day_opus: UsageWindow {
                utilization: 0.0,
                resets_at: String::new(),
            },
            model_limits: Vec::new(),
        }
    }

    #[test]
    fn sorts_healthy_and_unknown_accounts_before_exhausted_ones() {
        let mut accounts = vec![
            ("exhausted-99".to_string(), "a@example.com".to_string()),
            ("healthy-40".to_string(), "b@example.com".to_string()),
            ("unknown".to_string(), "c@example.com".to_string()),
            ("exhausted-95".to_string(), "d@example.com".to_string()),
        ];

        sort_claude_accounts_by_quota(&mut accounts, |dir| match dir {
            "exhausted-99" => Some(usage(99.0, 20.0)),
            "healthy-40" => Some(usage(40.0, 94.9)),
            "exhausted-95" => Some(usage(10.0, 95.0)),
            _ => None,
        });

        let order: Vec<&str> = accounts.iter().map(|(dir, _)| dir.as_str()).collect();
        assert_eq!(
            order,
            vec!["healthy-40", "unknown", "exhausted-95", "exhausted-99"]
        );
    }
}
