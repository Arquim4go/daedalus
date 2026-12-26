use serde::Serialize;

pub(crate) fn http_client() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(reqwest::Client::new)
}

#[derive(Debug, Serialize, Clone)]
pub struct UsageWindow {
    pub utilization: f64,
    pub resets_at: String,
}

/// A weekly limit scoped to one model, such as Fable.
#[derive(Debug, Serialize, Clone)]
pub struct ModelLimit {
    pub model: String,
    pub utilization: f64,
    pub resets_at: String,
}

#[derive(Debug, Serialize, Clone)]
pub struct ClaudeUsage {
    pub five_hour: UsageWindow,
    pub seven_day: UsageWindow,
    pub seven_day_opus: UsageWindow,
    pub model_limits: Vec<ModelLimit>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeAccountUsage {
    pub config_dir: String,
    pub label: String,
    pub email: Option<String>,
    pub usage: Option<ClaudeUsage>,
    pub auth_status: String,
    pub expires_at_ms: Option<i64>,
}

/// Accounts at or above this share on the 5-hour or weekly window are deprioritized by the
/// orchestrator's multi-account Claude pool.
pub(crate) const QUOTA_FAILOVER_THRESHOLD: f64 = 95.0;
const USAGE_CACHE_TTL: std::time::Duration = std::time::Duration::from_secs(15 * 60);

struct CachedUsage {
    usage: ClaudeUsage,
    fetched_at: std::time::Instant,
}

fn cache_key(config_dir: &str) -> String {
    let trimmed = config_dir.trim();
    #[cfg(target_os = "windows")]
    {
        trimmed.to_lowercase()
    }
    #[cfg(not(target_os = "windows"))]
    {
        trimmed.to_string()
    }
}

fn usage_cache() -> &'static std::sync::Mutex<std::collections::HashMap<String, CachedUsage>> {
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, CachedUsage>>,
    > = std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

fn store_account_usage(config_dir: &str, usage: &ClaudeUsage) {
    if let Ok(mut cache) = usage_cache().lock() {
        cache.insert(
            cache_key(config_dir),
            CachedUsage {
                usage: usage.clone(),
                fetched_at: std::time::Instant::now(),
            },
        );
    }
}

pub(crate) fn cached_account_usage(config_dir: &str) -> Option<ClaudeUsage> {
    let cache = usage_cache().lock().ok()?;
    let entry = cache.get(&cache_key(config_dir))?;
    if entry.fetched_at.elapsed() <= USAGE_CACHE_TTL {
        Some(entry.usage.clone())
    } else {
        None
    }
}

pub(crate) fn peak_utilization(usage: &ClaudeUsage) -> f64 {
    usage.five_hour.utilization.max(usage.seven_day.utilization)
}

pub(crate) fn is_usage_exhausted(usage: &ClaudeUsage, threshold: f64) -> bool {
    usage.five_hour.utilization >= threshold || usage.seven_day.utilization >= threshold
}

pub(crate) fn is_account_exhausted(config_dir: &str, threshold: f64) -> bool {
    cached_account_usage(config_dir).is_some_and(|usage| is_usage_exhausted(&usage, threshold))
}

fn read_credentials_file_with_retry(path: &std::path::Path) -> Option<String> {
    for attempt in 0..3 {
        if attempt > 0 {
            std::thread::sleep(std::time::Duration::from_millis(80));
        }
        let Ok(contents) = std::fs::read_to_string(path) else {
            continue;
        };
        let Ok(json) = serde_json::from_str::<serde_json::Value>(&contents) else {
            continue;
        };
        if let Some(tok) = json
            .get("claudeAiOauth")
            .and_then(|o| o.get("accessToken"))
            .and_then(|v| v.as_str())
        {
            if !tok.is_empty() {
                return Some(tok.to_string());
            }
        }
    }
    None
}

/// Try to find the Claude OAuth token.
pub(crate) fn discover_token() -> Option<String> {
    // 1. Env var
    if let Ok(tok) = std::env::var("CLAUDE_OAUTH_TOKEN") {
        if !tok.is_empty() {
            return Some(tok);
        }
    }

    // 2. ~/.claude/.credentials.json (where Claude Code actually stores it)
    if let Some(home) = dirs_next::home_dir() {
        let cred_path = home.join(".claude").join(".credentials.json");
        if let Some(tok) = read_credentials_file_with_retry(&cred_path) {
            return Some(tok);
        }
    }

    // 3. Keyring (Windows Credential Manager / Linux Secret Service), account = the local username.
    let service = "Claude Code-credentials";
    let mut usernames: Vec<String> = Vec::new();
    if let Ok(user) = std::env::var("USER").or_else(|_| std::env::var("USERNAME")) {
        if !user.is_empty() {
            usernames.push(user);
        }
    }
    for u in ["default", "user", "claude", ""] {
        usernames.push(u.to_string());
    }
    for username in &usernames {
        if let Ok(entry) = keyring::Entry::new(service, username) {
            if let Ok(secret) = entry.get_password() {
                if secret.is_empty() {
                    continue;
                }
                return Some(extract_token_from_secret(&secret));
            }
        }
    }

    None
}

/// Try to find the Claude OAuth token for a specific `CLAUDE_CONFIG_DIR`.
/// An empty `config_dir` uses the standard default discovery (`CLAUDE_OAUTH_TOKEN`,
/// `~/.claude/.credentials.json`, then keyring). Non-empty directories read only their own
/// `<config_dir>/.credentials.json` so one account's quota is never attributed to another.
pub(crate) fn discover_token_for_config_dir(config_dir: &str) -> Option<String> {
    let trimmed = config_dir.trim();
    if trimmed.is_empty() {
        return discover_token();
    }
    let cred_path = std::path::Path::new(trimmed).join(".credentials.json");
    read_credentials_file_with_retry(&cred_path)
}

/// Accepts the JSON envelope ({"claudeAiOauth":{"accessToken":...}}) as well as a bare token.
fn extract_token_from_secret(secret: &str) -> String {
    if let Ok(json) = serde_json::from_str::<serde_json::Value>(secret) {
        if let Some(tok) = json
            .get("claudeAiOauth")
            .and_then(|o| o.get("accessToken"))
            .and_then(|v| v.as_str())
        {
            if !tok.is_empty() {
                return tok.to_string();
            }
        }
    }
    secret.to_string()
}

fn token_cache() -> &'static std::sync::Mutex<Option<String>> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<Option<String>>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(None))
}

