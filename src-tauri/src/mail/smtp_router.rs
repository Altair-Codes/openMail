use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use lettre::message::{header::ContentType, Attachment, Mailbox, MultiPart};
use lettre::transport::smtp::authentication::{Credentials, Mechanism};
use lettre::transport::smtp::client::{AsyncSmtpConnection, TlsParameters};
use lettre::transport::smtp::extension::ClientId;
use lettre::{Address, Message};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::sync::mpsc;
use tracing::{info, warn};

use crate::auth::oauth_gmail::ensure_valid_access_token;
use crate::db::repo::{NewMessageRecord, PendingOutboxRow};
use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::mail::imap_client::open_imap_session;
use crate::mail::proxy_dial::{
    build_reqwest_client, connect_tcp_direct, connect_tcp_with_proxy, connect_tls_direct,
    connect_tls_with_proxy, detect_system_proxy, is_loopback_host, normalize_app_password,
    shared_tls_config,
};
use crate::models::{
    AccountSummary, EmailParticipant, NewMessagesEventPayload, OutboxDeliveryEventPayload,
};
use crate::security::file_crypto::FileCrypto;
use crate::security::vault::VaultStore;

const MAX_OUTBOX_RETRIES: i64 = 3;

#[derive(Clone)]
pub struct OutboxRouter {
    db: Database,
    vault: Arc<dyn VaultStore>,
    app_handle: Option<AppHandle>,
    file_crypto: Option<FileCrypto>,
    bodies_dir: Option<PathBuf>,
    wake_tx: mpsc::UnboundedSender<()>,
}

impl OutboxRouter {
    pub fn spawn(
        db: Database,
        vault: Arc<dyn VaultStore>,
        app_handle: Option<AppHandle>,
    ) -> Self {
        Self::spawn_with_cache(db, vault, app_handle, None, None)
    }

    pub fn spawn_with_cache(
        db: Database,
        vault: Arc<dyn VaultStore>,
        app_handle: Option<AppHandle>,
        file_crypto: Option<FileCrypto>,
        bodies_dir: Option<PathBuf>,
    ) -> Self {
        let (wake_tx, mut wake_rx) = mpsc::unbounded_channel::<()>();
        let router = Self {
            db: db.clone(),
            vault: vault.clone(),
            app_handle: app_handle.clone(),
            file_crypto,
            bodies_dir,
            wake_tx,
        };

        let worker = router.clone();
        let fut = async move {
            let _ = worker.db.reset_interrupted_sending_outbox();
            loop {
                worker.process_pending_once().await;
                tokio::select! {
                    _ = wake_rx.recv() => {}
                    _ = tokio::time::sleep(Duration::from_secs(30)) => {}
                }
            }
        };
        if tokio::runtime::Handle::try_current().is_ok() {
            tokio::spawn(fut);
        } else {
            tauri::async_runtime::spawn(fut);
        }

        router
    }

    pub fn notify_new_outbox(&self) {
        let _ = self.wake_tx.send(());
    }

    pub fn wake_sender(&self) -> mpsc::UnboundedSender<()> {
        self.wake_tx.clone()
    }

    fn emit_result(&self, item: &PendingOutboxRow, status: &str, retry_count: i64, error: Option<&str>) {
        if let Some(app) = &self.app_handle {
            let _ = app.emit(
                "outbox:delivery_result",
                OutboxDeliveryEventPayload {
                    outbox_id: item.id.clone(),
                    account_id: item.account_id.clone(),
                    status: status.to_string(),
                    retry_count,
                    error: error.map(|s| s.to_string()),
                },
            );
        }
    }

    pub async fn process_pending_once(&self) {
        let Ok(items) = self.db.list_pending_outbox() else {
            return;
        };
        for item in items {
            let _ = self
                .db
                .update_outbox_status(&item.id, "sending", item.retry_count, None);
            match self.deliver_item(&item).await {
                Ok(()) => {
                    let _ = self
                        .db
                        .update_outbox_status(&item.id, "sent", item.retry_count, None);
                    self.emit_result(&item, "sent", item.retry_count, None);
                    if let Some(app) = &self.app_handle {
                        let _ = app.emit(
                            "mail:new_messages",
                            NewMessagesEventPayload {
                                account_id: item.account_id.clone(),
                                folder_role: "sent".to_string(),
                                added_count: 1,
                            },
                        );
                    }
                }
                Err(err) => {
                    let is_invalid = matches!(err, AppError::InvalidInput(_));
                    let next_retry = if is_invalid {
                        MAX_OUTBOX_RETRIES
                    } else {
                        item.retry_count + 1
                    };
                    let err_str = err.to_string();
                    warn!("Outbox {} delivery failed (try {}/{}): {}", item.id, next_retry, MAX_OUTBOX_RETRIES, err_str);
                    let _ = self
                        .db
                        .update_outbox_status(&item.id, "failed", next_retry, Some(&err_str));
                    self.emit_result(&item, "failed", next_retry, Some(&err_str));
                }
            }
        }
    }

