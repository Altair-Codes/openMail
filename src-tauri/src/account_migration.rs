use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use chacha20poly1305::{
    aead::{Aead, KeyInit},
    ChaCha20Poly1305, Nonce,
};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::Arc;
use zeroize::{Zeroize, Zeroizing};

use crate::db::repo::NewAccountRecord;
use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::mail::imap_worker::SyncManager;
use crate::models::{
    AccountMigrationExportResult, AccountMigrationImportInput, AccountMigrationImportItemResult,
    AccountMigrationImportResult, AccountMigrationPreview, MigrationPreviewAccount,
};
use crate::remote_sync::SyncedAccountRecord;
use crate::security::vault::{AccountSecret, GmailOAuthClientSecret, VaultStore};
use crate::security::vault_lock::pbkdf2_hmac_sha256;

const MIGRATION_SCHEMA: &str = "openmail.account.migration";
const MIGRATION_ENVELOPE_VERSION: u8 = 1;
const MIGRATION_PAYLOAD_VERSION: u8 = 1;
const MIGRATION_PBKDF2_ITERATIONS: u32 = 120_000;
const MIN_PASSPHRASE_LEN: usize = 6;
const MAX_MIGRATION_BYTES: usize = 5 * 1024 * 1024;
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 12;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncryptedMigrationEnvelope {
    pub schema: String,
    pub version: u8,
    pub kdf: String,
    pub iterations: u32,
    pub salt_hex: String,
    pub nonce_hex: String,
    pub ciphertext_b64: String,
    pub exported_at: i64,
    pub account_count: usize,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountMigrationPayload {
    pub schema_version: u8,
    pub exported_at: i64,
    pub accounts: Vec<SyncedAccountRecord>,
    pub gmail_oauth_client: Option<GmailOAuthClientSecret>,
    pub default_send_account_email: Option<String>,
}

fn validate_passphrase(raw: &str) -> AppResult<&str> {
    let trimmed = raw.trim();
    if trimmed.chars().count() < MIN_PASSPHRASE_LEN {
        return Err(AppError::InvalidInput(format!(
            "迁移文件加密口令至少需要 {MIN_PASSPHRASE_LEN} 个字符"
        )));
    }
    Ok(trimmed)
}

fn has_usable_secret(secret: Option<&AccountSecret>) -> bool {
    let Some(sec) = secret else {
        return false;
    };
    sec.password
        .as_deref()
        .map(str::trim)
        .is_some_and(|s| !s.is_empty())
        || sec
            .refresh_token
            .as_deref()
            .map(str::trim)
            .is_some_and(|s| !s.is_empty())
        || sec
            .access_token
            .as_deref()
            .map(str::trim)
            .is_some_and(|s| !s.is_empty())
}

/// Encrypts an account migration payload with PBKDF2-HMAC-SHA256 + ChaCha20-Poly1305.
pub fn encrypt_migration_payload(
    payload: &AccountMigrationPayload,
    passphrase: &str,
) -> AppResult<String> {
    let pass = validate_passphrase(passphrase)?;
    let plain_json = Zeroizing::new(
        serde_json::to_vec(payload)
            .map_err(|e| AppError::Crypto(format!("序列化迁移数据失败: {e}")))?,
    );

    let mut salt = [0u8; SALT_LEN];
    let mut nonce_bytes = [0u8; NONCE_LEN];
    rand::rngs::OsRng.fill_bytes(&mut salt);
    rand::rngs::OsRng.fill_bytes(&mut nonce_bytes);

    let mut key = pbkdf2_hmac_sha256(pass.as_bytes(), &salt, MIGRATION_PBKDF2_ITERATIONS);
    let cipher = ChaCha20Poly1305::new_from_slice(&key)
        .map_err(|e| AppError::Crypto(format!("初始化迁移加密算法失败: {e}")))?;
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, plain_json.as_slice())
        .map_err(|e| AppError::Crypto(format!("迁移数据加密失败: {e}")))?;
    key.zeroize();

    let envelope = EncryptedMigrationEnvelope {
        schema: MIGRATION_SCHEMA.to_string(),
        version: MIGRATION_ENVELOPE_VERSION,
        kdf: "pbkdf2-hmac-sha256".to_string(),
        iterations: MIGRATION_PBKDF2_ITERATIONS,
        salt_hex: hex::encode(salt),
        nonce_hex: hex::encode(nonce_bytes),
        ciphertext_b64: B64.encode(&ciphertext),
        exported_at: payload.exported_at,
        account_count: payload.accounts.len(),
    };

    serde_json::to_string_pretty(&envelope)
        .map_err(|e| AppError::Crypto(format!("封装迁移信封失败: {e}")))
}