fn cached_token() -> Option<String> {
    token_cache().lock().ok()?.clone()
}

fn store_token(token: Option<String>) {
    if let Ok(mut cache) = token_cache().lock() {
        *cache = token;
    }
}

async fn discover_token_fresh() -> Result<String, String> {
    let token = tauri::async_runtime::spawn_blocking(discover_token)
        .await
        .map_err(|e| e.to_string())?;
    store_token(token.clone());
    token.ok_or_else(|| "no_token".to_string())
}

async fn request_usage(token: &str) -> Result<reqwest::Response, String> {
    http_client()
        .get("https://api.anthropic.com/api/oauth/usage")
        .header("Authorization", format!("Bearer {}", token))
        .header("anthropic-beta", "oauth-2025-04-20")
        .send()
        .await
        .map_err(|e| format!("request failed: {e}"))
}

const CLAUDE_OAUTH_TOKEN_URL: &str = "https://console.anthropic.com/v1/oauth/token";
const CLAUDE_OAUTH_CLIENT_ID: &str = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";

fn now_epoch_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn credentials_path_for_dir(config_dir: &str) -> Option<std::path::PathBuf> {
    let trimmed = config_dir.trim();
    if trimmed.is_empty() {
        dirs_next::home_dir().map(|h| h.join(".claude").join(".credentials.json"))
    } else {
        Some(std::path::PathBuf::from(trimmed).join(".credentials.json"))
    }
}

fn read_oauth_envelope(path: &std::path::Path) -> Option<(Option<String>, Option<String>, Option<i64>)> {
    let contents = std::fs::read_to_string(path).ok()?;
    let json = serde_json::from_str::<serde_json::Value>(&contents).ok()?;
    let oauth = json.get("claudeAiOauth")?;
    let access = oauth
        .get("accessToken")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let refresh = oauth
        .get("refreshToken")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let expires_at = oauth.get("expiresAt").and_then(|v| v.as_i64());
    Some((access, refresh, expires_at))
}

