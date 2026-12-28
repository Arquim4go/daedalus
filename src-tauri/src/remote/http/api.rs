use super::*;

pub(super) fn resolve_remote_file_path(
    raw_path: &str,
    cwd: &str,
    shared_roots: &[String],
) -> std::path::PathBuf {
    let cleaned = raw_path
        .trim()
        .strip_prefix("file:///")
        .or_else(|| raw_path.trim().strip_prefix("file://"))
        .unwrap_or(raw_path.trim());
    let cleaned = cleaned.split('#').next().unwrap_or(cleaned);
    let candidate = std::path::PathBuf::from(cleaned);
    let rel_candidate = std::path::PathBuf::from(cleaned.trim_start_matches(['/', '\\']));
    let probe_base = |base: &std::path::Path, max_ancestors: usize| -> Option<std::path::PathBuf> {
        for cand in [&candidate, &rel_candidate] {
            let direct = base.join(cand);
            if direct.is_file() {
                return Some(direct);
            }
            let mut ancestor = base.parent();
            for _ in 0..max_ancestors {
                let Some(dir) = ancestor else { break };
                let probe = dir.join(cand);
                if probe.is_file() {
                    return Some(probe);
                }
                ancestor = dir.parent();
            }
        }
        None
    };

    if candidate.is_absolute() {
        return candidate;
    }
    if !cwd.trim().is_empty() {
        let base = std::path::PathBuf::from(cwd.trim());
        if let Some(found) = probe_base(&base, 3) {
            return found;
        }
    }
    for root in shared_roots {
        let root_path = std::path::PathBuf::from(root);
        if let Some(found) = probe_base(&root_path, 2) {
            return found;
        }
    }
    // Fallback for bare filenames or partial relative paths (e.g. `classes.png` or `roupas/classes.png`)
    // mentioned in chat without the full project-relative prefix.
    if let Some(found) = search_file_under_bases(&rel_candidate, cwd, shared_roots) {
        return found;
    }
    if !cwd.trim().is_empty() {
        std::path::PathBuf::from(cwd.trim()).join(&candidate)
    } else {
        candidate
    }
}

fn should_skip_search_dir(name: &str) -> bool {
    matches!(
        name,
        ".git" | "node_modules" | "target" | "dist" | ".next" | ".daedalus" | "__pycache__"
    )
}

fn search_file_under_bases(
    rel_candidate: &std::path::Path,
    cwd: &str,
    shared_roots: &[String],
) -> Option<std::path::PathBuf> {
    let mut bases: Vec<std::path::PathBuf> = Vec::new();
    if !cwd.trim().is_empty() {
        bases.push(std::path::PathBuf::from(cwd.trim()));
    }
    for root in shared_roots {
        let p = std::path::PathBuf::from(root);
        if !bases.iter().any(|b| b == &p) {
            bases.push(p);
        }
    }
    let rel_str = rel_candidate.to_string_lossy().replace('\\', "/");
    let rel_lower = rel_str.to_ascii_lowercase();
    let is_single_component = !rel_str.contains('/');

    for base in bases {
        if !base.is_dir() {
            continue;
        }
        let mut queue = std::collections::VecDeque::new();
        queue.push_back((base, 0usize));
        let mut visited = 0usize;
        while let Some((dir, depth)) = queue.pop_front() {
            if depth > 6 || visited > 4000 {
                continue;
            }
            let Ok(entries) = std::fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                visited += 1;
                if visited > 4000 {
                    break;
                }
                let path = entry.path();
                let Ok(ft) = entry.file_type() else {
                    continue;
                };
                if ft.is_dir() {
                    let name = entry.file_name();
                    let name_str = name.to_string_lossy();
                    if !should_skip_search_dir(&name_str) {
                        queue.push_back((path, depth + 1));
                    }
                } else if ft.is_file() {
                    if is_single_component {
                        if entry.file_name().to_string_lossy().eq_ignore_ascii_case(&rel_str) {
                            return Some(path);
                        }
                    } else {
                        let norm = path.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
                        if norm.ends_with(&format!("/{rel_lower}")) {
                            return Some(path);
                        }
                    }
                }
            }
        }
    }
    None
}

