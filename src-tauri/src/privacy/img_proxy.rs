use reqwest::header::{HeaderMap, HeaderValue, USER_AGENT};
use sha2::{Digest, Sha256};
use std::net::IpAddr;
use std::path::PathBuf;
use tauri::http::{Request, Response, StatusCode};
use tauri::UriSchemeResponder;
use tracing::warn;
use url::Url;

use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::mail::proxy_dial::apply_proxy_to_reqwest_builder;
use crate::security::file_crypto::FileCrypto;

const NEUTRAL_UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_IMAGE_BYTES: usize = 15 * 1024 * 1024;

#[derive(Clone)]
pub struct ImageProxyService {
    db: Database,
    file_crypto: FileCrypto,
    cache_dir: PathBuf,
}

impl ImageProxyService {
    pub fn new(db: Database, file_crypto: FileCrypto, cache_dir: PathBuf) -> Self {
        Self {
            db,
            file_crypto,
            cache_dir,
        }
    }

    pub fn handle_protocol_request(&self, request: Request<Vec<u8>>, responder: UriSchemeResponder) {
        let svc = self.clone();
        let uri_str = request.uri().to_string();
        tauri::async_runtime::spawn(async move {
            match svc.fetch_from_uri(&uri_str).await {
                Ok((content_type, bytes)) => {
                    let resp = Response::builder()
                        .status(StatusCode::OK)
                        .header("Content-Type", content_type)
                        .header("Cache-Control", "private, max-age=86400")
                        .header("X-Content-Type-Options", "nosniff")
                        .header("Access-Control-Allow-Origin", "*")
                        .header("Cross-Origin-Resource-Policy", "cross-origin")
                        .body(bytes)
                        .unwrap_or_else(|_| Response::new(Vec::new()));
                    responder.respond(resp);
                }
                Err(err) => {
                    warn!("mail-img:// blocked or failed ({uri_str}): {err}");
                    let resp = Response::builder()
                        .status(StatusCode::BAD_GATEWAY)
                        .header("Content-Type", "text/plain; charset=utf-8")
                        .header("Access-Control-Allow-Origin", "*")
                        .header("Cross-Origin-Resource-Policy", "cross-origin")
                        .body(err.to_string().into_bytes())
                        .unwrap_or_else(|_| Response::new(Vec::new()));
                    responder.respond(resp);
                }
            }
        });
    }

    pub async fn fetch_from_uri(&self, uri_str: &str) -> AppResult<(String, Vec<u8>)> {
        let parsed = Url::parse(uri_str)
            .map_err(|e| AppError::InvalidInput(format!("mail-img URI 无效: {e}")))?;

        let mut remote_url: Option<String> = None;
        let mut account_id: Option<String> = None;
        for (k, v) in parsed.query_pairs() {
            match k.as_ref() {
                "url" => remote_url = Some(v.into_owned()),
                "account_id" => account_id = Some(v.into_owned()),
                _ => {}
            }
        }

        let target = remote_url
            .filter(|u| !u.is_empty())
            .ok_or_else(|| AppError::InvalidInput("缺少 url 参数".to_string()))?;

        let validated = validate_safe_remote_image_url(&target)?;
        let cache_key = hex::encode(Sha256::digest(validated.as_str().as_bytes()));
        let cache_path = self.cache_dir.join(format!("{cache_key}.enc"));

        // 1. Check encrypted disk cache first
        if cache_path.exists() {
            if let Ok(plain) = self.file_crypto.read_decrypted_file(&cache_path) {
                if let Some((ct, body)) = unpack_cached_image(&plain) {
                    return Ok((ct, body));
                }
            }
        }

        // 2. Lookup account-scoped proxy (if specified)
        let proxy_url = account_id
            .as_deref()
            .and_then(|aid| self.db.get_account(aid).ok())
            .and_then(|acc| acc.proxy_url);

        let (content_type, bytes) = fetch_remote_image_stripped(&validated, proxy_url.as_deref()).await?;

        // 3. Encrypt and persist to local cache
        let packed = pack_cached_image(&content_type, &bytes);
        let _ = self.file_crypto.write_encrypted_file(&cache_path, &packed);

        Ok((content_type, bytes))
    }
}

pub fn validate_safe_remote_image_url(raw: &str) -> AppResult<Url> {
    let url = Url::parse(raw)
        .map_err(|e| AppError::InvalidInput(format!("图片 URL 无效: {e}")))?;
    if url.scheme() != "https" && url.scheme() != "http" {
        return Err(AppError::InvalidInput("仅允许代拉 HTTP/HTTPS 远程图片".to_string()));
    }
    let host = url
        .host_str()
        .ok_or_else(|| AppError::InvalidInput("图片 URL 缺少主机名".to_string()))?;

    let host_low = host.to_ascii_lowercase();
    if host_low == "localhost"
        || host_low.ends_with(".localhost")
        || host_low.ends_with(".local")
        || host_low.ends_with(".internal")
    {
        return Err(AppError::InvalidInput("已拦截内网或本机域名请求".to_string()));
    }

    if let Ok(ip) = host.parse::<IpAddr>() {
        if is_private_or_loopback_ip(ip) {
            return Err(AppError::InvalidInput("已拦截私有或回环 IP 地址".to_string()));
        }
    }
    Ok(url)
}

