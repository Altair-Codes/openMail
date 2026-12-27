use async_imap::types::Flag;
use async_imap::{Authenticator, Client, Session};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use futures::TryStreamExt;
use mail_parser::{Mailbox, MessageParser};
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::auth::oauth_gmail::ensure_valid_access_token;
use crate::db::repo::{NewAttachmentRecord, NewMessageRecord};
use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::mail::classifier::classify_message;
use crate::mail::diagnostics::{diagnose_health_error, diagnose_smtp_health_error};
use crate::mail::presets::map_imap_folder_role;
use crate::mail::proxy_dial::{
    connect_tcp_with_proxy, connect_tls_with_proxy, normalize_app_password, MailStream,
};
use crate::models::{AccountSummary, EmailParticipant, HealthReport};
use crate::security::file_crypto::FileCrypto;
use crate::security::vault::VaultStore;

pub type ImapSession = Session<MailStream>;

const IMAP_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);

struct XOAuth2Auth {
    user: String,
    access_token: String,
}

impl Authenticator for &XOAuth2Auth {
    type Response = String;

    fn process(&mut self, _challenge: &[u8]) -> Self::Response {
        format!("user={}\x01auth=Bearer {}\x01\x01", self.user, self.access_token)
    }
}

pub fn should_send_imap_id(account: &AccountSummary) -> bool {
    let host_low = account.imap_host.to_ascii_lowercase();
    account.provider == "netease163"
        || host_low.contains("163.com")
        || host_low.contains("126.com")
        || host_low.contains("yeah.net")
}

pub async fn open_imap_session(
    account: &AccountSummary,
    vault: &Arc<dyn VaultStore>,
) -> AppResult<(ImapSession, bool)> {
    let stream = if (account.imap_host == "127.0.0.1" || account.imap_host == "localhost")
        && account.imap_port != 993
    {
        let tcp = connect_tcp_with_proxy(
            &account.imap_host,
            account.imap_port,
            account.proxy_url.as_deref(),
        )
        .await?;
        MailStream::Plain(tcp)
    } else {
        connect_tls_with_proxy(
            &account.imap_host,
            account.imap_port,
            account.proxy_url.as_deref(),
        )
        .await?
    };

    let mut client = Client::new(stream);
    let _greeting = tokio::time::timeout(IMAP_HANDSHAKE_TIMEOUT, client.read_response())
        .await
        .map_err(|_| AppError::Network("读取 IMAP 问候超时".to_string()))?
        .map_err(|e| AppError::Network(format!("读取 IMAP 问候失败: {e}")))?
        .ok_or_else(|| AppError::Network("IMAP 连接意外关闭".to_string()))?;

    let mut session = if account.auth_type == "oauth2" {
        let (access_token, _) =
            ensure_valid_access_token(vault, &account.id, account.proxy_url.as_deref()).await?;
        let auth = XOAuth2Auth {
            user: account.email.clone(),
            access_token,
        };
        tokio::time::timeout(IMAP_HANDSHAKE_TIMEOUT, client.authenticate("XOAUTH2", &auth))
            .await
            .map_err(|_| AppError::Network("IMAP XOAUTH2 握手超时".to_string()))?
            .map_err(|(e, _)| classify_xoauth2_error(&e.to_string()))?
    } else {
        let secret = vault.load_account_secret(&account.id)?;
        let raw_password = secret
            .password
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::NotFound("账号授权码缺失".to_string()))?;
        let password = normalize_app_password(&account.provider, &account.imap_host, raw_password);
        tokio::time::timeout(
            IMAP_HANDSHAKE_TIMEOUT,
            client.login(&account.email, &password),
        )
        .await
        .map_err(|_| AppError::Network("IMAP 登录超时".to_string()))?
        .map_err(|(e, _)| classify_imap_login_error(&e.to_string()))?
    };

    let mut imap_id_sent = false;
    if should_send_imap_id(account) {
        // RFC 2971 IMAP ID required by NetEase 163/126 before SELECT/FETCH
        tokio::time::timeout(
            IMAP_HANDSHAKE_TIMEOUT,
            session.id([
                ("name", Some("openMail")),
                ("version", Some(env!("CARGO_PKG_VERSION"))),
                ("vendor", Some("openMail")),
                ("contact", Some("support@openmail.local")),
            ]),
        )
        .await
        .map_err(|_| AppError::Network("发送 163 IMAP ID 握手超时".to_string()))?
        .map_err(|e| AppError::MailProtocol(format!("发送 163 IMAP ID 握手失败: {e}")))?;
        imap_id_sent = true;
    }

    Ok((session, imap_id_sent))
}

