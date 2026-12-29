use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::Duration;

use serde_json::Value;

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
    if candidate.ends_with(".trycloudflare.com")
        && candidate.len() > "https://.trycloudflare.com".len()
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

    let run_id = hub.begin_tunnel_run();
    hub.set_tunnel_progress(generation, run_id, "starting", None);

    // Validate right away that we can spawn the first process before returning Ok(()).
    let first_child = spawn_cloudflared_process(&exe, port)?;

    thread::spawn(move || {
        supervise_tunnel(exe, port, hub, generation, run_id, Some(first_child));
    });

    Ok(())
}

fn spawn_cloudflared_process(exe: &PathBuf, port: u16) -> Result<std::process::Child, String> {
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

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    cmd.spawn()
        .map_err(|err| format!("Failed to start cloudflared tunnel: {err}"))
}

fn supervise_tunnel(
    exe: PathBuf,
    port: u16,
    hub: Arc<RemoteHub>,
    generation: u64,
    run_id: u64,
    mut initial_child: Option<std::process::Child>,
) {
    let mut consecutive_failures: u32 = 0;

    while hub.is_tunnel_run_active(generation, run_id) {
        hub.set_tunnel_progress(generation, run_id, "starting", None);

        let mut child = match initial_child.take() {
            Some(c) => c,
            None => match spawn_cloudflared_process(&exe, port) {
                Ok(c) => c,
                Err(err) => {
                    consecutive_failures += 1;
                    eprintln!("[remote] cloudflared spawn failed: {err}");
                    if consecutive_failures >= 3 {
                        hub.set_tunnel_progress(generation, run_id, "error", Some(err));
                        return;
                    }
                    thread::sleep(Duration::from_secs(2));
                    continue;
                }
            },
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
                pump_tunnel_output(out, &hub_out, generation, run_id, &tx);
                let _ = done.send(());
            });
        }
        if let Some(err) = stderr {
            let tx = url_tx.clone();
            let done = eof_tx.clone();
            let hub_err = Arc::clone(&hub);
            thread::spawn(move || {
                pump_tunnel_output(err, &hub_err, generation, run_id, &tx);
                let _ = done.send(());
            });
        }
        drop(url_tx);
        drop(eof_tx);

        // Wait up to 25s for cloudflared to emit its *.trycloudflare.com URL.
        let announced_url = match url_rx.recv_timeout(Duration::from_secs(25)) {
            Ok(url) => Some(url),
            Err(_) => None,
        };

        if !hub.is_tunnel_run_active(generation, run_id) {
            return;
        }

        let Some(url) = announced_url else {
            consecutive_failures += 1;
            eprintln!("[remote] cloudflared did not announce a Quick Tunnel URL within 25s; restarting...");
            hub.kill_current_tunnel_child();
            if consecutive_failures >= 3 {
                hub.set_tunnel_progress(
                    generation,
                    run_id,
                    "error",
                    Some("Cloudflare Tunnel did not respond in time. Click reconnect to try again.".into()),
                );
                return;
            }
            thread::sleep(Duration::from_secs(2));
            continue;
        };

        eprintln!("[remote] Cloudflare Tunnel URL announced: {url}; verifying global DNS & HTTPS...");
        hub.set_tunnel_progress(generation, run_id, "verifying", None);

        if !verify_tunnel_globally_reachable(&url, &hub, generation, run_id) {
            if !hub.is_tunnel_run_active(generation, run_id) {
                return;
            }
            consecutive_failures += 1;
            eprintln!("[remote] Cloudflare Tunnel {url} did not propagate in time; requesting a fresh tunnel...");
            hub.kill_current_tunnel_child();
            if consecutive_failures >= 3 {
                hub.set_tunnel_progress(
                    generation,
                    run_id,
                    "error",
                    Some("Cloudflare Tunnel DNS did not propagate in time. Click reconnect to try again.".into()),
                );
                return;
            }
            thread::sleep(Duration::from_secs(2));
            continue;
        }

        if !hub.is_tunnel_run_active(generation, run_id) {
            return;
        }

        consecutive_failures = 0;
        eprintln!("[remote] Cloudflare Tunnel verified and live at {url}");
        hub.set_tunnel_url(generation, url);

        // Wait until both stdout/stderr pipes close (meaning cloudflared exited).
        while eof_rx.recv().is_ok() {}

        if !hub.is_tunnel_run_active(generation, run_id) {
            return;
        }

        eprintln!("[remote] cloudflared exited unexpectedly; restarting tunnel in 2s...");
        hub.set_tunnel_progress(generation, run_id, "starting", None);
        thread::sleep(Duration::from_secs(2));
    }
}

