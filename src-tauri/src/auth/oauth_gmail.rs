use oauth2::{
    basic::BasicClient, AuthUrl, AuthorizationCode, ClientId, ClientSecret, CsrfToken,
    PkceCodeChallenge, RedirectUrl, RefreshToken, Scope, TokenResponse, TokenUrl,
};
use serde::Deserialize;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;
use url::Url;

use crate::error::{AppError, AppResult};
use crate::mail::proxy_dial::build_reqwest_client;
use crate::security::vault::{AccountSecret, VaultStore};

const GOOGLE_AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL: &str = "https://www.googleapis.com/oauth2/v2/userinfo";
const REFRESH_MARGIN_SECS: i64 = 300; // Refresh 5 minutes prior to expiry

#[derive(Debug, Deserialize)]
struct GoogleUserInfo {
    email: String,
    name: Option<String>,
}

pub struct GmailOAuthResult {
    pub email: String,
    pub display_name: String,
    pub secret: AccountSecret,
}

pub async fn run_gmail_loopback_pkce(
    vault: &Arc<dyn VaultStore>,
    proxy_url: Option<&str>,
    open_url: impl FnOnce(&str) -> AppResult<()>,
) -> AppResult<GmailOAuthResult> {
    let client_cfg = vault.load_gmail_oauth_client()?.ok_or_else(|| {
        AppError::OAuth(
            "未配置 Gmail OAuth2 Client ID。请先在「设置 → Gmail OAuth2」中填入或设置环境变量 OPENMAIL_GMAIL_CLIENT_ID。"
                .to_string(),
        )
    })?;

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| AppError::OAuth(format!("绑定本地 OAuth 回环端口失败: {e}")))?;
    let port = listener
        .local_addr()
        .map_err(|e| AppError::OAuth(e.to_string()))?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}/callback");

    let mut client = BasicClient::new(ClientId::new(client_cfg.client_id.clone()))
        .set_auth_uri(AuthUrl::new(GOOGLE_AUTH_URL.to_string()).map_err(|e| AppError::OAuth(e.to_string()))?)
        .set_token_uri(TokenUrl::new(GOOGLE_TOKEN_URL.to_string()).map_err(|e| AppError::OAuth(e.to_string()))?)
        .set_redirect_uri(RedirectUrl::new(redirect_uri.clone()).map_err(|e| AppError::OAuth(e.to_string()))?);

    if let Some(sec) = client_cfg.client_secret.as_ref().filter(|s| !s.is_empty()) {
        client = client.set_client_secret(ClientSecret::new(sec.clone()));
    }

    let (pkce_challenge, pkce_verifier) = PkceCodeChallenge::new_random_sha256();
    let (auth_url, csrf_token) = client
        .authorize_url(CsrfToken::new_random)
        .add_scope(Scope::new("https://mail.google.com/".to_string()))
        .add_scope(Scope::new(
            "https://www.googleapis.com/auth/userinfo.email".to_string(),
        ))
        .add_scope(Scope::new(
            "https://www.googleapis.com/auth/userinfo.profile".to_string(),
        ))
        .add_extra_param("access_type", "offline")
        .add_extra_param("prompt", "consent")
        .set_pkce_challenge(pkce_challenge)
        .url();

    open_url(auth_url.as_str())?;

    // Wait for browser callback on 127.0.0.1:<port>
    let (code, returned_state) = tokio::time::timeout(Duration::from_secs(180), async {
        loop {
            let (mut stream, _) = listener
                .accept()
                .await
                .map_err(|e| AppError::OAuth(format!("接收 OAuth 回调失败: {e}")))?;

            let mut reader = BufReader::new(&mut stream);
            let mut request_line = String::new();
            reader
                .read_line(&mut request_line)
                .await
                .map_err(|e| AppError::OAuth(e.to_string()))?;

            let path = request_line.split_whitespace().nth(1).unwrap_or("/");
            if !path.starts_with("/callback") {
                let _ = stream
                    .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n")
                    .await;
                continue;
            }

            let full_url = Url::parse(&format!("http://127.0.0.1{path}"))
                .map_err(|e| AppError::OAuth(format!("回调 URL 解析失败: {e}")))?;
            let mut code: Option<String> = None;
            let mut state: Option<String> = None;
            let mut error: Option<String> = None;
            for (k, v) in full_url.query_pairs() {
                match k.as_ref() {
                    "code" => code = Some(v.into_owned()),
                    "state" => state = Some(v.into_owned()),
                    "error" => error = Some(v.into_owned()),
                    _ => {}
                }
            }

            let html_body = if error.is_some() || code.is_none() {
                "<html><meta charset='utf-8'><body style='font-family:sans-serif;padding:40px;text-align:center'><h2>授权未完成</h2><p>请返回 openMail 重试。</p></body></html>"
            } else {
                "<html><meta charset='utf-8'><body style='font-family:sans-serif;padding:40px;text-align:center'><h2>Gmail 授权成功</h2><p>您可以关闭此标签页并返回 openMail。</p></body></html>"
            };
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                html_body.len(),
                html_body
            );
            let _ = stream.write_all(response.as_bytes()).await;
            let _ = stream.flush().await;

            if let Some(err_str) = error {
                return Err(AppError::OAuth(format!("Google 授权拒绝或失败: {err_str}")));
            }
            let auth_code = code.ok_or_else(|| AppError::OAuth("回调缺少授权码".to_string()))?;
            let state_val = state.ok_or_else(|| AppError::OAuth("回调缺少 state".to_string()))?;
            return Ok((auth_code, state_val));
        }
    })
    .await
    .map_err(|_| AppError::OAuth("等待浏览器 OAuth 授权超时（180 秒）".to_string()))??;

    if &returned_state != csrf_token.secret() {
        return Err(AppError::OAuth("OAuth CSRF state 校验失败".to_string()));
    }

    let http_client = build_reqwest_client(proxy_url, 25)?;
    let token_res = client
        .exchange_code(AuthorizationCode::new(code))
        .set_pkce_verifier(pkce_verifier)
        .request_async(&http_client)
        .await
        .map_err(|e| AppError::OAuth(format!("换取 Token 失败（请检查代理设置）: {e}")))?;

    let access_token = token_res.access_token().secret().to_string();
    let refresh_token = token_res
        .refresh_token()
        .map(|t| t.secret().to_string())
        .ok_or_else(|| AppError::OAuth("Google 未返回 refresh_token".to_string()))?;
    let expires_in = token_res
        .expires_in()
        .map(|d| d.as_secs() as i64)
        .unwrap_or(3600);
    let expires_at = chrono::Utc::now().timestamp() + expires_in;

    let userinfo: GoogleUserInfo = http_client
        .get(GOOGLE_USERINFO_URL)
        .bearer_auth(&access_token)
        .send()
        .await
        .map_err(|e| AppError::OAuth(format!("获取 Gmail 用户信息失败: {e}")))?
        .json()
        .await
        .map_err(|e| AppError::OAuth(format!("解析 Gmail 用户信息失败: {e}")))?;

    let display_name = userinfo
        .name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| userinfo.email.split('@').next().unwrap_or("Gmail").to_string());

    Ok(GmailOAuthResult {
        email: userinfo.email,
        display_name,
        secret: AccountSecret {
            password: None,
            access_token: Some(access_token),
            refresh_token: Some(refresh_token),
            expires_at: Some(expires_at),
        },
    })
}

