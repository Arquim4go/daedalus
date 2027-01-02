use base64::Engine as _;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::process::child_env::command;

const PY_TRANSCRIBE: &str = r#"
import sys
audio_path = sys.argv[1]
lang_arg = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] != "auto" else None
try:
    from faster_whisper import WhisperModel
except ImportError:
    sys.stderr.write("faster_whisper nao instalado (execute: pip install faster-whisper)\n")
    sys.exit(2)

try:
    import av
    _orig_av_open = av.open
    def _compat_av_open(*args, **kwargs):
        try:
            return _orig_av_open(*args, **kwargs)
        except TypeError:
            kwargs.pop("metadata_errors", None)
            return _orig_av_open(*args, **kwargs)
    av.open = _compat_av_open
except Exception:
    pass

try:
    model = WhisperModel("small", device="cpu", compute_type="int8", local_files_only=True)
except Exception:
    model = WhisperModel("small", device="cpu", compute_type="int8", local_files_only=False)

segments, _ = model.transcribe(audio_path, language=lang_arg, vad_filter=True, beam_size=3)
text = " ".join(seg.text.strip() for seg in segments if seg.text and seg.text.strip())
sys.stdout.write(text)
"#;

fn find_python_cli() -> PathBuf {
    #[cfg(windows)]
    {
        if let Ok(path) = which::which("python") {
            return path;
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            let candidate = PathBuf::from(local).join("Python/bin/python.exe");
            if candidate.is_file() {
                return candidate;
            }
        }
        PathBuf::from("python")
    }
    #[cfg(not(windows))]
    {
        which::which("python3")
            .or_else(|_| which::which("python"))
            .unwrap_or_else(|_| PathBuf::from("python3"))
    }
}

fn normalize_whisper_language(raw: &str) -> String {
    let trimmed = raw.trim().to_ascii_lowercase();
    if trimmed.is_empty() || trimmed == "auto" {
        return "auto".to_string();
    }
    trimmed
        .split(['-', '_'])
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or("auto")
        .to_string()
}

fn ext_for_mime(mime_type: &str) -> &'static str {
    let lower = mime_type.to_ascii_lowercase();
    if lower.contains("ogg") {
        "ogg"
    } else if lower.contains("mp4") || lower.contains("m4a") {
        "m4a"
    } else if lower.contains("wav") {
        "wav"
    } else {
        "webm"
    }
}

#[tauri::command]
pub async fn transcribe_audio(
    audio_base64: String,
    mime_type: String,
    language: String,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(audio_base64.trim())
            .map_err(|err| format!("Áudio inválido: {err}"))?;
        if bytes.is_empty() {
            return Err("Nenhum áudio capturado.".to_string());
        }
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        let ext = ext_for_mime(&mime_type);
        let temp_path = std::env::temp_dir().join(format!(
            "daedalus_voice_{}_{}.{ext}",
            std::process::id(),
            stamp
        ));
        std::fs::write(&temp_path, &bytes)
            .map_err(|err| format!("Falha ao gravar áudio temporário: {err}"))?;

        let lang = normalize_whisper_language(&language);
        let python = find_python_cli();
        let mut cmd = command(python);
        cmd.env("PYTHONIOENCODING", "utf-8")
            .env("HF_HUB_DISABLE_TELEMETRY", "1")
            .arg("-c")
            .arg(PY_TRANSCRIBE)
            .arg(&temp_path)
            .arg(&lang);
        let output = cmd.output();
        let _ = std::fs::remove_file(&temp_path);

        let output = output.map_err(|err| format!("Falha ao iniciar Python/Whisper: {err}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(if stderr.is_empty() {
                "Falha ao transcrever áudio.".to_string()
            } else {
                stderr
            });
        }
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    })
    .await
    .map_err(|err| format!("Erro na transcrição: {err}"))?
}