    pub async fn deliver_item(&self, item: &PendingOutboxRow) -> AppResult<()> {
        let account = self.db.get_account(&item.account_id)?;
        let (email_msg, raw_rfc822, msg_id_header) = build_mime_message(&account, item)?;

        let mut sent_via_api = false;
        match connect_and_auth_smtp(&account, &self.vault).await {
            Ok(mut conn) => {
                conn.send(email_msg.envelope(), &raw_rfc822)
                    .await
                    .map_err(|e| AppError::MailProtocol(format!("SMTP 发信失败: {e}")))?;
                let _ = conn.quit().await;
            }
            Err(smtp_err)
                if account.provider.eq_ignore_ascii_case("gmail")
                    && account.auth_type.eq_ignore_ascii_case("oauth2") =>
            {
                warn!(
                    "Gmail SMTP failed for {}, falling back to HTTPS 443 Gmail API: {}",
                    account.email, smtp_err
                );
                send_via_gmail_https_api(&account, &self.vault, &raw_rfc822).await?;
                sent_via_api = true;
            }
            Err(smtp_err) => return Err(smtp_err),
        }

        // Persist an optimistic local copy in "sent" immediately so users see it without waiting for IMAP sync
        self.record_local_sent_copy(&account, item, msg_id_header.as_deref());

        if account.auto_append_sent && !sent_via_api {
            if let Err(err) = ensure_sent_appended(
                &account,
                &self.vault,
                &self.db,
                &raw_rfc822,
                msg_id_header.as_deref(),
            )
            .await
            {
                warn!(
                    "auto_append_sent fallback warning for {}: {}",
                    account.email, err
                );
            }
        }

        Ok(())
    }

    fn record_local_sent_copy(
        &self,
        account: &AccountSummary,
        item: &PendingOutboxRow,
        msg_id_header: Option<&str>,
    ) {
        let now_ts = chrono::Utc::now().timestamp();
        let temp_uid = -(chrono::Utc::now().timestamp_millis().abs().max(1));
        let local_id = format!("sent-local-{}", item.id);
        let body_html_path = match (&self.file_crypto, &self.bodies_dir) {
            (Some(crypto), Some(dir)) => {
                let path = dir.join(format!("{local_id}.enc"));
                match crypto.write_encrypted_file(&path, item.body_html.as_bytes()) {
                    Ok(()) => Some(path.to_string_lossy().to_string()),
                    Err(err) => {
                        warn!("加密写入本地已发送正文缓存失败: {err}");
                        None
                    }
                }
            }
            _ => None,
        };
        let plain = strip_html(&item.body_html);
        let snippet: String = plain.chars().take(120).collect();
        let recipients: Vec<EmailParticipant> = item
            .to
            .iter()
            .chain(item.cc.iter())
            .map(|e| EmailParticipant {
                name: None,
                email: e.trim().to_string(),
            })
            .collect();

        let rec = NewMessageRecord {
            id: local_id,
            account_id: account.id.clone(),
            folder_role: "sent".to_string(),
            uid: temp_uid,
            message_id: msg_id_header.map(|s| s.to_string()),
            thread_id: item.in_reply_to.clone(),
            category: "primary".to_string(),
            sender_name: if account.display_name.trim().is_empty() {
                None
            } else {
                Some(account.display_name.clone())
            },
            sender_email: account.email.clone(),
            recipients,
            subject: item.subject.clone(),
            snippet,
            body_text: plain,
            body_html_path,
            received_at: now_ts,
            is_unread: false,
            is_flagged: false,
            attachments: Vec::new(),
        };
        if let Err(err) = self.db.upsert_message(&rec) {
            warn!("写入本地已发送占位邮件失败: {err}");
        }
    }
}

