use std::cell::Cell;
use std::io::Write as _;

use flate2::{write::GzEncoder, Compression};

use super::*;

thread_local! {
    static CLIENT_ACCEPTS_GZIP: Cell<bool> = const { Cell::new(false) };
}

pub(super) fn set_client_accepts_gzip(accepts: bool) {
    CLIENT_ACCEPTS_GZIP.with(|cell| cell.set(accepts));
}

fn should_gzip(content_type: &str, len: usize) -> bool {
    if len < 512 || !CLIENT_ACCEPTS_GZIP.with(Cell::get) {
        return false;
    }
    let ct = content_type.to_ascii_lowercase();
    ct.starts_with("text/")
        || ct.starts_with("application/javascript")
        || ct.starts_with("application/json")
        || ct.starts_with("application/manifest+json")
        || ct.starts_with("image/svg+xml")
}

pub(super) fn read_request(stream: &mut TcpStream) -> Result<(String, Vec<u8>), String> {
    let mut raw: Vec<u8> = Vec::with_capacity(8 * 1024);
    let mut chunk = [0_u8; 8 * 1024];
    let headers_end = loop {
        if let Some(index) = find_headers_end(&raw) {
            break index;
        }
        if raw.len() > MAX_REQUEST {
            return Err("Request headers too large".into());
        }
        let count = stream.read(&mut chunk).map_err(|error| error.to_string())?;
        if count == 0 {
            return Err("Connection closed before the request completed".into());
        }
        raw.extend_from_slice(&chunk[..count]);
    };
    let head = String::from_utf8_lossy(&raw[..headers_end]).into_owned();
    let content_length = header_value(&head, "content-length")
        .and_then(|value| value.trim().parse::<usize>().ok())
        .unwrap_or(0);
    let is_upload = head.starts_with("POST /api/upload");
    let max_body = if is_upload { 16 * 1024 * 1024 } else { MAX_BODY };
    if content_length > max_body {
        return Err("Request body too large".into());
    }
    let mut body = raw[headers_end + 4..].to_vec();
    while body.len() < content_length {
        let count = stream.read(&mut chunk).map_err(|error| error.to_string())?;
        if count == 0 {
            return Err("Connection closed before the body completed".into());
        }
        body.extend_from_slice(&chunk[..count]);
        if body.len() > max_body {
            return Err("Request body too large".into());
        }
    }
    body.truncate(content_length);
    Ok((head, body))
}

pub(super) fn find_headers_end(raw: &[u8]) -> Option<usize> {
    raw.windows(4).position(|window| window == b"\r\n\r\n")
}

pub(super) fn header_value(head: &str, name: &str) -> Option<String> {
    head.split("\r\n").skip(1).find_map(|line| {
        let (key, value) = line.split_once(':')?;
        key.trim()
            .eq_ignore_ascii_case(name)
            .then(|| value.trim().to_string())
    })
}

pub(super) fn bearer_token(head: &str) -> String {
    header_value(head, "authorization")
        .and_then(|value| {
            value
                .strip_prefix("Bearer ")
                .or_else(|| value.strip_prefix("bearer "))
                .map(str::to_string)
        })
        .unwrap_or_default()
}

pub(super) fn respond(
    stream: &mut TcpStream,
    status: u16,
    content_type: &str,
    body: &str,
) -> Result<(), String> {
    respond_bytes(stream, status, content_type, body.as_bytes())
}

fn respond_bytes(
    stream: &mut TcpStream,
    status: u16,
    content_type: &str,
    body: &[u8],
) -> Result<(), String> {
    respond_bytes_with_limit(stream, status, content_type, body, MAX_BODY, CACHE_NO_STORE)
}

pub(super) fn respond_large(
    stream: &mut TcpStream,
    status: u16,
    content_type: &str,
    body: &str,
) -> Result<(), String> {
    respond_bytes_with_limit(
        stream,
        status,
        content_type,
        body.as_bytes(),
        MAX_STATIC_ASSET,
        CACHE_NO_STORE,
    )
}

pub(super) fn respond_asset_bytes(
    stream: &mut TcpStream,
    status: u16,
    content_type: &str,
    body: &[u8],
) -> Result<(), String> {
    respond_bytes_with_limit(
        stream,
        status,
        content_type,
        body,
        MAX_STATIC_ASSET,
        CACHE_NO_STORE,
    )
}

