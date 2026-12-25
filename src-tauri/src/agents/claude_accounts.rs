use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClaudeAccountEntry {
    pub id: String,
    pub label: String,
    pub config_dir: String,
    pub email: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentAccountsInfo {
    pub claude_accounts: Vec<ClaudeAccountEntry>,
    pub codex_email: Option<String>,
}

fn sanitize_agent_slug(agent_id: &str) -> String {
    let cleaned: String = agent_id
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "agent".to_string()
    } else {
        cleaned
    }
}

fn legacy_claude_accounts_root() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        let drive_d = Path::new("D:\\");
        if drive_d.exists() {
            return PathBuf::from("D:\\ClaudeContas");
        }
    }
    dirs_next::data_local_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("daedalus")
        .join("claude-accounts")
}

fn agent_accounts_root(agent_id: &str) -> PathBuf {
    let slug = sanitize_agent_slug(agent_id);
    #[cfg(target_os = "windows")]
    {
        let drive_d = Path::new("D:\\");
        if drive_d.exists() {
            return PathBuf::from("D:\\ContasAgentes").join(slug);
        }
    }
    dirs_next::data_local_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("daedalus")
        .join("accounts")
        .join(slug)
}

fn claude_json_path(config_dir: &str) -> Option<PathBuf> {
    let trimmed = config_dir.trim();
    if trimmed.is_empty() {
        dirs_next::home_dir().map(|home| home.join(".claude.json"))
    } else {
        Some(PathBuf::from(trimmed).join(".claude.json"))
    }
}

fn read_email_from_claude_json(path: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let email = value
        .get("oauthAccount")?
        .get("emailAddress")?
        .as_str()?
        .trim();
    if email.is_empty() {
        None
    } else {
        Some(email.to_string())
    }
}

fn decode_base64url(input: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity((input.len() * 3) / 4);
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;
    for b in input.bytes() {
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            b'=' => break,
            b' ' | b'\r' | b'\n' | b'\t' => continue,
            _ => return None,
        };
        buf = (buf << 6) | u32::from(val);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    Some(out)
}

fn read_codex_email_from_path(path: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let id_token = value.get("tokens")?.get("id_token")?.as_str()?;
    let payload_b64 = id_token.split('.').nth(1)?;
    let decoded = decode_base64url(payload_b64)?;
    let payload: serde_json::Value = serde_json::from_slice(&decoded).ok()?;
    let email = payload.get("email")?.as_str()?.trim();
    if email.is_empty() {
        None
    } else {
        Some(email.to_string())
    }
}

fn read_codex_email() -> Option<String> {
    let path = dirs_next::home_dir()?.join(".codex").join("auth.json");
    read_codex_email_from_path(&path)
}

fn read_google_account_email(path: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let email = value.get("active")?.as_str()?.trim();
    if email.is_empty() {
        None
    } else {
        Some(email.to_string())
    }
}

fn read_account_email_for_agent(agent_id: &str, config_dir: &str) -> Option<String> {
    let slug = sanitize_agent_slug(agent_id);
    let trimmed = config_dir.trim();
    if slug == "claude" || slug.starts_with("claude-") {
        return claude_json_path(trimmed).and_then(|p| read_email_from_claude_json(&p));
    }
    if slug == "codex" {
        if trimmed.is_empty() {
            return read_codex_email();
        }
        return read_codex_email_from_path(&PathBuf::from(trimmed).join("auth.json"));
    }
    if slug == "gemini" || slug == "antigravity" {
        let base = if trimmed.is_empty() {
            dirs_next::home_dir()?.join(".gemini")
        } else {
            PathBuf::from(trimmed).join(".gemini")
        };
        return read_google_account_email(&base.join("google_accounts.json"));
    }
    None
}

fn dir_key(dir: &str) -> String {
    #[cfg(target_os = "windows")]
    {
        dir.trim().to_lowercase()
    }
    #[cfg(not(target_os = "windows"))]
    {
        dir.trim().to_string()
    }
}

fn label_from_dir(path: &Path) -> String {
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("Conta");
    if let Some(rest) = name.strip_prefix("conta-") {
        return format!("Conta {rest}");
    }
    name.to_string()
}

fn collect_accounts_in_root(
    root: &Path,
    agent_id: &str,
    seen: &mut HashSet<String>,
    out: &mut Vec<ClaudeAccountEntry>,
) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    let mut dirs: Vec<PathBuf> = entries
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    dirs.sort();
    for dir in dirs {
        let dir_str = dir.to_string_lossy().to_string();
        let key = dir_key(&dir_str);
        if seen.insert(key) {
            let email = read_account_email_for_agent(agent_id, &dir_str);
            out.push(ClaudeAccountEntry {
                id: dir_str.clone(),
                label: label_from_dir(&dir),
                config_dir: dir_str,
                email,
            });
        }
    }
}