fn parse_recipient_mailbox(raw: &str, label: &str) -> AppResult<Mailbox> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput(format!("{label}地址不能为空")));
    }
    if let Ok(addr) = trimmed.parse::<Address>() {
        return Ok(Mailbox::new(None, addr));
    }
    if let Ok(mb) = trimmed.parse::<Mailbox>() {
        return Ok(mb);
    }
    if let (Some(lt), Some(gt)) = (trimmed.rfind('<'), trimmed.rfind('>')) {
        if gt > lt {
            let name_part = trimmed[..lt].trim().trim_matches('"').trim();
            let addr_part = trimmed[lt + 1..gt].trim();
            let addr: Address = addr_part
                .parse()
                .map_err(|e| AppError::InvalidInput(format!("{label} '{trimmed}' 无效: {e}")))?;
            let name_opt = if name_part.is_empty() || name_part.eq_ignore_ascii_case(addr_part) {
                None
            } else {
                Some(name_part.to_string())
            };
            return Ok(Mailbox::new(name_opt, addr));
        }
    }
    Err(AppError::InvalidInput(format!("{label} '{trimmed}' 格式无效")))
}

pub fn build_mime_message(
    account: &AccountSummary,
    item: &PendingOutboxRow,
) -> AppResult<(Message, Vec<u8>, Option<String>)> {
    let clean_email = account.email.trim();
    let from_addr: Address = clean_email
        .parse()
        .map_err(|e| AppError::InvalidInput(format!("发件人地址格式无效: {e}")))?;
    let clean_name = account.display_name.trim();
    let from_name = if clean_name.is_empty() || clean_name.eq_ignore_ascii_case(clean_email) {
        None
    } else {
        Some(clean_name.to_string())
    };
    let from_mb = Mailbox::new(from_name, from_addr);

    let msg_id = format!("<{}@{}>", uuid::Uuid::new_v4().simple(), clean_email.split('@').nth(1).unwrap_or("openmail.local"));
    let mut builder = Message::builder()
        .from(from_mb)
        .message_id(Some(msg_id.clone()))
        .subject(&item.subject);

    if let Some(reply_to) = item.in_reply_to.as_ref().filter(|s| !s.is_empty()) {
        builder = builder.in_reply_to(reply_to.clone());
    }

    for to_addr in &item.to {
        let mb = parse_recipient_mailbox(to_addr, "收件人")?;
        builder = builder.to(mb);
    }
    for cc_addr in &item.cc {
        let mb = parse_recipient_mailbox(cc_addr, "抄送地址")?;
        builder = builder.cc(mb);
    }

    let plain_body = strip_html(&item.body_html);
    let alt_part = MultiPart::alternative_plain_html(plain_body, item.body_html.clone());

    let message = if item.attachments.is_empty() {
        builder
            .multipart(alt_part)
            .map_err(|e| AppError::MailProtocol(format!("组装邮件失败: {e}")))?
    } else {
        let mut mixed = MultiPart::mixed().multipart(alt_part);
        for att in &item.attachments {
            let path = std::path::Path::new(&att.path);
            if path.exists() {
                let bytes = std::fs::read(path)?;
                let ct = ContentType::parse(&att.mime_type)
                    .unwrap_or(ContentType::parse("application/octet-stream").unwrap());
                mixed = mixed.singlepart(Attachment::new(att.filename.clone()).body(bytes, ct));
            }
        }
        builder
            .multipart(mixed)
            .map_err(|e| AppError::MailProtocol(format!("组装附件邮件失败: {e}")))?
    };

    let formatted = message.formatted();
    Ok((message, formatted, Some(msg_id)))
}

const SMTP_PROXY_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(6);
const SMTP_DIRECT_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);

fn format_gmail_smtp_blocked_error(account: &AccountSummary, detail: &str) -> AppError {
    if account.smtp_host.eq_ignore_ascii_case("smtp.gmail.com") {
        AppError::Network(format!(
            "Gmail SMTP 发信连接失败（代理与直连 587/465 均超时或被中断）。当前代理节点大概率拦截了出站 SMTP 端口，且直连路由也未能到达 Gmail SMTP。建议在代理客户端切换允许 SMTP 的节点（或开启系统 TUN/全局直连路由分流 smtp.gmail.com）后重试。（原始详情：{detail}）"
        ))
    } else {
        AppError::Network(detail.to_string())
    }
}