/// Ensures Gmail OAuth2 access token is valid, silently refreshing if < 5 minutes remain.
/// NEVER clears stored refresh_token on network errors or temporary outages.
pub async fn ensure_valid_access_token(
    vault: &Arc<dyn VaultStore>,
    account_id: &str,
    proxy_url: Option<&str>,
) -> AppResult<(String, bool)> {
    let mut secret = vault.load_account_secret(account_id)?;
    let now = chrono::Utc::now().timestamp();

    let needs_refresh = match (&secret.access_token, secret.expires_at) {
        (Some(tok), Some(exp)) if !tok.is_empty() && (exp - now) > REFRESH_MARGIN_SECS => {
            return Ok((tok.clone(), false));
        }
        _ => true,
    };

    if !needs_refresh {
        return Err(AppError::OAuth("缺少有效的访问令牌".to_string()));
    }

    let refresh_tok = secret
        .refresh_token
        .clone()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::OAuth("缺少 refresh_token，需要重新授权".to_string()))?;

    let client_cfg = vault.load_gmail_oauth_client()?.ok_or_else(|| {
        AppError::OAuth("缺少 Gmail OAuth Client ID，无法刷新令牌".to_string())
    })?;

    let mut client = BasicClient::new(ClientId::new(client_cfg.client_id.clone()))
        .set_auth_uri(AuthUrl::new(GOOGLE_AUTH_URL.to_string()).map_err(|e| AppError::OAuth(e.to_string()))?)
        .set_token_uri(TokenUrl::new(GOOGLE_TOKEN_URL.to_string()).map_err(|e| AppError::OAuth(e.to_string()))?);

    if let Some(sec) = client_cfg.client_secret.as_ref().filter(|s| !s.is_empty()) {
        client = client.set_client_secret(ClientSecret::new(sec.clone()));
    }

    let http_client = build_reqwest_client(proxy_url, 20)?;
    let refreshed = client
        .exchange_refresh_token(&RefreshToken::new(refresh_tok))
        .request_async(&http_client)
        .await
        .map_err(|e| {
            let msg = e.to_string();
            if msg.contains("invalid_grant") {
                AppError::OAuth(format!("invalid_grant: 授权已被吊销或过期 ({msg})"))
            } else {
                AppError::Network(format!("静默刷新令牌网络波动（本地凭据已保留）: {msg}"))
            }
        })?;

    let new_access = refreshed.access_token().secret().to_string();
    let new_expires_at = chrono::Utc::now().timestamp()
        + refreshed
            .expires_in()
            .map(|d| d.as_secs() as i64)
            .unwrap_or(3600);

    secret.access_token = Some(new_access.clone());
    secret.expires_at = Some(new_expires_at);
    if let Some(rotated_refresh) = refreshed.refresh_token() {
        secret.refresh_token = Some(rotated_refresh.secret().to_string());
    }

    // Persist updated tokens immediately without deleting anything on error
    vault.save_account_secret(account_id, &secret)?;

    Ok((new_access, true))
}
