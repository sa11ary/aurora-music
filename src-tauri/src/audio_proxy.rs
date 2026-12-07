//! Local CORS audio proxy (`http://127.0.0.1:PORT/audio-proxy?url=...`).
//! Serves remote audio (e.g. googlevideo streams) with `Access-Control-Allow-Origin: *`
//! so Web Audio `MediaElementAudioSourceNode` isn't silenced by CORS; local
//! `audio_cache` files remain preferred. Hidden child processes unaffected.

use std::sync::OnceLock;

use reqwest::Client;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

static PROXY_PORT: OnceLock<u16> = OnceLock::new();

pub fn proxy_url(url: &str) -> Option<String> {
    let port = *PROXY_PORT.get()?;
    let enc: String = url::form_urlencoded::byte_serialize(url.as_bytes()).collect();
    Some(format!("http://127.0.0.1:{port}/audio-proxy?url={enc}"))
}

pub fn proxied_or_direct(url: &str) -> String {
    proxy_url(url).unwrap_or_else(|| url.to_string())
}

pub fn start_audio_proxy() {
    if PROXY_PORT.get().is_some() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let listener = match TcpListener::bind(("127.0.0.1", 0)).await {
            Ok(l) => l,
            Err(_) => return,
        };
        let port = match listener.local_addr() {
            Ok(a) => a.port(),
            Err(_) => return,
        };
        let _ = PROXY_PORT.set(port);
        let client = Client::new();
        loop {
            let Ok((sock, _)) = listener.accept().await else {
                continue;
            };
            let client = client.clone();
            tokio::spawn(async move {
                let mut sock = sock;
                let _ = handle(client, &mut sock).await;
            });
        }
    });
}

async fn read_head(sock: &mut tokio::net::TcpStream) -> Option<Vec<u8>> {
    let mut buf = vec![0u8; 16384];
    let mut filled = 0usize;
    loop {
        let n = sock.read(&mut buf[filled..]).await.ok()?;
        if n == 0 {
            return None;
        }
        filled += n;
        if find_headers_end(&buf[..filled]).is_some() {
            buf.truncate(filled);
            return Some(buf);
        }
        if filled == buf.len() {
            return None;
        }
    }
}

fn find_headers_end(b: &[u8]) -> Option<usize> {
    b.windows(4).position(|w| w == b"\r\n\r\n")
}

async fn handle(client: Client, sock: &mut tokio::net::TcpStream) -> Result<(), String> {
    let head = read_head(sock).await.ok_or("no head")?;
    let head_text = String::from_utf8_lossy(&head);
    let mut lines = head_text.split("\r\n");
    let request_line = lines.next().unwrap_or_default();
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("GET").to_uppercase();
    let target = parts.next().unwrap_or("/").to_string();

    if method == "OPTIONS" {
        respond(sock, 204, "text/plain", b"", vec![]).await;
        return Ok(());
    }

    // headers (lowercase keys)
    let mut range: Option<String> = None;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("range") {
                range = Some(v.trim().to_string());
            }
        }
    }

    if !(target.starts_with("/audio-proxy?") || target.starts_with("/audio-proxy?")) {
        respond(sock, 404, "text/plain", b"not found", vec![]).await;
        return Ok(());
    }

    // extract url query
    let query = target.splitn(2, '?').nth(1).unwrap_or_default();
    let full = format!("http://x/audio-proxy?{query}");
    let parsed = url::Url::parse(&full).map_err(|e| e.to_string())?;
    let remote = parsed
        .query_pairs()
        .find(|(k, _)| k == "url")
        .map(|(_, v)| v.to_string())
        .ok_or("no url")?;
    if !(remote.starts_with("https://") || remote.starts_with("http://")) {
        respond(sock, 400, "text/plain", b"bad url", vec![]).await;
        return Ok(());
    }

    let mut req = client.get(&remote);
    if let Some(r) = &range {
        req = req.header(reqwest::header::RANGE, r);
    }
    let res = req.send().await.map_err(|e| e.to_string())?;
    let status = res.status().as_u16();
    let content_type = res
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("audio/mpeg")
        .to_string();
    let content_range = res
        .headers()
        .get(reqwest::header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let accept_ranges = res
        .headers()
        .get(reqwest::header::ACCEPT_RANGES)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("bytes")
        .to_string();
    let content_length = res.content_length(); // forward when known; stream chunks as they arrive
    let stream = res.bytes_stream(); // reqwest `bytes_stream()`, not full-file memory

    let mut extra = vec![("Accept-Ranges".to_string(), accept_ranges)];
    if let Some(cr) = content_range {
        extra.push(("Content-Range".to_string(), cr));
    }
    respond_stream(
        sock,
        if status == 206 { 206 } else { status },
        &content_type,
        stream,
        content_length,
        extra,
    )
    .await;
    Ok(())
}

async fn respond(
    sock: &mut tokio::net::TcpStream,
    status: u16,
    content_type: &str,
    body: &[u8],
    extra: Vec<(String, String)>,
) {
    let reason = match status {
        200 => "OK",
        204 => "No Content",
        206 => "Partial Content",
        400 => "Bad Request",
        404 => "Not Found",
        _ => "OK",
    };
    let mut head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, OPTIONS\r\nAccess-Control-Allow-Headers: *\r\nAccess-Control-Expose-Headers: Content-Range, Accept-Ranges, Content-Length\r\nConnection: close\r\n",
        body.len()
    );
    for (k, v) in extra {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str("\r\n");
    let _ = sock.write_all(head.as_bytes()).await;
    let _ = sock.write_all(body).await;
    let _ = sock.flush().await;
}

async fn respond_stream(
    sock: &mut tokio::net::TcpStream,
    status: u16,
    content_type: &str,
    mut stream: impl futures_util::Stream<Item = Result<bytes::Bytes, reqwest::Error>> + Unpin,
    content_length: Option<u64>,
    extra: Vec<(String, String)>,
) {
    use futures_util::StreamExt;
    let reason = match status {
        200 => "OK",
        204 => "No Content",
        206 => "Partial Content",
        400 => "Bad Request",
        404 => "Not Found",
        _ => "OK",
    };
    let mut head = format!("HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, OPTIONS\r\nAccess-Control-Allow-Headers: *\r\nAccess-Control-Expose-Headers: Content-Range, Accept-Ranges, Content-Length\r\nConnection: close\r\n");
    if let Some(len) = content_length {
        head.push_str(&format!("Content-Length: {len}\r\n"));
    }
    for (k, v) in extra {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str("\r\n");
    let _ = sock.write_all(head.as_bytes()).await;
    while let Some(chunk) = stream.next().await {
        match chunk {
            Ok(bytes) => {
                // Client `pause()` / `removeAttribute('src')` / `load()` closes the
                // socket; stop reading immediately so upstream is dropped, not drained.
                if sock.write_all(&bytes).await.is_err() {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    let _ = sock.flush().await;
}