async fn connect_smtp_channel(
    host: &str,
    port: u16,
    proxy_url: Option<&str>,
    force_direct: bool,
    timeout: Duration,
    hello: &ClientId,
) -> AppResult<AsyncSmtpConnection> {
    if port == 465 {
        let tls_stream = if force_direct {
            connect_tls_direct(host, port).await?
        } else {
            connect_tls_with_proxy(host, port, proxy_url).await?
        };
        tokio::time::timeout(
            timeout,
            AsyncSmtpConnection::connect_with_transport(Box::new(tls_stream), hello),
        )
        .await
        .map_err(|_| AppError::Network("SMTP SSL (465) 握手读取超时".to_string()))?
        .map_err(|e| AppError::MailProtocol(format!("SMTP SSL (465) 握手失败: {e}")))
    } else {
        let tcp = if force_direct {
            connect_tcp_direct(host, port).await?
        } else {
            connect_tcp_with_proxy(host, port, proxy_url).await?
        };
        let mut c = tokio::time::timeout(
            timeout,
            AsyncSmtpConnection::connect_with_transport(
                Box::new(crate::mail::proxy_dial::MailStream::Plain(tcp)),
                hello,
            ),
        )
        .await
        .map_err(|_| AppError::Network("SMTP EHLO 握手读取超时".to_string()))?
        .map_err(|e| AppError::MailProtocol(format!("SMTP EHLO 失败: {e}")))?;
        let tls_params = TlsParameters::new_rustls(host.to_string())
            .map_err(|e| AppError::Network(format!("构建 STARTTLS 参数失败: {e}")))?;
        tokio::time::timeout(timeout, c.starttls(tls_params, hello))
            .await
            .map_err(|_| AppError::Network("SMTP STARTTLS 升级超时".to_string()))?
            .map_err(|e| AppError::MailProtocol(format!("SMTP STARTTLS 升级失败: {e}")))?;
        Ok(c)
    }
}

