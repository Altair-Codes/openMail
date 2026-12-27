use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use lettre::transport::smtp::client::AsyncTokioStream;
use std::io;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::{Arc, OnceLock};
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::net::TcpStream;
use tokio_rustls::client::TlsStream;
use tokio_rustls::rustls::{ClientConfig, RootCertStore};
use tokio_rustls::TlsConnector;
use tokio_socks::tcp::Socks5Stream;
use url::Url;

use crate::error::{AppError, AppResult};

static TLS_CONFIG: OnceLock<Arc<ClientConfig>> = OnceLock::new();

pub fn shared_tls_config() -> Arc<ClientConfig> {
    TLS_CONFIG
        .get_or_init(|| {
            // Ensure rustls has a process-level default CryptoProvider (needed by lettre STARTTLS
            // when both `ring` and `aws-lc-rs` exist in the dependency graph).
            let _ = tokio_rustls::rustls::crypto::aws_lc_rs::default_provider().install_default();

            let mut root_store = RootCertStore::empty();
            root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
            let provider = Arc::new(tokio_rustls::rustls::crypto::aws_lc_rs::default_provider());
            let config = ClientConfig::builder_with_provider(provider)
                .with_safe_default_protocol_versions()
                .expect("valid TLS protocol versions")
                .with_root_certificates(root_store)
                .with_no_client_auth();
            Arc::new(config)
        })
        .clone()
}

/// Normalize Google/app passwords: Google 16-char App Passwords are displayed as
/// `xxxx xxxx xxxx xxxx` with spaces; stripping internal whitespace prevents LOGIN rejections.
pub fn normalize_app_password(provider: &str, host: &str, raw: &str) -> String {
    let trimmed = raw.trim();
    let is_gmail = provider.eq_ignore_ascii_case("gmail")
        || host.to_ascii_lowercase().contains("gmail.com");
    if is_gmail {
        trimmed.chars().filter(|c| !c.is_whitespace()).collect()
    } else {
        trimmed.to_string()
    }
}

pub fn is_loopback_host(host: &str) -> bool {
    let low = host.trim().to_ascii_lowercase();
    low == "localhost" || low == "127.0.0.1" || low == "::1" || low.ends_with(".localhost")
}

fn is_proxy_preferred_host(host: &str) -> bool {
    let low = host.trim().to_ascii_lowercase();
    low.ends_with("gmail.com")
        || low.ends_with("googlemail.com")
        || low.ends_with("google.com")
        || low.ends_with("googleapis.com")
}

fn is_system_proxy_keyword(raw: &str) -> bool {
    let low = raw.trim().to_ascii_lowercase();
    low == "system" || low == "auto"
}

/// Normalize user or OS proxy strings such as `127.0.0.1:7897`, `socks=127.0.0.1:7897`,
/// `http=127.0.0.1:7897;https=127.0.0.1:7897`, or full URLs.
pub fn parse_proxy_spec_to_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.contains("://") {
        return Some(trimmed.to_string());
    }
    // Windows ProxyServer can be `http=127.0.0.1:7897;https=127.0.0.1:7897;socks=127.0.0.1:7898`
    if trimmed.contains('=') {
        let mut socks_val: Option<String> = None;
        let mut https_val: Option<String> = None;
        let mut http_val: Option<String> = None;
        for part in trimmed.split(';') {
            let part = part.trim();
            if let Some((scheme, addr)) = part.split_once('=') {
                let addr = addr.trim();
                if addr.is_empty() {
                    continue;
                }
                match scheme.trim().to_ascii_lowercase().as_str() {
                    "socks" | "socks5" => {
                        socks_val = Some(if addr.contains("://") {
                            addr.to_string()
                        } else {
                            format!("socks5://{addr}")
                        });
                    }
                    "https" => {
                        https_val = Some(if addr.contains("://") {
                            addr.to_string()
                        } else {
                            format!("http://{addr}")
                        });
                    }
                    "http" => {
                        http_val = Some(if addr.contains("://") {
                            addr.to_string()
                        } else {
                            format!("http://{addr}")
                        });
                    }
                    _ => {}
                }
            }
        }
        return socks_val.or(https_val).or(http_val);
    }

    // Bare `host:port` (e.g. `127.0.0.1:7897`)
    Some(format!("http://{trimmed}"))
}

