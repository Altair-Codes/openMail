use rusqlite::{params, OptionalExtension};
use std::collections::{HashMap, HashSet};
use std::path::Path;

use crate::db::search::upsert_fts_cjk_entry;
use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::models::{
    AccountSummary, AppSettings, AttachmentMeta, BulkDeleteMessagesInput, ComposeAttachmentInput,
    EmailParticipant, FolderSummary, MarkAllReadInput, MessageDetail, MessageListQuery,
    MessageSummary, OutboxItem, PagedMessages, SavedAiDigest, SavedContact, SendEmailInput,
    UpdateAccountInput, WindowBoundsState,
};
use crate::security::file_crypto::FileCrypto;

pub struct NewAccountRecord {
    pub id: String,
    pub display_name: String,
    pub email: String,
    pub provider: String,
    pub auth_type: String,
    pub credential_key: String,
    pub imap_host: String,
    pub imap_port: u16,
    pub smtp_host: String,
    pub smtp_port: u16,
    pub proxy_url: Option<String>,
    pub auto_append_sent: bool,
    pub signature: String,
    pub color_hex: String,
}

pub struct NewMessageRecord {
    pub id: String,
    pub account_id: String,
    pub folder_role: String,
    pub uid: i64,
    pub message_id: Option<String>,
    pub thread_id: Option<String>,
    pub category: String,
    pub sender_name: Option<String>,
    pub sender_email: String,
    pub recipients: Vec<EmailParticipant>,
    pub subject: String,
    pub snippet: String,
    pub body_text: String,
    pub body_html_path: Option<String>,
    pub received_at: i64,
    pub is_unread: bool,
    pub is_flagged: bool,
    pub attachments: Vec<NewAttachmentRecord>,
}

pub struct NewAttachmentRecord {
    pub id: String,
    pub part_id: String,
    pub filename: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub content_id: Option<String>,
    pub is_inline: bool,
    pub local_cache_path: Option<String>,
}

#[derive(Debug, Clone)]
pub struct PendingOutboxRow {
    pub id: String,
    pub account_id: String,
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub subject: String,
    pub body_html: String,
    pub attachments: Vec<ComposeAttachmentInput>,
    pub in_reply_to: Option<String>,
    pub retry_count: i64,
}

impl Database {
    pub fn insert_or_update_account(&self, rec: &NewAccountRecord) -> AppResult<()> {
        let conn = self.lock()?;
        conn.execute(
            "
            INSERT INTO accounts (
              id, display_name, email, provider, auth_type, credential_key,
              imap_host, imap_port, smtp_host, smtp_port, proxy_url,
              auto_append_sent, signature, color_hex, sync_status, status_detail, sort_order
            ) VALUES (
              ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, 'idle', '',
              COALESCE((SELECT MAX(sort_order) + 1 FROM accounts), 0)
            )
            ON CONFLICT(email) DO UPDATE SET
              display_name = excluded.display_name,
              provider = excluded.provider,
              auth_type = excluded.auth_type,
              credential_key = excluded.credential_key,
              imap_host = excluded.imap_host,
              imap_port = excluded.imap_port,
              smtp_host = excluded.smtp_host,
              smtp_port = excluded.smtp_port,
              proxy_url = excluded.proxy_url,
              auto_append_sent = excluded.auto_append_sent,
              signature = excluded.signature,
              color_hex = excluded.color_hex
            ",
            params![
                rec.id,
                rec.display_name,
                rec.email,
                rec.provider,
                rec.auth_type,
                rec.credential_key,
                rec.imap_host,
                rec.imap_port as i64,
                rec.smtp_host,
                rec.smtp_port as i64,
                rec.proxy_url,
                if rec.auto_append_sent { 1i64 } else { 0i64 },
                rec.signature,
                rec.color_hex,
            ],
        )?;
        Ok(())
    }

