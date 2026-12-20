use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use chacha20poly1305::{
    aead::{Aead, KeyInit},
    ChaCha20Poly1305, Nonce,
};
use rand::RngCore;
use reqwest::{Method, RequestBuilder, StatusCode};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use url::Url;
use zeroize::{Zeroize, Zeroizing};

use crate::db::repo::NewAccountRecord;
use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::mail::imap_worker::SyncManager;
use crate::mail::proxy_dial::apply_proxy_to_reqwest_builder;
use crate::models::{
    default_category_order, AiProviderConfig, RemoteSyncActionResult, RemoteSyncConfig,
    RemoteSyncTestResult, SavedAiDigest, SavedContact,
};
use crate::security::vault::{AccountSecret, RemoteSyncSecret, VaultStore};
use crate::security::vault_lock::pbkdf2_hmac_sha256;

const SYNC_SNAPSHOT_FILENAME: &str = "openmail-sync-v1.enc";
const SYNC_ENVELOPE_VERSION: u8 = 1;
const SYNC_PAYLOAD_VERSION: u8 = 1;
const SYNC_PBKDF2_ITERATIONS: u32 = 120_000;
const MIN_PASSPHRASE_LEN: usize = 6;
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 12;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncryptedSyncEnvelope {
    pub version: u8,
    pub kdf: String,
    pub iterations: u32,
    pub salt_hex: String,
    pub nonce_hex: String,
    pub ciphertext_b64: String,
    pub updated_at: i64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedAccountRecord {
    pub id: String,
    pub display_name: String,
    pub email: String,
    pub provider: String,
    pub auth_type: String,
    pub imap_host: String,
    pub imap_port: u16,
    pub smtp_host: String,
    pub smtp_port: u16,
    pub proxy_url: Option<String>,
    pub auto_append_sent: bool,
    pub signature: String,
    pub color_hex: String,
    pub secret: Option<AccountSecret>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedAiProviderRecord {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub model: String,
    pub proxy_url: Option<String>,
    pub api_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SyncedPreferences {
    pub theme: String,
    pub auto_load_remote_images: bool,
    pub default_send_account_id: Option<String>,
    pub active_ai_provider_id: Option<String>,
    pub category_order: Vec<String>,
    pub minimize_to_tray_on_close: bool,
}

impl Default for SyncedPreferences {
    fn default() -> Self {
        Self {
            theme: "system".to_string(),
            auto_load_remote_images: false,
            default_send_account_id: None,
            active_ai_provider_id: None,
            category_order: default_category_order(),
            minimize_to_tray_on_close: true,
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncSnapshotPayload {
    pub schema_version: u8,
    pub updated_at: i64,
    pub accounts: Vec<SyncedAccountRecord>,
    pub ai_providers: Vec<SyncedAiProviderRecord>,
    pub contacts: Vec<SavedContact>,
    pub ai_digests: Vec<SavedAiDigest>,
    pub preferences: SyncedPreferences,
}

/// Validates and normalizes remote WebDAV server URL + subdirectory.
/// Returns `(dir_url_with_slash, mkcol_level_urls, snapshot_file_url)`.
pub fn normalize_remote_paths(
    server_url: &str,
    remote_dir: &str,
) -> AppResult<(String, Vec<String>, String)> {
    let trimmed_server = server_url.trim();
    if trimmed_server.is_empty() {
        return Err(AppError::InvalidInput(
            "远程服务器地址（WebDAV URL）不能为空".to_string(),
        ));
    }
    let parsed = Url::parse(trimmed_server)
        .map_err(|e| AppError::InvalidInput(format!("远程服务器地址格式无效: {e}")))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AppError::InvalidInput(
            "远程同步服务器仅支持 http:// 或 https:// WebDAV 地址".to_string(),
        ));
    }
    if parsed.host_str().is_none() {
        return Err(AppError::InvalidInput(
            "远程服务器地址缺少有效主机名".to_string(),
        ));
    }

    let mut base_url = parsed;
    base_url.set_query(None);
    base_url.set_fragment(None);

    let mut base_segments: Vec<String> = base_url
        .path_segments()
        .map(|it| {
            it.filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .collect()
        })
        .unwrap_or_default();

    let extra_segments: Vec<String> = remote_dir
        .trim()
        .split(['/', '\\'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .collect();

    for seg in &extra_segments {
        if seg == "." || seg == ".." {
            return Err(AppError::InvalidInput(
                "远程目录中不允许包含 '.' 或 '..' 路径穿越段".to_string(),
            ));
        }
    }

    let mut mkcol_urls = Vec::with_capacity(extra_segments.len());
    for seg in extra_segments {
        base_segments.push(seg);
        let mut level_url = base_url.clone();
        {
            let mut segs = level_url
                .path_segments_mut()
                .map_err(|_| AppError::InvalidInput("远程服务器地址不支持目录拼接".to_string()))?;
            segs.clear();
            for part in &base_segments {
                segs.push(part);
            }
            segs.push("");
        }
        mkcol_urls.push(level_url.to_string());
    }

    let mut dir_url = base_url.clone();
    {
        let mut segs = dir_url
            .path_segments_mut()
            .map_err(|_| AppError::InvalidInput("远程服务器地址不支持目录拼接".to_string()))?;
        segs.clear();
        for part in &base_segments {
            segs.push(part);
        }
        segs.push("");
    }

    let mut file_url = base_url;
    {
        let mut segs = file_url
            .path_segments_mut()
            .map_err(|_| AppError::InvalidInput("远程服务器地址不支持文件路径拼接".to_string()))?;
        segs.clear();
        for part in &base_segments {
            segs.push(part);
        }
        segs.push(SYNC_SNAPSHOT_FILENAME);
    }

    Ok((dir_url.to_string(), mkcol_urls, file_url.to_string()))
}

fn validate_passphrase(raw: &str) -> AppResult<&str> {
    let trimmed = raw.trim();
    if trimmed.chars().count() < MIN_PASSPHRASE_LEN {
        return Err(AppError::InvalidInput(format!(
            "端到端同步加密口令至少需要 {MIN_PASSPHRASE_LEN} 个字符"
        )));
    }
    Ok(trimmed)
}

pub fn encrypt_sync_payload(payload: &SyncSnapshotPayload, passphrase: &str) -> AppResult<Vec<u8>> {
    let pass = validate_passphrase(passphrase)?;
    let plain_json = Zeroizing::new(
        serde_json::to_vec(payload)
            .map_err(|e| AppError::Crypto(format!("序列化同步数据失败: {e}")))?,
    );

    let mut salt = [0u8; SALT_LEN];
    let mut nonce_bytes = [0u8; NONCE_LEN];
    rand::rngs::OsRng.fill_bytes(&mut salt);
    rand::rngs::OsRng.fill_bytes(&mut nonce_bytes);

    let mut key = pbkdf2_hmac_sha256(pass.as_bytes(), &salt, SYNC_PBKDF2_ITERATIONS);
    let cipher = ChaCha20Poly1305::new_from_slice(&key)
        .map_err(|e| AppError::Crypto(format!("初始化加密算法失败: {e}")))?;
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, plain_json.as_slice())
        .map_err(|e| AppError::Crypto(format!("同步数据加密失败: {e}")))?;
    key.zeroize();

    let envelope = EncryptedSyncEnvelope {
        version: SYNC_ENVELOPE_VERSION,
        kdf: "pbkdf2-hmac-sha256".to_string(),
        iterations: SYNC_PBKDF2_ITERATIONS,
        salt_hex: hex::encode(salt),
        nonce_hex: hex::encode(nonce_bytes),
        ciphertext_b64: B64.encode(&ciphertext),
        updated_at: payload.updated_at,
    };

    serde_json::to_vec(&envelope).map_err(|e| AppError::Crypto(format!("封装加密信封失败: {e}")))
}

pub fn decrypt_sync_payload(raw: &[u8], passphrase: &str) -> AppResult<SyncSnapshotPayload> {
    let pass = validate_passphrase(passphrase)?;
    let envelope: EncryptedSyncEnvelope = serde_json::from_slice(raw)
        .map_err(|_| AppError::Crypto("远程同步文件格式无效，不是受支持的 openMail 加密快照".to_string()))?;

    if envelope.version != SYNC_ENVELOPE_VERSION || envelope.kdf != "pbkdf2-hmac-sha256" {
        return Err(AppError::Crypto(format!(
            "不支持的远程同步快照版本 ({})",
            envelope.version
        )));
    }
    if envelope.iterations < 10_000 || envelope.iterations > 2_000_000 {
        return Err(AppError::Crypto("远程同步文件 KDF 参数异常".to_string()));
    }

    let salt = hex::decode(envelope.salt_hex.trim())
        .map_err(|_| AppError::Crypto("远程同步文件盐值损坏".to_string()))?;
    let nonce_bytes = hex::decode(envelope.nonce_hex.trim())
        .map_err(|_| AppError::Crypto("远程同步文件 nonce 损坏".to_string()))?;
    if salt.len() != SALT_LEN || nonce_bytes.len() != NONCE_LEN {
        return Err(AppError::Crypto("远程同步文件加密参数长度无效".to_string()));
    }
    let ciphertext = B64
        .decode(envelope.ciphertext_b64.trim())
        .map_err(|_| AppError::Crypto("远程同步文件密文编码损坏".to_string()))?;

    let mut key = pbkdf2_hmac_sha256(pass.as_bytes(), &salt, envelope.iterations);
    let cipher = ChaCha20Poly1305::new_from_slice(&key)
        .map_err(|e| AppError::Crypto(format!("初始化解密算法失败: {e}")))?;
    let nonce = Nonce::from_slice(&nonce_bytes);
    let decrypted = Zeroizing::new(
        cipher
            .decrypt(nonce, ciphertext.as_slice())
            .map_err(|_| {
                AppError::Crypto("端到端同步加密口令错误，或远程同步文件已损坏".to_string())
            })?,
    );
    key.zeroize();

    serde_json::from_slice(decrypted.as_slice())
        .map_err(|e| AppError::Crypto(format!("解析解密后的同步数据失败: {e}")))
}

fn build_webdav_client(proxy_url: Option<&str>, timeout_secs: u64) -> AppResult<reqwest::Client> {
    let builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .redirect(reqwest::redirect::Policy::limited(3));
    let builder = apply_proxy_to_reqwest_builder(builder, proxy_url)?;
    builder
        .build()
        .map_err(|e| AppError::Network(format!("创建远程同步 HTTP 客户端失败: {e}")))
}

fn apply_auth(req: RequestBuilder, username: &str, password: Option<&str>) -> RequestBuilder {
    let user = username.trim();
    if user.is_empty() {
        req
    } else {
        req.basic_auth(user, password)
    }
}

fn map_webdav_auth_status(status: StatusCode, context: &str) -> AppResult<()> {
    if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
        return Err(AppError::Network(format!(
            "{context}鉴权失败 (HTTP {})：请检查用户名与服务器密码/应用密码是否正确",
            status.as_u16()
        )));
    }
    Ok(())
}

async fn ensure_remote_directory(
    client: &reqwest::Client,
    mkcol_urls: &[String],
    username: &str,
    password: Option<&str>,
) -> AppResult<()> {
    let mkcol = Method::from_bytes(b"MKCOL")
        .map_err(|e| AppError::Internal(format!("构建 MKCOL 方法失败: {e}")))?;

    for url in mkcol_urls {
        let resp = apply_auth(client.request(mkcol.clone(), url), username, password)
            .send()
            .await
            .map_err(|e| AppError::Network(format!("创建远程目录失败 ({url}): {e}")))?;
        let status = resp.status();
        map_webdav_auth_status(status, "访问远程同步目录")?;
        // 201 Created, 200/204 OK, 301/302 Redirect, 405 Already exists (RFC 4918), 409 Parent exists in some servers handled by earlier levels
        if !(status.is_success()
            || status.is_redirection()
            || status == StatusCode::METHOD_NOT_ALLOWED)
        {
            return Err(AppError::Network(format!(
                "无法创建或进入远程目录 ({url})，HTTP {}",
                status.as_u16()
            )));
        }
    }
    Ok(())
}

async fn check_remote_snapshot_exists(
    client: &reqwest::Client,
    file_url: &str,
    username: &str,
    password: Option<&str>,
) -> AppResult<bool> {
    let head_resp = apply_auth(client.head(file_url), username, password)
        .send()
        .await
        .map_err(|e| AppError::Network(format!("探测远程同步文件失败: {e}")))?;
    let status = head_resp.status();
    map_webdav_auth_status(status, "读取远程同步文件")?;
    if status.is_success() {
        return Ok(true);
    }
    if status == StatusCode::NOT_FOUND {
        return Ok(false);
    }
    if status == StatusCode::METHOD_NOT_ALLOWED {
        let propfind = Method::from_bytes(b"PROPFIND")
            .map_err(|e| AppError::Internal(format!("构建 PROPFIND 方法失败: {e}")))?;
        let pf_resp = apply_auth(
            client.request(propfind, file_url).header("Depth", "0"),
            username,
            password,
        )
        .send()
        .await
        .map_err(|e| AppError::Network(format!("PROPFIND 探测远程同步文件失败: {e}")))?;
        let pf_status = pf_resp.status();
        map_webdav_auth_status(pf_status, "读取远程同步文件")?;
        return Ok(pf_status.is_success() || pf_status == StatusCode::MULTI_STATUS);
    }
    Ok(false)
}

pub async fn test_remote_sync(
    config: &RemoteSyncConfig,
    secret: &RemoteSyncSecret,
) -> AppResult<RemoteSyncTestResult> {
    let started = Instant::now();
    let (dir_url, mkcol_urls, file_url) =
        normalize_remote_paths(&config.server_url, &config.remote_dir)?;
    let client = build_webdav_client(config.proxy_url.as_deref(), 15)?;
    let pwd = secret.password.as_deref();

    if !mkcol_urls.is_empty() {
        ensure_remote_directory(&client, &mkcol_urls, &config.username, pwd).await?;
    } else {
        let propfind = Method::from_bytes(b"PROPFIND")
            .map_err(|e| AppError::Internal(format!("构建 PROPFIND 方法失败: {e}")))?;
        let resp = apply_auth(
            client.request(propfind, &dir_url).header("Depth", "0"),
            &config.username,
            pwd,
        )
        .send()
        .await
        .map_err(|e| AppError::Network(format!("连接远程服务器失败: {e}")))?;
        let status = resp.status();
        map_webdav_auth_status(status, "连接远程同步服务器")?;
        if status == StatusCode::METHOD_NOT_ALLOWED {
            let opt_resp = apply_auth(
                client.request(Method::OPTIONS, &dir_url),
                &config.username,
                pwd,
            )
            .send()
            .await
            .map_err(|e| AppError::Network(format!("探测远程服务器失败: {e}")))?;
            map_webdav_auth_status(opt_resp.status(), "连接远程同步服务器")?;
        } else if !(status.is_success() || status == StatusCode::MULTI_STATUS) {
            return Err(AppError::Network(format!(
                "远程目录探测失败 ({dir_url})，HTTP {}",
                status.as_u16()
            )));
        }
    }

    let snapshot_exists =
        check_remote_snapshot_exists(&client, &file_url, &config.username, pwd).await?;
    let latency_ms = started.elapsed().as_millis() as u64;
    let message = if snapshot_exists {
        format!("连接成功 ({latency_ms}ms) · 检测到已有加密同步文件，可点击「从远程拉取」或「上传加密同步」")
    } else {
        format!("连接成功 ({latency_ms}ms) · 远程目录已就绪（尚无同步文件），点击「上传加密同步」创建首次快照")
    };

    Ok(RemoteSyncTestResult {
        ok: true,
        latency_ms,
        remote_file_url: file_url,
        remote_snapshot_exists: snapshot_exists,
        message,
    })
}

pub async fn push_remote_sync(
    db: &Database,
    vault: &Arc<dyn VaultStore>,
    config: &RemoteSyncConfig,
    secret: &RemoteSyncSecret,
) -> AppResult<RemoteSyncActionResult> {
    let passphrase = secret
        .passphrase
        .as_deref()
        .ok_or_else(|| AppError::InvalidInput("请先设置端到端同步加密口令（至少 6 位）".to_string()))?;
    let _ = validate_passphrase(passphrase)?;

    let (_, mkcol_urls, file_url) =
        normalize_remote_paths(&config.server_url, &config.remote_dir)?;

    let accounts = db.list_accounts()?;
    let mut synced_accounts = Vec::with_capacity(accounts.len());
    for acc in accounts {
        let acc_secret = vault.load_account_secret(&acc.id).ok();
        synced_accounts.push(SyncedAccountRecord {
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
            secret: acc_secret,
        });
    }

    let settings = db.load_app_settings()?;
    let mut synced_ai = Vec::with_capacity(settings.ai_providers.len());
    for p in &settings.ai_providers {
        let key = vault
            .load_ai_api_key(&p.id)
            .ok()
            .flatten()
            .map(|k| k.as_str().to_string());
        synced_ai.push(SyncedAiProviderRecord {
            id: p.id.clone(),
            name: p.name.clone(),
            base_url: p.base_url.clone(),
            model: p.model.clone(),
            proxy_url: p.proxy_url.clone(),
            api_key: key,
        });
    }

    let contacts = db.list_contacts(500)?;
    let ai_digests = db.list_ai_digests(50)?;
    let now = chrono::Utc::now().timestamp();

    let accounts_count = synced_accounts.len();
    let ai_providers_count = synced_ai.len();
    let contacts_count = contacts.len();
    let digests_count = ai_digests.len();

    let payload = SyncSnapshotPayload {
        schema_version: SYNC_PAYLOAD_VERSION,
        updated_at: now,
        accounts: synced_accounts,
        ai_providers: synced_ai,
        contacts,
        ai_digests,
        preferences: SyncedPreferences {
            theme: settings.theme.clone(),
            auto_load_remote_images: settings.auto_load_remote_images,
            default_send_account_id: settings.default_send_account_id.clone(),
            active_ai_provider_id: settings.active_ai_provider_id.clone(),
            category_order: if settings.category_order.len() == 4 {
                settings.category_order.clone()
            } else {
                default_category_order()
            },
            minimize_to_tray_on_close: settings.minimize_to_tray_on_close,
        },
    };

    let encrypted_bytes = encrypt_sync_payload(&payload, passphrase)?;
    let client = build_webdav_client(config.proxy_url.as_deref(), 30)?;
    let pwd = secret.password.as_deref();

    if !mkcol_urls.is_empty() {
        ensure_remote_directory(&client, &mkcol_urls, &config.username, pwd).await?;
    }

    let resp = apply_auth(
        client
            .put(&file_url)
            .header("Content-Type", "application/octet-stream")
            .body(encrypted_bytes),
        &config.username,
        pwd,
    )
    .send()
    .await
    .map_err(|e| AppError::Network(format!("上传加密同步文件失败: {e}")))?;
    let status = resp.status();
    map_webdav_auth_status(status, "上传加密同步文件")?;
    if !status.is_success() {
        return Err(AppError::Network(format!(
            "上传加密同步文件失败，HTTP {}",
            status.as_u16()
        )));
    }

    let message = format!(
        "已上传加密同步快照：{accounts_count} 个账号、{ai_providers_count} 个 AI 厂商、{contacts_count} 个常用联系人、{digests_count} 条 AI 摘要"
    );

    let mut latest = db.load_app_settings()?;
    latest.remote_sync.last_sync_at = Some(now);
    latest.remote_sync.last_sync_status = Some(message.clone());
    db.save_app_settings(&latest)?;

    Ok(RemoteSyncActionResult {
        ok: true,
        direction: "push".to_string(),
        synced_at: now,
        accounts_count,
        ai_providers_count,
        contacts_count,
        digests_count,
        message,
    })
}

pub async fn pull_remote_sync(
    db: &Database,
    vault: &Arc<dyn VaultStore>,
    sync_manager: &SyncManager,
    config: &RemoteSyncConfig,
    secret: &RemoteSyncSecret,
) -> AppResult<RemoteSyncActionResult> {
    let passphrase = secret
        .passphrase
        .as_deref()
        .ok_or_else(|| AppError::InvalidInput("请先设置端到端同步加密口令（至少 6 位）".to_string()))?;
    let _ = validate_passphrase(passphrase)?;

    let (_, _, file_url) = normalize_remote_paths(&config.server_url, &config.remote_dir)?;
    let client = build_webdav_client(config.proxy_url.as_deref(), 30)?;
    let pwd = secret.password.as_deref();

    let resp = apply_auth(client.get(&file_url), &config.username, pwd)
        .send()
        .await
        .map_err(|e| AppError::Network(format!("拉取远程同步文件失败: {e}")))?;
    let status = resp.status();
    map_webdav_auth_status(status, "拉取远程同步文件")?;
    if status == StatusCode::NOT_FOUND {
        return Err(AppError::NotFound(
            "远程目录尚无同步文件，请先在一台设备上点击「上传加密同步」".to_string(),
        ));
    }
    if !status.is_success() {
        return Err(AppError::Network(format!(
            "拉取远程同步文件失败，HTTP {}",
            status.as_u16()
        )));
    }

    let raw_bytes = resp
        .bytes()
        .await
        .map_err(|e| AppError::Network(format!("读取远程同步文件响应失败: {e}")))?;
    let snapshot = decrypt_sync_payload(&raw_bytes, passphrase)?;

    let mut id_remap: HashMap<String, String> = HashMap::new();
    let mut accounts_count = 0usize;
    for acc in snapshot.accounts {
        let effective_id = match db.get_account_by_email(&acc.email)? {
            Some(existing) => existing.id,
            None => acc.id.clone(),
        };
        id_remap.insert(acc.id.clone(), effective_id.clone());

        let credential_key = if let Some(sec) = &acc.secret {
            vault.save_account_secret(&effective_id, sec)?
        } else {
            vault.credential_key_for_account(&effective_id)
        };

        db.insert_or_update_account(&NewAccountRecord {
            id: effective_id.clone(),
            display_name: acc.display_name,
            email: acc.email,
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
        if let Ok(summary) = db.get_account(&effective_id) {
            sync_manager.start_or_restart_worker(summary);
        }
        accounts_count += 1;
    }

    let mut settings = db.load_app_settings()?;
    let mut ai_providers_count = 0usize;
    for p in snapshot.ai_providers {
        if let Some(key) = p.api_key.as_deref() {
            let trimmed = key.trim();
            if !trimmed.is_empty() {
                vault.save_ai_api_key(&p.id, trimmed)?;
            }
        }
        let cfg = AiProviderConfig {
            id: p.id.clone(),
            name: p.name,
            base_url: p.base_url,
            model: p.model,
            proxy_url: p.proxy_url,
            api_key_configured: false,
            api_key_preview: None,
        };
        if let Some(existing) = settings.ai_providers.iter_mut().find(|item| item.id == p.id) {
            *existing = cfg;
        } else {
            settings.ai_providers.push(cfg);
        }
        ai_providers_count += 1;
    }

    let mut contacts_count = 0usize;
    for c in &snapshot.contacts {
        db.upsert_contact_record(c)?;
        contacts_count += 1;
    }

    let mut digests_count = 0usize;
    for d in &snapshot.ai_digests {
        db.insert_ai_digest(d)?;
        digests_count += 1;
    }

    settings.theme = snapshot.preferences.theme;
    settings.auto_load_remote_images = snapshot.preferences.auto_load_remote_images;
    settings.minimize_to_tray_on_close = snapshot.preferences.minimize_to_tray_on_close;
    settings.active_ai_provider_id = snapshot.preferences.active_ai_provider_id;
    settings.default_send_account_id = snapshot
        .preferences
        .default_send_account_id
        .map(|rid| id_remap.get(&rid).cloned().unwrap_or(rid));
    if snapshot.preferences.category_order.len() == 4 {
        settings.category_order = snapshot.preferences.category_order;
    }
    settings.demo_mode = false;

    let now = chrono::Utc::now().timestamp();
    let message = format!(
        "已从远程同步恢复：{accounts_count} 个账号、{ai_providers_count} 个 AI 厂商、{contacts_count} 个常用联系人、{digests_count} 条 AI 摘要"
    );
    settings.remote_sync.last_sync_at = Some(now);
    settings.remote_sync.last_sync_status = Some(message.clone());
    db.save_app_settings(&settings)?;

    Ok(RemoteSyncActionResult {
        ok: true,
        direction: "pull".to_string(),
        synced_at: now,
        accounts_count,
        ai_providers_count,
        contacts_count,
        digests_count,
        message,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_payload() -> SyncSnapshotPayload {
        SyncSnapshotPayload {
            schema_version: 1,
            updated_at: 1_750_000_000,
            accounts: vec![SyncedAccountRecord {
                id: "acc-1".to_string(),
                display_name: "Alice".to_string(),
                email: "alice@example.com".to_string(),
                provider: "gmail".to_string(),
                auth_type: "app_password".to_string(),
                imap_host: "imap.gmail.com".to_string(),
                imap_port: 993,
                smtp_host: "smtp.gmail.com".to_string(),
                smtp_port: 587,
                proxy_url: Some("http://127.0.0.1:7897".to_string()),
                auto_append_sent: false,
                signature: "Best".to_string(),
                color_hex: "#007aff".to_string(),
                secret: Some(AccountSecret {
                    password: Some("abcd1234efgh5678".to_string()),
                    access_token: None,
                    refresh_token: None,
                    expires_at: None,
                }),
            }],
            ai_providers: vec![SyncedAiProviderRecord {
                id: "deepseek".to_string(),
                name: "DeepSeek".to_string(),
                base_url: "https://api.deepseek.com/v1".to_string(),
                model: "deepseek-chat".to_string(),
                proxy_url: None,
                api_key: Some("sk-test-secret".to_string()),
            }],
            contacts: vec![SavedContact {
                email: "bob@example.com".to_string(),
                display_name: "Bob".to_string(),
                use_count: 3,
                last_used_at: 1_749_999_000,
            }],
            ai_digests: Vec::new(),
            preferences: SyncedPreferences::default(),
        }
    }

    #[test]
    fn normalizes_remote_paths_and_rejects_traversal() {
        let (dir, levels, file) =
            normalize_remote_paths("https://dav.example.com/dav", "/openmail/team sync/").unwrap();
        assert_eq!(dir, "https://dav.example.com/dav/openmail/team%20sync/");
        assert_eq!(levels.len(), 2);
        assert_eq!(levels[0], "https://dav.example.com/dav/openmail/");
        assert_eq!(levels[1], "https://dav.example.com/dav/openmail/team%20sync/");
        assert_eq!(
            file,
            "https://dav.example.com/dav/openmail/team%20sync/openmail-sync-v1.enc"
        );

        assert!(normalize_remote_paths("ftp://dav.example.com", "openmail").is_err());
        assert!(normalize_remote_paths("https://dav.example.com", "../secret").is_err());
    }

    #[test]
    fn encrypt_decrypt_roundtrip_and_rejects_wrong_passphrase_or_tamper() {
        let payload = sample_payload();
        let encrypted = encrypt_sync_payload(&payload, "strong-sync-pass").unwrap();
        let raw_text = String::from_utf8_lossy(&encrypted);
        assert!(!raw_text.contains("alice@example.com"));
        assert!(!raw_text.contains("sk-test-secret"));
        assert!(!raw_text.contains("abcd1234efgh5678"));

        let restored = decrypt_sync_payload(&encrypted, "strong-sync-pass").unwrap();
        assert_eq!(restored.accounts.len(), 1);
        assert_eq!(restored.accounts[0].email, "alice@example.com");
        assert_eq!(
            restored.accounts[0].secret.as_ref().unwrap().password.as_deref(),
            Some("abcd1234efgh5678")
        );
        assert_eq!(
            restored.ai_providers[0].api_key.as_deref(),
            Some("sk-test-secret")
        );
        assert_eq!(restored.contacts[0].email, "bob@example.com");

        assert!(decrypt_sync_payload(&encrypted, "wrong-sync-pass").is_err());

        let mut env: EncryptedSyncEnvelope = serde_json::from_slice(&encrypted).unwrap();
        let mut ct = B64.decode(&env.ciphertext_b64).unwrap();
        ct[0] ^= 0x01;
        env.ciphertext_b64 = B64.encode(&ct);
        let tampered = serde_json::to_vec(&env).unwrap();
        assert!(decrypt_sync_payload(&tampered, "strong-sync-pass").is_err());
    }
}