/// Detect active OS or environment proxy (Windows Internet Settings / macOS scutil / env vars).
pub fn detect_system_proxy() -> Option<String> {
    for var in [
        "ALL_PROXY",
        "all_proxy",
        "HTTPS_PROXY",
        "https_proxy",
        "HTTP_PROXY",
        "http_proxy",
    ] {
        if let Ok(val) = std::env::var(var) {
            if let Some(url) = parse_proxy_spec_to_url(&val) {
                return Some(url);
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(url) = detect_windows_system_proxy() {
            return Some(url);
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Some(url) = detect_macos_system_proxy() {
            return Some(url);
        }
    }

    None
}

#[cfg(target_os = "windows")]
fn detect_windows_system_proxy() -> Option<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const REG_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings";

    let enable_out = std::process::Command::new("reg")
        .args(["query", REG_KEY, "/v", "ProxyEnable"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    let enable_txt = String::from_utf8_lossy(&enable_out.stdout);
    let enabled = enable_txt.lines().any(|line| {
        let low = line.to_ascii_lowercase();
        low.contains("proxyenable") && (low.ends_with("0x1") || low.contains(" 0x1"))
    });
    if !enabled {
        return None;
    }

    let server_out = std::process::Command::new("reg")
        .args(["query", REG_KEY, "/v", "ProxyServer"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    let server_txt = String::from_utf8_lossy(&server_out.stdout);
    for line in server_txt.lines() {
        if line.to_ascii_lowercase().contains("proxyserver") {
            if let Some(idx) = line.find("REG_SZ") {
                let raw = line[idx + "REG_SZ".len()..].trim();
                if let Some(url) = parse_proxy_spec_to_url(raw) {
                    return Some(url);
                }
            }
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn detect_macos_system_proxy() -> Option<String> {
    let out = std::process::Command::new("scutil")
        .arg("--proxy")
        .output()
        .ok()?;
    let txt = String::from_utf8_lossy(&out.stdout);
    let mut map = std::collections::HashMap::<String, String>::new();
    for line in txt.lines() {
        if let Some((k, v)) = line.split_once(':') {
            map.insert(k.trim().to_string(), v.trim().to_string());
        }
    }
    if map.get("SOCKSEnable").map(|s| s == "1").unwrap_or(false) {
        if let (Some(h), Some(p)) = (map.get("SOCKSProxy"), map.get("SOCKSPort")) {
            return Some(format!("socks5://{h}:{p}"));
        }
    }
    if map.get("HTTPSEnable").map(|s| s == "1").unwrap_or(false) {
        if let (Some(h), Some(p)) = (map.get("HTTPSProxy"), map.get("HTTPSPort")) {
            return Some(format!("http://{h}:{p}"));
        }
    }
    if map.get("HTTPEnable").map(|s| s == "1").unwrap_or(false) {
        if let (Some(h), Some(p)) = (map.get("HTTPProxy"), map.get("HTTPPort")) {
            return Some(format!("http://{h}:{p}"));
        }
    }
    None
}

/// Unified async stream supporting Direct / SOCKS5 / HTTP CONNECT + Optional TLS.
#[derive(Debug)]
pub enum MailStream {
    Plain(TcpStream),
    Tls(Box<TlsStream<TcpStream>>),
}

impl MailStream {
    pub fn peer_addr_inner(&self) -> io::Result<SocketAddr> {
        match self {
            MailStream::Plain(s) => s.peer_addr(),
            MailStream::Tls(s) => s.get_ref().0.peer_addr(),
        }
    }
}

impl AsyncRead for MailStream {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        match self.get_mut() {
            MailStream::Plain(s) => Pin::new(s).poll_read(cx, buf),
            MailStream::Tls(s) => Pin::new(s).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for MailStream {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        match self.get_mut() {
            MailStream::Plain(s) => Pin::new(s).poll_write(cx, buf),
            MailStream::Tls(s) => Pin::new(s).poll_write(cx, buf),
        }
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        match self.get_mut() {
            MailStream::Plain(s) => Pin::new(s).poll_flush(cx),
            MailStream::Tls(s) => Pin::new(s).poll_flush(cx),
        }
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        match self.get_mut() {
            MailStream::Plain(s) => Pin::new(s).poll_shutdown(cx),
            MailStream::Tls(s) => Pin::new(s).poll_shutdown(cx),
        }
    }
}

impl AsyncTokioStream for MailStream {
    fn peer_addr(&self) -> io::Result<SocketAddr> {
        self.peer_addr_inner()
    }
}

pub async fn connect_tcp_with_proxy(
    target_host: &str,
    target_port: u16,
    proxy_url: Option<&str>,
) -> AppResult<TcpStream> {
    connect_tcp_with_proxy_timeout(
        target_host,
        target_port,
        proxy_url,
        Duration::from_secs(10),
    )
    .await
}

/// Read HTTP CONNECT response headers strictly until `\r\n\r\n` without over-reading
/// any subsequent tunneled protocol bytes (e.g. SMTP `220` or IMAP `* OK` greeting).
async fn read_http_connect_headers(stream: &mut TcpStream) -> AppResult<String> {
    let mut header_bytes = Vec::with_capacity(256);
    let mut byte = [0u8; 1];
    while header_bytes.len() < 8192 {
        let n = stream
            .read(&mut byte)
            .await
            .map_err(|e| AppError::Network(format!("HTTP CONNECT 响应读取失败: {e}")))?;
        if n == 0 {
            break;
        }
        header_bytes.push(byte[0]);
        if header_bytes.ends_with(b"\r\n\r\n") {
            break;
        }
    }
    Ok(String::from_utf8_lossy(&header_bytes).into_owned())
}

async fn dial_via_explicit_proxy(
    target_host: &str,
    target_port: u16,
    raw_proxy: &str,
    timeout: Duration,
) -> AppResult<TcpStream> {
    let normalized = parse_proxy_spec_to_url(raw_proxy)
        .ok_or_else(|| AppError::InvalidInput("代理 URL 不能为空".to_string()))?;
    let parsed = Url::parse(&normalized)
        .map_err(|e| AppError::InvalidInput(format!("代理 URL 无效 ({raw_proxy}): {e}")))?;
    let proxy_host = parsed
        .host_str()
        .ok_or_else(|| AppError::InvalidInput("代理缺少主机名".to_string()))?
        .to_string();
    let proxy_port = parsed
        .port_or_known_default()
        .ok_or_else(|| AppError::InvalidInput("代理缺少端口号".to_string()))?;

    let connect_fut = async {
        match parsed.scheme() {
            "socks5" | "socks5h" => {
                let stream = if !parsed.username().is_empty() {
                    let pass = parsed.password().unwrap_or("");
                    Socks5Stream::connect_with_password(
                        (proxy_host.as_str(), proxy_port),
                        (target_host, target_port),
                        parsed.username(),
                        pass,
                    )
                    .await
                    .map_err(|e| {
                        AppError::Network(format!(
                            "SOCKS5 认证代理连接失败 ({proxy_host}:{proxy_port}): {e}"
                        ))
                    })?
                } else {
                    Socks5Stream::connect((proxy_host.as_str(), proxy_port), (target_host, target_port))
                        .await
                        .map_err(|e| {
                            AppError::Network(format!(
                                "SOCKS5 代理连接失败 ({proxy_host}:{proxy_port}): {e}"
                            ))
                        })?
                };
                Ok(stream.into_inner())
            }
            "http" | "https" => {
                let mut stream = TcpStream::connect((proxy_host.as_str(), proxy_port))
                    .await
                    .map_err(|e| {
                        AppError::Network(format!(
                            "HTTP 代理连接失败 ({proxy_host}:{proxy_port}): {e}"
                        ))
                    })?;
                let mut req = format!(
                    "CONNECT {target_host}:{target_port} HTTP/1.1\r\nHost: {target_host}:{target_port}\r\nProxy-Connection: Keep-Alive\r\n"
                );
                if !parsed.username().is_empty() {
                    let creds = format!(
                        "{}:{}",
                        parsed.username(),
                        parsed.password().unwrap_or("")
                    );
                    req.push_str(&format!(
                        "Proxy-Authorization: Basic {}\r\n",
                        B64.encode(creds.as_bytes())
                    ));
                }
                req.push_str("\r\n");
                stream
                    .write_all(req.as_bytes())
                    .await
                    .map_err(|e| AppError::Network(format!("HTTP CONNECT 写入失败: {e}")))?;
                stream
                    .flush()
                    .await
                    .map_err(|e| AppError::Network(e.to_string()))?;

                let headers = read_http_connect_headers(&mut stream).await?;
                let status_line = headers.lines().next().unwrap_or("").trim();
                if !status_line.contains(" 200 ")
                    && !status_line.starts_with("HTTP/1.1 200")
                    && !status_line.starts_with("HTTP/1.0 200")
                {
                    return Err(AppError::Network(format!(
                        "HTTP 代理隧道拒绝连接 ({proxy_host}:{proxy_port}): {status_line}"
                    )));
                }
                Ok(stream)
            }
            other => Err(AppError::InvalidInput(format!(
                "不支持的代理协议 '{other}'，仅支持 socks5://、http:// 或 system"
            ))),
        }
    };

    tokio::time::timeout(timeout, connect_fut)
        .await
        .map_err(|_| {
            AppError::Network(format!(
                "经代理 {proxy_host}:{proxy_port} 连接 {target_host}:{target_port} 超时"
            ))
        })?
}

async fn dial_direct(
    target_host: &str,
    target_port: u16,
    timeout: Duration,
) -> AppResult<TcpStream> {
    tokio::time::timeout(timeout, TcpStream::connect((target_host, target_port)))
        .await
        .map_err(|_| AppError::Network(format!("直连 {target_host}:{target_port} 超时")))?
        .map_err(|e| AppError::Network(format!("直连 {target_host}:{target_port} 失败: {e}")))
}

pub async fn connect_tcp_with_proxy_timeout(
    target_host: &str,
    target_port: u16,
    proxy_url: Option<&str>,
    timeout: Duration,
) -> AppResult<TcpStream> {
    let trimmed_opt = proxy_url.map(str::trim).filter(|s| !s.is_empty());

    // Never auto-route loopback addresses through OS system proxy (preserves local tests).
    if is_loopback_host(target_host) {
        return match trimmed_opt {
            Some(raw) if !is_system_proxy_keyword(raw) => {
                dial_via_explicit_proxy(target_host, target_port, raw, timeout).await
            }
            _ => dial_direct(target_host, target_port, timeout).await,
        };
    }

    match trimmed_opt {
        Some(raw) if is_system_proxy_keyword(raw) => {
            if let Some(sys_proxy) = detect_system_proxy() {
                match dial_via_explicit_proxy(target_host, target_port, &sys_proxy, timeout).await {
                    Ok(stream) => Ok(stream),
                    Err(proxy_err) => dial_direct(target_host, target_port, timeout)
                        .await
                        .map_err(|_| proxy_err),
                }
            } else {
                dial_direct(target_host, target_port, timeout).await
            }
        }
        Some(raw) => {
            let was_bare = !raw.contains("://") && !raw.contains('=');
            match dial_via_explicit_proxy(target_host, target_port, raw, timeout).await {
                Ok(stream) => Ok(stream),
                Err(first_err) if was_bare => {
                    // Bare `host:port` tried HTTP CONNECT first; retry once as SOCKS5 if needed.
                    let socks_alt = format!("socks5://{raw}");
                    dial_via_explicit_proxy(target_host, target_port, &socks_alt, timeout)
                        .await
                        .map_err(|_| first_err)
                }
                Err(err) => Err(err),
            }
        }
        None => {
            if let Some(sys_proxy) = detect_system_proxy() {
                if is_proxy_preferred_host(target_host) {
                    // Overseas providers like Gmail: try detected OS system proxy first to avoid direct hang.
                    match dial_via_explicit_proxy(target_host, target_port, &sys_proxy, timeout).await {
                        Ok(stream) => Ok(stream),
                        Err(proxy_err) => dial_direct(target_host, target_port, timeout)
                            .await
                            .map_err(|_| proxy_err),
                    }
                } else {
                    match dial_direct(target_host, target_port, timeout).await {
                        Ok(stream) => Ok(stream),
                        Err(direct_err) => {
                            dial_via_explicit_proxy(target_host, target_port, &sys_proxy, timeout)
                                .await
                                .map_err(|_| direct_err)
                        }
                    }
                }
            } else {
                dial_direct(target_host, target_port, timeout).await
            }
        }
    }
}

pub async fn connect_tls_with_proxy(
    target_host: &str,
    target_port: u16,
    proxy_url: Option<&str>,
) -> AppResult<MailStream> {
    let tcp = connect_tcp_with_proxy(target_host, target_port, proxy_url).await?;
    let connector = TlsConnector::from(shared_tls_config());
    let server_name = rustls_pki_types::ServerName::try_from(target_host.to_string())
        .map_err(|e| AppError::InvalidInput(format!("TLS 主机名无效: {e}")))?;
    let tls = tokio::time::timeout(
        Duration::from_secs(15),
        connector.connect(server_name, tcp),
    )
    .await
    .map_err(|_| AppError::Network(format!("TLS 握手超时: {target_host}")))?
    .map_err(|e| AppError::Network(format!("TLS 握手失败 ({target_host}): {e}")))?;
    Ok(MailStream::Tls(Box::new(tls)))
}

pub async fn connect_tcp_direct(target_host: &str, target_port: u16) -> AppResult<TcpStream> {
    dial_direct(target_host, target_port, Duration::from_secs(10)).await
}

pub async fn connect_tls_direct(target_host: &str, target_port: u16) -> AppResult<MailStream> {
    let tcp = dial_direct(target_host, target_port, Duration::from_secs(10)).await?;
    let connector = TlsConnector::from(shared_tls_config());
    let server_name = rustls_pki_types::ServerName::try_from(target_host.to_string())
        .map_err(|e| AppError::InvalidInput(format!("TLS 主机名无效: {e}")))?;
    let tls = tokio::time::timeout(
        Duration::from_secs(10),
        connector.connect(server_name, tcp),
    )
    .await
    .map_err(|_| AppError::Network(format!("直连 TLS 握手超时: {target_host}")))?
    .map_err(|e| AppError::Network(format!("直连 TLS 握手失败 ({target_host}): {e}")))?;
    Ok(MailStream::Tls(Box::new(tls)))
}

pub fn normalize_proxy_url_for_reqwest(raw_proxy: &str) -> String {
    let trimmed = raw_proxy.trim();
    let normalized = parse_proxy_spec_to_url(trimmed).unwrap_or_else(|| trimmed.to_string());
    if let Some(rest) = normalized.strip_prefix("socks5://") {
        format!("socks5h://{rest}")
    } else if let Some(rest) = normalized.strip_prefix("socks4://") {
        format!("socks4a://{rest}")
    } else {
        normalized
    }
}

pub fn apply_proxy_to_reqwest_builder(
    mut builder: reqwest::ClientBuilder,
    proxy_url: Option<&str>,
) -> AppResult<reqwest::ClientBuilder> {
    if let Some(raw_proxy) = proxy_url.map(str::trim).filter(|s| !s.is_empty()) {
        if is_system_proxy_keyword(raw_proxy) {
            if let Some(sys_proxy) = detect_system_proxy() {
                let normalized = normalize_proxy_url_for_reqwest(&sys_proxy);
                let proxy = reqwest::Proxy::all(&normalized)
                    .map_err(|e| AppError::InvalidInput(format!("Reqwest 系统代理配置无效: {e}")))?;
                builder = builder.proxy(proxy);
            }
            return Ok(builder);
        }
        let normalized = normalize_proxy_url_for_reqwest(raw_proxy);
        let proxy = reqwest::Proxy::all(&normalized)
            .map_err(|e| AppError::InvalidInput(format!("Reqwest 代理配置无效: {e}")))?;
        builder = builder.proxy(proxy);
    }
    Ok(builder)
}

pub fn build_reqwest_client(proxy_url: Option<&str>, timeout_secs: u64) -> AppResult<reqwest::Client> {
    let builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .redirect(reqwest::redirect::Policy::none());
    let builder = apply_proxy_to_reqwest_builder(builder, proxy_url)?;

    builder
        .build()
        .map_err(|e| AppError::Network(format!("创建 HTTP 客户端失败: {e}")))
}