pub(super) fn respond_cached_file_bytes_range(
    stream: &mut TcpStream,
    content_type: &str,
    body: &[u8],
    range_header: Option<&str>,
) -> Result<(), String> {
    let total = body.len();
    if let Some(raw_range) = range_header {
        if let Some(spec) = raw_range.trim().strip_prefix("bytes=") {
            if let Some((start_str, end_str)) = spec.split_once('-') {
                let start_opt = start_str.trim().parse::<usize>().ok();
                let end_opt = end_str.trim().parse::<usize>().ok();
                let (start, end) = match (start_opt, end_opt) {
                    (Some(s), Some(e)) if s <= e && s < total => (s, e.min(total.saturating_sub(1))),
                    (Some(s), None) if s < total => (s, total.saturating_sub(1)),
                    (None, Some(suffix)) if suffix > 0 && total > 0 => {
                        (total.saturating_sub(suffix), total - 1)
                    }
                    _ => (0, 0),
                };
                if total > 0 && start <= end && end < total {
                    let slice = &body[start..=end];
                    let header = format!(
                        "HTTP/1.1 206 Partial Content\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nContent-Range: bytes {start}-{end}/{total}\r\nAccept-Ranges: bytes\r\nConnection: close\r\nCache-Control: private, max-age=300\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\n\r\n",
                        slice.len()
                    );
                    let res = stream
                        .write_all(header.as_bytes())
                        .and_then(|_| stream.write_all(slice))
                        .map_err(|e| e.to_string());
                    let _ = stream.flush();
                    let _ = stream.shutdown(std::net::Shutdown::Write);
                    return res;
                }
            }
        }
    }
    respond_bytes_with_limit(
        stream,
        200,
        content_type,
        body,
        MAX_STATIC_ASSET,
        "private, max-age=300",
    )
}

pub(super) fn respond_cached_file_bytes(
    stream: &mut TcpStream,
    status: u16,
    content_type: &str,
    body: &[u8],
) -> Result<(), String> {
    respond_bytes_with_limit(
        stream,
        status,
        content_type,
        body,
        MAX_STATIC_ASSET,
        "private, max-age=300",
    )
}

pub(super) fn respond_immutable_asset(
    stream: &mut TcpStream,
    status: u16,
    content_type: &str,
    body: &str,
) -> Result<(), String> {
    respond_immutable_asset_bytes(stream, status, content_type, body.as_bytes())
}

pub(super) fn respond_immutable_asset_bytes(
    stream: &mut TcpStream,
    status: u16,
    content_type: &str,
    body: &[u8],
) -> Result<(), String> {
    respond_bytes_with_limit(
        stream,
        status,
        content_type,
        body,
        MAX_STATIC_ASSET,
        CACHE_IMMUTABLE,
    )
}

fn respond_bytes_with_limit(
    stream: &mut TcpStream,
    status: u16,
    content_type: &str,
    body: &[u8],
    max_size: usize,
    cache_control: &str,
) -> Result<(), String> {
    if body.len() > max_size {
        return Err("Response too large".into());
    }
    let reason = match status {
        200 => "OK",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        409 => "Conflict",
        429 => "Too Many Requests",
        _ => "Error",
    };
    let mut gzipped_buf: Option<Vec<u8>> = None;
    if should_gzip(content_type, body.len()) {
        let mut encoder = GzEncoder::new(Vec::with_capacity(body.len() / 3), Compression::fast());
        if encoder.write_all(body).is_ok() {
            if let Ok(compressed) = encoder.finish() {
                if compressed.len() < body.len() {
                    gzipped_buf = Some(compressed);
                }
            }
        }
    }
    let (wire_body, encoding_headers): (&[u8], &str) = match gzipped_buf.as_deref() {
        Some(compressed) => (compressed, "Content-Encoding: gzip\r\nVary: Accept-Encoding\r\n"),
        None => (body, ""),
    };
    let response = format!("HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\n{encoding_headers}Connection: close\r\nCache-Control: {cache_control}\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data: blob:; media-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'\r\n\r\n", wire_body.len());
    let write_res = stream
        .write_all(response.as_bytes())
        .and_then(|_| stream.write_all(wire_body))
        .map_err(|e| e.to_string());
    let _ = stream.flush();
    let _ = stream.shutdown(std::net::Shutdown::Write);
    write_res
}
