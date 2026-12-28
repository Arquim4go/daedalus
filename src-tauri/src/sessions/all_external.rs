use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

use crate::agents::provider_common::{file_modified_ms, run_blocking};
use crate::sessions::claude::{read_capped_line, truncate_chars};
use crate::sessions::codex::collect_jsonl_files;

const MAX_EXTERNAL_SESSIONS: usize = 200;
const MAX_LINES_TO_SCAN: usize = 50;

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ExternalChatSession {
    pub agent: String,
    pub session_id: String,
    pub cwd: String,
    pub project_name: String,
    pub title: String,
    pub modified_at_ms: u64,
    pub config_dir: Option<String>,
}

fn clean_prompt_text(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.starts_with('/')
        || trimmed.starts_with('[')
        || trimmed.starts_with('<')
        || trimmed.starts_with("# AGENTS.md")
    {
        return None;
    }
    let single_line = trimmed.split_whitespace().collect::<Vec<_>>().join(" ");
    if single_line.len() < 2 {
        return None;
    }
    Some(truncate_chars(&single_line, 72))
}

fn basename_of(cwd: &str) -> String {
    Path::new(cwd)
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(cwd)
        .to_string()
}

fn extract_claude_user_text(val: &Value) -> Option<String> {
    let msg = val.get("message")?;
    let content = msg.get("content")?;
    if let Some(s) = content.as_str() {
        return clean_prompt_text(s);
    }
    if let Some(arr) = content.as_array() {
        for item in arr {
            if item.get("type").and_then(Value::as_str) == Some("text") {
                if let Some(s) = item.get("text").and_then(Value::as_str) {
                    if let Some(cleaned) = clean_prompt_text(s) {
                        return Some(cleaned);
                    }
                }
            }
        }
    }
    None
}

fn scan_claude_file(path: &Path, config_dir: Option<&str>) -> Option<ExternalChatSession> {
    let stem = path.file_stem()?.to_str()?;
    if stem.starts_with("agent-") || stem.is_empty() {
        return None;
    }
    let file = fs::File::open(path).ok()?;
    let mut reader = BufReader::new(file);
    let mut buf = Vec::new();

    let mut cwd: Option<String> = None;
    let mut summary: Option<String> = None;
    let mut custom_title: Option<String> = None;
    let mut first_prompt: Option<String> = None;

    for _ in 0..MAX_LINES_TO_SCAN {
        buf.clear();
        if !read_capped_line(&mut reader, &mut buf).unwrap_or(false) {
            break;
        }
        let Ok(val) = serde_json::from_slice::<Value>(&buf) else {
            continue;
        };
        if cwd.is_none() {
            if let Some(c) = val.get("cwd").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                cwd = Some(c.to_string());
            }
        }
        match val.get("type").and_then(Value::as_str) {
            Some("custom-title") | Some("customTitle") => {
                if let Some(t) = val
                    .get("customTitle")
                    .or_else(|| val.get("title"))
                    .and_then(Value::as_str)
                    .and_then(clean_prompt_text)
                {
                    custom_title = Some(t);
                }
            }
            Some("summary") => {
                if let Some(t) = val.get("summary").and_then(Value::as_str).and_then(clean_prompt_text) {
                    summary = Some(t);
                }
            }
            Some("user") if first_prompt.is_none() => {
                if val.get("isMeta").and_then(Value::as_bool) != Some(true) {
                    first_prompt = extract_claude_user_text(&val);
                }
            }
            _ => {}
        }
    }

    let cwd = cwd?;
    let title = custom_title.or(summary).or(first_prompt)?;
    let modified_at_ms = fs::metadata(path)
        .ok()
        .map(|m| file_modified_ms(&m) as u64)
        .unwrap_or(0);

    Some(ExternalChatSession {
        agent: "claude".to_string(),
        session_id: stem.to_string(),
        project_name: basename_of(&cwd),
        cwd,
        title,
        modified_at_ms,
        config_dir: config_dir.map(str::to_string),
    })
}

fn load_codex_index_titles(codex_dir: &Path) -> std::collections::HashMap<String, String> {
    let mut map = std::collections::HashMap::new();
    let index_path = codex_dir.join("session_index.jsonl");
    let Ok(raw) = fs::read_to_string(index_path) else {
        return map;
    };
    for line in raw.lines() {
        let Ok(val) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if let (Some(id), Some(name)) = (
            val.get("id").and_then(Value::as_str),
            val.get("thread_name").and_then(Value::as_str).and_then(clean_prompt_text),
        ) {
            map.insert(id.to_string(), name);
        }
    }
    map
}