fn is_transport_failure_msg(low: &str) -> bool {
    low.contains("timed out")
        || low.contains("unexpected eof")
        || low.contains("connection reset")
        || low.contains("broken pipe")
        || low.contains("connection refused")
        || low.contains("network")
        || low.contains("unreachable")
}

fn is_auth_rejection_msg(low: &str) -> bool {
    low.contains("authenticationfailed")
        || low.contains("invalid credentials")
        || low.contains("login failed")
        || low.contains("login error")
        || low.contains("auth failed")
        || low.contains("invalid login")
        || low.contains("username and password not accepted")
        || low.contains("application-specific password")
        || low.contains("web login required")
        || low.contains("not enabled")
        || low.contains("535")
        || low.contains("授权码")
}

fn classify_xoauth2_error(msg: &str) -> AppError {
    let low = msg.to_ascii_lowercase();
    if is_transport_failure_msg(&low) {
        return AppError::Network(format!("IMAP XOAUTH2 连接中断: {msg}"));
    }
    if is_auth_rejection_msg(&low) || low.contains("invalid_grant") {
        AppError::OAuth(format!("AUTH_REJECTED: Gmail XOAUTH2 授权被拒绝 ({msg})"))
    } else {
        AppError::MailProtocol(format!("IMAP XOAUTH2 登录失败: {msg}"))
    }
}

fn classify_imap_login_error(msg: &str) -> AppError {
    let low = msg.to_ascii_lowercase();
    if is_transport_failure_msg(&low) {
        AppError::Network(format!("IMAP 登录网络中断: {msg}"))
    } else if low.contains("unsafe login") {
        AppError::OAuth(format!(
            "AUTH_REJECTED: 网易服务器返回 Unsafe Login，请确认已开启 IMAP 服务并使用客户端授权码 ({msg})"
        ))
    } else if is_auth_rejection_msg(&low) {
        AppError::OAuth(format!("AUTH_REJECTED: 账号或授权码被服务端拒绝 ({msg})"))
    } else {
        AppError::MailProtocol(format!("IMAP 登录异常: {msg}"))
    }
}

pub async fn discover_and_store_folders(
    session: &mut ImapSession,
    db: &Database,
    account_id: &str,
) -> AppResult<Vec<(String, String)>> {
    let list_stream = session
        .list(Some(""), Some("*"))
        .await
        .map_err(|e| AppError::MailProtocol(format!("获取 IMAP 文件夹列表失败: {e}")))?;
    let names: Vec<_> = list_stream
        .try_collect()
        .await
        .map_err(|e| AppError::MailProtocol(e.to_string()))?;

    let mut mapped = Vec::new();
    for item in names {
        let remote_name = item.name().to_string();
        let attrs: Vec<String> = item
            .attributes()
            .iter()
            .map(|a| format!("{a:?}"))
            .collect();
        if attrs.iter().any(|a| a.to_ascii_lowercase().contains("noselect")) {
            continue;
        }
        let role = map_imap_folder_role(&remote_name, &attrs).to_string();
        if role != "custom" {
            db.upsert_folder(account_id, &remote_name, &role, None)?;
            mapped.push((remote_name, role));
        }
    }

    if !mapped.iter().any(|(_, r)| r == "inbox") {
        db.upsert_folder(account_id, "INBOX", "inbox", None)?;
        mapped.insert(0, ("INBOX".to_string(), "inbox".to_string()));
    }

    Ok(mapped)
}