async fn refresh_oauth_for_dir(config_dir: &str) -> Result<(String, Option<i64>), String> {
    static REFRESH_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = REFRESH_LOCK.lock().await;

    let cred_path = credentials_path_for_dir(config_dir).ok_or_else(|| "no_home".to_string())?;
    let raw = std::fs::read_to_string(&cred_path).map_err(|_| "no_credentials".to_string())?;
    let mut doc: serde_json::Value =
        serde_json::from_str(&raw).map_err(|_| "invalid_credentials".to_string())?;

    // Another caller may have refreshed while we waited for REFRESH_LOCK.
    if let Some(oauth) = doc.get("claudeAiOauth") {
        let access = oauth
            .get("accessToken")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty());
        let exp = oauth.get("expiresAt").and_then(|v| v.as_i64());
        if let (Some(tok), Some(exp_ms)) = (access, exp) {
            if exp_ms > now_epoch_ms() + 300_000 {
                return Ok((tok.to_string(), Some(exp_ms)));
            }
        }
    }

    let refresh_token = doc
        .get("claudeAiOauth")
        .and_then(|o| o.get("refreshToken"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "no_refresh_token".to_string())?
        .to_string();

    let resp = http_client()
        .post(CLAUDE_OAUTH_TOKEN_URL)
        .header("Content-Type", "application/json")
        .timeout(std::time::Duration::from_secs(12))
        .json(&serde_json::json!({
            "grant_type": "refresh_token",
            "refresh_token": refresh_token,
            "client_id": CLAUDE_OAUTH_CLIENT_ID,
        }))
        .send()
        .await
        .map_err(|e| format!("refresh request failed: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("refresh_http_{}", resp.status().as_u16()));
    }

    let payload: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("refresh json failed: {e}"))?;
    let new_access = payload
        .get("access_token")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "missing_access_token".to_string())?
        .to_string();
    let new_refresh = payload
        .get("refresh_token")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let expires_in = payload
        .get("expires_in")
        .and_then(|v| v.as_i64())
        .unwrap_or(28_800);
    let new_expires_ms = now_epoch_ms() + expires_in * 1000;

    if let Some(oauth_obj) = doc.get_mut("claudeAiOauth").and_then(|v| v.as_object_mut()) {
        oauth_obj.insert("accessToken".into(), serde_json::Value::String(new_access.clone()));
        if let Some(rt) = new_refresh {
            oauth_obj.insert("refreshToken".into(), serde_json::Value::String(rt));
        }
        oauth_obj.insert("expiresAt".into(), serde_json::json!(new_expires_ms));
    }

    if let Ok(serialized) = serde_json::to_string_pretty(&doc) {
        let _ = std::fs::write(&cred_path, serialized);
    }
    if config_dir.trim().is_empty() {
        store_token(Some(new_access.clone()));
    }

    Ok((new_access, Some(new_expires_ms)))
}

#[tauri::command]
pub async fn get_claude_usage() -> Result<ClaudeUsage, String> {
    let (mut token, mut expires_at, from_cache) = match cached_token() {
        Some(token) => (token, None, true),
        None => {
            if let Some(path) = credentials_path_for_dir("") {
                if let Some((Some(acc), _, exp)) = read_oauth_envelope(&path) {
                    (acc, exp, false)
                } else {
                    (discover_token_fresh().await?, None, false)
                }
            } else {
                (discover_token_fresh().await?, None, false)
            }
        }
    };

    if let Some(exp) = expires_at {
        if exp <= now_epoch_ms() + 300_000 {
            if let Ok((refreshed, new_exp)) = refresh_oauth_for_dir("").await {
                token = refreshed;
                expires_at = new_exp;
            }
        }
    }
    let _ = expires_at;

    let mut resp = request_usage(&token).await?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        store_token(None);
        if let Ok((refreshed, _)) = refresh_oauth_for_dir("").await {
            resp = request_usage(&refreshed).await?;
        } else if from_cache {
            let fresh = discover_token_fresh().await?;
            resp = request_usage(&fresh).await?;
            if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
                store_token(None);
            }
        }
    }

    if !resp.status().is_success() {
        return Err(format!("API returned {}", resp.status()));
    }

    let body: serde_json::Value = resp.json().await.map_err(|e| format!("json parse: {e}"))?;
    let usage = parse_usage(&body);
    store_account_usage("", &usage);
    Ok(usage)
}