    pub fn list_accounts(&self) -> AppResult<Vec<AccountSummary>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "
            SELECT
              a.id, a.display_name, a.email, a.provider, a.auth_type,
              a.imap_host, a.imap_port, a.smtp_host, a.smtp_port,
              a.proxy_url, a.auto_append_sent, a.signature, a.color_hex,
              a.sync_status, a.last_sync_at, COALESCE(a.status_detail, ''),
              (SELECT COUNT(*) FROM messages m WHERE m.account_id = a.id AND m.folder_role = 'inbox' AND m.is_unread = 1) AS unread_cnt
            FROM accounts a
            ORDER BY a.sort_order ASC, a.rowid ASC
            ",
        )?;
        let rows = stmt.query_map([], |r| {
            let detail: String = r.get(15)?;
            Ok(AccountSummary {
                id: r.get(0)?,
                display_name: r.get(1)?,
                email: r.get(2)?,
                provider: r.get(3)?,
                auth_type: r.get(4)?,
                imap_host: r.get(5)?,
                imap_port: r.get::<_, i64>(6)? as u16,
                smtp_host: r.get(7)?,
                smtp_port: r.get::<_, i64>(8)? as u16,
                proxy_url: r.get(9)?,
                auto_append_sent: r.get::<_, i64>(10)? != 0,
                signature: r.get(11)?,
                color_hex: r.get(12)?,
                sync_status: r.get(13)?,
                last_sync_at: r.get(14)?,
                status_detail: if detail.is_empty() { None } else { Some(detail) },
                unread_count: r.get(16)?,
            })
        })?;
        let mut res = Vec::new();
        for item in rows {
            res.push(item?);
        }
        Ok(res)
    }

    pub fn reorder_accounts(&self, ordered_ids: &[String]) -> AppResult<()> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        for (idx, account_id) in ordered_ids.iter().enumerate() {
            tx.execute(
                "UPDATE accounts SET sort_order = ?1 WHERE id = ?2",
                params![idx as i64, account_id],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn get_account(&self, account_id: &str) -> AppResult<AccountSummary> {
        self.list_accounts()?
            .into_iter()
            .find(|a| a.id == account_id)
            .ok_or_else(|| AppError::NotFound(format!("未找到账号 {account_id}")))
    }

    pub fn get_account_by_email(&self, email: &str) -> AppResult<Option<AccountSummary>> {
        Ok(self
            .list_accounts()?
            .into_iter()
            .find(|a| a.email.eq_ignore_ascii_case(email)))
    }

    pub fn update_account_proxy(&self, account_id: &str, proxy_url: Option<&str>) -> AppResult<()> {
        let conn = self.lock()?;
        conn.execute(
            "UPDATE accounts SET proxy_url = ?1 WHERE id = ?2",
            params![proxy_url, account_id],
        )?;
        Ok(())
    }

    pub fn update_account_signature(&self, account_id: &str, signature: &str) -> AppResult<()> {
        let conn = self.lock()?;
        conn.execute(
            "UPDATE accounts SET signature = ?1 WHERE id = ?2",
            params![signature, account_id],
        )?;
        Ok(())
    }

    pub fn update_account_color(&self, account_id: &str, color_hex: &str) -> AppResult<()> {
        let conn = self.lock()?;
        let affected = conn.execute(
            "UPDATE accounts SET color_hex = ?1 WHERE id = ?2",
            params![color_hex.trim(), account_id],
        )?;
        if affected == 0 {
            return Err(AppError::NotFound(format!("未找到账号 {account_id}")));
        }
        Ok(())
    }

    pub fn update_account(
        &self,
        input: &UpdateAccountInput,
        next_auth_type: Option<&str>,
    ) -> AppResult<()> {
        self.update_account_with_reconnect(input, next_auth_type, true)
    }

    pub fn update_account_with_reconnect(
        &self,
        input: &UpdateAccountInput,
        next_auth_type: Option<&str>,
        reset_sync_status: bool,
    ) -> AppResult<()> {
        let conn = self.lock()?;
        let exists: Option<String> = conn
            .query_row(
                "SELECT id FROM accounts WHERE id = ?1",
                params![input.account_id],
                |r| r.get(0),
            )
            .optional()?;
        if exists.is_none() {
            return Err(AppError::NotFound(format!("未找到账号 {}", input.account_id)));
        }

        let clean_email = input.email.trim();
        let conflict: Option<String> = conn
            .query_row(
                "SELECT id FROM accounts WHERE lower(email) = lower(?1) AND id != ?2 LIMIT 1",
                params![clean_email, input.account_id],
                |r| r.get(0),
            )
            .optional()?;
        if conflict.is_some() {
            return Err(AppError::InvalidInput(format!(
                "邮箱地址 {clean_email} 已被其他账号使用"
            )));
        }

        let clean_display = if input.display_name.trim().is_empty() {
            clean_email
                .split('@')
                .next()
                .unwrap_or(clean_email)
                .to_string()
        } else {
            input.display_name.trim().to_string()
        };
        let clean_proxy = input
            .proxy_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        match (next_auth_type, reset_sync_status) {
            (Some(auth_type), true) => {
                conn.execute(
                    "
                    UPDATE accounts SET
                      display_name = ?1,
                      email = ?2,
                      provider = ?3,
                      auth_type = ?4,
                      imap_host = ?5,
                      imap_port = ?6,
                      smtp_host = ?7,
                      smtp_port = ?8,
                      proxy_url = ?9,
                      auto_append_sent = ?10,
                      signature = ?11,
                      color_hex = ?12,
                      sync_status = 'syncing',
                      status_detail = '配置已更新，正在重新连接...'
                    WHERE id = ?13
                    ",
                    params![
                        clean_display,
                        clean_email,
                        input.provider.trim(),
                        auth_type,
                        input.imap_host.trim(),
                        input.imap_port as i64,
                        input.smtp_host.trim(),
                        input.smtp_port as i64,
                        clean_proxy,
                        if input.auto_append_sent { 1i64 } else { 0i64 },
                        input.signature,
                        input.color_hex.trim(),
                        input.account_id,
                    ],
                )?;
            }
            (Some(auth_type), false) => {
                conn.execute(
                    "
                    UPDATE accounts SET
                      display_name = ?1,
                      email = ?2,
                      provider = ?3,
                      auth_type = ?4,
                      imap_host = ?5,
                      imap_port = ?6,
                      smtp_host = ?7,
                      smtp_port = ?8,
                      proxy_url = ?9,
                      auto_append_sent = ?10,
                      signature = ?11,
                      color_hex = ?12
                    WHERE id = ?13
                    ",
                    params![
                        clean_display,
                        clean_email,
                        input.provider.trim(),
                        auth_type,
                        input.imap_host.trim(),
                        input.imap_port as i64,
                        input.smtp_host.trim(),
                        input.smtp_port as i64,
                        clean_proxy,
                        if input.auto_append_sent { 1i64 } else { 0i64 },
                        input.signature,
                        input.color_hex.trim(),
                        input.account_id,
                    ],
                )?;
            }
            (None, true) => {
                conn.execute(
                    "
                    UPDATE accounts SET
                      display_name = ?1,
                      email = ?2,
                      provider = ?3,
                      imap_host = ?4,
                      imap_port = ?5,
                      smtp_host = ?6,
                      smtp_port = ?7,
                      proxy_url = ?8,
                      auto_append_sent = ?9,
                      signature = ?10,
                      color_hex = ?11,
                      sync_status = 'syncing',
                      status_detail = '配置已更新，正在重新连接...'
                    WHERE id = ?12
                    ",
                    params![
                        clean_display,
                        clean_email,
                        input.provider.trim(),
                        input.imap_host.trim(),
                        input.imap_port as i64,
                        input.smtp_host.trim(),
                        input.smtp_port as i64,
                        clean_proxy,
                        if input.auto_append_sent { 1i64 } else { 0i64 },
                        input.signature,
                        input.color_hex.trim(),
                        input.account_id,
                    ],
                )?;
            }
            (None, false) => {
                conn.execute(
                    "
                    UPDATE accounts SET
                      display_name = ?1,
                      email = ?2,
                      provider = ?3,
                      imap_host = ?4,
                      imap_port = ?5,
                      smtp_host = ?6,
                      smtp_port = ?7,
                      proxy_url = ?8,
                      auto_append_sent = ?9,
                      signature = ?10,
                      color_hex = ?11
                    WHERE id = ?12
                    ",
                    params![
                        clean_display,
                        clean_email,
                        input.provider.trim(),
                        input.imap_host.trim(),
                        input.imap_port as i64,
                        input.smtp_host.trim(),
                        input.smtp_port as i64,
                        clean_proxy,
                        if input.auto_append_sent { 1i64 } else { 0i64 },
                        input.signature,
                        input.color_hex.trim(),
                        input.account_id,
                    ],
                )?;
            }
        }
        Ok(())
    }

    pub fn update_account_sync_status(
        &self,
        account_id: &str,
        sync_status: &str,
        status_detail: Option<&str>,
        last_sync_at: Option<i64>,
    ) -> AppResult<()> {
        let conn = self.lock()?;
        if let Some(ts) = last_sync_at {
            conn.execute(
                "UPDATE accounts SET sync_status = ?1, status_detail = ?2, last_sync_at = ?3 WHERE id = ?4",
                params![sync_status, status_detail.unwrap_or(""), ts, account_id],
            )?;
        } else {
            conn.execute(
                "UPDATE accounts SET sync_status = ?1, status_detail = ?2 WHERE id = ?3",
                params![sync_status, status_detail.unwrap_or(""), account_id],
            )?;
        }
        Ok(())
    }

    pub fn delete_account(&self, account_id: &str) -> AppResult<()> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM attachments WHERE account_id = ?1", params![account_id])?;
        conn.execute("DELETE FROM messages WHERE account_id = ?1", params![account_id])?;
        conn.execute("DELETE FROM folders WHERE account_id = ?1", params![account_id])?;
        conn.execute("DELETE FROM outbox_queue WHERE account_id = ?1", params![account_id])?;
        conn.execute("DELETE FROM accounts WHERE id = ?1", params![account_id])?;
        Ok(())
    }

    pub fn ensure_default_folders(&self, account_id: &str) -> AppResult<()> {
        let defaults = [
            ("INBOX", "inbox"),
            ("Sent", "sent"),
            ("Drafts", "drafts"),
            ("Archive", "archive"),
            ("Junk", "junk"),
            ("Trash", "trash"),
        ];
        let conn = self.lock()?;
        for (remote, role) in defaults {
            let id = format!("{account_id}:{role}");
            conn.execute(
                "
                INSERT OR IGNORE INTO folders (id, account_id, remote_name, role, unread_count)
                VALUES (?1, ?2, ?3, ?4, 0)
                ",
                params![id, account_id, remote, role],
            )?;
        }
        Ok(())
    }

    pub fn upsert_folder(
        &self,
        account_id: &str,
        remote_name: &str,
        role: &str,
        uid_validity: Option<i64>,
    ) -> AppResult<()> {
        let conn = self.lock()?;
        let id = format!("{account_id}:{role}:{remote_name}");
        conn.execute(
            "
            INSERT INTO folders (id, account_id, remote_name, role, uid_validity)
            VALUES (?1, ?2, ?3, ?4, ?5)
            ON CONFLICT(account_id, remote_name) DO UPDATE SET
              role = excluded.role,
              uid_validity = COALESCE(excluded.uid_validity, folders.uid_validity)
            ",
            params![id, account_id, remote_name, role, uid_validity],
        )?;
        if role != "custom" {
            let placeholder_id = format!("{account_id}:{role}");
            conn.execute(
                "DELETE FROM folders WHERE id = ?1 AND remote_name != ?2",
                params![placeholder_id, remote_name],
            )?;
        }
        Ok(())
    }

    pub fn get_folder_uid_state(&self, account_id: &str, role: &str) -> AppResult<(Option<i64>, i64)> {
        let conn = self.lock()?;
        let uid_validity: Option<i64> = conn
            .query_row(
                "SELECT uid_validity FROM folders WHERE account_id = ?1 AND role = ?2 LIMIT 1",
                params![account_id, role],
                |r| r.get(0),
            )
            .optional()?
            .flatten();
        let max_uid: i64 = conn.query_row(
            "SELECT COALESCE(MAX(uid), 0) FROM messages WHERE account_id = ?1 AND folder_role = ?2",
            params![account_id, role],
            |r| r.get(0),
        )?;
        Ok((uid_validity, max_uid))
    }

    pub fn get_folder_remote_name(&self, account_id: &str, role: &str) -> AppResult<Option<String>> {
        let conn = self.lock()?;
        let name: Option<String> = conn
            .query_row(
                "
                SELECT remote_name FROM folders
                WHERE account_id = ?1 AND role = ?2
                ORDER BY CASE WHEN id = (?1 || ':' || ?2) THEN 1 ELSE 0 END ASC, rowid DESC
                LIMIT 1
                ",
                params![account_id, role],
                |r| r.get(0),
            )
            .optional()?;
        Ok(name)
    }

    pub fn set_folder_uid_validity(&self, account_id: &str, role: &str, uid_validity: i64) -> AppResult<()> {
        let conn = self.lock()?;
        conn.execute(
            "UPDATE folders SET uid_validity = ?1 WHERE account_id = ?2 AND role = ?3",
            params![uid_validity, account_id, role],
        )?;
        Ok(())
    }

    pub fn clear_folder_messages(&self, account_id: &str, role: &str) -> AppResult<()> {
        let conn = self.lock()?;
        conn.execute(
            "DELETE FROM messages_fts_cjk WHERE message_id IN (SELECT id FROM messages WHERE account_id = ?1 AND folder_role = ?2)",
            params![account_id, role],
        )?;
        conn.execute(
            "DELETE FROM attachments WHERE message_id IN (SELECT id FROM messages WHERE account_id = ?1 AND folder_role = ?2)",
            params![account_id, role],
        )?;
        conn.execute(
            "DELETE FROM messages WHERE account_id = ?1 AND folder_role = ?2",
            params![account_id, role],
        )?;
        Ok(())
    }

    pub fn list_folders(&self, account_id: Option<&str>) -> AppResult<Vec<FolderSummary>> {
        let conn = self.lock()?;
        let role_display = |role: &str| -> String {
            match role {
                "inbox" => "收件箱",
                "sent" => "已发送",
                "drafts" => "草稿箱",
                "archive" => "归档",
                "junk" => "垃圾邮件",
                "trash" => "废纸篓",
                _ => role,
            }
            .to_string()
        };
        let role_order = |role: &str| -> i32 {
            match role {
                "inbox" => 0,
                "sent" => 1,
                "drafts" => 2,
                "archive" => 3,
                "junk" => 4,
                "trash" => 5,
                _ => 6,
            }
        };

        let mut stmt = conn.prepare(
            "
            SELECT
              f.id, f.account_id, f.remote_name, f.role,
              (SELECT COUNT(*) FROM messages m WHERE m.account_id = f.account_id AND m.folder_role = f.role AND m.is_unread = 1) AS unread_cnt
            FROM folders f
            WHERE (?1 IS NULL OR f.account_id = ?1)
            ORDER BY f.rowid ASC
            ",
        )?;
        let rows = stmt.query_map(params![account_id], |r| {
            let role: String = r.get(3)?;
            Ok(FolderSummary {
                id: r.get(0)?,
                account_id: r.get(1)?,
                remote_name: r.get(2)?,
                display_name: role_display(&role),
                role,
                unread_count: r.get(4)?,
            })
        })?;
        let mut raw = Vec::new();
        for item in rows {
            raw.push(item?);
        }

        // Preserve account appearance order, deduplicate standard roles per account
        // (preferring real remote-discovered rows over default placeholders), and sort roles canonically.
        let mut account_order: Vec<String> = Vec::new();
        let mut grouped: HashMap<String, Vec<FolderSummary>> = HashMap::new();
        for folder in raw {
            let entry = grouped.entry(folder.account_id.clone()).or_insert_with(|| {
                account_order.push(folder.account_id.clone());
                Vec::new()
            });
            if folder.role == "custom" {
                entry.push(folder);
                continue;
            }
            let placeholder_id = format!("{}:{}", folder.account_id, folder.role);
            if let Some(existing) = entry.iter_mut().find(|f| f.role == folder.role) {
                let existing_is_placeholder = existing.id == placeholder_id;
                let current_is_placeholder = folder.id == placeholder_id;
                let merged_unread = existing.unread_count.max(folder.unread_count);
                if existing_is_placeholder && !current_is_placeholder {
                    let mut next = folder;
                    next.unread_count = merged_unread;
                    *existing = next;
                } else {
                    existing.unread_count = merged_unread;
                }
            } else {
                entry.push(folder);
            }
        }

        let mut out = Vec::new();
        for acc_id in account_order {
            if let Some(mut list) = grouped.remove(&acc_id) {
                list.sort_by_key(|f| role_order(&f.role));
                out.extend(list);
            }
        }
        Ok(out)
    }

    pub fn upsert_message(&self, msg: &NewMessageRecord) -> AppResult<bool> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        let recipients_json =
            serde_json::to_string(&msg.recipients).map_err(|e| AppError::Internal(e.to_string()))?;

        let existing_id: Option<String> = tx
            .query_row(
                "SELECT id FROM messages WHERE account_id = ?1 AND folder_role = ?2 AND uid = ?3",
                params![msg.account_id, msg.folder_role, msg.uid],
                |r| r.get(0),
            )
            .optional()?;

        let is_new = existing_id.is_none();
        let target_id = match existing_id {
            Some(id) => id,
            None => {
                let id_taken: Option<i64> = tx
                    .query_row(
                        "SELECT 1 FROM messages WHERE id = ?1 LIMIT 1",
                        params![msg.id],
                        |r| r.get(0),
                    )
                    .optional()?;
                if id_taken.is_some() {
                    format!("{}:{}", msg.id, uuid::Uuid::new_v4().simple())
                } else {
                    msg.id.clone()
                }
            }
        };

        // Reconcile optimistic local sent placeholders (uid < 0) once the real IMAP UID arrives
        if msg.uid > 0 && msg.folder_role == "sent" {
            if let Some(msgid) = msg.message_id.as_deref().filter(|s| !s.trim().is_empty()) {
                let placeholder_ids: Vec<String> = {
                    let mut stmt = tx.prepare(
                        "SELECT id FROM messages WHERE account_id = ?1 AND folder_role = 'sent' AND uid < 0 AND message_id = ?2",
                    )?;
                    let rows = stmt.query_map(params![msg.account_id, msgid], |r| r.get(0))?;
                    let mut ids = Vec::new();
                    for row in rows {
                        ids.push(row?);
                    }
                    ids
                };
                for pid in placeholder_ids {
                    let _ = tx.execute(
                        "DELETE FROM messages_fts_cjk WHERE message_id = ?1",
                        params![pid],
                    );
                    let _ = tx.execute("DELETE FROM messages WHERE id = ?1", params![pid]);
                }
            }
        }

        tx.execute(
            "
            INSERT INTO messages (
              id, account_id, folder_role, uid, message_id, thread_id, category,
              sender_name, sender_email, recipients_json, subject, snippet,
              body_text, body_html_path, received_at, is_unread, is_flagged, has_attachments
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
            ON CONFLICT(account_id, folder_role, uid) DO UPDATE SET
              message_id = excluded.message_id,
              category = excluded.category,
              sender_name = excluded.sender_name,
              sender_email = excluded.sender_email,
              recipients_json = excluded.recipients_json,
              subject = excluded.subject,
              snippet = excluded.snippet,
              body_text = excluded.body_text,
              body_html_path = COALESCE(excluded.body_html_path, messages.body_html_path),
              received_at = excluded.received_at,
              is_unread = excluded.is_unread,
              is_flagged = excluded.is_flagged,
              has_attachments = excluded.has_attachments
            ",
            params![
                target_id,
                msg.account_id,
                msg.folder_role,
                msg.uid,
                msg.message_id,
                msg.thread_id,
                msg.category,
                msg.sender_name,
                msg.sender_email,
                recipients_json,
                msg.subject,
                msg.snippet,
                msg.body_text,
                msg.body_html_path,
                msg.received_at,
                if msg.is_unread { 1i64 } else { 0i64 },
                if msg.is_flagged { 1i64 } else { 0i64 },
                if msg.attachments.is_empty() { 0i64 } else { 1i64 },
            ],
        )?;

        tx.execute("DELETE FROM attachments WHERE message_id = ?1", params![target_id])?;
        for att in &msg.attachments {
            let att_id = if target_id == msg.id {
                att.id.clone()
            } else {
                format!("{target_id}:att:{}", att.part_id)
            };
            tx.execute(
                "
                INSERT OR REPLACE INTO attachments (
                  id, message_id, account_id, part_id, filename, mime_type,
                  size_bytes, content_id, is_inline, local_cache_path
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                ",
                params![
                    att_id,
                    target_id,
                    msg.account_id,
                    att.part_id,
                    att.filename,
                    att.mime_type,
                    att.size_bytes,
                    att.content_id,
                    if att.is_inline { 1i64 } else { 0i64 },
                    att.local_cache_path,
                ],
            )?;
        }

        upsert_fts_cjk_entry(
            &tx,
            &target_id,
            &msg.subject,
            msg.sender_name.as_deref(),
            &msg.sender_email,
            Some(&msg.body_text),
        )?;

        tx.commit()?;
        Ok(is_new)
    }

    pub fn list_messages(&self, query: &MessageListQuery) -> AppResult<PagedMessages> {
        let conn = self.lock()?;
        let account_filter = query.account_id.as_deref();
        let unread_int: i64 = if query.unread_only { 1 } else { 0 };
        let flagged_int: i64 = if query.flagged_only { 1 } else { 0 };

        // Category counts across the current account/folder/filter scope
        let mut counts_map: HashMap<String, i64> = HashMap::from([
            ("primary".to_string(), 0),
            ("transactions".to_string(), 0),
            ("updates".to_string(), 0),
            ("promotions".to_string(), 0),
        ]);
        {
            let mut c_stmt = conn.prepare(
                "
                SELECT category, COUNT(*)
                FROM messages
                WHERE (?1 IS NULL OR account_id = ?1)
                  AND folder_role = ?2
                  AND (?3 = 0 OR is_unread = 1)
                  AND (?4 = 0 OR is_flagged = 1)
                GROUP BY category
                ",
            )?;
            let c_rows = c_stmt.query_map(
                params![account_filter, query.folder_role, unread_int, flagged_int],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
            )?;
            for item in c_rows {
                let (cat, cnt) = item?;
                counts_map.insert(cat, cnt);
            }
        }

        let category_filter: Option<&str> = if query.category == "all" || query.category.is_empty() {
            None
        } else {
            Some(query.category.as_str())
        };

        let total: i64 = conn.query_row(
            "
            SELECT COUNT(*)
            FROM messages
            WHERE (?1 IS NULL OR account_id = ?1)
              AND folder_role = ?2
              AND (?3 IS NULL OR category = ?3)
              AND (?4 = 0 OR is_unread = 1)
              AND (?5 = 0 OR is_flagged = 1)
            ",
            params![
                account_filter,
                query.folder_role,
                category_filter,
                unread_int,
                flagged_int
            ],
            |r| r.get(0),
        )?;

        let mut stmt = conn.prepare(
            "
            SELECT
              id, account_id, folder_role, uid, message_id, thread_id,
              category, sender_name, sender_email, recipients_json,
              subject, COALESCE(snippet, ''), received_at,
              is_unread, is_flagged, has_attachments
            FROM messages
            WHERE (?1 IS NULL OR account_id = ?1)
              AND folder_role = ?2
              AND (?3 IS NULL OR category = ?3)
              AND (?4 = 0 OR is_unread = 1)
              AND (?5 = 0 OR is_flagged = 1)
            ORDER BY received_at DESC, uid DESC
            LIMIT ?6 OFFSET ?7
            ",
        )?;

        let rows = stmt.query_map(
            params![
                account_filter,
                query.folder_role,
                category_filter,
                unread_int,
                flagged_int,
                query.limit as i64,
                query.offset as i64
            ],
            |r| {
                let recipients_json: String = r.get(9)?;
                let recipients: Vec<EmailParticipant> =
                    serde_json::from_str(&recipients_json).unwrap_or_default();
                Ok(MessageSummary {
                    id: r.get(0)?,
                    account_id: r.get(1)?,
                    folder_role: r.get(2)?,
                    uid: r.get(3)?,
                    message_id: r.get(4)?,
                    thread_id: r.get(5)?,
                    category: r.get(6)?,
                    sender_name: r.get(7)?,
                    sender_email: r.get(8)?,
                    recipients,
                    subject: r.get(10)?,
                    snippet: r.get(11)?,
                    received_at: r.get(12)?,
                    is_unread: r.get::<_, i64>(13)? != 0,
                    is_flagged: r.get::<_, i64>(14)? != 0,
                    has_attachments: r.get::<_, i64>(15)? != 0,
                })
            },
        )?;

        let mut items = Vec::new();
        for item in rows {
            items.push(item?);
        }
        let has_more = (query.offset as i64 + items.len() as i64) < total;

        Ok(PagedMessages {
            items,
            total,
            category_counts: counts_map,
            has_more,
        })
    }

    pub fn list_recent_inbox_messages(
        &self,
        account_id: Option<&str>,
        since_ts: Option<i64>,
        limit: usize,
    ) -> AppResult<Vec<MessageSummary>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "
            SELECT
              id, account_id, folder_role, uid, message_id, thread_id,
              category, sender_name, sender_email, recipients_json,
              subject, COALESCE(snippet, ''), received_at,
              is_unread, is_flagged, has_attachments
            FROM messages
            WHERE (?1 IS NULL OR account_id = ?1)
              AND folder_role = 'inbox'
              AND (?2 IS NULL OR received_at >= ?2)
            ORDER BY received_at DESC, uid DESC
            LIMIT ?3
            ",
        )?;

        let rows = stmt.query_map(
            params![account_id, since_ts, limit as i64],
            |r| {
                let recipients_json: String = r.get(9)?;
                let recipients: Vec<EmailParticipant> =
                    serde_json::from_str(&recipients_json).unwrap_or_default();
                Ok(MessageSummary {
                    id: r.get(0)?,
                    account_id: r.get(1)?,
                    folder_role: r.get(2)?,
                    uid: r.get(3)?,
                    message_id: r.get(4)?,
                    thread_id: r.get(5)?,
                    category: r.get(6)?,
                    sender_name: r.get(7)?,
                    sender_email: r.get(8)?,
                    recipients,
                    subject: r.get(10)?,
                    snippet: r.get(11)?,
                    received_at: r.get(12)?,
                    is_unread: r.get::<_, i64>(13)? != 0,
                    is_flagged: r.get::<_, i64>(14)? != 0,
                    has_attachments: r.get::<_, i64>(15)? != 0,
                })
            },
        )?;

        let mut items = Vec::new();
        for row in rows {
            items.push(row?);
        }
        Ok(items)
    }

    pub fn update_message_category(&self, message_id: &str, category: &str) -> AppResult<()> {
        if !matches!(category, "primary" | "transactions" | "updates" | "promotions") {
            return Err(AppError::InvalidInput(format!("不支持的邮件分类: {category}")));
        }
        let conn = self.lock()?;
        conn.execute(
            "UPDATE messages SET category = ?1 WHERE id = ?2",
            params![category, message_id],
        )?;
        Ok(())
    }

    pub fn get_message_detail(
        &self,
        id: &str,
        file_crypto: Option<&FileCrypto>,
    ) -> AppResult<MessageDetail> {
        let conn = self.lock()?;
        let (summary, body_text, body_html_path): (MessageSummary, String, Option<String>) = conn
            .query_row(
                "
                SELECT
                  id, account_id, folder_role, uid, message_id, thread_id,
                  category, sender_name, sender_email, recipients_json,
                  subject, COALESCE(snippet, ''), received_at,
                  is_unread, is_flagged, has_attachments,
                  COALESCE(body_text, ''), body_html_path
                FROM messages
                WHERE id = ?1
                ",
                params![id],
                |r| {
                    let recipients_json: String = r.get(9)?;
                    let recipients: Vec<EmailParticipant> =
                        serde_json::from_str(&recipients_json).unwrap_or_default();
                    let summary = MessageSummary {
                        id: r.get(0)?,
                        account_id: r.get(1)?,
                        folder_role: r.get(2)?,
                        uid: r.get(3)?,
                        message_id: r.get(4)?,
                        thread_id: r.get(5)?,
                        category: r.get(6)?,
                        sender_name: r.get(7)?,
                        sender_email: r.get(8)?,
                        recipients,
                        subject: r.get(10)?,
                        snippet: r.get(11)?,
                        received_at: r.get(12)?,
                        is_unread: r.get::<_, i64>(13)? != 0,
                        is_flagged: r.get::<_, i64>(14)? != 0,
                        has_attachments: r.get::<_, i64>(15)? != 0,
                    };
                    Ok((summary, r.get(16)?, r.get(17)?))
                },
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("未找到邮件 {id}")))?;

        let mut att_stmt = conn.prepare(
            "
            SELECT id, message_id, account_id, part_id, filename, mime_type, size_bytes, content_id, is_inline, local_cache_path
            FROM attachments WHERE message_id = ?1
            ",
        )?;
        let att_rows = att_stmt.query_map(params![id], |r| {
            let cache_path: Option<String> = r.get(9)?;
            Ok(AttachmentMeta {
                id: r.get(0)?,
                message_id: r.get(1)?,
                account_id: r.get(2)?,
                part_id: r.get(3)?,
                filename: r.get(4)?,
                mime_type: r.get(5)?,
                size_bytes: r.get(6)?,
                content_id: r.get(7)?,
                is_inline: r.get::<_, i64>(8)? != 0,
                is_cached: cache_path.is_some(),
            })
        })?;
        let mut attachments = Vec::new();
        for att in att_rows {
            attachments.push(att?);
        }

        let body_html = match (body_html_path, file_crypto) {
            (Some(path), Some(crypto)) if Path::new(&path).exists() => {
                match crypto.read_decrypted_file(Path::new(&path)) {
                    Ok(plain) => String::from_utf8_lossy(&plain).to_string(),
                    Err(_) => String::new(),
                }
            }
            _ => String::new(),
        };

        Ok(MessageDetail {
            id: summary.id,
            account_id: summary.account_id,
            folder_role: summary.folder_role,
            uid: summary.uid,
            message_id: summary.message_id,
            thread_id: summary.thread_id,
            category: summary.category,
            sender_name: summary.sender_name,
            sender_email: summary.sender_email,
            recipients: summary.recipients,
            subject: summary.subject,
            snippet: summary.snippet,
            received_at: summary.received_at,
            is_unread: summary.is_unread,
            is_flagged: summary.is_flagged,
            has_attachments: summary.has_attachments,
            body_text,
            body_html,
            attachments,
        })
    }

    pub fn update_message_flags(
        &self,
        id: &str,
        unread: Option<bool>,
        flagged: Option<bool>,
    ) -> AppResult<(String, String, i64)> {
        let conn = self.lock()?;
        if let Some(u) = unread {
            conn.execute(
                "UPDATE messages SET is_unread = ?1 WHERE id = ?2",
                params![if u { 1i64 } else { 0i64 }, id],
            )?;
        }
        if let Some(f) = flagged {
            conn.execute(
                "UPDATE messages SET is_flagged = ?1 WHERE id = ?2",
                params![if f { 1i64 } else { 0i64 }, id],
            )?;
        }
        let info = conn
            .query_row(
                "SELECT account_id, folder_role, uid FROM messages WHERE id = ?1",
                params![id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)),
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("未找到邮件 {id}")))?;
        Ok(info)
    }

    pub fn mark_all_read(&self, input: &MarkAllReadInput) -> AppResult<Vec<(String, String, i64)>> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;

        let account_filter = input.account_id.as_deref().filter(|s| !s.is_empty());
        let category_filter: Option<&str> =
            if input.category == "all" || input.category.is_empty() {
                None
            } else {
                Some(input.category.as_str())
            };
        let flagged_int: i64 = if input.flagged_only { 1 } else { 0 };

        let affected = {
            let mut stmt = tx.prepare(
                "
                SELECT account_id, folder_role, uid
                FROM messages
                WHERE (?1 IS NULL OR account_id = ?1)
                  AND folder_role = ?2
                  AND (?3 IS NULL OR category = ?3)
                  AND (?4 = 0 OR is_flagged = 1)
                  AND is_unread = 1
                ",
            )?;
            let rows = stmt.query_map(
                params![
                    account_filter,
                    input.folder_role,
                    category_filter,
                    flagged_int
                ],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)),
            )?;
            let mut list = Vec::new();
            for item in rows {
                list.push(item?);
            }
            list
        };

        if !affected.is_empty() {
            tx.execute(
                "
                UPDATE messages
                SET is_unread = 0
                WHERE (?1 IS NULL OR account_id = ?1)
                  AND folder_role = ?2
                  AND (?3 IS NULL OR category = ?3)
                  AND (?4 = 0 OR is_flagged = 1)
                  AND is_unread = 1
                ",
                params![
                    account_filter,
                    input.folder_role,
                    category_filter,
                    flagged_int
                ],
            )?;
        }

        tx.commit()?;
        Ok(affected)
    }

    pub fn move_message(
        &self,
        id: &str,
        target_folder_role: &str,
    ) -> AppResult<(String, String, i64)> {
        let conn = self.lock()?;
        let info = conn
            .query_row(
                "SELECT account_id, folder_role, uid FROM messages WHERE id = ?1",
                params![id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)),
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("未找到邮件 {id}")))?;

        conn.execute(
            "UPDATE messages SET folder_role = ?1 WHERE id = ?2",
            params![target_folder_role, id],
        )?;
        Ok(info)
    }

    pub fn bulk_delete_messages(
        &self,
        input: &BulkDeleteMessagesInput,
    ) -> AppResult<Vec<(String, String, i64)>> {
        let mut seen = HashSet::new();
        let unique_ids: Vec<&str> = input
            .ids
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty() && seen.insert(*s))
            .collect();
        if unique_ids.is_empty() {
            return Ok(Vec::new());
        }

        let mut affected: Vec<(String, String, i64)> = Vec::new();
        let mut files_to_remove: Vec<String> = Vec::new();

        {
            let mut conn = self.lock()?;
            let tx = conn.transaction()?;

            if !input.permanent {
                for id in unique_ids {
                    let row: Option<(String, String, i64)> = tx
                        .query_row(
                            "SELECT account_id, folder_role, uid FROM messages WHERE id = ?1",
                            params![id],
                            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                        )
                        .optional()?;
                    let Some((account_id, old_role, uid)) = row else {
                        continue;
                    };
                    if old_role == "trash" {
                        continue;
                    }

                    let conflict: Option<i64> = tx
                        .query_row(
                            "SELECT 1 FROM messages WHERE account_id = ?1 AND folder_role = 'trash' AND uid = ?2 LIMIT 1",
                            params![account_id, uid],
                            |r| r.get(0),
                        )
                        .optional()?;

                    if conflict.is_some() {
                        let min_uid: i64 = tx.query_row(
                            "SELECT COALESCE(MIN(uid), 0) FROM messages WHERE account_id = ?1 AND folder_role = 'trash'",
                            params![account_id],
                            |r| r.get(0),
                        )?;
                        let temp_uid = if min_uid <= 0 { min_uid - 1 } else { -1 };
                        tx.execute(
                            "UPDATE messages SET folder_role = 'trash', uid = ?1 WHERE id = ?2",
                            params![temp_uid, id],
                        )?;
                    } else {
                        tx.execute(
                            "UPDATE messages SET folder_role = 'trash' WHERE id = ?1",
                            params![id],
                        )?;
                    }
                    affected.push((account_id, old_role, uid));
                }
            } else {
                for id in unique_ids {
                    let row: Option<(String, String, i64, Option<String>)> = tx
                        .query_row(
                            "SELECT account_id, folder_role, uid, body_html_path FROM messages WHERE id = ?1",
                            params![id],
                            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                        )
                        .optional()?;
                    let Some((account_id, folder_role, uid, body_html_path)) = row else {
                        continue;
                    };

                    tx.execute(
                        "DELETE FROM messages_fts_cjk WHERE message_id = ?1",
                        params![id],
                    )?;
                    tx.execute(
                        "DELETE FROM attachments WHERE message_id = ?1",
                        params![id],
                    )?;
                    tx.execute("DELETE FROM messages WHERE id = ?1", params![id])?;

                    if let Some(path) = body_html_path.filter(|p| !p.trim().is_empty()) {
                        files_to_remove.push(path);
                    }
                    affected.push((account_id, folder_role, uid));
                }
            }

            tx.commit()?;
        }

        if input.permanent {
            for path in files_to_remove {
                let _ = std::fs::remove_file(path);
            }
        }

        Ok(affected)
    }

    pub fn empty_trash(&self, account_id: Option<&str>) -> AppResult<Vec<(String, String, i64)>> {
        let account_filter = account_id.map(str::trim).filter(|s| !s.is_empty());
        let mut affected: Vec<(String, String, i64)> = Vec::new();
        let mut files_to_remove: Vec<String> = Vec::new();

        {
            let mut conn = self.lock()?;
            let tx = conn.transaction()?;

            {
                let mut stmt = tx.prepare(
                    "
                    SELECT account_id, folder_role, uid, body_html_path
                    FROM messages
                    WHERE folder_role = 'trash'
                      AND (?1 IS NULL OR account_id = ?1)
                    ",
                )?;
                let rows = stmt.query_map(params![account_filter], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, Option<String>>(3)?,
                    ))
                })?;
                for row in rows {
                    let (acc, role, uid, body_html_path) = row?;
                    affected.push((acc, role, uid));
                    if let Some(path) = body_html_path.filter(|p| !p.trim().is_empty()) {
                        files_to_remove.push(path);
                    }
                }
            }

            if !affected.is_empty() {
                tx.execute(
                    "
                    DELETE FROM messages_fts_cjk
                    WHERE message_id IN (
                        SELECT id FROM messages
                        WHERE folder_role = 'trash' AND (?1 IS NULL OR account_id = ?1)
                    )
                    ",
                    params![account_filter],
                )?;
                tx.execute(
                    "
                    DELETE FROM attachments
                    WHERE message_id IN (
                        SELECT id FROM messages
                        WHERE folder_role = 'trash' AND (?1 IS NULL OR account_id = ?1)
                    )
                    ",
                    params![account_filter],
                )?;
                tx.execute(
                    "
                    DELETE FROM messages
                    WHERE folder_role = 'trash'
                      AND (?1 IS NULL OR account_id = ?1)
                    ",
                    params![account_filter],
                )?;
            }

            tx.commit()?;
        }

        for path in files_to_remove {
            let _ = std::fs::remove_file(path);
        }

        Ok(affected)
    }

    pub fn get_attachment_info(&self, attachment_id: &str) -> AppResult<(AttachmentMeta, String, i64, Option<String>)> {
        let conn = self.lock()?;
        let row = conn
            .query_row(
                "
                SELECT
                  a.id, a.message_id, a.account_id, a.part_id, a.filename,
                  a.mime_type, a.size_bytes, a.content_id, a.is_inline, a.local_cache_path,
                  m.folder_role, m.uid
                FROM attachments a
                JOIN messages m ON m.id = a.message_id
                WHERE a.id = ?1
                ",
                params![attachment_id],
                |r| {
                    let cache_path: Option<String> = r.get(9)?;
                    let meta = AttachmentMeta {
                        id: r.get(0)?,
                        message_id: r.get(1)?,
                        account_id: r.get(2)?,
                        part_id: r.get(3)?,
                        filename: r.get(4)?,
                        mime_type: r.get(5)?,
                        size_bytes: r.get(6)?,
                        content_id: r.get(7)?,
                        is_inline: r.get::<_, i64>(8)? != 0,
                        is_cached: cache_path.is_some(),
                    };
                    Ok((meta, r.get(10)?, r.get(11)?, cache_path))
                },
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("未找到附件 {attachment_id}")))?;
        Ok(row)
    }

    pub fn set_attachment_cache_path(&self, attachment_id: &str, path: &str) -> AppResult<()> {
        let conn = self.lock()?;
        conn.execute(
            "UPDATE attachments SET local_cache_path = ?1 WHERE id = ?2",
            params![path, attachment_id],
        )?;
        Ok(())
    }

    pub fn enqueue_outbox(&self, input: &SendEmailInput) -> AppResult<String> {
        let conn = self.lock()?;
        let id = uuid::Uuid::new_v4().to_string();
        let to_json = serde_json::to_string(&input.to).map_err(|e| AppError::Internal(e.to_string()))?;
        let cc_json = serde_json::to_string(&input.cc).map_err(|e| AppError::Internal(e.to_string()))?;
        let att_json =
            serde_json::to_string(&input.attachments).map_err(|e| AppError::Internal(e.to_string()))?;
        let now = chrono::Utc::now().timestamp();

        conn.execute(
            "
            INSERT INTO outbox_queue (
              id, account_id, to_json, cc_json, subject, body_html,
              attachments_json, in_reply_to, status, retry_count, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'pending', 0, ?9)
            ",
            params![
                id,
                input.account_id,
                to_json,
                cc_json,
                input.subject,
                input.body_html,
                att_json,
                input.in_reply_to,
                now
            ],
        )?;
        Ok(id)
    }

    pub fn list_pending_outbox(&self) -> AppResult<Vec<PendingOutboxRow>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "
            SELECT id, account_id, to_json, COALESCE(cc_json, '[]'), subject, body_html, COALESCE(attachments_json, '[]'), in_reply_to, retry_count
            FROM outbox_queue
            WHERE status IN ('pending', 'failed') AND retry_count < 3
            ORDER BY created_at ASC
            ",
        )?;
        let rows = stmt.query_map([], |r| {
            let to_json: String = r.get(2)?;
            let cc_json: String = r.get(3)?;
            let att_json: String = r.get(6)?;
            Ok(PendingOutboxRow {
                id: r.get(0)?,
                account_id: r.get(1)?,
                to: serde_json::from_str(&to_json).unwrap_or_default(),
                cc: serde_json::from_str(&cc_json).unwrap_or_default(),
                subject: r.get(4)?,
                body_html: r.get(5)?,
                attachments: serde_json::from_str(&att_json).unwrap_or_default(),
                in_reply_to: r.get(7)?,
                retry_count: r.get(8)?,
            })
        })?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item?);
        }
        Ok(out)
    }

    pub fn update_outbox_status(
        &self,
        id: &str,
        status: &str,
        retry_count: i64,
        last_error: Option<&str>,
    ) -> AppResult<()> {
        let conn = self.lock()?;
        if status == "sent" {
            let now = chrono::Utc::now().timestamp();
            conn.execute(
                "UPDATE outbox_queue SET status = ?1, retry_count = ?2, last_error = ?3, created_at = ?4 WHERE id = ?5",
                params![status, retry_count, last_error, now, id],
            )?;
        } else {
            conn.execute(
                "UPDATE outbox_queue SET status = ?1, retry_count = ?2, last_error = ?3 WHERE id = ?4",
                params![status, retry_count, last_error, id],
            )?;
        }
        Ok(())
    }

    pub fn retry_outbox_item(&self, id: &str) -> AppResult<()> {
        let conn = self.lock()?;
        let now = chrono::Utc::now().timestamp();
        conn.execute(
            "UPDATE outbox_queue SET status = 'pending', retry_count = 0, last_error = NULL, created_at = ?2 WHERE id = ?1",
            params![id, now],
        )?;
        Ok(())
    }

    pub fn reset_interrupted_sending_outbox(&self) -> AppResult<usize> {
        let conn = self.lock()?;
        let affected = conn.execute(
            "UPDATE outbox_queue SET status = 'pending' WHERE status = 'sending'",
            [],
        )?;
        Ok(affected)
    }

    pub fn delete_outbox_item(&self, id: &str) -> AppResult<()> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM outbox_queue WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn list_outbox(&self) -> AppResult<Vec<OutboxItem>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "
            SELECT id, account_id, to_json, subject, status, retry_count, last_error, created_at
            FROM outbox_queue
            ORDER BY created_at DESC
            LIMIT 100
            ",
        )?;
        let rows = stmt.query_map([], |r| {
            let to_json: String = r.get(2)?;
            Ok(OutboxItem {
                id: r.get(0)?,
                account_id: r.get(1)?,
                to: serde_json::from_str(&to_json).unwrap_or_default(),
                subject: r.get(3)?,
                status: r.get(4)?,
                retry_count: r.get(5)?,
                last_error: r.get(6)?,
                created_at: r.get(7)?,
            })
        })?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item?);
        }
        Ok(out)
    }

    pub fn load_app_settings(&self) -> AppResult<AppSettings> {
        let conn = self.lock()?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT value FROM app_settings WHERE key = 'settings'",
                [],
                |r| r.get(0),
            )
            .optional()?;
        match raw {
            Some(json) => Ok(serde_json::from_str(&json).unwrap_or_default()),
            None => Ok(AppSettings::default()),
        }
    }

    pub fn save_app_settings(&self, settings: &AppSettings) -> AppResult<()> {
        let conn = self.lock()?;
        let json = serde_json::to_string(settings).map_err(|e| AppError::Internal(e.to_string()))?;
        conn.execute(
            "
            INSERT INTO app_settings (key, value) VALUES ('settings', ?1)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            ",
            params![json],
        )?;
        Ok(())
    }

    pub fn load_window_bounds(&self) -> AppResult<WindowBoundsState> {
        let conn = self.lock()?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT value FROM app_settings WHERE key = 'window_bounds'",
                [],
                |r| r.get(0),
            )
            .optional()?;
        match raw {
            Some(json) => Ok(serde_json::from_str(&json).unwrap_or_default()),
            None => Ok(WindowBoundsState::default()),
        }
    }

    pub fn save_window_bounds(&self, bounds: &WindowBoundsState) -> AppResult<()> {
        let conn = self.lock()?;
        let json = serde_json::to_string(bounds).map_err(|e| AppError::Internal(e.to_string()))?;
        conn.execute(
            "
            INSERT INTO app_settings (key, value) VALUES ('window_bounds', ?1)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            ",
            params![json],
        )?;
        Ok(())
    }

    pub fn insert_ai_digest(&self, item: &SavedAiDigest) -> AppResult<()> {
        let conn = self.lock()?;
        let report_json =
            serde_json::to_string(&item.report).map_err(|e| AppError::Internal(e.to_string()))?;
        conn.execute(
            "
            INSERT OR REPLACE INTO ai_digests (
              id, range, range_label, account_id, account_label,
              provider_name, model, total_count, unread_count,
              used_ai, report_json, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
            ",
            params![
                item.id,
                item.range,
                item.range_label,
                item.account_id,
                item.account_label,
                item.provider_name,
                item.model,
                item.total_count as i64,
                item.unread_count as i64,
                if item.used_ai { 1i64 } else { 0i64 },
                report_json,
                item.created_at,
            ],
        )?;
        // Trim older entries so history never grows unbounded in encrypted storage
        conn.execute(
            "
            DELETE FROM ai_digests
            WHERE id NOT IN (
              SELECT id FROM ai_digests ORDER BY created_at DESC LIMIT 50
            )
            ",
            [],
        )?;
        Ok(())
    }

    pub fn list_ai_digests(&self, limit: usize) -> AppResult<Vec<SavedAiDigest>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "
            SELECT
              id, range, range_label, account_id, account_label,
              provider_name, model, total_count, unread_count,
              used_ai, report_json, created_at
            FROM ai_digests
            ORDER BY created_at DESC
            LIMIT ?1
            ",
        )?;
        let rows = stmt.query_map(params![limit as i64], |r| {
            let report_json: String = r.get(10)?;
            let report = serde_json::from_str(&report_json).map_err(|e| {
                rusqlite::Error::FromSqlConversionFailure(
                    10,
                    rusqlite::types::Type::Text,
                    Box::new(e),
                )
            })?;
            Ok(SavedAiDigest {
                id: r.get(0)?,
                range: r.get(1)?,
                range_label: r.get(2)?,
                account_id: r.get(3)?,
                account_label: r.get(4)?,
                provider_name: r.get(5)?,
                model: r.get(6)?,
                total_count: r.get::<_, i64>(7)?.max(0) as usize,
                unread_count: r.get::<_, i64>(8)?.max(0) as usize,
                used_ai: r.get::<_, i64>(9)? != 0,
                report,
                created_at: r.get(11)?,
            })
        })?;
        let mut items = Vec::new();
        for row in rows {
            items.push(row?);
        }
        Ok(items)
    }

    pub fn delete_ai_digest(&self, id: &str) -> AppResult<()> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM ai_digests WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn upsert_contacts(&self, emails: &[String]) -> AppResult<()> {
        if emails.is_empty() {
            return Ok(());
        }
        let conn = self.lock()?;
        let mut own_emails = HashSet::new();
        {
            let mut stmt = conn.prepare("SELECT email FROM accounts")?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                let email: String = row.get(0)?;
                own_emails.insert(email.trim().to_lowercase());
            }
        }
        let now = chrono::Utc::now().timestamp();
        for raw in emails {
            let trimmed = raw.trim();
            let Some((_, domain)) = trimmed.split_once('@') else {
                continue;
            };
            if trimmed.contains(' ') || !domain.contains('.') {
                continue;
            }
            let normalized = trimmed.to_lowercase();
            if own_emails.contains(&normalized) {
                continue;
            }
            let existing_key: Option<String> = conn
                .query_row(
                    "SELECT email FROM contacts WHERE LOWER(email) = LOWER(?1) LIMIT 1",
                    params![normalized],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(key) = existing_key {
                conn.execute(
                    "UPDATE contacts SET use_count = use_count + 1, last_used_at = ?2 WHERE email = ?1",
                    params![key, now],
                )?;
            } else {
                conn.execute(
                    "INSERT INTO contacts (email, display_name, use_count, last_used_at) VALUES (?1, '', 1, ?2)",
                    params![normalized, now],
                )?;
            }
        }
        Ok(())
    }

    pub fn upsert_contact_record(&self, contact: &SavedContact) -> AppResult<()> {
        let trimmed = contact.email.trim();
        let Some((_, domain)) = trimmed.split_once('@') else {
            return Ok(());
        };
        if trimmed.contains(' ') || !domain.contains('.') {
            return Ok(());
        }
        let normalized = trimmed.to_lowercase();
        let conn = self.lock()?;
        let existing_key: Option<String> = conn
            .query_row(
                "SELECT email FROM contacts WHERE LOWER(email) = LOWER(?1) LIMIT 1",
                params![normalized],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(key) = existing_key {
            conn.execute(
                "
                UPDATE contacts SET
                  display_name = CASE WHEN TRIM(display_name) = '' THEN ?2 ELSE display_name END,
                  use_count = MAX(use_count, ?3),
                  last_used_at = MAX(last_used_at, ?4)
                WHERE email = ?1
                ",
                params![
                    key,
                    contact.display_name.trim(),
                    contact.use_count.max(1),
                    contact.last_used_at,
                ],
            )?;
        } else {
            conn.execute(
                "
                INSERT INTO contacts (email, display_name, use_count, last_used_at)
                VALUES (?1, ?2, ?3, ?4)
                ",
                params![
                    normalized,
                    contact.display_name.trim(),
                    contact.use_count.max(1),
                    contact.last_used_at,
                ],
            )?;
        }
        Ok(())
    }

    pub fn list_contacts(&self, limit: usize) -> AppResult<Vec<SavedContact>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "
            SELECT email, display_name, use_count, last_used_at
            FROM contacts
            ORDER BY last_used_at DESC, use_count DESC
            LIMIT ?1
            ",
        )?;
        let rows = stmt.query_map(params![limit.max(1) as i64], |r| {
            Ok(SavedContact {
                email: r.get(0)?,
                display_name: r.get(1)?,
                use_count: r.get(2)?,
                last_used_at: r.get(3)?,
            })
        })?;
        let mut items = Vec::new();
        for row in rows {
            items.push(row?);
        }
        Ok(items)
    }

    pub fn delete_contact(&self, email: &str) -> AppResult<()> {
        let conn = self.lock()?;
        conn.execute(
            "DELETE FROM contacts WHERE LOWER(email) = LOWER(?1)",
            params![email.trim()],
        )?;
        Ok(())
    }
}
