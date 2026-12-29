use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::thread;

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

pub(crate) fn find_cloudflared_cli() -> Option<PathBuf> {
    which::which("cloudflared").ok().or_else(|| {
        CLOUDFLARED_FALLBACK_PATHS
            .iter()
            .map(PathBuf::from)
            .find(|path| path.is_file())
    })
}

pub(crate) fn extract_trycloudflare_url(line: &str) -> Option<String> {
    let start = line.find("https://")?;
    let rest = &line[start..];
    let end = rest
        .find(|ch: char| ch.is_whitespace() || ch == '"' || ch == '\'' || ch == '|' || ch == ']')
        .unwrap_or(rest.len());
    let candidate = rest[..end].trim_end_matches('/');
    if candidate.ends_with(".trycloudflare.com") && candidate.len() > "https://.trycloudflare.com".len()
    {
        Some(candidate.to_string())
    } else {
        None
    }
}

pub(crate) fn start_tunnel(port: u16, hub: Arc<RemoteHub>, generation: u64) -> Result<(), String> {
    let exe = find_cloudflared_cli().ok_or_else(|| {
        "cloudflared is not installed. Install Cloudflare Tunnel (winget install Cloudflare.cloudflared) to use External Access (Cloudflare)."
            .to_string()
    })?;

    let mut cmd = Command::new(&exe);
    cmd.args([
        "tunnel",
        "--url",
        &format!("http://127.0.0.1:{port}"),
        "--no-autoupdate",
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|err| format!("Failed to start cloudflared tunnel: {err}"))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    hub.set_tunnel_child(Some(child));

    if let Some(out) = stdout {
        let hub_out = Arc::clone(&hub);
        thread::spawn(move || read_tunnel_stream(out, hub_out, generation));
    }
    if let Some(err) = stderr {
        let hub_err = Arc::clone(&hub);
        thread::spawn(move || read_tunnel_stream(err, hub_err, generation));
    }

    Ok(())
}

fn wait_for_tunnel_dns(url: &str, hub: &RemoteHub, generation: u64) {
    use std::net::ToSocketAddrs;
    use std::time::Duration;

    let Some(host) = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .map(|s| s.split('/').next().unwrap_or(s))
        .filter(|h| !h.is_empty())
    else {
        return;
    };
    for _ in 0..20 {
        if !hub.is_active(generation) {
            return;
        }
        if (host, 443).to_socket_addrs().is_ok_and(|mut it| it.next().is_some()) {
            return;
        }
        thread::sleep(Duration::from_millis(500));
    }
}

fn read_tunnel_stream<R: std::io::Read>(reader: R, hub: Arc<RemoteHub>, generation: u64) {
    let buf = BufReader::new(reader);
    for line in buf.lines().map_while(Result::ok) {
        if !hub.is_active(generation) {
            break;
        }
        if let Some(url) = extract_trycloudflare_url(&line) {
            eprintln!("[remote] Cloudflare Tunnel URL detected: {url}, waiting for DNS...");
            wait_for_tunnel_dns(&url, &hub, generation);
            if hub.is_active(generation) {
                eprintln!("[remote] Cloudflare Tunnel active at {url}");
                hub.set_tunnel_url(generation, url);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::extract_trycloudflare_url;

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
}