async fn get_claude_usage_for_dir_with_status(
    config_dir: &str,
) -> (Option<ClaudeUsage>, String, Option<i64>) {
    let trimmed = config_dir.trim();
    let cred_path = credentials_path_for_dir(trimmed);
    let envelope = cred_path.as_deref().and_then(read_oauth_envelope);

    let (mut token_opt, has_refresh, mut expires_at) = match envelope {
        Some((acc, ref_tok, exp)) => (acc, ref_tok.is_some(), exp),
        None if trimmed.is_empty() => {
            let tok = tauri::async_runtime::spawn_blocking(discover_token)
                .await
                .ok()
                .flatten();
            (tok, false, None)
        }
        None => (None, false, None),
    };

    if token_opt.is_none() && !has_refresh {
        return (cached_account_usage(trimmed), "no_token".to_string(), None);
    }

    let needs_proactive_refresh = token_opt.is_none()
        || expires_at.is_some_and(|exp| exp <= now_epoch_ms() + 300_000);
    if needs_proactive_refresh && has_refresh {
        if let Ok((refreshed, new_exp)) = refresh_oauth_for_dir(trimmed).await {
            token_opt = Some(refreshed);
            expires_at = new_exp;
        } else if expires_at.is_some_and(|exp| exp <= now_epoch_ms()) {
            return (
                cached_account_usage(trimmed),
                "expired".to_string(),
                expires_at,
            );
        }
    }

    let Some(token) = token_opt else {
        return (
            cached_account_usage(trimmed),
            "no_token".to_string(),
            expires_at,
        );
    };

    let Ok(mut resp) = request_usage(&token).await else {
        return (
            cached_account_usage(trimmed),
            "connected".to_string(),
            expires_at,
        );
    };

    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        if has_refresh {
            if let Ok((refreshed, new_exp)) = refresh_oauth_for_dir(trimmed).await {
                expires_at = new_exp;
                if let Ok(retried) = request_usage(&refreshed).await {
                    resp = retried;
                }
            }
        }
        if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
            return (
                cached_account_usage(trimmed),
                "expired".to_string(),
                expires_at,
            );
        }
    }

    if !resp.status().is_success() {
        return (
            cached_account_usage(trimmed),
            "connected".to_string(),
            expires_at,
        );
    }

    let Ok(body) = resp.json::<serde_json::Value>().await else {
        return (
            cached_account_usage(trimmed),
            "connected".to_string(),
            expires_at,
        );
    };
    let usage = parse_usage(&body);
    store_account_usage(trimmed, &usage);
    (Some(usage), "connected".to_string(), expires_at)
}

#[tauri::command]
pub async fn claude_multi_usage(config_dirs: Vec<String>) -> Vec<ClaudeAccountUsage> {
    let accounts = tauri::async_runtime::spawn_blocking(move || {
        crate::agents::claude_accounts::list_accounts_for_agent("claude".to_string(), config_dirs)
    })
    .await
    .unwrap_or_default();

    let fetches = accounts.into_iter().map(|account| async move {
        let (usage, auth_status, expires_at_ms) =
            get_claude_usage_for_dir_with_status(&account.config_dir).await;
        ClaudeAccountUsage {
            config_dir: account.config_dir,
            label: account.label,
            email: account.email,
            usage,
            auth_status,
            expires_at_ms,
        }
    });

    futures_util::future::join_all(fetches).await
}