pub(super) fn handle_api(
    stream: &mut TcpStream,
    app: &AppHandle,
    hub: &Arc<RemoteHub>,
    sessions: &PtySessions,
    generation: u64,
    session_id: usize,
    method: &str,
    target: &str,
    body: &[u8],
) -> Result<(), String> {
    let path = target.split('?').next().unwrap_or("/");
    if path == "/api/info" {
        let info = hub.info();
        return respond(
            stream,
            200,
            "application/json",
            &json!({
                "wsUrl": info.ws_url,
                "readOnly": info.read_only,
                "allowShellInput": info.allow_shell_input,
                "sessionExpirySecs": info.session_expiry_secs,
            })
            .to_string(),
        );
    }
    if path == "/api/state" {
        return respond(
            stream,
            200,
            "application/json",
            &workspace_snapshot(app)?.to_string(),
        );
    }
    if path == "/api/orchestration" {
        let board = app
            .try_state::<crate::orchestrator::OrchestratorState>()
            .map(|state| state.board())
            .unwrap_or_else(|| json!({}));
        return respond(
            stream,
            200,
            "application/json",
            &orchestration_snapshot(app, &board).to_string(),
        );
    }
    if path == "/api/files" && method == "GET" {
        let cwd = query_value(target, "cwd").unwrap_or_default();
        let sub = query_value(target, "sub").unwrap_or_default();
        if cwd.trim().is_empty() {
            return respond(
                stream,
                400,
                "application/json",
                r#"{"error":"Missing cwd"}"#,
            );
        }
        let sub_path = std::path::Path::new(sub.trim());
        if sub_path.is_absolute()
            || sub_path
                .components()
                .any(|c| matches!(c, std::path::Component::ParentDir))
        {
            return respond(
                stream,
                403,
                "application/json",
                r#"{"error":"Invalid path"}"#,
            );
        }
        let base = std::path::PathBuf::from(cwd.trim());
        let dir = if sub.trim().is_empty() {
            base
        } else {
            base.join(sub_path)
        };
        let Ok(read_dir) = std::fs::read_dir(&dir) else {
            return respond(
                stream,
                404,
                "application/json",
                r#"{"error":"Directory not found"}"#,
            );
        };
        let mut entries = Vec::new();
        for entry in read_dir.filter_map(Result::ok) {
            let name = entry.file_name().to_string_lossy().to_string();
            if matches!(
                name.as_str(),
                "node_modules" | ".git" | "target" | "dist" | ".next" | ".turbo"
            ) {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let is_dir = meta.is_dir();
            let path_str = entry.path().to_string_lossy().to_string();
            let ext = entry
                .path()
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let is_image = matches!(
                ext.as_str(),
                "png" | "jpg" | "jpeg" | "webp" | "gif" | "svg" | "bmp"
            );
            entries.push(json!({
                "name": name,
                "path": path_str,
                "isDir": is_dir,
                "size": if is_dir { 0 } else { meta.len() },
                "isImage": is_image,
            }));
        }
        entries.sort_by(|a, b| {
            let ad = a["isDir"].as_bool().unwrap_or(false);
            let bd = b["isDir"].as_bool().unwrap_or(false);
            bd.cmp(&ad).then_with(|| {
                a["name"]
                    .as_str()
                    .unwrap_or("")
                    .to_lowercase()
                    .cmp(&b["name"].as_str().unwrap_or("").to_lowercase())
            })
        });
        entries.truncate(300);
        return respond_large(
            stream,
            200,
            "application/json",
            &json!({ "cwd": cwd, "sub": sub, "entries": entries }).to_string(),
        );
    }
    if path == "/api/upload" && method == "POST" {
        if hub.is_read_only() {
            return respond(
                stream,
                403,
                "application/json",
                r#"{"error":"Remote control is in read-only mode"}"#,
            );
        }
        #[derive(Deserialize)]
        struct UploadPayload {
            name: String,
            data: String,
        }
        let payload: UploadPayload = serde_json::from_slice(body).map_err(|e| e.to_string())?;
        let saved = crate::chat::chat_save_attachment(
            app.clone(),
            payload.name,
            payload.data,
        )?;
        let info = crate::chat::chat_attachment_info(saved)?;
        let image = info.get("mime").is_some_and(|v| !v.is_null());
        return respond(
            stream,
            200,
            "application/json",
            &json!({
                "path": info["path"],
                "name": info["name"],
                "size": info["size"],
                "image": image,
            })
            .to_string(),
        );
    }
    if path == "/api/file" && method == "GET" {
        let raw_path = query_value(target, "path").ok_or_else(|| "Missing path".to_string())?;
        let cwd = query_value(target, "cwd").unwrap_or_default();
        let doc = super::super::appearance::projects_document(app);
        let shared_roots = super::super::workspace::shared_project_roots(&doc);
        let resolved = resolve_remote_file_path(&raw_path, &cwd, &shared_roots);
        let lower = resolved.to_string_lossy().to_lowercase();
        let blocked = [
            ".credentials.json",
            ".claude.json",
            "auth.json",
            "\\.ssh\\",
            "/.ssh/",
            "id_rsa",
            "id_ed25519",
            "\\.env",
            "/.env",
        ]
        .iter()
        .any(|needle| lower.contains(needle));
        if blocked {
            return respond(
                stream,
                403,
                "application/json",
                r#"{"error":"Access to sensitive file denied"}"#,
            );
        }
        let Ok(bytes) = std::fs::read(&resolved) else {
            return respond(
                stream,
                404,
                "application/json",
                r#"{"error":"File not found"}"#,
            );
        };
        let ext = resolved
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let content_type = match ext.as_str() {
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "webp" => "image/webp",
            "gif" => "image/gif",
            "svg" => "image/svg+xml",
            "bmp" => "image/bmp",
            "ico" => "image/x-icon",
            "pdf" => "application/pdf",
            "json" => "application/json; charset=utf-8",
            "html" | "htm" => "text/html; charset=utf-8",
            "md" | "txt" | "log" | "csv" | "ts" | "tsx" | "js" | "jsx" | "rs" | "css" | "py"
            | "lua" | "toml" | "yaml" | "yml" => "text/plain; charset=utf-8",
            _ => "application/octet-stream",
        };
        return respond_asset_bytes(stream, 200, content_type, &bytes);
    }
    if path == "/api/scrollback" {
        let id = query_value(target, "id").ok_or_else(|| "Missing PTY id".to_string())?;
        if !pty_is_shared(app, &id) {
            return respond(
                stream,
                403,
                "application/json",
                r#"{"error":"This terminal is not available remotely"}"#,
            );
        }
        hub.set_subscription(session_id, Some(id.clone()));
        let text = read_scrollback(sessions, &id, MAX_SCROLLBACK);
        let (cols, rows) = read_pty_size(sessions, &id).unwrap_or((80, 24));
        return respond_large(
            stream,
            200,
            "application/json",
            &json!({ "text": text, "cols": cols, "rows": rows }).to_string(),
        );
    }
    if path == "/api/transcript" {
        let id = query_value(target, "id").ok_or_else(|| "Missing PTY id".to_string())?;
        if let Some(conv_id) = id.strip_prefix("chat:") {
            if !chat_is_shared(app, conv_id) {
                return respond(
                    stream,
                    403,
                    "application/json",
                    r#"{"error":"This chat is not available remotely"}"#,
                );
            }
            let raw = crate::chat::store::chat_store_load(app.clone(), Some(conv_id.to_string()))
                .ok()
                .flatten()
                .unwrap_or_else(|| "[]".to_string());
            let items: Vec<Value> = serde_json::from_str(&raw).unwrap_or_default();
            let mut messages = Vec::new();
            for item in &items {
                let role = item.get("role").and_then(Value::as_str).unwrap_or("");
                if role == "user" {
                    let text = item.get("text").and_then(Value::as_str).unwrap_or("").trim();
                    let attachments = item
                        .get("attachments")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default();
                    if !text.is_empty() || !attachments.is_empty() {
                        messages.push(json!({
                            "role": "user",
                            "text": text,
                            "attachments": attachments,
                        }));
                    }
                } else if role == "assistant" {
                    let mut parts = Vec::new();
                    for block in item
                        .get("blocks")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                    {
                        if block.get("kind").and_then(Value::as_str) == Some("text") {
                            if let Some(t) = block.get("text").and_then(Value::as_str) {
                                if !t.trim().is_empty() {
                                    parts.push(t);
                                }
                            }
                        }
                    }
                    let text = parts.join("\n\n");
                    if !text.trim().is_empty() {
                        messages.push(json!({ "role": "assistant", "text": text }));
                    }
                }
            }
            let revision = items.len() as u64;
            return respond_large(
                stream,
                200,
                "application/json",
                &json!({
                    "supported": true,
                    "agent": "claude",
                    "messages": messages,
                    "revision": revision,
                })
                .to_string(),
            );
        }
        if !pty_is_shared(app, &id) {
            return respond(
                stream,
                403,
                "application/json",
                r#"{"error":"This terminal is not available remotely"}"#,
            );
        }
        let Some(tab) = shared_tab(app, &id) else {
            return respond(
                stream,
                404,
                "application/json",
                r#"{"error":"Terminal not found"}"#,
            );
        };
        if tab.agent != "claude" && tab.agent != "codex" {
            return respond(
                stream,
                200,
                "application/json",
                &json!({ "supported": false, "agent": tab.agent }).to_string(),
            );
        }
        let since = query_value(target, "since").and_then(|value| value.parse::<u64>().ok());
        return match crate::agents::handoff::transcript_snapshot(
            &tab.agent,
            &tab.cwd,
            tab.session_id.as_deref(),
            since,
            MAX_TRANSCRIPT_EVENTS,
            false,
        ) {
            Ok(snapshot) => {
                let mut payload = serde_json::to_value(snapshot).map_err(|e| e.to_string())?;
                payload["supported"] = Value::Bool(true);
                payload["agent"] = Value::String(tab.agent);
                respond_large(stream, 200, "application/json", &payload.to_string())
            }
            Err(error) => respond(
                stream,
                200,
                "application/json",
                &json!({ "supported": true, "agent": tab.agent, "error": error }).to_string(),
            ),
        };
    }
    if path == "/api/question-answer" && method == "POST" {
        if hub.is_read_only() {
            return respond(
                stream,
                403,
                "application/json",
                r#"{"error":"Remote control is in read-only mode"}"#,
            );
        }
        if !hub.allow_message(session_id) {
            return respond(
                stream,
                429,
                "application/json",
                r#"{"error":"Too many messages, slow down"}"#,
            );
        }
        let payload: RemoteQuestionAnswer =
            serde_json::from_slice(body).map_err(|error| error.to_string())?;
        let Some(tab) = shared_tab(app, &payload.pty_id) else {
            return respond(
                stream,
                403,
                "application/json",
                r#"{"error":"This terminal is not available remotely"}"#,
            );
        };
        if tab.agent != "claude" && tab.agent != "codex" {
            return respond(
                stream,
                409,
                "application/json",
                r#"{"error":"This agent does not expose interactive questions"}"#,
            );
        }
        let active = crate::agents::handoff::active_remote_questions(
            &tab.agent,
            &tab.cwd,
            tab.session_id.as_deref(),
        )
        .ok()
        .flatten();
        let Some(active) = active.filter(|active| active.id == payload.question_set_id) else {
            return respond(
                stream,
                409,
                "application/json",
                r#"{"error":"This question changed before the answer was sent"}"#,
            );
        };
        let input = match question_answer_input(
            &active.questions,
            &payload.selections,
            &payload.custom_answers,
        ) {
            Ok(input) => input,
            Err(error) => {
                return respond(
                    stream,
                    409,
                    "application/json",
                    &json!({ "error": error }).to_string(),
                )
            }
        };
        let written = hub.with_active_session(generation, session_id, || {
            write_remote(sessions, &payload.pty_id, &input)
        })?;
        if !written {
            return respond_session_inactive(stream);
        }
        let device_name = hub.device_name(session_id);
        eprintln!(
            "[remote] {device_name} (device {session_id}) answered an interactive question in {}",
            payload.pty_id
        );
        let _ = app.emit(
            "remote://message",
            json!({
                "ptyId": payload.pty_id,
                "deviceId": session_id,
                "deviceName": device_name,
                "preview": "Answered an interactive agent question",
            }),
        );
        return respond(stream, 204, "text/plain", "");
    }
    if path == "/api/agent-control" && method == "POST" {
        if hub.is_read_only() {
            return respond(
                stream,
                403,
                "application/json",
                r#"{"error":"Remote control is in read-only mode"}"#,
            );
        }
        if !hub.allow_message(session_id) {
            return respond(
                stream,
                429,
                "application/json",
                r#"{"error":"Too many messages, slow down"}"#,
            );
        }
        let payload: RemoteAgentControl =
            serde_json::from_slice(body).map_err(|error| error.to_string())?;
        let Some(agent) = pty_agent(app, &payload.pty_id) else {
            return respond(
                stream,
                403,
                "application/json",
                r#"{"error":"This terminal is not available remotely"}"#,
            );
        };
        if agent != "claude" && agent != "codex" {
            return respond(
                stream,
                409,
                "application/json",
                r#"{"error":"Only Codex and Claude Code can be controlled remotely"}"#,
            );
        }
        // Claude Code queues a message typed while a turn is running and only
        // offers `ctrl+x ctrl+s` to send it now — a chord a phone keyboard
        // cannot type.
        let (keys, preview): (&[&str], &str) = match payload.action.as_str() {
            "interrupt" => (&["\x03"], "Interrupted the active agent turn"),
            "send_now" if agent == "claude" => (&["\x18", "\x13"], "Sent the queued message now"),
            _ => {
                return respond(
                    stream,
                    400,
                    "application/json",
                    r#"{"error":"Unknown agent control action"}"#,
                );
            }
        };
        let mut written = true;
        for (index, key) in keys.iter().enumerate() {
            if index > 0 {
                // Each half of the chord must arrive as its own keypress.
                thread::sleep(Duration::from_millis(60));
            }
            written = hub.with_active_session(generation, session_id, || {
                write_remote(sessions, &payload.pty_id, key)
            })?;
            if !written {
                break;
            }
        }
        if !written {
            return respond_session_inactive(stream);
        }
        let device_name = hub.device_name(session_id);
        eprintln!(
            "[remote] {device_name} (device {session_id}) {} {}",
            payload.action, payload.pty_id
        );
        let _ = app.emit(
            "remote://message",
            json!({
                "ptyId": payload.pty_id,
                "deviceId": session_id,
                "deviceName": device_name,
                "preview": preview,
            }),
        );
        return respond(stream, 204, "text/plain", "");
    }
    if path == "/api/message" && method == "POST" {
        if hub.is_read_only() {
            return respond(
                stream,
                403,
                "application/json",
                r#"{"error":"Remote control is in read-only mode"}"#,
            );
        }
        if !hub.allow_message(session_id) {
            return respond(
                stream,
                429,
                "application/json",
                r#"{"error":"Too many messages, slow down"}"#,
            );
        }
        let payload: RemoteMessage = serde_json::from_slice(body).map_err(|e| e.to_string())?;
        let text = sanitize_remote_message(&payload.text);
        let text = text.trim();
        let has_attachments = payload
            .attachments
            .as_ref()
            .is_some_and(|list| !list.is_empty());
        if (text.is_empty() && !has_attachments) || text.len() > MAX_MESSAGE {
            return respond(
                stream,
                400,
                "application/json",
                r#"{"error":"Message is empty or too large"}"#,
            );
        }
        if let Some(conv_id) = payload.pty_id.strip_prefix("chat:") {
            if !chat_is_shared(app, conv_id) {
                return respond(
                    stream,
                    403,
                    "application/json",
                    r#"{"error":"This chat is not available remotely"}"#,
                );
            }
            let device_name = hub.device_name(session_id);
            let _ = app.emit(
                "remote://chat-message",
                json!({
                    "conversationId": conv_id,
                    "text": text,
                    "attachments": payload.attachments,
                    "deviceId": session_id,
                    "deviceName": device_name,
                }),
            );
            return respond(stream, 204, "text/plain", "");
        }
        let agent = pty_agent(app, &payload.pty_id);
        let Some(agent) = agent else {
            return respond(
                stream,
                403,
                "application/json",
                r#"{"error":"This terminal is not available remotely"}"#,
            );
        };
        if agent == "shell" && !hub.shell_input_allowed() {
            return respond(
                stream,
                403,
                "application/json",
                r#"{"error":"Sending commands to shell terminals is disabled"}"#,
            );
        }
        let written = hub.with_active_session(generation, session_id, || {
            write_remote(sessions, &payload.pty_id, &format!("{text}\r"))
        })?;
        if !written {
            return respond_session_inactive(stream);
        }
        let device_name = hub.device_name(session_id);
        eprintln!(
            "[remote] {device_name} (device {session_id}) sent {} chars to {}",
            text.len(),
            payload.pty_id
        );
        let _ = app.emit(
            "remote://message",
            json!({
                "ptyId": payload.pty_id,
                "deviceId": session_id,
                "deviceName": device_name,
                "preview": text.chars().take(120).collect::<String>(),
            }),
        );
        return respond(stream, 204, "text/plain", "");
    }
    if path == "/api/open-agent" && method == "POST" {
        if hub.is_read_only() {
            return respond(
                stream,
                403,
                "application/json",
                r#"{"error":"Remote control is in read-only mode"}"#,
            );
        }
        if !hub.allow_message(session_id) {
            return respond(
                stream,
                429,
                "application/json",
                r#"{"error":"Too many messages, slow down"}"#,
            );
        }
        let payload: RemoteOpenAgent =
            serde_json::from_slice(body).map_err(|error| error.to_string())?;
        if !REMOTE_OPEN_AGENTS.contains(&payload.agent.as_str()) {
            return respond(
                stream,
                400,
                "application/json",
                r#"{"error":"Only Codex and Claude Code can be started remotely"}"#,
            );
        }
        if !project_exists(app, &payload.project_id) {
            return respond(
                stream,
                404,
                "application/json",
                r#"{"error":"Project not found"}"#,
            );
        }
        let device_name = hub.device_name(session_id);
        // The desktop owns terminal creation; it spawns the PTY and shares the new terminal.
        let emitted = hub.with_active_session(generation, session_id, || {
            app.emit(
                "remote://open-agent",
                json!({
                    "projectId": payload.project_id,
                    "agent": payload.agent,
                    "claudeConfigDir": payload.claude_config_dir,
                    "deviceId": session_id,
                    "deviceName": device_name,
                }),
            )
            .map_err(|error| error.to_string())
        })?;
        if !emitted {
            return respond_session_inactive(stream);
        }
        eprintln!(
            "[remote] {device_name} (device {session_id}) started {} in project {}",
            payload.agent, payload.project_id
        );
        return respond(stream, 204, "text/plain", "");
    }
    respond(stream, 404, "application/json", r#"{"error":"Not found"}"#)
}

/// Agents a paired device may start: the ones the remote chat view can drive.
const REMOTE_OPEN_AGENTS: [&str; 2] = ["claude", "codex"];

#[derive(Deserialize)]
struct RemoteOpenAgent {
    #[serde(rename = "projectId")]
    project_id: String,
    agent: String,
    #[serde(rename = "claudeConfigDir", default)]
    claude_config_dir: Option<String>,
}

/// The session was revoked or remote control was turned off between
/// authentication and the PTY write, so the write was not attempted.
fn respond_session_inactive(stream: &mut TcpStream) -> Result<(), String> {
    respond(
        stream,
        401,
        "application/json",
        r#"{"error":"Remote session is no longer active"}"#,
    )
}

#[derive(Deserialize)]
struct RemoteMessage {
    #[serde(rename = "ptyId")]
    pty_id: String,
    text: String,
    #[serde(default)]
    attachments: Option<Vec<Value>>,
}

#[derive(Deserialize)]
struct RemoteQuestionAnswer {
    #[serde(rename = "ptyId")]
    pty_id: String,
    #[serde(rename = "questionSetId")]
    question_set_id: String,
    selections: Vec<Vec<usize>>,
    #[serde(default, rename = "customAnswers")]
    custom_answers: Vec<Option<String>>,
}

#[derive(Deserialize)]
struct RemoteAgentControl {
    #[serde(rename = "ptyId")]
    pty_id: String,
    action: String,
}

pub(super) fn question_answer_input(
    questions: &[crate::agents::handoff::RemoteQuestion],
    selections: &[Vec<usize>],
    custom_answers: &[Option<String>],
) -> Result<String, String> {
    if questions.is_empty()
        || questions.len() != selections.len()
        || (!custom_answers.is_empty() && questions.len() != custom_answers.len())
    {
        return Err("The interactive question is no longer active".into());
    }
    let mut input = String::new();
    for (question_index, (question, selected)) in questions.iter().zip(selections).enumerate() {
        let custom = custom_answers
            .get(question_index)
            .and_then(|value| value.as_deref())
            .map(sanitize_remote_message)
            .map(|value| value.trim().chars().take(1_000).collect::<String>())
            .filter(|value| !value.is_empty());
        if (selected.is_empty() && custom.is_none())
            || (!question.multi_select && selected.len() != 1 && custom.is_none())
            || (!selected.is_empty() && custom.is_some())
        {
            return Err("Select an answer for every question".into());
        }
        let mut unique = selected.clone();
        unique.sort_unstable();
        unique.dedup();
        if unique.len() != selected.len()
            || unique.iter().any(|index| *index >= question.options.len())
        {
            return Err("An answer option is invalid".into());
        }
        if let Some(custom) = custom {
            input.push_str(&"\x1b[A".repeat(question.options.len() + 2));
            input.push_str(&"\x1b[B".repeat(question.options.len()));
            input.push('\r');
            input.push_str(&custom);
        } else if question.multi_select {
            for index in unique {
                input.push_str(&"\x1b[A".repeat(question.options.len() + 2));
                input.push_str(&"\x1b[B".repeat(index));
                input.push(' ');
            }
        } else {
            input.push_str(&"\x1b[A".repeat(question.options.len() + 2));
            input.push_str(&"\x1b[B".repeat(unique[0]));
        }
        input.push('\r');
    }
    Ok(input)
}