/// Decrypts and validates an encrypted openMail account migration envelope.
pub fn decrypt_migration_payload(
    raw_content: &str,
    passphrase: &str,
) -> AppResult<AccountMigrationPayload> {
    if raw_content.len() > MAX_MIGRATION_BYTES {
        return Err(AppError::InvalidInput(
            "迁移文件体积超过 5 MB 限制".to_string(),
        ));
    }
    let pass = validate_passphrase(passphrase)?;
    let cleaned = raw_content.trim_start_matches('\u{feff}').trim();
    if cleaned.is_empty() {
        return Err(AppError::InvalidInput(
            "迁移文件内容为空，请选择有效的 .openmail.json 文件".to_string(),
        ));
    }

    let envelope: EncryptedMigrationEnvelope = serde_json::from_str(cleaned).map_err(|_| {
        AppError::InvalidInput("迁移文件格式无效，不是受支持的 openMail 账号迁移文件".to_string())
    })?;

    if envelope.schema != MIGRATION_SCHEMA {
        return Err(AppError::InvalidInput(
            "迁移文件标识不匹配，请选择 openMail 导出的账号迁移文件".to_string(),
        ));
    }
    if envelope.version != MIGRATION_ENVELOPE_VERSION || envelope.kdf != "pbkdf2-hmac-sha256" {
        return Err(AppError::InvalidInput(format!(
            "不支持的迁移文件版本 ({})",
            envelope.version
        )));
    }
    if envelope.iterations < 10_000 || envelope.iterations > 2_000_000 {
        return Err(AppError::Crypto("迁移文件 KDF 参数异常".to_string()));
    }

    let salt = hex::decode(envelope.salt_hex.trim())
        .map_err(|_| AppError::Crypto("迁移文件盐值损坏".to_string()))?;
    let nonce_bytes = hex::decode(envelope.nonce_hex.trim())
        .map_err(|_| AppError::Crypto("迁移文件 nonce 损坏".to_string()))?;
    if salt.len() != SALT_LEN || nonce_bytes.len() != NONCE_LEN {
        return Err(AppError::Crypto("迁移文件加密参数长度无效".to_string()));
    }
    let ciphertext = B64
        .decode(envelope.ciphertext_b64.trim())
        .map_err(|_| AppError::Crypto("迁移文件密文编码损坏".to_string()))?;

    let mut key = pbkdf2_hmac_sha256(pass.as_bytes(), &salt, envelope.iterations);
    let cipher = ChaCha20Poly1305::new_from_slice(&key)
        .map_err(|e| AppError::Crypto(format!("初始化迁移解密算法失败: {e}")))?;
    let nonce = Nonce::from_slice(&nonce_bytes);
    let decrypted = Zeroizing::new(
        cipher
            .decrypt(nonce, ciphertext.as_slice())
            .map_err(|_| AppError::Crypto("迁移口令错误，或迁移文件已损坏".to_string()))?,
    );
    key.zeroize();

    let payload: AccountMigrationPayload =
        serde_json::from_slice(decrypted.as_slice())
            .map_err(|e| AppError::Crypto(format!("解析解密后的迁移数据失败: {e}")))?;

    if payload.schema_version != MIGRATION_PAYLOAD_VERSION {
        return Err(AppError::InvalidInput(format!(
            "不支持的迁移载荷版本 ({})",
            payload.schema_version
        )));
    }

    Ok(payload)
}