fn scan_codex_file(
    path: &Path,
    config_dir: Option<&str>,
    index_titles: &std::collections::HashMap<String, String>,
) -> Option<ExternalChatSession> {
    let file = fs::File::open(path).ok()?;
    let mut reader = BufReader::new(file);
    let mut line = String::new();

    let mut session_id: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut first_prompt: Option<String> = None;

    for _ in 0..MAX_LINES_TO_SCAN {
        line.clear();
        if reader.read_line(&mut line).unwrap_or(0) == 0 {
            break;
        }
        let Ok(val) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let kind = val.get("type").and_then(Value::as_str);
        if kind == Some("session_meta") {
            if let Some(payload) = val.get("payload") {
                session_id = payload
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                cwd = payload
                    .get("cwd")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
            }
        } else if first_prompt.is_none() && kind == Some("event_msg") {
            if let Some(payload) = val.get("payload") {
                if payload.get("type").and_then(Value::as_str) == Some("user_message") {
                    first_prompt = payload
                        .get("message")
                        .and_then(Value::as_str)
                        .and_then(clean_prompt_text);
                }
            }
        } else if first_prompt.is_none() && kind == Some("response_item") {
            if let Some(payload) = val.get("payload") {
                if payload.get("role").and_then(Value::as_str) == Some("user") {
                    if let Some(arr) = payload.get("content").and_then(Value::as_array) {
                        for item in arr {
                            if let Some(t) = item.get("text").and_then(Value::as_str).and_then(clean_prompt_text) {
                                first_prompt = Some(t);
                                break;
                            }
                        }
                    }
                }
            }
        }
        if session_id.is_some() && cwd.is_some() && first_prompt.is_some() {
            break;
        }
    }

    let session_id = session_id?;
    let cwd = cwd?;
    let title = index_titles
        .get(&session_id)
        .cloned()
        .or(first_prompt)
        .unwrap_or_else(|| {
            let short: String = session_id.chars().take(8).collect();
            format!("Codex ({short})")
        });
    let modified_at_ms = fs::metadata(path)
        .ok()
        .map(|m| file_modified_ms(&m) as u64)
        .unwrap_or(0);

    Some(ExternalChatSession {
        agent: "codex".to_string(),
        session_id,
        project_name: basename_of(&cwd),
        cwd,
        title,
        modified_at_ms,
        config_dir: config_dir.map(str::to_string),
    })
}

fn collect_provider_dirs(prefix: &str) -> Vec<(PathBuf, Option<String>)> {
    let mut dirs = Vec::new();
    let Some(home) = dirs_next::home_dir() else {
        return dirs;
    };
    let default_dir = home.join(prefix);
    if default_dir.is_dir() {
        dirs.push((default_dir, None));
    }
    let prefix_dash = format!("{prefix}-");
    if let Ok(entries) = fs::read_dir(&home) {
        for entry in entries.filter_map(Result::ok) {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with(&prefix_dash) && entry.path().is_dir() {
                let path = entry.path();
                let path_str = path.to_string_lossy().to_string();
                dirs.push((path, Some(path_str)));
            }
        }
    }
    dirs
}

fn discover_all_external_sessions() -> Vec<ExternalChatSession> {
    let mut results = Vec::new();
    let mut seen: HashSet<(String, String)> = HashSet::new();

    // 1. Claude (~/.claude and ~/.claude-*)
    let mut claude_results = Vec::new();
    for (dir, config_dir) in collect_provider_dirs(".claude") {
        let projects_dir = dir.join("projects");
        let Ok(project_dirs) = fs::read_dir(&projects_dir) else {
            continue;
        };
        for proj in project_dirs.filter_map(Result::ok) {
            if !proj.path().is_dir() {
                continue;
            }
            let Ok(files) = fs::read_dir(proj.path()) else {
                continue;
            };
            for file in files.filter_map(Result::ok) {
                let path = file.path();
                if path.extension().and_then(|s| s.to_str()) != Some("jsonl") {
                    continue;
                }
                if let Some(item) = scan_claude_file(&path, config_dir.as_deref()) {
                    let key = (item.agent.clone(), item.session_id.clone());
                    if seen.insert(key) {
                        claude_results.push(item);
                    }
                }
            }
        }
    }
    claude_results.sort_by(|a, b| b.modified_at_ms.cmp(&a.modified_at_ms));
    claude_results.truncate(MAX_EXTERNAL_SESSIONS);

    // 2. Codex (~/.codex and ~/.codex-*) — kept in its own bucket so high Claude volume never evicts Codex chats.
    let mut codex_results = Vec::new();
    for (dir, config_dir) in collect_provider_dirs(".codex") {
        let sessions_dir = dir.join("sessions");
        if !sessions_dir.is_dir() {
            continue;
        }
        let index_titles = load_codex_index_titles(&dir);
        let mut files = Vec::new();
        collect_jsonl_files(&sessions_dir, &mut files);
        for path in files {
            if let Some(item) = scan_codex_file(&path, config_dir.as_deref(), &index_titles) {
                let key = (item.agent.clone(), item.session_id.clone());
                if seen.insert(key) {
                    codex_results.push(item);
                }
            }
        }
    }
    codex_results.sort_by(|a, b| b.modified_at_ms.cmp(&a.modified_at_ms));
    codex_results.truncate(MAX_EXTERNAL_SESSIONS);

    results.extend(claude_results);
    results.extend(codex_results);
    results.sort_by(|a, b| b.modified_at_ms.cmp(&a.modified_at_ms));
    results
}

#[tauri::command]
pub async fn list_all_external_sessions() -> Result<Vec<ExternalChatSession>, String> {
    run_blocking("list_all_external_sessions", || Ok(discover_all_external_sessions())).await
}

#[cfg(test)]
mod tests {
    use super::clean_prompt_text;

    #[test]
    fn clean_prompt_text_filters_slash_and_interrupt_noise() {
        assert_eq!(clean_prompt_text("/model sonnet"), None);
        assert_eq!(
            clean_prompt_text("[Request interrupted by user for tool use]"),
            None
        );
        assert_eq!(clean_prompt_text("<command-name>clear</command-name>"), None);
        assert_eq!(
            clean_prompt_text("Continuar   Fill a Hole   seção 5"),
            Some("Continuar Fill a Hole seção 5".to_string())
        );
    }
}
