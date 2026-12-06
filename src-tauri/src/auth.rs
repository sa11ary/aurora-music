use std::{
    collections::HashMap,
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    thread,
    time::{Duration, Instant},
};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rand::Rng;
use serde_json::Value;
use sha2::{Digest, Sha256};
use url::Url;

use crate::state::{now_unix, AppState, Tokens};

const AUTH_ENDPOINT: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT: &str = "https://oauth2.googleapis.com/token";
const SCOPE: &str = "https://www.googleapis.com/auth/youtube";

/// `invalid_grant` from Google => revoked/expired refresh token => re-auth required.
pub const INVALID_GRANT: &str = "invalid_grant";

struct PendingAuth {
    code: String,
    redirect_uri: String,
    verifier: String,
}

fn random_string(len: usize) -> String {
    const CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let mut rng = rand::thread_rng();
    (0..len)
        .map(|_| CHARS[rng.gen_range(0..CHARS.len())] as char)
        .collect()
}

fn html_page(ok: bool, detail: &str) -> String {
    let (title, subtitle) = if ok {
        ("Готово", "Аккаунт подключён. Вернитесь в Aurora Music — окно можно закрыть.")
    } else {
        ("Не удалось войти", "Закройте это окно и попробуйте снова в Aurora Music.")
    };
    let template = r#"<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><title>Aurora Music</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
background:radial-gradient(120% 120% at 20% 0%,#3a1020 0%,#0b0b12 45%,#060609 100%);color:#fff;
font-family:"Segoe UI Variable Display","Segoe UI",system-ui,sans-serif}
.card{width:min(460px,calc(100vw - 48px));padding:44px 40px;border-radius:28px;background:rgba(255,255,255,.06);
border:1px solid rgba(255,255,255,.1);box-shadow:0 40px 80px -30px #000;backdrop-filter:blur(30px);text-align:center}
.logo{width:64px;height:64px;border-radius:18px;margin:0 auto 24px;display:flex;align-items:center;justify-content:center;
background:linear-gradient(145deg,#ff5f6d,#ff1f4b);font-size:32px;box-shadow:0 16px 40px -12px #ff1f4b}
h1{margin:0 0 10px;font-size:30px;letter-spacing:-.03em}p{margin:0;color:rgba(255,255,255,.62);line-height:1.55;font-size:15px}
.detail{margin-top:18px;font-size:12px;color:rgba(255,255,255,.4);word-break:break-word}
</style></head><body><div class="card"><div class="logo">♪</div><h1>{{TITLE}}</h1><p>{{SUBTITLE}}</p><div class="detail">{{DETAIL}}</div></div></body></html>"#;
    template
        .replace("{{TITLE}}", title)
        .replace("{{SUBTITLE}}", subtitle)
        .replace("{{DETAIL}}", detail)
}

fn respond(stream: &mut TcpStream, status: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n{body}",
        body.as_bytes().len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

fn wait_for_code(client_id: &str) -> Result<PendingAuth, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Не удалось открыть локальный порт для входа: {e}"))?;
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("Не удалось подготовить сокет: {e}"))?;

    let port = listener
        .local_addr()
        .map_err(|e| e.to_string())?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}");
    let verifier = random_string(64);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let csrf_state = random_string(28);

    let mut url = Url::parse(AUTH_ENDPOINT).map_err(|e| e.to_string())?;
    url.query_pairs_mut()
        .append_pair("client_id", client_id)
        .append_pair("redirect_uri", &redirect_uri)
        .append_pair("response_type", "code")
        .append_pair("scope", SCOPE)
        .append_pair("access_type", "offline")
        .append_pair("prompt", "consent")
        .append_pair("include_granted_scopes", "true")
        .append_pair("state", &csrf_state)
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256");

    if open::that(url.as_str()).is_err() {
        return Err(format!(
            "Не удалось открыть браузер. Откройте эту ссылку вручную:\n{}",
            url.as_str()
        ));
    }

    let deadline = Instant::now() + Duration::from_secs(180);
    loop {
        if Instant::now() > deadline {
            return Err("Время ожидания входа истекло. Попробуйте снова.".into());
        }
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(4)));
                let mut buf = [0u8; 8192];
                let n = stream.read(&mut buf).unwrap_or(0);
                let request = String::from_utf8_lossy(&buf[..n]);
                let target = request
                    .lines()
                    .next()
                    .and_then(|line| line.split_whitespace().nth(1))
                    .unwrap_or("/");

                if target.starts_with("/favicon") {
                    respond(&mut stream, "404 Not Found", "not found");
                    continue;
                }

                let full = format!("http://127.0.0.1:{port}{target}");
                if let Ok(parsed) = Url::parse(&full) {
                    let params: HashMap<String, String> =
                        parsed.query_pairs().into_owned().collect();

                    if let Some(error) = params.get("error") {
                        respond(
                            &mut stream,
                            "200 OK",
                            &html_page(false, &format!("Ответ Google: {error}")),
                        );
                        return Err(format!("Google отклонил вход: {error}"));
                    }

                    if let (Some(code), Some(state)) = (params.get("code"), params.get("state")) {
                        if state != &csrf_state {
                            respond(
                                &mut stream,
                                "400 Bad Request",
                                &html_page(false, "Проверка state не пройдена."),
                            );
                            return Err("Ошибка безопасности OAuth (state mismatch).".into());
                        }
                        respond(
                            &mut stream,
                            "200 OK",
                            &html_page(
                                true,
                                "Aurora Music использует доступ только для чтения к вашей библиотеке.",
                            ),
                        );
                        return Ok(PendingAuth {
                            code: code.clone(),
                            redirect_uri,
                            verifier,
                        });
                    }
                }

                respond(
                    &mut stream,
                    "404 Not Found",
                    &html_page(false, "Ожидается redirect от Google."),
                );
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(120));
            }
            Err(e) => return Err(format!("Ошибка локального сервера входа: {e}")),
        }
    }
}

