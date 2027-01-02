//! Pairing, session, and rate-limit state for LAN remote control.

use qrcode::{render::svg, QrCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::net::IpAddr;
use std::path::PathBuf;
use std::process::Child;
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, AtomicUsize, Ordering};
use std::sync::{mpsc, LockResult, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

use super::util::{local_ip, peer_ip, tailscale_ip, tokens_equal};
use super::{
    AUTH_FAILURE_LIMIT, AUTH_FAILURE_WINDOW, AUTH_LOCKOUT, DEFAULT_SESSION_EXPIRY_SECS,
    MESSAGE_RATE_LIMIT, MESSAGE_RATE_WINDOW, PAIRING_WINDOW_SECS,
};

mod sessions;

#[derive(Clone, Serialize)]
pub struct RemoteDeviceInfo {
    pub id: usize,
    pub name: String,
    pub address: String,
    pub connected_at: u64,
    pub expires_at: u64,
    pub online: bool,
}

#[derive(Clone, Serialize)]
pub struct RemoteInfo {
    pub enabled: bool,
    pub connected_devices: usize,
    pub online_devices: usize,
    pub max_devices: usize,
    pub session_expiry_secs: u64,
    pub read_only: bool,
    pub allow_shell_input: bool,
    pub reach_mode: String,
    pub pairing_open: bool,
    pub pairing_expires_in: u64,
    pub devices: Vec<RemoteDeviceInfo>,
    pub pairing_url: Option<String>,
    pub qr_svg: Option<String>,
    pub http_url: Option<String>,
    pub ws_url: Option<String>,
    pub tunnel_state: String,
    pub tunnel_error: Option<String>,
    pub relay_code: String,
    pub permanent_pin: String,
}

/// Whether this machine has a usable Tailscale address right now, so the
/// frontend can grey out the "Tailscale" reach mode instead of letting the
/// user pick something that will fail closed.
#[derive(Clone, Serialize)]
pub struct TailscaleStatus {
    pub available: bool,
    pub ip: Option<String>,
}

#[derive(Clone, Serialize)]
pub struct TunnelStatus {
    pub available: bool,
    pub url: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct PersistedSession {
    id: usize,
    token: String,
    name: String,
    address: String,
    connected_at_unix: u64,
    expires_at_unix: u64,
}

struct RemoteSession {
    id: usize,
    token: String,
    name: String,
    address: String,
    connected_at: SystemTime,
    expires_at: Instant,
    expires_at_unix: u64,
    subscription: Option<String>,
    sender: Option<mpsc::SyncSender<String>>,
}

struct AuthFailures {
    count: u32,
    window_start: Instant,
    locked_until: Option<Instant>,
}

struct MessageRate {
    count: u32,
    window_start: Instant,
}

pub struct RemoteHub {
    /// Serializes start, stop, and authenticated PTY writes, so a write is
    /// either finished before a shutdown returns or rejected after it.
    lifecycle: Mutex<()>,
    pairing_token: Mutex<String>,
    pairing_until: Mutex<Option<Instant>>,
    host: Mutex<String>,
    running: AtomicBool,
    generation: AtomicU64,
    latest_control_request_id: AtomicU64,
    http_port: AtomicU16,
    ws_port: AtomicU16,
    next_session_id: AtomicUsize,
    max_devices: AtomicUsize,
    session_expiry_secs: AtomicU64,
    read_only: AtomicBool,
    allow_shell_input: AtomicBool,
    use_tailscale: AtomicBool,
    reach_mode: Mutex<String>,
    tunnel_url: Mutex<Option<String>>,
    tunnel_state: Mutex<String>,
    tunnel_error: Mutex<Option<String>>,
    tunnel_run_id: AtomicU64,
    tunnel_child: Mutex<Option<Child>>,
    connections: AtomicUsize,
    sessions: Mutex<Vec<RemoteSession>>,
    failures: Mutex<HashMap<IpAddr, AuthFailures>>,
    message_rate: Mutex<HashMap<usize, MessageRate>>,
    qr_cache: Mutex<Option<(String, String)>>,
    last_active_unix: AtomicU64,
    sessions_file: Mutex<Option<PathBuf>>,
    relay_dir: Mutex<Option<PathBuf>>,
    relay_config: Mutex<super::relay::RelayConfig>,
}

impl RemoteHub {
    pub(crate) fn new() -> Self {
        Self {
            lifecycle: Mutex::new(()),
            pairing_token: Mutex::new(nanoid::nanoid!(32)),
            pairing_until: Mutex::new(None),
            host: Mutex::new(local_ip()),
            running: AtomicBool::new(false),
            generation: AtomicU64::new(0),
            latest_control_request_id: AtomicU64::new(0),
            http_port: AtomicU16::new(0),
            ws_port: AtomicU16::new(0),
            next_session_id: AtomicUsize::new(1),
            max_devices: AtomicUsize::new(1),
            session_expiry_secs: AtomicU64::new(DEFAULT_SESSION_EXPIRY_SECS),
            read_only: AtomicBool::new(true),
            allow_shell_input: AtomicBool::new(false),
            use_tailscale: AtomicBool::new(false),
            reach_mode: Mutex::new("lan".into()),
            tunnel_url: Mutex::new(None),
            tunnel_state: Mutex::new("off".into()),
            tunnel_error: Mutex::new(None),
            tunnel_run_id: AtomicU64::new(0),
            tunnel_child: Mutex::new(None),
            connections: AtomicUsize::new(0),
            sessions: Mutex::new(Vec::new()),
            failures: Mutex::new(HashMap::new()),
            message_rate: Mutex::new(HashMap::new()),
            qr_cache: Mutex::new(None),
            last_active_unix: AtomicU64::new(unix_now()),
            sessions_file: Mutex::new(None),
            relay_dir: Mutex::new(None),
            relay_config: Mutex::new(super::relay::RelayConfig::new()),
        }
    }

    pub(crate) fn init_storage_from_app(&self, app: &AppHandle) {
        let Ok(dir) = app.path().app_local_data_dir() else {
            return;
        };
        let path = dir.join("remote-sessions.json");
        let should_load = {
            let Ok(mut slot) = self.sessions_file.lock() else {
                return;
            };
            if slot.is_some() {
                false
            } else {
                *slot = Some(path);
                true
            }
        };
        if should_load {
            self.reload_persisted_sessions();
        }
        let load_relay = {
            let Ok(mut slot) = self.relay_dir.lock() else {
                return;
            };
            if slot.is_some() {
                false
            } else {
                *slot = Some(dir.clone());
                true
            }
        };
        if load_relay {
            let cfg = super::relay::load_or_init(&dir);
            if let Ok(mut slot) = self.relay_config.lock() {
                *slot = cfg;
            }
        }
    }

    pub(crate) fn reload_persisted_sessions(&self) {
        let Some(path) = self.sessions_file.lock().ok().and_then(|s| s.clone()) else {
            return;
        };
        let Ok(raw) = std::fs::read_to_string(&path) else {
            return;
        };
        let Ok(saved) = serde_json::from_str::<Vec<PersistedSession>>(&raw) else {
            return;
        };
        let now_unix = unix_now();
        let now_instant = Instant::now();
        let Ok(mut sessions) = self.sessions.lock() else {
            return;
        };
        let mut max_id = 0usize;
        for entry in saved {
            if entry.expires_at_unix <= now_unix || entry.token.is_empty() {
                continue;
            }
            max_id = max_id.max(entry.id);
            if sessions.iter().any(|s| tokens_equal(&s.token, &entry.token)) {
                continue;
            }
            let remaining = entry.expires_at_unix - now_unix;
            sessions.push(RemoteSession {
                id: entry.id,
                token: entry.token,
                name: entry.name,
                address: entry.address,
                connected_at: UNIX_EPOCH + Duration::from_secs(entry.connected_at_unix),
                expires_at: now_instant + Duration::from_secs(remaining),
                expires_at_unix: entry.expires_at_unix,
                subscription: None,
                sender: None,
            });
        }
        if max_id > 0 {
            self.next_session_id.fetch_max(max_id + 1, Ordering::SeqCst);
        }
    }

    pub(crate) fn persist_sessions(&self) {
        let Some(path) = self.sessions_file.lock().ok().and_then(|s| s.clone()) else {
            return;
        };
        let now_unix = unix_now();
        let snapshot: Vec<PersistedSession> = self
            .sessions
            .lock()
            .ok()
            .map(|sessions| {
                sessions
                    .iter()
                    .filter(|s| s.expires_at_unix > now_unix)
                    .map(|s| PersistedSession {
                        id: s.id,
                        token: s.token.clone(),
                        name: s.name.clone(),
                        address: s.address.clone(),
                        connected_at_unix: s
                            .connected_at
                            .duration_since(UNIX_EPOCH)
                            .unwrap_or_default()
                            .as_secs(),
                        expires_at_unix: s.expires_at_unix,
                    })
                    .collect()
            })
            .unwrap_or_default();
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_string_pretty(&snapshot) {
            let _ = std::fs::write(path, json);
        }
    }

    pub(crate) fn enabled(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }

    pub(crate) fn is_active(&self, generation: u64) -> bool {
        self.running.load(Ordering::SeqCst) && self.generation.load(Ordering::SeqCst) == generation
    }

    pub(crate) fn current_generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    pub(crate) fn lock_lifecycle(&self) -> LockResult<MutexGuard<'_, ()>> {
        self.lifecycle.lock()
    }

    /// Enable/disable requests carry a monotonically increasing id from the
    /// frontend; only the newest one recorded is allowed to change state.
    pub(crate) fn record_control_request(&self, request_id: u64) {
        self.latest_control_request_id
            .fetch_max(request_id, Ordering::SeqCst);
    }

    pub(crate) fn control_request_is_current(&self, request_id: u64) -> bool {
        self.latest_control_request_id.load(Ordering::SeqCst) == request_id
    }

    /// Publishes both listener ports and only then reports the hub enabled.
    /// Callers must already hold both bound listeners and the lifecycle lock.
    pub(crate) fn activate(&self, http_port: u16, ws_port: u16) -> u64 {
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        self.http_port.store(http_port, Ordering::SeqCst);
        self.ws_port.store(ws_port, Ordering::SeqCst);
        self.touch_activity();
        self.running.store(true, Ordering::SeqCst);
        generation
    }

    /// Callers must hold the lifecycle lock.
    pub(crate) fn shutdown(&self) {
        self.running.store(false, Ordering::SeqCst);
        self.generation.fetch_add(1, Ordering::SeqCst);
        self.http_port.store(0, Ordering::SeqCst);
        self.ws_port.store(0, Ordering::SeqCst);
        if let Ok(mut sessions) = self.sessions.lock() {
            sessions.clear();
        }
        self.close_pairing_window();
        self.stop_tunnel();
    }

    /// Shuts down only if `generation` is still the live one, so a listener
    /// thread that outlived its run cannot tear down a newer one. Returns
    /// whether it shut anything down. Callers must hold the lifecycle lock.
    pub(crate) fn fail_generation(&self, generation: u64) -> bool {
        if self
            .generation
            .compare_exchange(
                generation,
                generation + 1,
                Ordering::SeqCst,
                Ordering::SeqCst,
            )
            .is_err()
        {
            return false;
        }
        let was_running = self.running.swap(false, Ordering::SeqCst);
        self.http_port.store(0, Ordering::SeqCst);
        self.ws_port.store(0, Ordering::SeqCst);
        if let Ok(mut sessions) = self.sessions.lock() {
            sessions.clear();
        }
        self.close_pairing_window();
        self.stop_tunnel();
        was_running
    }

    /// Runs `write` only while `generation` is live and the session is still
    /// valid, holding the lifecycle lock so a concurrent shutdown waits for
    /// the write and every later write is refused. `Ok(false)` means the
    /// write was not attempted.
    pub(crate) fn with_active_session<F>(
        &self,
        generation: u64,
        session_id: usize,
        write: F,
    ) -> Result<bool, String>
    where
        F: FnOnce() -> Result<(), String>,
    {
        let _lifecycle = self
            .lifecycle
            .lock()
            .map_err(|_| "Remote control lifecycle lock is unavailable".to_string())?;
        if !self.is_active(generation) || !self.session_alive(session_id) {
            return Ok(false);
        }
        write()?;
        Ok(true)
    }

    pub(crate) fn http_port(&self) -> u16 {
        self.http_port.load(Ordering::SeqCst)
    }

    pub(crate) fn is_read_only(&self) -> bool {
        self.read_only.load(Ordering::Relaxed)
    }

    pub(crate) fn shell_input_allowed(&self) -> bool {
        self.allow_shell_input.load(Ordering::Relaxed)
    }

    pub(crate) fn set_max_devices(&self, value: usize) {
        self.max_devices.store(value, Ordering::Relaxed);
    }

    pub(crate) fn set_session_expiry(&self, secs: u64) {
        self.session_expiry_secs.store(secs, Ordering::Relaxed);
    }

    pub(crate) fn set_read_only(&self, value: bool) {
        self.read_only.store(value, Ordering::Relaxed);
    }

    pub(crate) fn set_allow_shell_input(&self, value: bool) {
        self.allow_shell_input.store(value, Ordering::Relaxed);
    }

    pub(crate) fn use_tailscale(&self) -> bool {
        self.use_tailscale.load(Ordering::Relaxed)
    }

    pub(crate) fn set_use_tailscale(&self, value: bool) {
        self.use_tailscale.store(value, Ordering::Relaxed);
        if let Ok(mut mode) = self.reach_mode.lock() {
            *mode = if value { "tailscale".into() } else { "lan".into() };
        }
    }

    pub(crate) fn reach_mode(&self) -> String {
        self.reach_mode
            .lock()
            .map(|mode| mode.clone())
            .unwrap_or_else(|_| {
                if self.use_tailscale() {
                    "tailscale".into()
                } else {
                    "lan".into()
                }
            })
    }

    pub(crate) fn set_reach_mode(&self, mode: &str) {
        let normalized = match mode {
            "tailscale" | "tunnel" => mode,
            _ => "lan",
        };
        self.use_tailscale
            .store(normalized == "tailscale", Ordering::Relaxed);
        if let Ok(mut current) = self.reach_mode.lock() {
            *current = normalized.to_string();
        }
    }

    pub(crate) fn tunnel_url(&self) -> Option<String> {
        self.tunnel_url.lock().ok().and_then(|url| url.clone())
    }

    pub(crate) fn tunnel_state(&self) -> String {
        self.tunnel_state
            .lock()
            .map(|s| s.clone())
            .unwrap_or_else(|_| "off".into())
    }

    pub(crate) fn tunnel_error(&self) -> Option<String> {
        self.tunnel_error.lock().ok().and_then(|e| e.clone())
    }

    pub(crate) fn begin_tunnel_run(&self) -> u64 {
        self.tunnel_run_id.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub(crate) fn is_tunnel_run_active(&self, generation: u64, run_id: u64) -> bool {
        self.is_active(generation)
            && self.reach_mode() == "tunnel"
            && self.tunnel_run_id.load(Ordering::SeqCst) == run_id
    }

    pub(crate) fn set_tunnel_progress(
        &self,
        generation: u64,
        run_id: u64,
        state: &str,
        error: Option<String>,
    ) {
        if !self.is_tunnel_run_active(generation, run_id) {
            return;
        }
        if state != "ready" {
            if let Ok(mut slot) = self.tunnel_url.lock() {
                *slot = None;
            }
            if let Ok(mut cache) = self.qr_cache.lock() {
                *cache = None;
            }
        }
        if let Ok(mut s) = self.tunnel_state.lock() {
            *s = state.to_string();
        }
        if let Ok(mut e) = self.tunnel_error.lock() {
            *e = error;
        }
    }

    pub(crate) fn set_tunnel_url(&self, generation: u64, url: String) {
        if !self.is_active(generation) {
            return;
        }
        if let Ok(mut slot) = self.tunnel_url.lock() {
            *slot = Some(url.clone());
        }
        if let Ok(mut s) = self.tunnel_state.lock() {
            *s = "ready".into();
        }
        if let Ok(mut e) = self.tunnel_error.lock() {
            *e = None;
        }
        if let Ok(mut until) = self.pairing_until.lock() {
            if until.is_some() {
                *until = Some(Instant::now() + Duration::from_secs(PAIRING_WINDOW_SECS));
            }
        }
        if let Ok(mut cache) = self.qr_cache.lock() {
            *cache = None;
        }
        if let Ok(cfg) = self.relay_config.lock() {
            super::relay::register_tunnel_async(cfg.code.clone(), cfg.secret.clone(), url);
        }
    }

    pub(crate) fn set_permanent_access(
        &self,
        relay_code: String,
        permanent_pin: String,
    ) -> Result<(), String> {
        let code = super::relay::normalize_relay_code(&relay_code);
        if code.len() < 4 {
            return Err("O código do PC precisa ter pelo menos 4 caracteres (letras ou números).".into());
        }
        let pin = permanent_pin.trim().to_string();
        if !pin.is_empty() && pin.chars().count() < 4 {
            return Err("O PIN permanente precisa ter pelo menos 4 caracteres (ou ficar vazio para desativar).".into());
        }
        if pin.chars().count() > 64 {
            return Err("O PIN permanente deve ter no máximo 64 caracteres.".into());
        }
        let cfg_snapshot = {
            let mut cfg = self
                .relay_config
                .lock()
                .map_err(|_| "Relay config unavailable".to_string())?;
            cfg.code = code;
            cfg.permanent_pin = pin;
            cfg.clone()
        };
        if let Some(dir) = self.relay_dir.lock().ok().and_then(|d| d.clone()) {
            super::relay::save(&dir, &cfg_snapshot);
        }
        if self.reach_mode() == "tunnel" {
            if let Some(url) = self.tunnel_url() {
                super::relay::register_tunnel_async(
                    cfg_snapshot.code,
                    cfg_snapshot.secret,
                    url,
                );
            }
        }
        Ok(())
    }

    pub(crate) fn set_tunnel_child(&self, child: Option<Child>) {
        if let Ok(mut slot) = self.tunnel_child.lock() {
            if let Some(mut previous) = slot.take() {
                let _ = previous.kill();
                let _ = previous.wait();
            }
            *slot = child;
        }
    }

    pub(crate) fn kill_current_tunnel_child(&self) {
        self.set_tunnel_child(None);
    }

    pub(crate) fn stop_tunnel(&self) {
        self.tunnel_run_id.fetch_add(1, Ordering::SeqCst);
        self.set_tunnel_child(None);
        if let Ok(mut slot) = self.tunnel_url.lock() {
            *slot = None;
        }
        if let Ok(mut s) = self.tunnel_state.lock() {
            *s = "off".into();
        }
        if let Ok(mut e) = self.tunnel_error.lock() {
            *e = None;
        }
        if let Ok(mut cache) = self.qr_cache.lock() {
            *cache = None;
        }
    }

    pub(crate) fn try_acquire_connection(&self, max: usize) -> bool {
        let previous = self.connections.fetch_add(1, Ordering::SeqCst);
        if previous >= max {
            self.connections.fetch_sub(1, Ordering::SeqCst);
            return false;
        }
        true
    }

    pub(crate) fn release_connection(&self) {
        self.connections.fetch_sub(1, Ordering::SeqCst);
    }

    pub(crate) fn host(&self) -> String {
        self.host
            .lock()
            .map(|host| host.clone())
            .unwrap_or_else(|_| "127.0.0.1".into())
    }

    pub(crate) fn refresh_host(&self) {
        // Fail closed: when Tailscale is requested but not detected,
        // `tailscale_ip()` returns `None` and this resolves to an empty
        // string, which fails `IpAddr` parsing in `bind_listener` — the
        // listener then refuses to bind at all instead of silently falling
        // back to the LAN (or any wider) address.
        let ip = match self.reach_mode().as_str() {
            "tailscale" => tailscale_ip().unwrap_or_default(),
            "tunnel" => "127.0.0.1".into(),
            _ => local_ip(),
        };
        if let Ok(mut host) = self.host.lock() {
            *host = ip;
        }
        if let Ok(mut cache) = self.qr_cache.lock() {
            *cache = None;
        }
    }

    pub(crate) fn open_pairing_window(&self) {
        if let Ok(mut token) = self.pairing_token.lock() {
            *token = nanoid::nanoid!(32);
        }
        if let Ok(mut until) = self.pairing_until.lock() {
            *until = Some(Instant::now() + Duration::from_secs(PAIRING_WINDOW_SECS));
        }
        if let Ok(mut cache) = self.qr_cache.lock() {
            *cache = None;
        }
    }

    pub(crate) fn close_pairing_window(&self) {
        if let Ok(mut token) = self.pairing_token.lock() {
            *token = nanoid::nanoid!(32);
        }
        if let Ok(mut until) = self.pairing_until.lock() {
            *until = None;
        }
        if let Ok(mut cache) = self.qr_cache.lock() {
            *cache = None;
        }
    }

    pub(crate) fn pairing_remaining(&self) -> u64 {
        if !self.enabled() {
            return 0;
        }
        self.pairing_until
            .lock()
            .ok()
            .and_then(|until| *until)
            .map(|until| until.saturating_duration_since(Instant::now()).as_secs())
            .unwrap_or(0)
    }

    pub(crate) fn pairing_url(&self) -> Option<String> {
        if self.pairing_remaining() == 0 {
            return None;
        }
        let port = self.http_port.load(Ordering::SeqCst);
        let token = self.pairing_token.lock().ok()?.clone();
        if self.reach_mode() == "tunnel" {
            let code = self
                .relay_config
                .lock()
                .map(|cfg| cfg.code.clone())
                .unwrap_or_default();
            return self.tunnel_url().map(|url| {
                if code.is_empty() {
                    format!("{}/?pair={}", url.trim_end_matches('/'), token)
                } else {
                    format!("{}/?pair={}&code={}", url.trim_end_matches('/'), token, code)
                }
            });
        }
        (port != 0).then(|| format!("http://{}:{}/?pair={}", self.host(), port, token))
    }

    pub(crate) fn info(&self) -> RemoteInfo {
        self.prune_expired();
        let enabled = self.enabled();
        let http_port = self.http_port.load(Ordering::SeqCst);
        let ws_port = self.ws_port.load(Ordering::SeqCst);
        let host = self.host();
        let pairing_url = self.pairing_url();
        let qr_svg = pairing_url.as_ref().and_then(|url| self.qr_svg(url));
        let devices: Vec<RemoteDeviceInfo> = self
            .sessions
            .lock()
            .map(|sessions| {
                sessions
                    .iter()
                    .map(|session| RemoteDeviceInfo {
                        id: session.id,
                        name: session.name.clone(),
                        address: session.address.clone(),
                        connected_at: session
                            .connected_at
                            .duration_since(UNIX_EPOCH)
                            .unwrap_or_default()
                            .as_secs(),
                        expires_at: session.expires_at_unix,
                        online: session.sender.is_some(),
                    })
                    .collect()
            })
            .unwrap_or_default();
        let reach_mode = self.reach_mode();
        let tunnel_url = if reach_mode == "tunnel" {
            self.tunnel_url()
        } else {
            None
        };
        let http_url = if enabled && http_port != 0 {
            if reach_mode == "tunnel" {
                tunnel_url.clone()
            } else {
                Some(format!("http://{host}:{http_port}"))
            }
        } else {
            None
        };
        let ws_url = if enabled && ws_port != 0 {
            if reach_mode == "tunnel" {
                tunnel_url.as_ref().map(|url| {
                    let base = url.trim_end_matches('/');
                    let wss = if let Some(rest) = base.strip_prefix("https://") {
                        format!("wss://{rest}")
                    } else if let Some(rest) = base.strip_prefix("http://") {
                        format!("ws://{rest}")
                    } else {
                        base.to_string()
                    };
                    format!("{wss}/ws")
                })
            } else {
                Some(format!("ws://{host}:{ws_port}"))
            }
        } else {
            None
        };
        let tunnel_state = if enabled && reach_mode == "tunnel" {
            self.tunnel_state()
        } else {
            "off".into()
        };
        let tunnel_error = if enabled && reach_mode == "tunnel" {
            self.tunnel_error()
        } else {
            None
        };
        let (relay_code, permanent_pin) = self
            .relay_config
            .lock()
            .map(|cfg| (cfg.code.clone(), cfg.permanent_pin.clone()))
            .unwrap_or_default();
        RemoteInfo {
            enabled,
            connected_devices: devices.len(),
            online_devices: devices.iter().filter(|device| device.online).count(),
            max_devices: self.max_devices.load(Ordering::Relaxed),
            session_expiry_secs: self.session_expiry_secs.load(Ordering::Relaxed),
            read_only: self.read_only.load(Ordering::Relaxed),
            allow_shell_input: self.allow_shell_input.load(Ordering::Relaxed),
            reach_mode,
            pairing_open: self.pairing_remaining() > 0,
            pairing_expires_in: self.pairing_remaining(),
            devices,
            pairing_url,
            qr_svg,
            http_url,
            ws_url,
            tunnel_state,
            tunnel_error,
            relay_code,
            permanent_pin,
        }
    }

    fn qr_svg(&self, url: &str) -> Option<String> {
        let mut cache = self.qr_cache.lock().ok()?;
        if let Some((cached_url, svg)) = cache.as_ref() {
            if cached_url == url {
                return Some(svg.clone());
            }
        }
        let svg = QrCode::new(url.as_bytes())
            .ok()?
            .render::<svg::Color>()
            .min_dimensions(220, 220)
            .build();
        *cache = Some((url.to_string(), svg.clone()));
        Some(svg)
    }

    pub(crate) fn connected_device_count(&self) -> usize {
        if !self.enabled() {
            return 0;
        }
        self.prune_expired();
        self.sessions
            .lock()
            .map(|sessions| sessions.len())
            .unwrap_or(0)
    }

    fn prune_expired(&self) {
        let now = Instant::now();
        if let Ok(mut sessions) = self.sessions.lock() {
            sessions.retain(|session| session.expires_at > now);
        }
    }
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn idle_expired(now_secs: u64, last_active_secs: u64, threshold_secs: u64) -> bool {
    threshold_secs > 0 && now_secs.saturating_sub(last_active_secs) >= threshold_secs
}

#[cfg(test)]
mod tests;
