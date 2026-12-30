use std::io::{BufRead, BufReader};
use std::net::UdpSocket;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::Duration;

use super::RemoteHub;

#[cfg(windows)]
const CLOUDFLARED_FALLBACK_PATHS: &[&str] = &[
    r"C:\Program Files (x86)\cloudflared\cloudflared.exe",
    r"C:\Program Files\cloudflared\cloudflared.exe",
];

#[cfg(not(windows))]
const CLOUDFLARED_FALLBACK_PATHS: &[&str] = &[
    "/usr/local/bin/cloudflared",
    "/opt/homebrew/bin/cloudflared",
    "/usr/bin/cloudflared",
];

#[cfg(windows)]
const SSH_FALLBACK_PATHS: &[&str] = &[r"C:\Windows\System32\OpenSSH\ssh.exe"];

#[cfg(not(windows))]
const SSH_FALLBACK_PATHS: &[&str] = &["/usr/bin/ssh", "/usr/local/bin/ssh"];

#[cfg(windows)]
const DEV_NULL: &str = "NUL";

#[cfg(not(windows))]
const DEV_NULL: &str = "/dev/null";

/// Cloudflare authoritative nameservers for `trycloudflare.com` (queried directly with RD=0 so we
/// never poison recursive resolvers like 1.1.1.1 / 8.8.8.8 / Windows Dnscache with 60s NXDOMAIN).
const TRYCLOUDFLARE_AUTH_NS: &[&str] = &["108.162.193.191:53", "172.64.33.190:53"];

pub(crate) fn find_cloudflared_cli() -> Option<PathBuf> {
    which::which("cloudflared").ok().or_else(|| {
        CLOUDFLARED_FALLBACK_PATHS
            .iter()
            .map(PathBuf::from)
            .find(|path| path.is_file())
    })
}

pub(crate) fn find_ssh_cli() -> Option<PathBuf> {
    which::which("ssh").ok().or_else(|| {
        SSH_FALLBACK_PATHS
            .iter()
            .map(PathBuf::from)
            .find(|path| path.is_file())
    })
}

#[cfg(windows)]
const SSH_KEYGEN_FALLBACK_PATHS: &[&str] = &[r"C:\Windows\System32\OpenSSH\ssh-keygen.exe"];

#[cfg(not(windows))]
const SSH_KEYGEN_FALLBACK_PATHS: &[&str] = &["/usr/bin/ssh-keygen", "/usr/local/bin/ssh-keygen"];

pub(crate) fn find_ssh_keygen_cli() -> Option<PathBuf> {
    which::which("ssh-keygen").ok().or_else(|| {
        SSH_KEYGEN_FALLBACK_PATHS
            .iter()
            .map(PathBuf::from)
            .find(|path| path.is_file())
    })
}