/// Reads `oauthAccount.emailAddress` from each requested Claude config directory
/// (empty string means the default `~/.claude.json`).
#[tauri::command]
pub(crate) fn read_claude_account_emails(config_dirs: Vec<String>) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for dir in config_dirs {
        let Some(path) = claude_json_path(&dir) else {
            continue;
        };
        if let Some(email) = read_email_from_claude_json(&path) {
            out.insert(dir, email);
        }
    }
    out
}

/// Lists the default account plus any isolated account folders for the requested agent.
#[tauri::command]
pub(crate) fn list_accounts_for_agent(
    agent_id: String,
    extra_dirs: Vec<String>,
) -> Vec<ClaudeAccountEntry> {
    let mut seen = HashSet::new();
    let mut accounts = Vec::new();

    seen.insert(String::new());
    accounts.push(ClaudeAccountEntry {
        id: "default".to_string(),
        label: "Conta padrão".to_string(),
        config_dir: String::new(),
        email: read_account_email_for_agent(&agent_id, ""),
    });

    let slug = sanitize_agent_slug(&agent_id);
    if slug == "claude" {
        collect_accounts_in_root(&legacy_claude_accounts_root(), &agent_id, &mut seen, &mut accounts);
    }
    collect_accounts_in_root(&agent_accounts_root(&agent_id), &agent_id, &mut seen, &mut accounts);

    for extra in extra_dirs {
        let trimmed = extra.trim();
        if trimmed.is_empty() {
            continue;
        }
        let key = dir_key(trimmed);
        if seen.insert(key) {
            let path = PathBuf::from(trimmed);
            accounts.push(ClaudeAccountEntry {
                id: trimmed.to_string(),
                label: label_from_dir(&path),
                config_dir: trimmed.to_string(),
                email: read_account_email_for_agent(&agent_id, trimmed),
            });
        }
    }

    accounts
}

/// Creates a new isolated directory (`conta-2`, `conta-3`, ...) for any agent.
#[tauri::command]
pub(crate) fn create_account_dir_for_agent(agent_id: String) -> Result<ClaudeAccountEntry, String> {
    let root = agent_accounts_root(&agent_id);
    std::fs::create_dir_all(&root).map_err(|e| format!("Failed to create accounts dir: {e}"))?;
    let mut n = 2u32;
    loop {
        let candidate = root.join(format!("conta-{n}"));
        if !candidate.exists() {
            std::fs::create_dir_all(&candidate)
                .map_err(|e| format!("Failed to create {}: {e}", candidate.display()))?;
            let dir_str = candidate.to_string_lossy().to_string();
            return Ok(ClaudeAccountEntry {
                id: dir_str.clone(),
                label: format!("Conta {n}"),
                config_dir: dir_str,
                email: None,
            });
        }
        n += 1;
    }
}

/// Lists the default Claude account, any isolated Claude account directories, plus Codex email.
#[tauri::command]
pub(crate) fn list_agent_accounts(extra_claude_dirs: Vec<String>) -> AgentAccountsInfo {
    AgentAccountsInfo {
        claude_accounts: list_accounts_for_agent("claude".to_string(), extra_claude_dirs),
        codex_email: read_codex_email(),
    }
}

/// Creates a new isolated directory (`conta-2`, `conta-3`, ...) for an additional Claude account.
#[tauri::command]
pub(crate) fn create_claude_account_dir() -> Result<ClaudeAccountEntry, String> {
    create_account_dir_for_agent("claude".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_email_address_from_claude_json() {
        let dir = std::env::temp_dir().join(format!("daedalus-claude-acc-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let file = dir.join(".claude.json");
        std::fs::write(
            &file,
            r#"{"oauthAccount":{"emailAddress":"  test@example.com  "}}"#,
        )
        .unwrap();
        assert_eq!(
            read_email_from_claude_json(&file).as_deref(),
            Some("test@example.com")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn decodes_base64url_jwt_payload() {
        let raw = "eyJlbWFpbCI6InVzZXJAdGVzdC5kZXYifQ";
        let decoded = decode_base64url(raw).unwrap();
        let val: serde_json::Value = serde_json::from_slice(&decoded).unwrap();
        assert_eq!(val["email"], "user@test.dev");
    }

    #[test]
    fn sanitizes_agent_slug_safely() {
        assert_eq!(sanitize_agent_slug("Claude Code"), "claude-code");
        assert_eq!(sanitize_agent_slug("codex"), "codex");
        assert_eq!(sanitize_agent_slug("../bad"), "---bad");
    }
}