fn parse_usage(body: &serde_json::Value) -> ClaudeUsage {
    let parse_window = |key: &str| -> UsageWindow {
        let default = UsageWindow {
            utilization: 0.0,
            resets_at: String::new(),
        };
        let Some(obj) = body.get(key) else {
            return default;
        };
        if obj.is_null() {
            return default;
        }
        let utilization = obj
            .get("utilization")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let resets_at = obj
            .get("resets_at")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        UsageWindow {
            utilization,
            resets_at,
        }
    };

    // Opus has its own row; when the legacy `seven_day_opus` window is absent, fill that row from
    // the Opus entry in `limits[]` instead of listing it twice.
    let (opus, model_limits): (Vec<_>, Vec<_>) = parse_model_limits(body)
        .into_iter()
        .partition(|limit| limit.model.eq_ignore_ascii_case("opus"));
    let seven_day_opus = match opus.into_iter().next() {
        Some(limit) if body.get("seven_day_opus").is_none_or(|v| v.is_null()) => UsageWindow {
            utilization: limit.utilization,
            resets_at: limit.resets_at,
        },
        _ => parse_window("seven_day_opus"),
    };

    ClaudeUsage {
        five_hour: parse_window("five_hour"),
        seven_day: parse_window("seven_day"),
        seven_day_opus,
        model_limits,
    }
}