/// Exports selected accounts (including keychain credentials) into an encrypted migration bundle.
pub fn export_accounts_migration(
    db: &Database,
    vault: &Arc<dyn VaultStore>,
    account_ids: &[String],
    passphrase: &str,
) -> AppResult<AccountMigrationExportResult> {
    let selected_ids: HashSet<String> = account_ids
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if selected_ids.is_empty() {
        return Err(AppError::InvalidInput(
            "请至少选择一个要导出的账号".to_string(),
        ));
    }

    let all_accounts = db.list_accounts()?;
    let matched: Vec<_> = all_accounts
        .into_iter()
        .filter(|a| selected_ids.contains(&a.id))
        .collect();
    if matched.is_empty() {
        return Err(AppError::NotFound("未找到可导出的邮箱账号".to_string()));
    }

    let settings = db.load_app_settings()?;
    let mut default_send_account_email: Option<String> = None;
    let mut has_oauth2 = false;
    let mut missing_secret_emails = Vec::new();
    let mut exported_accounts = Vec::with_capacity(matched.len());

    for acc in matched {
        if acc.auth_type == "oauth2" {
            has_oauth2 = true;
        }
        if settings.default_send_account_id.as_deref() == Some(acc.id.as_str()) {
            default_send_account_email = Some(acc.email.clone());
        }

        let secret = vault.load_account_secret(&acc.id).ok();
        if !has_usable_secret(secret.as_ref()) {
            missing_secret_emails.push(acc.email.clone());
        }

        exported_accounts.push(SyncedAccountRecord {
            id: acc.id,
            display_name: acc.display_name,
            email: acc.email,
            provider: acc.provider,
            auth_type: acc.auth_type,
            imap_host: acc.imap_host,
            imap_port: acc.imap_port,
            smtp_host: acc.smtp_host,
            smtp_port: acc.smtp_port,
            proxy_url: acc.proxy_url,
            auto_append_sent: acc.auto_append_sent,
            signature: acc.signature,
            color_hex: acc.color_hex,
            secret,
        });
    }

    let gmail_oauth_client = if has_oauth2 {
        vault.load_gmail_oauth_client()?
    } else {
        None
    };
    let includes_gmail_oauth_client = gmail_oauth_client.is_some();
    let exported_at = chrono::Utc::now().timestamp();
    let accounts_count = exported_accounts.len();

    let payload = AccountMigrationPayload {
        schema_version: MIGRATION_PAYLOAD_VERSION,
        exported_at,
        accounts: exported_accounts,
        gmail_oauth_client,
        default_send_account_email,
    };

    let content = encrypt_migration_payload(&payload, passphrase)?;
    let file_name = format!(
        "openmail-accounts-{}.openmail.json",
        chrono::Local::now().format("%Y%m%d")
    );
    let message = if missing_secret_emails.is_empty() {
        format!("已加密导出 {accounts_count} 个账号及授权凭据")
    } else {
        format!(
            "已加密导出 {accounts_count} 个账号（其中 {} 个账号本机缺少凭据）",
            missing_secret_emails.len()
        )
    };

    Ok(AccountMigrationExportResult {
        file_name,
        content,
        exported_at,
        accounts_count,
        includes_gmail_oauth_client,
        missing_secret_emails,
        message,
    })
}

/// Decrypts an encrypted migration bundle and returns sanitized account previews without secrets.
pub fn preview_accounts_migration(
    db: &Database,
    raw_content: &str,
    passphrase: &str,
) -> AppResult<AccountMigrationPreview> {
    let payload = decrypt_migration_payload(raw_content, passphrase)?;
    let existing_emails: HashSet<String> = db
        .list_accounts()?
        .into_iter()
        .map(|a| a.email.trim().to_ascii_lowercase())
        .collect();

    let mut seen = HashSet::new();
    let mut accounts = Vec::with_capacity(payload.accounts.len());
    for acc in &payload.accounts {
        let email_key = acc.email.trim().to_ascii_lowercase();
        if email_key.is_empty() || !seen.insert(email_key.clone()) {
            continue;
        }
        accounts.push(MigrationPreviewAccount {
            id: acc.id.clone(),
            display_name: acc.display_name.clone(),
            email: acc.email.clone(),
            provider: acc.provider.clone(),
            auth_type: acc.auth_type.clone(),
            imap_host: acc.imap_host.clone(),
            imap_port: acc.imap_port,
            smtp_host: acc.smtp_host.clone(),
            smtp_port: acc.smtp_port,
            color_hex: acc.color_hex.clone(),
            has_secret: has_usable_secret(acc.secret.as_ref()),
            already_exists: existing_emails.contains(&email_key),
        });
    }

    Ok(AccountMigrationPreview {
        schema_version: payload.schema_version,
        exported_at: payload.exported_at,
        accounts,
        has_gmail_oauth_client: payload.gmail_oauth_client.is_some(),
        default_send_account_email: payload.default_send_account_email,
    })
}