fn pump_tunnel_output<R: std::io::Read>(
    reader: R,
    hub: &RemoteHub,
    generation: u64,
    run_id: u64,
    url_tx: &mpsc::Sender<String>,
) {
    let buf = BufReader::new(reader);
    let mut sent = false;
    for line in buf.lines().map_while(Result::ok) {
        if !hub.is_tunnel_run_active(generation, run_id) {
            break;
        }
        if !sent {
            if let Some(url) = extract_trycloudflare_url(&line) {
                sent = true;
                let _ = url_tx.send(url);
            }
        }
    }
}

async fn doh_has_a_record(client: &reqwest::Client, endpoint: &str, host: &str) -> Result<bool, ()> {
    let resp = client
        .get(endpoint)
        .query(&[("name", host), ("type", "A")])
        .header("Accept", "application/dns-json")
        .timeout(Duration::from_secs(3))
        .send()
        .await
        .map_err(|_| ())?;
    if !resp.status().is_success() {
        return Err(());
    }
    let body: Value = resp.json().await.map_err(|_| ())?;
    if body.get("Status").and_then(Value::as_u64) != Some(0) {
        return Ok(false);
    }
    let has_ip = body
        .get("Answer")
        .and_then(Value::as_array)
        .map(|answers| {
            answers.iter().any(|entry| {
                entry.get("type").and_then(Value::as_u64) == Some(1)
                    && entry
                        .get("data")
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.is_empty())
            })
        })
        .unwrap_or(false);
    Ok(has_ip)
}

/// Checks DNS propagation via DNS-over-HTTPS (Cloudflare + Google Public DNS) first so we never
/// poison the local OS DNS cache with premature NXDOMAIN responses, and then verifies an actual
/// end-to-end HTTPS 200 response from `/appearance.json` through the tunnel before revealing the QR.
fn verify_tunnel_globally_reachable(
    url: &str,
    hub: &RemoteHub,
    generation: u64,
    run_id: u64,
) -> bool {
    let Some(host) = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .map(|s| s.split('/').next().unwrap_or(s))
        .filter(|h| !h.is_empty())
    else {
        return false;
    };

    let Ok(rt) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    else {
        return false;
    };

    let probe_url = format!("{}/appearance.json", url.trim_end_matches('/'));

    rt.block_on(async move {
        let Ok(client) = reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
        else {
            return false;
        };

        for attempt in 0..45u32 {
            if !hub.is_tunnel_run_active(generation, run_id) {
                return false;
            }

            let (cf, gg) = tokio::join!(
                doh_has_a_record(&client, "https://cloudflare-dns.com/dns-query", host),
                doh_has_a_record(&client, "https://dns.google/resolve", host),
            );

            let dns_ready = matches!((cf, gg), (Ok(true), Ok(true)))
                || (attempt >= 10 && (cf == Ok(true) || gg == Ok(true)))
                || (attempt >= 6 && cf.is_err() && gg.is_err());

            if dns_ready {
                if let Ok(resp) = client
                    .get(&probe_url)
                    .header("Cache-Control", "no-cache")
                    .send()
                    .await
                {
                    if resp.status().is_success() {
                        return true;
                    }
                }
            }

            tokio::time::sleep(Duration::from_millis(1000)).await;
        }
        false
    })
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
