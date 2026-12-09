use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use lettre::transport::smtp::client::AsyncTokioStream;
use std::io;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::{Arc, OnceLock};
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader, ReadBuf};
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

pub async fn connect_tcp_with_proxy_timeout(
    target_host: &str,
    target_port: u16,
    proxy_url: Option<&str>,
    timeout: Duration,
) -> AppResult<TcpStream> {
    let connect_fut = async {
        match proxy_url.map(str::trim).filter(|s| !s.is_empty()) {
            None => TcpStream::connect((target_host, target_port))
                .await
                .map_err(|e| AppError::Network(format!("直连 {target_host}:{target_port} 失败: {e}"))),
            Some(raw_proxy) => {
                let parsed = Url::parse(raw_proxy)
                    .map_err(|e| AppError::InvalidInput(format!("代理 URL 无效: {e}")))?;
                let proxy_host = parsed
                    .host_str()
                    .ok_or_else(|| AppError::InvalidInput("代理缺少主机名".to_string()))?;
                let proxy_port = parsed.port_or_known_default().ok_or_else(|| {
                    AppError::InvalidInput("代理缺少端口号".to_string())
                })?;

                match parsed.scheme() {
                    "socks5" | "socks5h" => {
                        let stream = if !parsed.username().is_empty() {
                            let pass = parsed.password().unwrap_or("");
                            Socks5Stream::connect_with_password(
                                (proxy_host, proxy_port),
                                (target_host, target_port),
                                parsed.username(),
                                pass,
                            )
                            .await
                            .map_err(|e| AppError::Network(format!("SOCKS5 认证代理连接失败: {e}")))?
                        } else {
                            Socks5Stream::connect((proxy_host, proxy_port), (target_host, target_port))
                                .await
                                .map_err(|e| AppError::Network(format!("SOCKS5 代理连接失败: {e}")))?
                        };
                        Ok(stream.into_inner())
                    }
                    "http" | "https" => {
                        let mut stream = TcpStream::connect((proxy_host, proxy_port))
                            .await
                            .map_err(|e| AppError::Network(format!("HTTP 代理连接失败: {e}")))?;
                        let mut req = format!(
                            "CONNECT {target_host}:{target_port} HTTP/1.1\r\nHost: {target_host}:{target_port}\r\n"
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

                        let mut reader = BufReader::new(&mut stream);
                        let mut status_line = String::new();
                        reader
                            .read_line(&mut status_line)
                            .await
                            .map_err(|e| AppError::Network(format!("HTTP CONNECT 响应读取失败: {e}")))?;
                        if !status_line.contains(" 200 ") && !status_line.starts_with("HTTP/1.1 200") && !status_line.starts_with("HTTP/1.0 200") {
                            return Err(AppError::Network(format!(
                                "HTTP 代理隧道拒绝连接: {}",
                                status_line.trim()
                            )));
                        }
                        loop {
                            let mut line = String::new();
                            reader
                                .read_line(&mut line)
                                .await
                                .map_err(|e| AppError::Network(e.to_string()))?;
                            if line == "\r\n" || line.is_empty() {
                                break;
                            }
                        }
                        Ok(stream)
                    }
                    other => Err(AppError::InvalidInput(format!(
                        "不支持的代理协议 '{other}'，仅支持 socks5:// 或 http://"
                    ))),
                }
            }
        }
    };

    tokio::time::timeout(timeout, connect_fut)
        .await
        .map_err(|_| AppError::Network(format!("连接 {target_host}:{target_port} 超时")))?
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

pub fn normalize_proxy_url_for_reqwest(raw_proxy: &str) -> String {
    let trimmed = raw_proxy.trim();
    if let Some(rest) = trimmed.strip_prefix("socks5://") {
        format!("socks5h://{rest}")
    } else if let Some(rest) = trimmed.strip_prefix("socks4://") {
        format!("socks4a://{rest}")
    } else {
        trimmed.to_string()
    }
}

pub fn apply_proxy_to_reqwest_builder(
    mut builder: reqwest::ClientBuilder,
    proxy_url: Option<&str>,
) -> AppResult<reqwest::ClientBuilder> {
    if let Some(raw_proxy) = proxy_url.map(str::trim).filter(|s| !s.is_empty()) {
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
