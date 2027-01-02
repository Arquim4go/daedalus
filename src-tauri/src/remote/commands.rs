//! Tauri command surface for LAN remote control preferences and pairing.

use std::sync::Arc;

use tauri::AppHandle;

use crate::pty::PtySessions;

use super::{
    hub, restart, start, stop, RemoteInfo, TailscaleStatus, MAX_REMOTE_DEVICES,
    MAX_SESSION_EXPIRY_SECS, MIN_SESSION_EXPIRY_SECS,
};

#[tauri::command(async)]
pub fn remote_control_info(app: AppHandle) -> RemoteInfo {
    let remote = hub();
    remote.init_storage_from_app(&app);
    remote.info()
}

#[tauri::command(async)]
pub fn remote_control_connected_devices() -> usize {
    hub().connected_device_count()
}

#[tauri::command]
pub fn remote_control_open_pairing() -> RemoteInfo {
    let remote = hub();
    if remote.enabled() {
        remote.refresh_host();
        remote.open_pairing_window();
        if remote.reach_mode() == "tunnel" {
            let state = remote.tunnel_state();
            if (state == "off" || state == "error") && remote.http_port() != 0 {
                let _ = super::tunnel::start_tunnel(
                    remote.http_port(),
                    Arc::clone(&remote),
                    remote.current_generation(),
                );
            }
        }
    }
    remote.info()
}

#[tauri::command]
pub fn remote_control_close_pairing() -> RemoteInfo {
    let remote = hub();
    remote.close_pairing_window();
    remote.info()
}

#[tauri::command]
pub fn remote_control_revoke(app: AppHandle) -> RemoteInfo {
    let remote = hub();
    remote.init_storage_from_app(&app);
    remote.revoke_all();
    remote.close_pairing_window();
    remote.info()
}

#[tauri::command]
pub fn remote_control_set_max_devices(max_devices: usize) -> RemoteInfo {
    let remote = hub();
    remote.set_max_devices(max_devices.clamp(1, MAX_REMOTE_DEVICES));
    remote.info()
}

#[tauri::command]
pub fn remote_control_set_session_expiry(session_expiry_secs: u64) -> RemoteInfo {
    let remote = hub();
    remote.set_session_expiry(
        session_expiry_secs.clamp(MIN_SESSION_EXPIRY_SECS, MAX_SESSION_EXPIRY_SECS),
    );
    remote.info()
}

#[tauri::command]
pub fn remote_control_set_read_only(read_only: bool) -> RemoteInfo {
    let remote = hub();
    remote.set_read_only(read_only);
    remote.info()
}

#[tauri::command]
pub fn remote_control_set_shell_input(allowed: bool) -> RemoteInfo {
    let remote = hub();
    remote.set_allow_shell_input(allowed);
    remote.info()
}

/// Never has a side effect — safe to poll from the UI to decide whether the
/// "Tailscale" reach mode should even be selectable.
#[tauri::command(async)]
pub fn remote_control_tailscale_status() -> TailscaleStatus {
    let ip = super::util::tailscale_ip();
    TailscaleStatus {
        available: ip.is_some(),
        ip,
    }
}

#[tauri::command(async)]
pub fn remote_control_tunnel_status() -> super::TunnelStatus {
    let remote = hub();
    super::TunnelStatus {
        available: super::tunnel::has_any_tunnel_cli(),
        url: remote.tunnel_url(),
    }
}

#[tauri::command]
pub fn remote_control_set_reach_mode(
    app: AppHandle,
    sessions: tauri::State<'_, PtySessions>,
    use_tailscale: bool,
    reach_mode: Option<String>,
) -> Result<RemoteInfo, String> {
    let remote = hub();
    let target_mode = reach_mode
        .as_deref()
        .unwrap_or(if use_tailscale { "tailscale" } else { "lan" });
    let normalized = match target_mode {
        "tailscale" | "tunnel" => target_mode,
        _ => "lan",
    };
    let changed = remote.reach_mode() != normalized;
    remote.set_reach_mode(normalized);
    if changed {
        restart(app, Arc::clone(sessions.inner()))?;
    }
    Ok(remote.info())
}

#[tauri::command]
pub fn remote_control_revoke_device(app: AppHandle, device_id: usize) -> RemoteInfo {
    let remote = hub();
    remote.init_storage_from_app(&app);
    remote.revoke_device(device_id);
    remote.info()
}

/// `request_id` orders enable/disable requests: the newest id recorded is
/// authoritative, so an older request finishing late can never undo it. An
/// `Err` means the listeners could not be opened and remote control is off.
#[tauri::command]
pub fn remote_control_set_enabled(
    app: AppHandle,
    sessions: tauri::State<'_, PtySessions>,
    enabled: bool,
    request_id: u64,
) -> Result<RemoteInfo, String> {
    let remote = hub();
    remote.record_control_request(request_id);
    if enabled {
        start(app, Arc::clone(sessions.inner()), request_id)?;
    } else {
        stop(request_id);
    }
    Ok(remote.info())
}

#[tauri::command]
pub fn remote_control_set_permanent_access(
    app: AppHandle,
    relay_code: String,
    permanent_pin: String,
) -> Result<RemoteInfo, String> {
    let remote = hub();
    remote.init_storage_from_app(&app);
    remote.set_permanent_access(relay_code, permanent_pin)?;
    Ok(remote.info())
}