fn is_private_or_loopback_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_unspecified()
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0b1100_0000) == 0b0100_0000)
        }
        IpAddr::V6(v6) => v6.is_loopback() || v6.is_unspecified() || v6.is_unique_local() || v6.is_unicast_link_local(),
    }
}

pub async fn fetch_remote_image_stripped(
    url: &Url,
    proxy_url: Option<&str>,
) -> AppResult<(String, Vec<u8>)> {
    let mut headers = HeaderMap::new();
    headers.insert(USER_AGENT, HeaderValue::from_static(NEUTRAL_UA));
    headers.insert("Accept", HeaderValue::from_static("image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8,*/*;q=0.5"));
    headers.insert("DNT", HeaderValue::from_static("1"));

    let redirect_policy = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 3 {
            return attempt.stop();
        }
        if validate_safe_remote_image_url(attempt.url().as_str()).is_err() {
            return attempt.error(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "Redirect to unsafe internal host blocked",
            ));
        }
        attempt.follow()
    });

    let builder = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .default_headers(headers)
        .redirect(redirect_policy);
    let builder = apply_proxy_to_reqwest_builder(builder, proxy_url)?;

    let client = builder
        .build()
        .map_err(|e| AppError::Network(e.to_string()))?;

    let resp = client
        .get(url.clone())
        .send()
        .await
        .map_err(|e| AppError::Network(format!("代拉远程图片失败: {}", format_error_chain(&e))))?;

    if !resp.status().is_success() {
        return Err(AppError::Network(format!("远程图片返回状态 {}", resp.status())));
    }

    if let Some(len) = resp.content_length() {
        if len > MAX_IMAGE_BYTES as u64 {
            return Err(AppError::InvalidInput("远程图片超过 15MB 体积限制".to_string()));
        }
    }

    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .split(';')
        .next()
        .unwrap_or("application/octet-stream")
        .trim()
        .to_ascii_lowercase();

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| AppError::Network(format!("读取图片字节流失败: {e}")))?;
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(AppError::InvalidInput("远程图片超过 15MB 体积限制".to_string()));
    }

    let final_ct = if content_type.starts_with("image/") {
        content_type
    } else if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        "image/png".to_string()
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "image/jpeg".to_string()
    } else if bytes.starts_with(b"GIF8") {
        "image/gif".to_string()
    } else if bytes.starts_with(b"RIFF") {
        "image/webp".to_string()
    } else if bytes.starts_with(b"BM") {
        "image/bmp".to_string()
    } else if bytes.starts_with(&[0x00, 0x00, 0x01, 0x00]) {
        "image/x-icon".to_string()
    } else if bytes.windows(4).take(128).any(|w| w.eq_ignore_ascii_case(b"<svg")) {
        "image/svg+xml".to_string()
    } else {
        return Err(AppError::InvalidInput(format!(
            "非图片 MIME 类型已拦截: {content_type}"
        )));
    };

    Ok((final_ct, bytes.to_vec()))
}

fn format_error_chain(err: &dyn std::error::Error) -> String {
    let mut parts = vec![err.to_string()];
    let mut current = err.source();
    while let Some(src) = current {
        parts.push(src.to_string());
        current = src.source();
    }
    parts.join(" -> ")
}

fn pack_cached_image(content_type: &str, bytes: &[u8]) -> Vec<u8> {
    let ct_bytes = content_type.as_bytes();
    let len = (ct_bytes.len().min(u16::MAX as usize)) as u16;
    let mut out = Vec::with_capacity(2 + ct_bytes.len() + bytes.len());
    out.extend_from_slice(&len.to_be_bytes());
    out.extend_from_slice(&ct_bytes[..len as usize]);
    out.extend_from_slice(bytes);
    out
}

fn unpack_cached_image(raw: &[u8]) -> Option<(String, Vec<u8>)> {
    if raw.len() < 2 {
        return None;
    }
    let len = u16::from_be_bytes([raw[0], raw[1]]) as usize;
    if raw.len() < 2 + len {
        return None;
    }
    let ct = String::from_utf8(raw[2..2 + len].to_vec()).ok()?;
    let body = raw[2 + len..].to_vec();
    Some((ct, body))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_ssrf_and_allows_public_https() {
        assert!(validate_safe_remote_image_url("http://127.0.0.1:8080/a.png").is_err());
        assert!(validate_safe_remote_image_url("http://192.168.1.10/a.png").is_err());
        assert!(validate_safe_remote_image_url("http://169.254.169.254/latest").is_err());
        assert!(validate_safe_remote_image_url("http://localhost/secret").is_err());
        assert!(validate_safe_remote_image_url("file:///etc/passwd").is_err());
        assert!(validate_safe_remote_image_url("https://avatars.githubusercontent.com/u/1").is_ok());
    }

    #[test]
    fn normalizes_socks_proxy_for_remote_dns_and_preserves_http() {
        use crate::mail::proxy_dial::normalize_proxy_url_for_reqwest;
        assert_eq!(
            normalize_proxy_url_for_reqwest("socks5://127.0.0.1:7890"),
            "socks5h://127.0.0.1:7890"
        );
        assert_eq!(
            normalize_proxy_url_for_reqwest("socks4://127.0.0.1:1080"),
            "socks4a://127.0.0.1:1080"
        );
        assert_eq!(
            normalize_proxy_url_for_reqwest("http://127.0.0.1:7890"),
            "http://127.0.0.1:7890"
        );
    }
}