pub async fn login(state: &AppState) -> Result<crate::state::AuthStatus, String> {
    let (client_id, client_secret) = state.credentials()?;
    let id_for_thread = client_id.clone();

    let pending = tauri::async_runtime::spawn_blocking(move || wait_for_code(&id_for_thread))
        .await
        .map_err(|e| format!("Ошибка потока авторизации: {e}"))??;

    let res = state
        .http
        .post(TOKEN_ENDPOINT)
        .form(&[
            ("code", pending.code.as_str()),
            ("client_id", client_id.as_str()),
            ("client_secret", client_secret.as_str()),
            ("redirect_uri", pending.redirect_uri.as_str()),
            ("grant_type", "authorization_code"),
            ("code_verifier", pending.verifier.as_str()),
        ])
        .send()
        .await
        .map_err(|e| format!("Не удалось связаться с Google: {e}"))?;

    let status = res.status();
    let json: Value = res
        .json()
        .await
        .map_err(|e| format!("Некорректный ответ Google: {e}"))?;

    if !status.is_success() {
        let msg = json["error_description"]
            .as_str()
            .or_else(|| json["error"].as_str())
            .unwrap_or("неизвестная ошибка");
        return Err(format!("Google отказал в выдаче токена: {msg}"));
    }

    let access_token = json["access_token"]
        .as_str()
        .ok_or("В ответе Google нет access_token")?
        .to_string();
    let refresh_token = json["refresh_token"].as_str().map(|s| s.to_string());
    let expires_in = json["expires_in"].as_u64().unwrap_or(3600) as i64;

    let mut cfg = state.snapshot_config();
    cfg.tokens = Some(Tokens {
        access_token,
        refresh_token,
        expires_at: now_unix() + expires_in - 30,
        scope: json["scope"].as_str().map(|s| s.to_string()),
    });
    cfg.channel_title = None;
    state.save_config(&cfg)?;

    Ok(state.status())
}

pub async fn refresh(state: &AppState) -> Result<String, String> {
    let cfg = state.snapshot_config();
    let tokens = cfg
        .tokens
        .clone()
        .ok_or("NO_AUTH: аккаунт не подключён.")?;

    if now_unix() < tokens.expires_at - 60 && !tokens.access_token.is_empty() {
        return Ok(tokens.access_token);
    }

    let refresh_token = tokens
        .refresh_token
        .clone()
        .ok_or("SESSION_EXPIRED: сессия истекла, войдите снова.")?;
    let (client_id, client_secret) = state.credentials().map_err(|_| {
        "SESSION_EXPIRED: не хватает OAuth-ключей для обновления сессии.".to_string()
    })?;

    let res = state
        .http
        .post(TOKEN_ENDPOINT)
        .form(&[
            ("client_id", client_id.as_str()),
            ("client_secret", client_secret.as_str()),
            ("refresh_token", refresh_token.as_str()),
            ("grant_type", "refresh_token"),
        ])
        .send()
        .await
        .map_err(|e| format!("Не удалось обновить сессию: {e}"))?;

    let status = res.status();
    let json: Value = res.json().await.unwrap_or(Value::Null);

    if !status.is_success() {
        let error_code = json["error"].as_str().unwrap_or("");
        let invalid_grant = error_code == INVALID_GRANT;
        if status.is_client_error() || invalid_grant {
            let mut cfg = state.snapshot_config();
            cfg.tokens = None;
            cfg.channel_title = None;
            let _ = state.save_config(&cfg);
            return Err("SESSION_EXPIRED: Google отозвал доступ. Войдите снова.".into());
        }
        let msg = json["error_description"]
            .as_str()
            .or_else(|| json["error"].as_str())
            .unwrap_or("неизвестная ошибка");
        return Err(format!("Не удалось обновить сессию: {msg}"));
    }

    let access = json["access_token"]
        .as_str()
        .ok_or("В ответе Google нет access_token")?
        .to_string();
    let expires_in = json["expires_in"].as_u64().unwrap_or(3600) as i64;

    let mut cfg = state.snapshot_config();
    let mut tokens = cfg
        .tokens
        .take()
        .ok_or("SESSION_EXPIRED: сессия истекла, войдите снова.")?;
    tokens.access_token = access.clone();
    tokens.expires_at = now_unix() + expires_in - 30;
    if let Some(new_refresh) = json["refresh_token"].as_str() {
        tokens.refresh_token = Some(new_refresh.to_string());
    }
    cfg.tokens = Some(tokens);
    state.save_config(&cfg)?;

    Ok(access)
}