/// Imports selected accounts from an encrypted migration bundle into DB and OS keyring.
pub fn import_accounts_migration(
    db: &Database,
    vault: &Arc<dyn VaultStore>,
    sync_manager: Option<&SyncManager>,
    input: &AccountMigrationImportInput,
) -> AppResult<AccountMigrationImportResult> {
    let strategy = input.conflict_strategy.trim().to_ascii_lowercase();
    if strategy != "skip" && strategy != "overwrite" {
        return Err(AppError::InvalidInput(
            "冲突处理策略仅支持 skip 或 overwrite".to_string(),
        ));
    }

    let selected_emails: HashSet<String> = input
        .selected_emails
        .iter()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    if selected_emails.is_empty() {
        return Err(AppError::InvalidInput(
            "请至少选择一个要导入的账号".to_string(),
        ));
    }

    let payload = decrypt_migration_payload(&input.content, &input.passphrase)?;

    let mut seen_emails = HashSet::new();
    let mut imported_count = 0usize;
    let mut updated_count = 0usize;
    let mut skipped_count = 0usize;
    let mut items = Vec::new();

    for acc in payload.accounts {
        let email_lower = acc.email.trim().to_ascii_lowercase();
        if email_lower.is_empty()
            || !selected_emails.contains(&email_lower)
            || !seen_emails.insert(email_lower.clone())
        {
            continue;
        }

        let secret_usable = has_usable_secret(acc.secret.as_ref());
        let existing = db.get_account_by_email(&acc.email)?;

        let (effective_id, action) = match existing {
            Some(_ex) if strategy == "skip" => {
                skipped_count += 1;
                items.push(AccountMigrationImportItemResult {
                    email: acc.email,
                    display_name: acc.display_name,
                    action: "skipped".to_string(),
                    has_secret: secret_usable,
                    note: Some("本机已存在同邮箱账号，已跳过".to_string()),
                });
                continue;
            }
            Some(ex) => {
                updated_count += 1;
                (ex.id, "updated")
            }
            None => {
                let trimmed_id = acc.id.trim();
                let new_id = if trimmed_id.is_empty() || db.get_account(trimmed_id).is_ok() {
                    uuid::Uuid::new_v4().to_string()
                } else {
                    trimmed_id.to_string()
                };
                imported_count += 1;
                (new_id, "imported")
            }
        };

        let mut note = None;
        let credential_key = if secret_usable {
            if let Some(sec) = &acc.secret {
                vault.save_account_secret(&effective_id, sec)?
            } else {
                vault.credential_key_for_account(&effective_id)
            }
        } else {
            note = Some("该账号迁移包内未含凭据，请在账号设置中补充授权码或重新授权".to_string());
            vault.credential_key_for_account(&effective_id)
        };

        db.insert_or_update_account(&NewAccountRecord {
            id: effective_id.clone(),
            display_name: acc.display_name.clone(),
            email: acc.email.clone(),
            provider: acc.provider,
            auth_type: acc.auth_type,
            credential_key,
            imap_host: acc.imap_host,
            imap_port: acc.imap_port,
            smtp_host: acc.smtp_host,
            smtp_port: acc.smtp_port,
            proxy_url: acc.proxy_url,
            auto_append_sent: acc.auto_append_sent,
            signature: acc.signature,
            color_hex: acc.color_hex,
        })?;
        db.ensure_default_folders(&effective_id)?;

        if let Some(sm) = sync_manager {
            if let Ok(summary) = db.get_account(&effective_id) {
                sm.start_or_restart_worker(summary);
            }
        }

        items.push(AccountMigrationImportItemResult {
            email: acc.email,
            display_name: acc.display_name,
            action: action.to_string(),
            has_secret: secret_usable,
            note,
        });
    }

    let mut gmail_oauth_client_imported = false;
    if let Some(client) = payload.gmail_oauth_client {
        let existing_client = vault.load_gmail_oauth_client()?;
        if existing_client.is_none() || strategy == "overwrite" {
            vault.save_gmail_oauth_client(&client)?;
            gmail_oauth_client_imported = true;
        }
    }

    if let Some(default_email) = payload.default_send_account_email.as_deref() {
        let mut settings = db.load_app_settings()?;
        if settings.default_send_account_id.is_none() {
            if let Some(acc) = db.get_account_by_email(default_email)? {
                settings.default_send_account_id = Some(acc.id);
                db.save_app_settings(&settings)?;
            }
        }
    }

    let message = format!(
        "迁移导入完成：新增 {imported_count} 个、覆盖更新 {updated_count} 个、跳过 {skipped_count} 个账号"
    );

    Ok(AccountMigrationImportResult {
        ok: true,
        imported_count,
        updated_count,
        skipped_count,
        gmail_oauth_client_imported,
        items,
        message,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_payload() -> AccountMigrationPayload {
        AccountMigrationPayload {
            schema_version: MIGRATION_PAYLOAD_VERSION,
            exported_at: 1_766_544_000,
            accounts: vec![SyncedAccountRecord {
                id: "acc-1".to_string(),
                display_name: "Alice".to_string(),
                email: "alice@example.com".to_string(),
                provider: "gmail".to_string(),
                auth_type: "app_password".to_string(),
                imap_host: "imap.gmail.com".to_string(),
                imap_port: 993,
                smtp_host: "smtp.gmail.com".to_string(),
                smtp_port: 465,
                proxy_url: Some("system".to_string()),
                auto_append_sent: true,
                signature: "Best".to_string(),
                color_hex: "#007aff".to_string(),
                secret: Some(AccountSecret {
                    password: Some("abcd1234efgh5678".to_string()),
                    access_token: None,
                    refresh_token: None,
                    expires_at: None,
                }),
            }],
            gmail_oauth_client: Some(GmailOAuthClientSecret {
                client_id: "client-id.apps.googleusercontent.com".to_string(),
                client_secret: Some("client-secret".to_string()),
            }),
            default_send_account_email: Some("alice@example.com".to_string()),
        }
    }

    #[test]
    fn migration_encrypt_and_decrypt_roundtrip() {
        let payload = sample_payload();
        let raw = encrypt_migration_payload(&payload, "strong-pass-123").unwrap();
        assert!(!raw.contains("abcd1234efgh5678"));
        assert!(!raw.contains("client-secret"));

        // Supports UTF-8 BOM prefix
        let with_bom = format!("\u{feff}{raw}");
        let decoded = decrypt_migration_payload(&with_bom, "strong-pass-123").unwrap();
        assert_eq!(decoded.accounts.len(), 1);
        assert_eq!(decoded.accounts[0].email, "alice@example.com");
        assert_eq!(
            decoded.accounts[0]
                .secret
                .as_ref()
                .and_then(|s| s.password.as_deref()),
            Some("abcd1234efgh5678")
        );
        assert_eq!(
            decoded
                .gmail_oauth_client
                .as_ref()
                .map(|c| c.client_id.as_str()),
            Some("client-id.apps.googleusercontent.com")
        );
    }

    #[test]
    fn migration_rejects_wrong_passphrase_corrupt_json_and_oversized_input() {
        let payload = sample_payload();
        let raw = encrypt_migration_payload(&payload, "correct-pass").unwrap();

        assert!(decrypt_migration_payload(&raw, "wrong-pass").is_err());
        assert!(decrypt_migration_payload(&raw, "123").is_err());
        assert!(decrypt_migration_payload("{not-valid-json", "correct-pass").is_err());

        let wrong_schema = raw.replace(MIGRATION_SCHEMA, "other.schema");
        assert!(decrypt_migration_payload(&wrong_schema, "correct-pass").is_err());

        let oversized = "x".repeat(MAX_MIGRATION_BYTES + 1);
        assert!(decrypt_migration_payload(&oversized, "correct-pass").is_err());
    }
}