pub async fn test_account_health(
    account: &AccountSummary,
    vault: &Arc<dyn VaultStore>,
) -> HealthReport {
    let t_imap = Instant::now();
    let mut imap_ok = false;
    let mut imap_id_sent = false;
    let mut folders_detected = Vec::new();
    let mut imap_error: Option<String> = None;

    match open_imap_session(account, vault).await {
        Ok((mut session, id_sent)) => {
            imap_id_sent = id_sent;
            match session.list(Some(""), Some("*")).await {
                Ok(stream) => match stream.try_collect::<Vec<_>>().await {
                    Ok(list) => {
                        imap_ok = true;
                        folders_detected = list
                            .into_iter()
                            .take(12)
                            .map(|n| n.name().to_string())
                            .collect();
                    }
                    Err(e) => imap_error = Some(format!("IMAP LIST 解析失败: {e}")),
                },
                Err(e) => imap_error = Some(format!("IMAP LIST 命令失败: {e}")),
            }
            let _ = session.logout().await;
        }
        Err(e) => imap_error = Some(format!("IMAP: {e}")),
    }
    let imap_latency_ms = if imap_ok {
        Some(t_imap.elapsed().as_millis() as u64)
    } else {
        None
    };

    let t_smtp = Instant::now();
    let smtp_res = crate::mail::smtp_router::probe_smtp_auth(account, vault).await;
    let smtp_ok = smtp_res.is_ok();
    let mut smtp_error: Option<String> = None;
    let smtp_latency_ms = if smtp_ok {
        Some(t_smtp.elapsed().as_millis() as u64)
    } else {
        if let Err(e) = smtp_res {
            smtp_error = Some(e.to_string());
        }
        None
    };

    let error_message = match (imap_error, smtp_error) {
        (None, None) => None,
        (None, Some(se)) => Some(diagnose_smtp_health_error(account, &se)),
        (Some(ie), None) => Some(diagnose_health_error(account, &ie)),
        (Some(ie), Some(se)) => Some(format!(
            "{} | {}",
            diagnose_health_error(account, &ie),
            diagnose_smtp_health_error(account, &se)
        )),
    };

    HealthReport {
        account_id: account.id.clone(),
        ok: imap_ok && smtp_ok,
        imap_ok,
        smtp_ok,
        imap_latency_ms,
        smtp_latency_ms,
        imap_id_sent,
        folders_detected,
        error_message,
    }
}

pub struct ParseEmailInput<'a> {
    pub account_id: &'a str,
    pub folder_role: &'a str,
    pub uid: i64,
    pub flags: &'a [Flag<'a>],
    pub internal_ts: Option<i64>,
    pub raw_bytes: &'a [u8],
    pub bodies_dir: &'a Path,
    pub file_crypto: &'a FileCrypto,
}

pub fn parse_and_store_raw_email(input: ParseEmailInput<'_>) -> AppResult<NewMessageRecord> {
    let ParseEmailInput {
        account_id,
        folder_role,
        uid,
        flags,
        internal_ts,
        raw_bytes,
        bodies_dir,
        file_crypto,
    } = input;
    let parsed = MessageParser::default()
        .parse(raw_bytes)
        .ok_or_else(|| AppError::MailProtocol("MIME 邮件解析失败".to_string()))?;

    let (sender_name, sender_email) = parsed
        .from()
        .and_then(|list| list.first())
        .map(addr_to_pair)
        .unwrap_or((None, "unknown@unknown.local".to_string()));

    let recipients: Vec<EmailParticipant> = parsed
        .to()
        .map(|list| {
            list.mailboxes()
                .map(|mb| {
                    let (name, email) = addr_to_pair(mb);
                    EmailParticipant { name, email }
                })
                .collect()
        })
        .unwrap_or_default();

    let subject = parsed
        .subject()
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "(无主题)".to_string());

    let message_id = parsed.message_id().map(|s| s.to_string());
    let thread_id = parsed
        .in_reply_to()
        .and_then(|tl| tl.first())
        .map(|s| s.to_string())
        .or_else(|| message_id.clone());

    let received_at = parsed
        .date()
        .map(|d| d.to_timestamp())
        .or(internal_ts)
        .unwrap_or_else(|| chrono::Utc::now().timestamp());

    let body_text = parsed
        .body_text(0)
        .map(|c| c.into_owned())
        .unwrap_or_default();
    let mut body_html = parsed
        .body_html(0)
        .map(|c| c.into_owned())
        .unwrap_or_default();

    let raw_headers_lower = String::from_utf8_lossy(
        &raw_bytes[..raw_bytes.len().min(4096)],
    )
    .to_ascii_lowercase();

    let snippet_source = if !body_text.trim().is_empty() {
        body_text.clone()
    } else {
        strip_html_tags(&body_html)
    };
    let snippet: String = snippet_source
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(140)
        .collect();

    let category = classify_message(&sender_email, &subject, &snippet_source, &raw_headers_lower).to_string();

    let is_unread = !flags.iter().any(|f| matches!(f, Flag::Seen));
    let is_flagged = flags.iter().any(|f| matches!(f, Flag::Flagged));

    let msg_id_pk = format!("{account_id}:{folder_role}:{uid}");

    // Replace inline cid: images across ALL MIME parts (including html_body & other_parts)
    for part in parsed.parts() {
        let Some(raw_cid) = part.content_id() else {
            continue;
        };
        let cid_val = raw_cid.trim().trim_matches(|c| c == '<' || c == '>');
        if cid_val.is_empty() {
            continue;
        }
        let mime_type = part_mime_type(part);
        if !mime_type.starts_with("image/") {
            continue;
        }
        let bytes = part.decoded();
        if bytes.is_empty() || bytes.len() > 5 * 1024 * 1024 {
            continue;
        }
        let data_uri = format!("data:{mime_type};base64,{}", B64.encode(bytes.as_ref()));
        body_html = replace_cid_case_insensitive(&body_html, cid_val, &data_uri);
    }

    let mut attachments = Vec::new();
    for (idx, part) in parsed.attachments().enumerate() {
        let filename = part
            .attachment_name()
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("attachment-{}.bin", idx + 1));
        let mime_type = part_mime_type(part);
        let cid = part
            .content_id()
            .map(|s| s.trim_matches(|c| c == '<' || c == '>').to_string());
        let bytes = part.decoded();

        attachments.push(NewAttachmentRecord {
            id: format!("{msg_id_pk}:att:{idx}"),
            part_id: idx.to_string(),
            filename,
            mime_type,
            size_bytes: bytes.len() as i64,
            content_id: cid,
            is_inline: part.content_id().is_some(),
            local_cache_path: None,
        });
    }

    let body_html_path = if !body_html.is_empty() {
        let safe_name = format!("{}.enc", hex::encode(sha2_digest(msg_id_pk.as_bytes())));
        let path = bodies_dir.join(account_id).join(safe_name);
        file_crypto.write_encrypted_file(&path, body_html.as_bytes())?;
        Some(path.to_string_lossy().to_string())
    } else {
        None
    };

    Ok(NewMessageRecord {
        id: msg_id_pk,
        account_id: account_id.to_string(),
        folder_role: folder_role.to_string(),
        uid,
        message_id,
        thread_id,
        category,
        sender_name,
        sender_email,
        recipients,
        subject,
        snippet,
        body_text,
        body_html_path,
        received_at,
        is_unread,
        is_flagged,
        attachments,
    })
}

