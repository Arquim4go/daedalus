use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const RELAY_BASE_URL: &str = "https://daedalus-relay.arquim4go.workers.dev";
const RELAY_FILE_NAME: &str = "remote-relay.json";
const CODE_ALPHABET: [char; 32] = [
    '2', '3', '4', '5', '6', '7', '8', '9', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'J', 'K',
    'L', 'M', 'N', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z',
];

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RelayConfig {
    pub(crate) code: String,
    pub(crate) secret: String,
    #[serde(default)]
    pub(crate) permanent_pin: String,
}

impl Default for RelayConfig {
    fn default() -> Self {
        Self::new()
    }
}

impl RelayConfig {
    pub(crate) fn new() -> Self {
        let part1 = nanoid::nanoid!(4, &CODE_ALPHABET);
        let part2 = nanoid::nanoid!(4, &CODE_ALPHABET);
        Self {
            code: format!("DAED-{part1}-{part2}"),
            secret: nanoid::nanoid!(32),
            permanent_pin: String::new(),
        }
    }
}

pub(crate) fn normalize_relay_code(raw: &str) -> String {
    raw.trim()
        .to_uppercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(32)
        .collect()
}

pub(crate) fn sha256_hex(input: &str) -> String {
    let digest = Sha256::digest(input.as_bytes());
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

pub(crate) fn load_or_init(dir: &Path) -> RelayConfig {
    let path = dir.join(RELAY_FILE_NAME);
    if let Ok(raw) = std::fs::read_to_string(&path) {
        if let Ok(mut parsed) = serde_json::from_str::<RelayConfig>(&raw) {
            let code = normalize_relay_code(&parsed.code);
            if code.len() >= 4 && !parsed.secret.is_empty() {
                parsed.code = code;
                return parsed;
            }
        }
    }
    let cfg = RelayConfig::new();
    save(dir, &cfg);
    cfg
}

pub(crate) fn save(dir: &Path, cfg: &RelayConfig) {
    let path = dir.join(RELAY_FILE_NAME);
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(payload) = serde_json::to_string_pretty(cfg) {
        let _ = std::fs::write(&path, payload);
    }
}

pub(crate) fn register_tunnel_async(code: String, secret: String, tunnel_url: String) {
    let code = normalize_relay_code(&code);
    if code.len() < 4 || secret.is_empty() || !tunnel_url.starts_with("https://") {
        return;
    }
    let secret_hash = sha256_hex(&secret);
    let task = async move {
        let Ok(client) = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
        else {
            return;
        };
        let body = serde_json::json!({
            "code": code,
            "secretHash": secret_hash,
            "tunnelUrl": tunnel_url,
        });
        match client
            .post(format!("{RELAY_BASE_URL}/register"))
            .json(&body)
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => {
                eprintln!("[remote] relay updated for code {code}");
            }
            Ok(resp) => {
                let status = resp.status();
                let text = resp.text().await.unwrap_or_default();
                eprintln!("[remote] relay registration failed ({status}): {text}");
            }
            Err(err) => {
                eprintln!("[remote] relay registration error: {err}");
            }
        }
    };

    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        handle.spawn(task);
    } else {
        std::thread::spawn(move || {
            if let Ok(rt) = tokio::runtime::Runtime::new() {
                rt.block_on(task);
            }
        });
    }
}