fn ensure_tunnel_ssh_key() -> Option<PathBuf> {
    let key_path = std::env::temp_dir().join("daedalus_remote_tunnel_ed25519");
    if key_path.is_file() {
        return Some(key_path);
    }
    let keygen = find_ssh_keygen_cli()?;
    let mut cmd = Command::new(keygen);
    cmd.args(["-t", "ed25519", "-N", ""])
        .arg("-f")
        .arg(&key_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    apply_no_window(&mut cmd);
    let status = cmd.status().ok()?;
    (status.success() && key_path.is_file()).then_some(key_path)
}

pub(crate) fn has_any_tunnel_cli() -> bool {
    find_cloudflared_cli().is_some() || find_ssh_cli().is_some()
}

pub(crate) fn extract_trycloudflare_url(line: &str) -> Option<String> {
    extract_matching_https_url(line, ".trycloudflare.com")
}

pub(crate) fn extract_pinggy_url(line: &str) -> Option<String> {
    extract_matching_https_url(line, ".free.pinggy.net")
        .or_else(|| extract_matching_https_url(line, ".pinggy.link"))
        .or_else(|| extract_matching_https_url(line, ".pinggy-free.link"))
}

fn extract_matching_https_url(line: &str, domain_suffix: &str) -> Option<String> {
    let mut search = line;
    while let Some(start) = search.find("https://") {
        let rest = &search[start..];
        let end = rest
            .find(|ch: char| {
                ch.is_whitespace()
                    || ch == '"'
                    || ch == '\''
                    || ch == '|'
                    || ch == ']'
                    || ch == ','
                    || ch == ')'
            })
            .unwrap_or(rest.len());
        let candidate = rest[..end].trim_end_matches('/').trim_end_matches('.');
        let min_len = "https://a".len() + domain_suffix.len();
        if candidate.ends_with(domain_suffix) && candidate.len() >= min_len {
            let host = &candidate["https://".len()..];
            if host
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
            {
                return Some(candidate.to_string());
            }
        }
        search = &rest["https://".len()..];
    }
    None
}

pub(crate) fn start_tunnel(port: u16, hub: Arc<RemoteHub>, generation: u64) -> Result<(), String> {
    let cf_exe = find_cloudflared_cli();
    let ssh_exe = find_ssh_cli();
    if cf_exe.is_none() && ssh_exe.is_none() {
        return Err(
            "Neither cloudflared nor OpenSSH (ssh) was found. Install Cloudflare Tunnel (winget install Cloudflare.cloudflared) or enable Windows OpenSSH Client."
                .to_string(),
        );
    }

    let run_id = hub.begin_tunnel_run();
    hub.set_tunnel_progress(generation, run_id, "starting", None);

    thread::spawn(move || {
        supervise_tunnel(cf_exe, ssh_exe, port, hub, generation, run_id);
    });

    Ok(())
}

fn apply_no_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

fn spawn_cloudflared_process(exe: &PathBuf, port: u16) -> Result<Child, String> {
    let mut cmd = Command::new(exe);
    cmd.args([
        "tunnel",
        "--url",
        &format!("http://127.0.0.1:{port}"),
        "--protocol",
        "http2",
        "--no-autoupdate",
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    apply_no_window(&mut cmd);
    cmd.spawn()
        .map_err(|err| format!("Failed to start cloudflared tunnel: {err}"))
}

fn spawn_ssh_pinggy_process(exe: &PathBuf, port: u16) -> Result<Child, String> {
    let mut cmd = Command::new(exe);
    cmd.args(["-T", "-p", "443"]);
    if let Some(key_path) = ensure_tunnel_ssh_key() {
        cmd.arg("-i").arg(key_path);
    }
    cmd.args([
        "-o",
        "StrictHostKeyChecking=no",
        "-o",
        &format!("UserKnownHostsFile={DEV_NULL}"),
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=10",
        "-o",
        "ServerAliveInterval=25",
        "-o",
        "ServerAliveCountMax=3",
        "-o",
        "ExitOnForwardFailure=yes",
        &format!("-R0:127.0.0.1:{port}"),
        "a.pinggy.io",
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    apply_no_window(&mut cmd);
    cmd.spawn()
        .map_err(|err| format!("Failed to start high-speed OpenSSH fallback tunnel: {err}"))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Provider {
    Cloudflared,
    SshWildcard,
}

fn supervise_tunnel(
    cf_exe: Option<PathBuf>,
    ssh_exe: Option<PathBuf>,
    port: u16,
    hub: Arc<RemoteHub>,
    generation: u64,
    run_id: u64,
) {
    let mut prefer_ssh = cf_exe.is_none();
    let mut consecutive_failures: u32 = 0;

    while hub.is_tunnel_run_active(generation, run_id) {
        let provider = if prefer_ssh && ssh_exe.is_some() {
            Provider::SshWildcard
        } else if cf_exe.is_some() {
            Provider::Cloudflared
        } else {
            Provider::SshWildcard
        };

        hub.set_tunnel_progress(generation, run_id, "starting", None);

        let spawn_result = match provider {
            Provider::Cloudflared => spawn_cloudflared_process(cf_exe.as_ref().unwrap(), port),
            Provider::SshWildcard => spawn_ssh_pinggy_process(ssh_exe.as_ref().unwrap(), port),
        };

        let mut child = match spawn_result {
            Ok(c) => c,
            Err(err) => {
                eprintln!("[remote] tunnel spawn failed: {err}");
                if provider == Provider::Cloudflared && ssh_exe.is_some() {
                    prefer_ssh = true;
                    continue;
                }
                consecutive_failures += 1;
                if consecutive_failures >= 3 {
                    hub.set_tunnel_progress(generation, run_id, "error", Some(err));
                    return;
                }
                thread::sleep(Duration::from_secs(2));
                continue;
            }
        };

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        hub.set_tunnel_child(Some(child));

        let (url_tx, url_rx) = mpsc::channel::<String>();
        let (eof_tx, eof_rx) = mpsc::channel::<()>();

        if let Some(out) = stdout {
            let tx = url_tx.clone();
            let done = eof_tx.clone();
            let hub_out = Arc::clone(&hub);
            thread::spawn(move || {
                pump_tunnel_output(out, provider, &hub_out, generation, run_id, &tx);
                let _ = done.send(());
            });
        }
        if let Some(err) = stderr {
            let tx = url_tx.clone();
            let done = eof_tx.clone();
            let hub_err = Arc::clone(&hub);
            thread::spawn(move || {
                pump_tunnel_output(err, provider, &hub_err, generation, run_id, &tx);
                let _ = done.send(());
            });
        }
        drop(url_tx);
        drop(eof_tx);

        let announce_timeout = match provider {
            Provider::Cloudflared => Duration::from_secs(12),
            Provider::SshWildcard => Duration::from_secs(15),
        };

        let announced_url = url_rx.recv_timeout(announce_timeout).ok();
        if !hub.is_tunnel_run_active(generation, run_id) {
            return;
        }

        let Some(url) = announced_url else {
            eprintln!("[remote] tunnel provider did not announce URL in time");
            hub.kill_current_tunnel_child();
            if provider == Provider::Cloudflared && ssh_exe.is_some() {
                eprintln!("[remote] switching to OpenSSH wildcard tunnel fallback...");
                prefer_ssh = true;
                continue;
            }
            consecutive_failures += 1;
            if consecutive_failures >= 3 {
                hub.set_tunnel_progress(
                    generation,
                    run_id,
                    "error",
                    Some("Could not establish external tunnel. Check your internet connection and click reconnect.".into()),
                );
                return;
            }
            thread::sleep(Duration::from_secs(2));
            continue;
        };

        hub.set_tunnel_progress(generation, run_id, "verifying", None);

        let verified = match provider {
            Provider::Cloudflared => {
                // Give Cloudflare Quick Tunnel authoritative DNS up to 20s; if Cloudflare's
                // trycloudflare.com DNS queue is stalled/degraded, fail over to the high-speed
                // Pinggy port-443 SSH tunnel instead of hanging indefinitely.
                let max_wait = if ssh_exe.is_some() { 20 } else { 45 };
                verify_cloudflared_reachable(&url, &hub, generation, run_id, max_wait)
            }
            Provider::SshWildcard => {
                verify_https_endpoint(&url, &hub, generation, run_id, 10)
            }
        };

        if !hub.is_tunnel_run_active(generation, run_id) {
            return;
        }

        if !verified {
            hub.kill_current_tunnel_child();
            if provider == Provider::Cloudflared && ssh_exe.is_some() {
                eprintln!(
                    "[remote] Cloudflare Quick Tunnel DNS stalled ({url}); failing over to instant OpenSSH wildcard tunnel..."
                );
                prefer_ssh = true;
                continue;
            }
            consecutive_failures += 1;
            if consecutive_failures >= 3 {
                hub.set_tunnel_progress(
                    generation,
                    run_id,
                    "error",
                    Some("External tunnel DNS/HTTPS verification timed out. Click reconnect to try again.".into()),
                );
                return;
            }
            thread::sleep(Duration::from_secs(2));
            continue;
        }

        consecutive_failures = 0;
        eprintln!("[remote] External tunnel verified and live at {url}");
        hub.set_tunnel_url(generation, url);

        // Keep updating tunnel_url if SSH wildcard provider rotates subdomain while active.
        loop {
            match url_rx.recv_timeout(Duration::from_millis(500)) {
                Ok(rotated_url) => {
                    if hub.is_tunnel_run_active(generation, run_id) {
                        eprintln!("[remote] Tunnel rotated URL to {rotated_url}");
                        hub.set_tunnel_url(generation, rotated_url);
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if !hub.is_tunnel_run_active(generation, run_id) {
                        return;
                    }
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }

        while eof_rx.recv().is_ok() {}

        if !hub.is_tunnel_run_active(generation, run_id) {
            return;
        }

        eprintln!("[remote] tunnel process exited unexpectedly; restarting in 2s...");
        if cf_exe.is_some() {
            prefer_ssh = false;
        }
        hub.set_tunnel_progress(generation, run_id, "starting", None);
        thread::sleep(Duration::from_secs(2));
    }
}

fn pump_tunnel_output<R: std::io::Read>(
    reader: R,
    provider: Provider,
    hub: &RemoteHub,
    generation: u64,
    run_id: u64,
    url_tx: &mpsc::Sender<String>,
) {
    let buf = BufReader::new(reader);
    let mut last_sent = String::new();
    for line in buf.lines().map_while(Result::ok) {
        if !hub.is_tunnel_run_active(generation, run_id) {
            break;
        }
        let extracted = match provider {
            Provider::Cloudflared => extract_trycloudflare_url(&line),
            Provider::SshWildcard => extract_pinggy_url(&line),
        };
        if let Some(url) = extracted {
            if url != last_sent {
                last_sent = url.clone();
                let _ = url_tx.send(url);
            }
        }
    }
}

fn build_dns_a_query(tx_id: u16, host: &str) -> Option<Vec<u8>> {
    let mut pkt = Vec::with_capacity(64);
    pkt.extend_from_slice(&tx_id.to_be_bytes());
    // Flags = 0x0000 (standard non-recursive query directly to authoritative nameserver)
    pkt.extend_from_slice(&[0x00, 0x00]);
    // QDCOUNT = 1, ANCOUNT = 0, NSCOUNT = 0, ARCOUNT = 0
    pkt.extend_from_slice(&[0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    for label in host.trim_end_matches('.').split('.') {
        if label.is_empty() || label.len() > 63 {
            return None;
        }
        pkt.push(label.len() as u8);
        pkt.extend_from_slice(label.as_bytes());
    }
    pkt.push(0x00);
    // QTYPE = A (1), QCLASS = IN (1)
    pkt.extend_from_slice(&[0x00, 0x01, 0x00, 0x01]);
    Some(pkt)
}

fn auth_ns_has_a_record(host: &str) -> Result<bool, ()> {
    let tx_id: u16 = 0x4441;
    let query = build_dns_a_query(tx_id, host).ok_or(())?;
    let sock = UdpSocket::bind("0.0.0.0:0").map_err(|_| ())?;
    let _ = sock.set_read_timeout(Some(Duration::from_millis(900)));

    let mut any_responded = false;
    let mut buf = [0u8; 512];
    for ns in TRYCLOUDFLARE_AUTH_NS {
        if sock.send_to(&query, ns).is_err() {
            continue;
        }
        if let Ok((len, _)) = sock.recv_from(&mut buf) {
            if len >= 12 && u16::from_be_bytes([buf[0], buf[1]]) == tx_id {
                any_responded = true;
                let rcode = buf[3] & 0x0F;
                let ancount = u16::from_be_bytes([buf[6], buf[7]]);
                if rcode == 0 && ancount > 0 {
                    return Ok(true);
                }
            }
        }
    }
    if any_responded {
        Ok(false)
    } else {
        Err(())
    }
}

fn verify_cloudflared_reachable(
    url: &str,
    hub: &RemoteHub,
    generation: u64,
    run_id: u64,
    max_seconds: u32,
) -> bool {
    let Some(host) = url
        .strip_prefix("https://")
        .map(|s| s.split('/').next().unwrap_or(s))
        .filter(|h| !h.is_empty())
    else {
        return false;
    };

    for attempt in 0..max_seconds {
        if !hub.is_tunnel_run_active(generation, run_id) {
            return false;
        }
        match auth_ns_has_a_record(host) {
            Ok(true) => {
                return verify_https_endpoint(url, hub, generation, run_id, 6);
            }
            Ok(false) => {
                // Still NXDOMAIN on Cloudflare's authoritative NS — do NOT query OS DNS yet.
            }
            Err(()) if attempt >= 4 => {
                // Outbound UDP 53 blocked on network -> fall back to direct HTTPS probe.
                if verify_https_endpoint(url, hub, generation, run_id, 2) {
                    return true;
                }
            }
            Err(()) => {}
        }
        thread::sleep(Duration::from_secs(1));
    }
    false
}

fn verify_https_endpoint(
    url: &str,
    hub: &RemoteHub,
    generation: u64,
    run_id: u64,
    attempts: u32,
) -> bool {
    let Ok(rt) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    else {
        return false;
    };
    let probe_url = format!("{}/appearance.json", url.trim_end_matches('/'));
    rt.block_on(async move {
        let Ok(client) = reqwest::Client::builder()
            .timeout(Duration::from_secs(4))
            .build()
        else {
            return false;
        };
        for i in 0..attempts {
            if !hub.is_tunnel_run_active(generation, run_id) {
                return false;
            }
            if let Ok(resp) = client
                .get(&probe_url)
                .header("Cache-Control", "no-cache")
                .header("User-Agent", "DaedalusTunnelProbe/1.0")
                .send()
                .await
            {
                if resp.status().is_success() {
                    return true;
                }
            }
            if i + 1 < attempts {
                tokio::time::sleep(Duration::from_millis(800)).await;
            }
        }
        false
    })
}

#[cfg(test)]
mod tests {
    use super::{build_dns_a_query, extract_pinggy_url, extract_trycloudflare_url};

    #[test]
    fn extracts_quick_tunnel_url_from_cloudflared_log() {
        let line = "2026-12-26T22:00:00Z INF |  https://silver-maple-test.trycloudflare.com  |";
        assert_eq!(
            extract_trycloudflare_url(line).as_deref(),
            Some("https://silver-maple-test.trycloudflare.com")
        );
    }

    #[test]
    fn ignores_non_trycloudflare_urls() {
        assert_eq!(
            extract_trycloudflare_url("Visit https://developers.cloudflare.com/ for docs"),
            None
        );
    }

    #[test]
    fn extracts_pinggy_high_speed_url() {
        let line = "https://slxld-181-191-46-122.free.pinggy.net";
        assert_eq!(
            extract_pinggy_url(line).as_deref(),
            Some("https://slxld-181-191-46-122.free.pinggy.net")
        );
    }

    #[test]
    fn builds_valid_non_recursive_dns_a_packet() {
        let pkt = build_dns_a_query(0x4441, "example.trycloudflare.com").expect("valid host");
        assert_eq!(&pkt[0..4], &[0x44, 0x41, 0x00, 0x00]);
        assert_eq!(pkt.last().copied(), Some(0x01));
    }
}