fn part_mime_type(part: mail_parser::MessagePart<'_>) -> String {
    part.content_type()
        .map(|ct| {
            ct.subtype()
                .map(|sub| format!("{}/{}", ct.ctype(), sub))
                .unwrap_or_else(|| ct.ctype().to_string())
        })
        .unwrap_or_else(|| "application/octet-stream".to_string())
}

fn replace_cid_case_insensitive(html: &str, cid_val: &str, data_uri: &str) -> String {
    let target = format!("cid:{cid_val}");
    let lower_html = html.to_ascii_lowercase();
    let lower_target = target.to_ascii_lowercase();
    if !lower_html.contains(&lower_target) {
        return html.to_string();
    }
    let mut out = String::with_capacity(html.len());
    let mut last = 0;
    for (idx, _) in lower_html.match_indices(&lower_target) {
        out.push_str(&html[last..idx]);
        out.push_str(data_uri);
        last = idx + target.len();
    }
    out.push_str(&html[last..]);
    out
}

fn sha2_digest(bytes: &[u8]) -> [u8; 16] {
    use sha2::{Digest, Sha256};
    let full = Sha256::digest(bytes);
    let mut out = [0u8; 16];
    out.copy_from_slice(&full[..16]);
    out
}

fn addr_to_pair(addr: Mailbox<'_>) -> (Option<String>, String) {
    let name = addr.name().map(|s| s.to_string()).filter(|s| !s.is_empty());
    let email = addr
        .address()
        .map(|s| s.to_string())
        .unwrap_or_else(|| "unknown@unknown.local".to_string());
    (name, email)
}

fn strip_html_tags(html: &str) -> String {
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
    use super::replace_cid_case_insensitive;

    #[test]
    fn replaces_inline_cid_case_insensitively() {
        let html = r#"<img src="CID:Logo_01@Example.Com"><img src="cid:logo_01@example.com">"#;
        let out = replace_cid_case_insensitive(html, "logo_01@example.com", "data:image/png;base64,AA==");
        assert!(!out.to_ascii_lowercase().contains("cid:"));
        assert_eq!(
            out,
            r#"<img src="data:image/png;base64,AA=="><img src="data:image/png;base64,AA==">"#
        );
    }
}