async fn connect_and_auth_smtp(
    account: &AccountSummary,
    vault: &Arc<dyn VaultStore>,
) -> AppResult<AsyncSmtpConnection> {
    // Ensure rustls default CryptoProvider is installed before any STARTTLS upgrade.
    let _ = shared_tls_config();

    let hello = ClientId::Domain("openmail.local".to_string());
    let is_loopback_plain = is_loopback_host(&account.smtp_host)
        && account.smtp_port != 465
        && account.smtp_port != 587;

    let mut conn = if is_loopback_plain {
        let tcp = connect_tcp_with_proxy(
            &account.smtp_host,
            account.smtp_port,
            account.proxy_url.as_deref(),
        )
        .await?;
        tokio::time::timeout(
            SMTP_DIRECT_HANDSHAKE_TIMEOUT,
            AsyncSmtpConnection::connect_with_transport(
                Box::new(crate::mail::proxy_dial::MailStream::Plain(tcp)),
                &hello,
            ),
        )
        .await
        .map_err(|_| AppError::Network("连接本地测试 SMTP 超时".to_string()))?
        .map_err(|e| AppError::MailProtocol(format!("连接本地测试 SMTP 失败: {e}")))?
    } else {
        let host = account.smtp_host.as_str();
        let port = account.smtp_port;
        let is_gmail = host.eq_ignore_ascii_case("smtp.gmail.com");
        let has_explicit_proxy = account
            .proxy_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_some();
        let has_any_proxy = has_explicit_proxy || detect_system_proxy().is_some();
        let primary_timeout = if has_any_proxy {
            SMTP_PROXY_HANDSHAKE_TIMEOUT
        } else {
            SMTP_DIRECT_HANDSHAKE_TIMEOUT
        };

        match connect_smtp_channel(
            host,
            port,
            account.proxy_url.as_deref(),
            false,
            primary_timeout,
            &hello,
        )
        .await
        {
            Ok(c) => c,
            Err(first_err) if is_gmail => {
                let mut trace = vec![format!("首选{port}: {first_err}")];
                let mut recovered: Option<AsyncSmtpConnection> = None;

                // Many proxy nodes block outbound SMTP 587/465 while direct/TUN routing reaches smtp.gmail.com cleanly
                if has_any_proxy {
                    match connect_smtp_channel(
                        host,
                        465,
                        None,
                        true,
                        SMTP_DIRECT_HANDSHAKE_TIMEOUT,
                        &hello,
                    )
                    .await
                    {
                        Ok(c) => {
                            info!("Gmail SMTP recovered via direct SSL 465 for {}", account.email);
                            recovered = Some(c);
                        }
                        Err(e) => trace.push(format!("直连465: {e}")),
                    }
                }

                if recovered.is_none() && port != 465 {
                    match connect_smtp_channel(
                        host,
                        465,
                        account.proxy_url.as_deref(),
                        !has_any_proxy,
                        primary_timeout,
                        &hello,
                    )
                    .await
                    {
                        Ok(c) => {
                            info!("Gmail SMTP recovered via fallback 465 for {}", account.email);
                            recovered = Some(c);
                        }
                        Err(e) => trace.push(format!("回退465: {e}")),
                    }
                }

                if recovered.is_none() && has_any_proxy {
                    match connect_smtp_channel(
                        host,
                        587,
                        None,
                        true,
                        SMTP_DIRECT_HANDSHAKE_TIMEOUT,
                        &hello,
                    )
                    .await
                    {
                        Ok(c) => {
                            info!("Gmail SMTP recovered via direct STARTTLS 587 for {}", account.email);
                            recovered = Some(c);
                        }
                        Err(e) => trace.push(format!("直连587: {e}")),
                    }
                }

                match recovered {
                    Some(c) => c,
                    None => {
                        return Err(format_gmail_smtp_blocked_error(
                            account,
                            &trace.join(" | "),
                        ));
                    }
                }
            }
            Err(first_err) if has_explicit_proxy => {
                match connect_smtp_channel(
                    host,
                    port,
                    None,
                    true,
                    SMTP_DIRECT_HANDSHAKE_TIMEOUT,
                    &hello,
                )
                .await
                {
                    Ok(c) => {
                        info!("SMTP recovered via direct fallback for {} ({host}:{port})", account.email);
                        c
                    }
                    Err(_) => return Err(first_err),
                }
            }
            Err(err) => return Err(err),
        }
    };

    if account.auth_type == "oauth2" {
        let (access_token, _) =
            ensure_valid_access_token(vault, &account.id, account.proxy_url.as_deref()).await?;
        let creds = Credentials::new(account.email.clone(), access_token);
        conn.auth(&[Mechanism::Xoauth2], &creds)
            .await
            .map_err(|e| AppError::MailProtocol(format!("SMTP XOAUTH2 认证失败: {e}")))?;
    } else {
        let secret = vault.load_account_secret(&account.id)?;
        let raw_password = secret
            .password
            .clone()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::NotFound("SMTP 授权码缺失".to_string()))?;
        let password = normalize_app_password(&account.provider, &account.smtp_host, &raw_password);
        let creds = Credentials::new(account.email.clone(), password);
        conn.auth(&[Mechanism::Plain, Mechanism::Login], &creds)
            .await
            .map_err(|e| AppError::MailProtocol(format!("SMTP 登录认证失败: {e}")))?;
    }

    Ok(conn)
}

async fn send_via_gmail_https_api(
    account: &AccountSummary,
    vault: &Arc<dyn VaultStore>,
    raw_rfc822: &[u8],
) -> AppResult<()> {
    let (access_token, _) =
        ensure_valid_access_token(vault, &account.id, account.proxy_url.as_deref()).await?;
    let client = build_reqwest_client(account.proxy_url.as_deref(), 25)?;
    let encoded_raw = URL_SAFE_NO_PAD.encode(raw_rfc822);
    let body = serde_json::json!({ "raw": encoded_raw });
    let resp = client
        .post("https://gmail.googleapis.com/gmail/v1/users/me/messages/send")
        .bearer_auth(access_token)
        .json(&body)
        .send()
        .await
        .map_err(|e| AppError::Network(format!("Gmail API (HTTPS 443) 发信请求失败: {e}")))?;
    let status = resp.status();
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(AppError::MailProtocol(format!(
            "Gmail API 发信失败 (HTTP {}): {}",
            status.as_u16(),
            text.chars().take(240).collect::<String>()
        )));
    }
    Ok(())
}

async fn probe_gmail_https_api(
    account: &AccountSummary,
    vault: &Arc<dyn VaultStore>,
) -> AppResult<()> {
    let (access_token, _) =
        ensure_valid_access_token(vault, &account.id, account.proxy_url.as_deref()).await?;
    let client = build_reqwest_client(account.proxy_url.as_deref(), 15)?;
    let resp = client
        .get("https://gmail.googleapis.com/gmail/v1/users/me/profile")
        .bearer_auth(access_token)
        .send()
        .await
        .map_err(|e| AppError::Network(format!("Gmail API (HTTPS 443) 探活失败: {e}")))?;
    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        return Err(AppError::MailProtocol(format!(
            "Gmail API 探活返回异常 HTTP {status}"
        )));
    }
    Ok(())
}