/// Model-scoped weekly limits are reported only in `limits[]`, as `weekly_scoped` entries with a
/// model scope. Limits that also narrow to one surface are skipped: they would repeat the model
/// name without saying which surface they cover.
fn parse_model_limits(body: &serde_json::Value) -> Vec<ModelLimit> {
    body.get("limits")
        .and_then(|v| v.as_array())
        .into_iter()
        .flatten()
        .filter(|limit| limit.get("kind").and_then(|v| v.as_str()) == Some("weekly_scoped"))
        .filter(|limit| limit.pointer("/scope/surface").is_none_or(|v| v.is_null()))
        .filter_map(|limit| {
            let model = limit.pointer("/scope/model/display_name")?.as_str()?;
            Some(ModelLimit {
                model: model.to_string(),
                utilization: limit.get("percent").and_then(|v| v.as_f64()).unwrap_or(0.0),
                resets_at: limit
                    .get("resets_at")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    #[test]
    fn reads_model_scoped_weekly_limits() {
        let usage = super::parse_usage(&json!({
            "five_hour": { "utilization": 15.0, "resets_at": "2026-09-24T02:59:59Z" },
            "seven_day": { "utilization": 30.0, "resets_at": "2026-09-24T01:59:59Z" },
            "seven_day_opus": null,
            "limits": [
                { "kind": "session", "percent": 15, "resets_at": "2026-09-24T02:59:59Z", "scope": null },
                { "kind": "weekly_all", "percent": 30, "resets_at": "2026-09-24T01:59:59Z", "scope": null },
                {
                    "kind": "weekly_scoped", "percent": 25, "resets_at": "2026-09-24T01:59:59Z",
                    "scope": { "model": { "id": null, "display_name": "Fable" }, "surface": null }
                },
                {
                    "kind": "weekly_scoped", "percent": 40, "resets_at": "2026-09-24T01:59:59Z",
                    "scope": { "model": { "id": null, "display_name": "Opus" }, "surface": null }
                },
                {
                    "kind": "weekly_scoped", "percent": 70, "resets_at": "2026-09-24T01:59:59Z",
                    "scope": { "model": { "id": null, "display_name": "Fable" }, "surface": { "id": "cli" } }
                }
            ]
        }));

        assert_eq!(usage.five_hour.utilization, 15.0);
        assert_eq!(
            usage.model_limits.len(),
            1,
            "Opus keeps its own row; surface limits are skipped"
        );
        assert_eq!(usage.model_limits[0].model, "Fable");
        assert_eq!(usage.model_limits[0].utilization, 25.0);
        assert_eq!(usage.model_limits[0].resets_at, "2026-09-24T01:59:59Z");
        assert_eq!(
            usage.seven_day_opus.utilization, 40.0,
            "Opus from limits[] fills its row"
        );
    }

    #[test]
    fn legacy_opus_window_wins_over_its_scoped_limit() {
        let usage = super::parse_usage(&json!({
            "seven_day_opus": { "utilization": 12.0, "resets_at": "2026-09-24T01:59:59Z" },
            "limits": [{
                "kind": "weekly_scoped", "percent": 40, "resets_at": "2026-09-24T01:59:59Z",
                "scope": { "model": { "id": null, "display_name": "Opus" }, "surface": null }
            }]
        }));

        assert_eq!(usage.seven_day_opus.utilization, 12.0);
        assert!(usage.model_limits.is_empty());
    }

    #[test]
    fn missing_limits_means_no_model_rows() {
        let usage = super::parse_usage(&json!({ "five_hour": null, "limits": null }));
        assert!(usage.model_limits.is_empty());
    }

    #[test]
    fn account_usage_serializes_with_camel_case_fields() {
        let item = super::ClaudeAccountUsage {
            config_dir: "D:\\ClaudeContas\\conta-2".into(),
            label: "Conta 2".into(),
            email: Some("user@example.com".into()),
            usage: Some(super::parse_usage(&json!({
                "five_hour": { "utilization": 42.0, "resets_at": "2026-09-24T02:59:59Z" },
                "seven_day": { "utilization": 10.0, "resets_at": "2026-09-30T00:00:00Z" }
            }))),
            auth_status: "connected".into(),
            expires_at_ms: Some(1_800_000_000_000),
        };
        let value = serde_json::to_value(item).expect("serialize");
        assert_eq!(value["configDir"], "D:\\ClaudeContas\\conta-2");
        assert_eq!(value["label"], "Conta 2");
        assert_eq!(value["email"], "user@example.com");
        assert_eq!(value["authStatus"], "connected");
        assert_eq!(value["expiresAtMs"], 1_800_000_000_000i64);
        assert_eq!(value["usage"]["five_hour"]["utilization"], 42.0);
        assert_eq!(value["usage"]["seven_day"]["utilization"], 10.0);
    }

    #[test]
    fn discover_token_reads_isolated_credentials_file_only() {
        let base = std::env::temp_dir().join(format!(
            "daedalus-claude-cred-test-{}",
            nanoid::nanoid!(8)
        ));
        let empty_dir = base.join("empty");
        let with_cred = base.join("with-cred");
        std::fs::create_dir_all(&empty_dir).expect("empty dir");
        std::fs::create_dir_all(&with_cred).expect("cred dir");
        std::fs::write(
            with_cred.join(".credentials.json"),
            r#"{"claudeAiOauth":{"accessToken":"isolated-token-123"}}"#,
        )
        .expect("write creds");

        assert_eq!(
            super::discover_token_for_config_dir(&with_cred.to_string_lossy()).as_deref(),
            Some("isolated-token-123")
        );
        assert_eq!(
            super::discover_token_for_config_dir(&empty_dir.to_string_lossy()),
            None
        );

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn usage_cache_flags_accounts_at_or_above_threshold() {
        let key_healthy = format!("daedalus-test-healthy-{}", nanoid::nanoid!(8));
        let key_five_hour = format!("daedalus-test-5h-{}", nanoid::nanoid!(8));
        let key_weekly = format!("daedalus-test-week-{}", nanoid::nanoid!(8));

        let healthy = super::parse_usage(&json!({
            "five_hour": { "utilization": 94.9, "resets_at": "" },
            "seven_day": { "utilization": 50.0, "resets_at": "" }
        }));
        let five_hour_full = super::parse_usage(&json!({
            "five_hour": { "utilization": 95.0, "resets_at": "" },
            "seven_day": { "utilization": 10.0, "resets_at": "" }
        }));
        let weekly_full = super::parse_usage(&json!({
            "five_hour": { "utilization": 5.0, "resets_at": "" },
            "seven_day": { "utilization": 98.0, "resets_at": "" }
        }));

        super::store_account_usage(&key_healthy, &healthy);
        super::store_account_usage(&key_five_hour, &five_hour_full);
        super::store_account_usage(&key_weekly, &weekly_full);

        assert!(!super::is_account_exhausted(
            &key_healthy,
            super::QUOTA_FAILOVER_THRESHOLD
        ));
        assert!(super::is_account_exhausted(
            &key_five_hour,
            super::QUOTA_FAILOVER_THRESHOLD
        ));
        assert!(super::is_account_exhausted(
            &key_weekly,
            super::QUOTA_FAILOVER_THRESHOLD
        ));
        #[cfg(target_os = "windows")]
        assert!(super::is_account_exhausted(
            &key_weekly.to_uppercase(),
            super::QUOTA_FAILOVER_THRESHOLD
        ));
    }
}