pub async fn probe_smtp_auth(account: &AccountSummary, vault: &Arc<dyn VaultStore>) -> AppResult<()> {
    match connect_and_auth_smtp(account, vault).await {
        Ok(mut conn) => {
            let _ = conn.quit().await;
            Ok(())
        }
        Err(smtp_err)
            if account.provider.eq_ignore_ascii_case("gmail")
                && account.auth_type.eq_ignore_ascii_case("oauth2") =>
        {
            probe_gmail_https_api(account, vault)
                .await
                .map_err(|_| smtp_err)
        }
        Err(err) => Err(err),
    }
}

/// When `auto_append_sent = true` (e.g. 163 / QQ), checks if the sent folder
/// already contains the Message-ID; if missing, performs IMAP APPEND.
pub async fn ensure_sent_appended(
    account: &AccountSummary,
    vault: &Arc<dyn VaultStore>,
    db: &Database,
    raw_rfc822: &[u8],
    message_id: Option<&str>,
) -> AppResult<()> {
    let sent_mailbox = db
        .get_folder_remote_name(&account.id, "sent")?
        .unwrap_or_else(|| "Sent".to_string());

    let (mut session, _) = open_imap_session(account, vault).await?;
    session
        .select(&sent_mailbox)
        .await
        .map_err(|e| AppError::MailProtocol(format!("选择已发送文件夹 '{sent_mailbox}' 失败: {e}")))?;

    let mut already_exists = false;
    if let Some(msgid) = message_id {
        let clean = msgid.trim_matches(|c| c == '<' || c == '>');
        if let Ok(found) = session
            .uid_search(format!("HEADER Message-ID \"{clean}\""))
            .await
        {
            already_exists = !found.is_empty();
        }
    }

    if !already_exists {
        info!("Appending sent message to {}:{}", account.email, sent_mailbox);
        session
            .append(&sent_mailbox, Some("(\\Seen)"), None, raw_rfc822)
            .await
            .map_err(|e| AppError::MailProtocol(format!("IMAP APPEND 已发送失败: {e}")))?;
    }

    let _ = session.logout().await;
    Ok(())
}

fn strip_html(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut in_tag = false;
    for ch in html.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                out.push(' ');
            }
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_account(display_name: &str, email: &str) -> AccountSummary {
        AccountSummary {
            id: "acc-test".to_string(),
            display_name: display_name.to_string(),
            email: email.to_string(),
            provider: "gmail".to_string(),
            auth_type: "app_password".to_string(),
            imap_host: "imap.gmail.com".to_string(),
            imap_port: 993,
            smtp_host: "smtp.gmail.com".to_string(),
            smtp_port: 465,
            proxy_url: None,
            auto_append_sent: false,
            signature: "Sent from openMail".to_string(),
            color_hex: "#007aff".to_string(),
            sync_status: "online".to_string(),
            last_sync_at: None,
            unread_count: 0,
            status_detail: None,
        }
    }

    #[test]
    fn builds_mime_when_display_name_is_email_or_cjk_with_parens() {
        let item = PendingOutboxRow {
            id: "out-1".to_string(),
            account_id: "acc-test".to_string(),
            to: vec!["13069567633@163.com".to_string()],
            cc: vec!["测试用户 <user@example.com>".to_string()],
            subject: "测试主题".to_string(),
            body_html: "<p>你好</p>".to_string(),
            attachments: vec![],
            in_reply_to: None,
            retry_count: 0,
        };

        let acc_email_name = sample_account("song13069567633@gmail.com", "song13069567633@gmail.com");
        let (_, raw1, _) = build_mime_message(&acc_email_name, &item).unwrap();
        let text1 = String::from_utf8_lossy(&raw1);
        assert!(text1.contains("From: song13069567633@gmail.com"));

        let acc_cjk = sample_account("宋小华 (工作)", "song13069567633@gmail.com");
        let (_, raw2, _) = build_mime_message(&acc_cjk, &item).unwrap();
        assert!(!raw2.is_empty());
    }
}
