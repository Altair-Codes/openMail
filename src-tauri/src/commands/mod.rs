use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;
use tokio::task::AbortHandle;
use tracing::warn;

use crate::account_migration::{
    export_accounts_migration, import_accounts_migration, preview_accounts_migration,
};
use crate::ai::{
    generate_ai_compose, generate_ai_translation, generate_mail_digest, mask_api_key,
    normalize_chat_completions_url, test_ai_provider,
};
use crate::auth::oauth_gmail::run_gmail_loopback_pkce;
use crate::db::repo::NewAccountRecord;
use crate::db::search::search_messages_fts;
use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::mail::imap_client::test_account_health;
use crate::mail::imap_worker::SyncManager;
use crate::mail::proxy_dial::{
    detect_system_proxy, normalize_app_password, parse_proxy_spec_to_url,
};
use crate::mail::smtp_router::OutboxRouter;
use crate::models::{
    AccountMigrationExportInput, AccountMigrationExportResult, AccountMigrationImportInput,
    AccountMigrationImportResult, AccountMigrationPreview, AccountMigrationPreviewInput,
    AccountSummary, AiComposeDraft, AiComposeInput, AiDigestInput, AiDigestReport,
    AiProviderConfig, AiTestResult, AiTranslateInput, AiTranslateResult, AppPasswordAccountInput,
    AppSettings, BulkDeleteMessagesInput, DirectTranslateInput, FolderSummary, HealthReport,
    MarkAllReadInput,
    MessageDetail, MessageListQuery, MessageSummary, OutboxItem, PagedMessages,
    RemoteSyncActionResult, RemoteSyncConfig, RemoteSyncTestResult, SavedAiDigest, SavedContact,
    SaveAiProviderInput, SaveRemoteSyncInput, SendEmailInput, UpdateAccountInput,
};
use crate::platform::window::open_compose_window;
use crate::remote_sync::{
    normalize_remote_paths, pull_remote_sync, push_remote_sync, test_remote_sync,
};
use crate::security::file_crypto::FileCrypto;
use crate::security::vault::{
    AccountSecret, GmailOAuthClientSecret, RemoteSyncSecret, VaultStore,
};
use crate::security::vault_lock::{VaultLockGuard, VaultPinRecord};

pub struct AppState {
    pub db: Database,
    pub vault: Arc<dyn VaultStore>,
    pub vault_lock: Mutex<VaultLockGuard>,
    pub file_crypto: FileCrypto,
    pub sync_manager: SyncManager,
    pub outbox_router: OutboxRouter,
    pub bodies_dir: PathBuf,
    pub ai_digest_tasks: Arc<Mutex<HashMap<String, AbortHandle>>>,
}

impl AppState {
    pub fn abort_all_ai_digest_tasks(&self) -> usize {
        let Ok(mut guard) = self.ai_digest_tasks.lock() else {
            return 0;
        };
        let count = guard.len();
        for (_, handle) in guard.drain() {
            handle.abort();
        }
        count
    }
}

struct DigestTaskGuard {
    tasks: Arc<Mutex<HashMap<String, AbortHandle>>>,
    task_id: String,
    abort_handle: AbortHandle,
    completed: bool,
}

impl Drop for DigestTaskGuard {
    fn drop(&mut self) {
        if !self.completed {
            self.abort_handle.abort();
        }
        if let Ok(mut guard) = self.tasks.lock() {
            guard.remove(&self.task_id);
        }
    }
}

#[tauri::command]
pub async fn system_proxy_detect() -> AppResult<Option<String>> {
    Ok(detect_system_proxy())
}

#[tauri::command]
pub async fn settings_get(state: State<'_, AppState>) -> AppResult<AppSettings> {
    let mut settings = state.db.load_app_settings()?;
    if let Ok(Some(client)) = state.vault.load_gmail_oauth_client() {
        settings.gmail_client_id_configured = !client.client_id.trim().is_empty();
        settings.gmail_client_id_preview = Some(
            client
                .client_id
                .chars()
                .take(14)
                .collect::<String>()
                + "...",
        );
    }
    settings.vault_pin_configured = state.vault.load_vault_pin()?.is_some();
    settings.demo_mode = false;
    match state.vault.load_remote_sync_secret()? {
        Some(secret) => {
            settings.remote_sync.password_configured = secret
                .password
                .as_deref()
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false);
            settings.remote_sync.passphrase_configured = secret
                .passphrase
                .as_deref()
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false);
        }
        None => {
            settings.remote_sync.password_configured = false;
            settings.remote_sync.passphrase_configured = false;
        }
    }
    for provider in &mut settings.ai_providers {
        match state.vault.load_ai_api_key(&provider.id)? {
            Some(key) if !key.trim().is_empty() => {
                provider.api_key_configured = true;
                provider.api_key_preview = Some(mask_api_key(key.as_str()));
            }
            _ => {
                provider.api_key_configured = false;
                provider.api_key_preview = None;
            }
        }
    }
    Ok(settings)
}

#[tauri::command]
pub async fn settings_update(
    state: State<'_, AppState>,
    mut settings: AppSettings,
) -> AppResult<AppSettings> {
    let existing = state.db.load_app_settings()?;
    settings.sidebar_width = settings.sidebar_width.clamp(180, 340);
    settings.list_width = settings.list_width.clamp(260, 520);
    settings.demo_mode = false;
    settings.remote_sync = existing.remote_sync;
    state.db.save_app_settings(&settings)?;
    settings_get(state).await
}

#[tauri::command]
pub async fn settings_set_gmail_oauth_client(
    state: State<'_, AppState>,
    client_id: String,
    client_secret: String,
) -> AppResult<AppSettings> {
    if client_id.trim().is_empty() {
        return Err(AppError::InvalidInput("Google OAuth Client ID 不能为空".to_string()));
    }
    state.vault.save_gmail_oauth_client(&GmailOAuthClientSecret {
        client_id: client_id.trim().to_string(),
        client_secret: if client_secret.trim().is_empty() {
            None
        } else {
            Some(client_secret.trim().to_string())
        },
    })?;
    settings_get(state).await
}

fn verify_existing_pin(state: &AppState, pin: &str) -> AppResult<()> {
    {
        let mut guard = state
            .vault_lock
            .lock()
            .map_err(|e| AppError::Internal(e.to_string()))?;
        guard.check_allowed()?;
    }

    let record = state
        .vault
        .load_vault_pin()?
        .ok_or_else(|| AppError::NotFound("尚未设置凭据查看安全锁，请先设置 PIN 码或解锁密码".to_string()))?;

    let valid = record.verify(pin);
    let mut guard = state
        .vault_lock
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    if valid {
        guard.record_success();
        Ok(())
    } else {
        Err(guard.record_failure())
    }
}

#[tauri::command]
pub async fn vault_pin_set(
    state: State<'_, AppState>,
    new_pin: String,
    current_pin: Option<String>,
) -> AppResult<AppSettings> {
    if state.vault.load_vault_pin()?.is_some() {
        let provided = current_pin.as_deref().unwrap_or("");
        verify_existing_pin(&state, provided)?;
    }
    let record = VaultPinRecord::from_pin(&new_pin)?;
    state.vault.save_vault_pin(&record)?;
    if let Ok(mut guard) = state.vault_lock.lock() {
        guard.record_success();
    }
    settings_get(state).await
}

#[tauri::command]
pub async fn vault_pin_clear(
    state: State<'_, AppState>,
    current_pin: String,
) -> AppResult<AppSettings> {
    verify_existing_pin(&state, &current_pin)?;
    state.vault.delete_vault_pin()?;
    if let Ok(mut guard) = state.vault_lock.lock() {
        guard.record_success();
    }
    settings_get(state).await
}

#[tauri::command]
pub async fn account_reveal_password(
    state: State<'_, AppState>,
    account_id: String,
    pin: String,
) -> AppResult<String> {
    verify_existing_pin(&state, &pin)?;
    let _account = state.db.get_account(&account_id)?;
    let secret = state.vault.load_account_secret(&account_id)?;
    secret
        .password
        .clone()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            AppError::NotFound(
                "当前账号未存储应用专用密码（可能使用 OAuth 2.0 授权）".to_string(),
            )
        })
}

#[tauri::command]
pub async fn accounts_list(state: State<'_, AppState>) -> AppResult<Vec<AccountSummary>> {
    state.db.list_accounts()
}

#[tauri::command]
pub async fn folders_list(
    state: State<'_, AppState>,
    account_id: Option<String>,
) -> AppResult<Vec<FolderSummary>> {
    state.db.list_folders(account_id.as_deref())
}

fn normalize_and_validate_proxy_url(raw: Option<&str>) -> AppResult<Option<String>> {
    let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let low = trimmed.to_ascii_lowercase();
    if low == "system" || low == "auto" {
        return Ok(Some("system".to_string()));
    }
    let normalized = parse_proxy_spec_to_url(trimmed).unwrap_or_else(|| trimmed.to_string());
    let parsed = url::Url::parse(&normalized)
        .map_err(|e| AppError::InvalidInput(format!("独立代理 URL 无效: {e}")))?;
    if !matches!(parsed.scheme(), "socks5" | "socks5h" | "http" | "https") {
        return Err(AppError::InvalidInput(format!(
            "不支持的代理协议 '{}://'，仅支持 socks5://、http:// 或 system",
            parsed.scheme()
        )));
    }
    if parsed.host_str().is_none() || parsed.port_or_known_default().is_none() {
        return Err(AppError::InvalidInput(
            "独立代理缺少有效的主机或端口号（如 system、socks5://127.0.0.1:7897 或 127.0.0.1:7897）".to_string(),
        ));
    }
    // Preserve raw bare `host:port` so proxy_dial can fall back from HTTP CONNECT to SOCKS5.
    Ok(Some(trimmed.to_string()))
}

#[tauri::command]
pub async fn account_add_app_password(
    state: State<'_, AppState>,
    payload: AppPasswordAccountInput,
) -> AppResult<AccountSummary> {
    let clean_password =
        normalize_app_password(&payload.provider, &payload.imap_host, &payload.password);
    if payload.email.trim().is_empty() || clean_password.is_empty() {
        return Err(AppError::InvalidInput("邮箱与授权码不能为空".to_string()));
    }
    if payload.imap_host.trim().is_empty() || payload.smtp_host.trim().is_empty() {
        return Err(AppError::InvalidInput("IMAP / SMTP 服务器地址不能为空".to_string()));
    }
    if payload.imap_port == 0 || payload.smtp_port == 0 {
        return Err(AppError::InvalidInput("IMAP / SMTP 端口无效".to_string()));
    }
    let clean_proxy = normalize_and_validate_proxy_url(payload.proxy_url.as_deref())?;

    let account_id = state
        .db
        .get_account_by_email(payload.email.trim())?
        .map(|a| a.id)
        .unwrap_or_else(|| format!("acc-{}", uuid::Uuid::new_v4().simple()));

    let cred_key = state.vault.save_account_secret(
        &account_id,
        &AccountSecret {
            password: Some(clean_password),
            access_token: None,
            refresh_token: None,
            expires_at: None,
        },
    )?;

    state.db.insert_or_update_account(&NewAccountRecord {
        id: account_id.clone(),
        display_name: payload.display_name.trim().to_string(),
        email: payload.email.trim().to_string(),
        provider: payload.provider,
        auth_type: "app_password".to_string(),
        credential_key: cred_key,
        imap_host: payload.imap_host.trim().to_string(),
        imap_port: payload.imap_port,
        smtp_host: payload.smtp_host.trim().to_string(),
        smtp_port: payload.smtp_port,
        proxy_url: clean_proxy,
        auto_append_sent: payload.auto_append_sent,
        signature: payload.signature,
        color_hex: payload.color_hex,
    })?;

    state.db.ensure_default_folders(&account_id)?;
    let summary = state.db.get_account(&account_id)?;
    state.sync_manager.start_or_restart_worker(summary.clone());
    Ok(summary)
}

#[tauri::command]
pub async fn account_start_gmail_oauth(
    app: AppHandle,
    state: State<'_, AppState>,
    proxy_url: Option<String>,
) -> AppResult<AccountSummary> {
    let clean_proxy = proxy_url.filter(|s| !s.trim().is_empty());
    let oauth_res = run_gmail_loopback_pkce(&state.vault, clean_proxy.as_deref(), |url| {
        app.opener()
            .open_url(url, None::<&str>)
            .map_err(|e| AppError::OAuth(format!("调起浏览器失败: {e}")))
    })
    .await?;

    let account_id = state
        .db
        .get_account_by_email(&oauth_res.email)?
        .map(|a| a.id)
        .unwrap_or_else(|| format!("acc-{}", uuid::Uuid::new_v4().simple()));

    let cred_key = state
        .vault
        .save_account_secret(&account_id, &oauth_res.secret)?;

    state.db.insert_or_update_account(&NewAccountRecord {
        id: account_id.clone(),
        display_name: oauth_res.display_name,
        email: oauth_res.email,
        provider: "gmail".to_string(),
        auth_type: "oauth2".to_string(),
        credential_key: cred_key,
        imap_host: "imap.gmail.com".to_string(),
        imap_port: 993,
        smtp_host: "smtp.gmail.com".to_string(),
        smtp_port: 465,
        proxy_url: clean_proxy,
        auto_append_sent: false,
        signature: "Sent from openMail".to_string(),
        color_hex: "#4285f4".to_string(),
    })?;

    state.db.ensure_default_folders(&account_id)?;
    let summary = state.db.get_account(&account_id)?;
    state.sync_manager.start_or_restart_worker(summary.clone());
    Ok(summary)
}

#[tauri::command]
pub async fn accounts_reorder(
    app: AppHandle,
    state: State<'_, AppState>,
    ordered_ids: Vec<String>,
) -> AppResult<()> {
    state.db.reorder_accounts(&ordered_ids)?;
    let _ = app.emit("mail:accounts_reordered", &ordered_ids);
    Ok(())
}

#[tauri::command]
pub async fn account_update(
    state: State<'_, AppState>,
    mut payload: UpdateAccountInput,
) -> AppResult<AccountSummary> {
    if payload.email.trim().is_empty() {
        return Err(AppError::InvalidInput("邮箱地址不能为空".to_string()));
    }
    if payload.imap_host.trim().is_empty() || payload.smtp_host.trim().is_empty() {
        return Err(AppError::InvalidInput("IMAP / SMTP 服务器地址不能为空".to_string()));
    }
    if payload.imap_port == 0 || payload.smtp_port == 0 {
        return Err(AppError::InvalidInput("IMAP / SMTP 端口号无效".to_string()));
    }
    payload.proxy_url = normalize_and_validate_proxy_url(payload.proxy_url.as_deref())?;

    let existing = state.db.get_account(&payload.account_id)?;
    let mut next_auth_type: Option<&str> = None;
    if let Some(raw_pwd) = payload.password.as_deref() {
        let clean_pwd = normalize_app_password(&payload.provider, &payload.imap_host, raw_pwd);
        if !clean_pwd.is_empty() {
            state.vault.save_account_secret(
                &payload.account_id,
                &AccountSecret {
                    password: Some(clean_pwd),
                    access_token: None,
                    refresh_token: None,
                    expires_at: None,
                },
            )?;
            next_auth_type = Some("app_password");
        }
    }

    let connection_changed = !existing.email.eq_ignore_ascii_case(payload.email.trim())
        || existing.provider != payload.provider.trim()
        || existing.imap_host != payload.imap_host.trim()
        || existing.imap_port != payload.imap_port
        || existing.smtp_host != payload.smtp_host.trim()
        || existing.smtp_port != payload.smtp_port
        || existing.proxy_url != payload.proxy_url
        || next_auth_type.is_some();

    state
        .db
        .update_account_with_reconnect(&payload, next_auth_type, connection_changed)?;
    let updated = state.db.get_account(&payload.account_id)?;
    if connection_changed {
        state.sync_manager.start_or_restart_worker(updated.clone());
    }
    Ok(updated)
}

#[tauri::command]
pub async fn account_update_color(
    state: State<'_, AppState>,
    account_id: String,
    color_hex: String,
) -> AppResult<AccountSummary> {
    let clean_hex = color_hex.trim();
    if clean_hex.is_empty() {
        return Err(AppError::InvalidInput("账号标识色不能为空".to_string()));
    }
    state.db.update_account_color(&account_id, clean_hex)?;
    state.db.get_account(&account_id)
}

#[tauri::command]
pub async fn account_update_proxy(
    state: State<'_, AppState>,
    account_id: String,
    proxy_url: Option<String>,
) -> AppResult<()> {
    let clean = proxy_url.filter(|s| !s.trim().is_empty());
    state
        .db
        .update_account_proxy(&account_id, clean.as_deref())?;
    let updated = state.db.get_account(&account_id)?;
    state.sync_manager.start_or_restart_worker(updated);
    Ok(())
}

#[tauri::command]
pub async fn account_update_signature(
    state: State<'_, AppState>,
    account_id: String,
    signature: String,
) -> AppResult<()> {
    state.db.update_account_signature(&account_id, &signature)
}

#[tauri::command]
pub async fn account_delete(state: State<'_, AppState>, account_id: String) -> AppResult<()> {
    state.sync_manager.stop_worker(&account_id);
    state.vault.delete_account_secret(&account_id)?;
    state.db.delete_account(&account_id)?;
    Ok(())
}

#[tauri::command]
pub async fn account_test_connection(
    state: State<'_, AppState>,
    account_id: String,
) -> AppResult<HealthReport> {
    let account = state.db.get_account(&account_id)?;
    let report = test_account_health(&account, &state.vault).await;
    if report.ok {
        state.sync_manager.trigger_sync_now(Some(&account_id));
    }
    Ok(report)
}

#[tauri::command]
pub async fn account_sync_now(
    state: State<'_, AppState>,
    account_id: Option<String>,
) -> AppResult<()> {
    state
        .sync_manager
        .trigger_sync_now_and_wait(account_id.as_deref(), std::time::Duration::from_secs(12))
        .await;
    Ok(())
}

#[tauri::command]
pub async fn messages_list(
    state: State<'_, AppState>,
    query: MessageListQuery,
) -> AppResult<PagedMessages> {
    state.db.list_messages(&query)
}

#[tauri::command]
pub async fn messages_search(
    state: State<'_, AppState>,
    keyword: String,
    limit: usize,
) -> AppResult<Vec<MessageSummary>> {
    let conn = state.db.lock()?;
    search_messages_fts(&conn, &keyword, limit)
}

#[tauri::command]
pub async fn message_get_detail(
    state: State<'_, AppState>,
    id: String,
) -> AppResult<MessageDetail> {
    state.db.get_message_detail(&id, Some(&state.file_crypto))
}

#[tauri::command]
pub async fn message_update_flags(
    state: State<'_, AppState>,
    id: String,
    unread: Option<bool>,
    flagged: Option<bool>,
) -> AppResult<()> {
    let (account_id, folder_role, uid) = state.db.update_message_flags(&id, unread, flagged)?;
    if let Ok(account) = state.db.get_account(&account_id) {
        let sync = state.sync_manager.clone();
        tokio::spawn(async move {
            let _ = sync
                .sync_flags_to_remote(&account, &folder_role, uid, unread, flagged)
                .await;
        });
    }
    Ok(())
}

#[tauri::command]
pub async fn messages_mark_all_read(
    state: State<'_, AppState>,
    input: MarkAllReadInput,
) -> AppResult<usize> {
    let affected = state.db.mark_all_read(&input)?;
    let count = affected.len();
    if count > 0 {
        let mut grouped: BTreeMap<(String, String), Vec<i64>> = BTreeMap::new();
        for (account_id, folder_role, uid) in affected {
            grouped
                .entry((account_id, folder_role))
                .or_default()
                .push(uid);
        }
        for ((account_id, folder_role), uids) in grouped {
            if let Ok(account) = state.db.get_account(&account_id) {
                let sync = state.sync_manager.clone();
                tokio::spawn(async move {
                    if let Err(err) = sync
                        .sync_bulk_seen_to_remote(&account, &folder_role, &uids)
                        .await
                    {
                        warn!("批量同步远端已读状态失败 ({account_id}/{folder_role}): {err}");
                    }
                });
            }
        }
    }
    Ok(count)
}

#[tauri::command]
pub async fn message_move(
    state: State<'_, AppState>,
    id: String,
    target_folder: String,
) -> AppResult<()> {
    let (account_id, from_role, uid) = state.db.move_message(&id, &target_folder)?;
    if let Ok(account) = state.db.get_account(&account_id) {
        let sync = state.sync_manager.clone();
        tokio::spawn(async move {
            let _ = sync
                .move_remote_message(&account, &from_role, uid, &target_folder)
                .await;
        });
    }
    Ok(())
}

#[tauri::command]
pub async fn messages_bulk_delete(
    state: State<'_, AppState>,
    input: BulkDeleteMessagesInput,
) -> AppResult<usize> {
    let affected = state.db.bulk_delete_messages(&input)?;
    let count = affected.len();
    if count > 0 {
        let mut grouped: BTreeMap<(String, String), Vec<i64>> = BTreeMap::new();
        for (account_id, folder_role, uid) in affected {
            if uid > 0 {
                grouped
                    .entry((account_id, folder_role))
                    .or_default()
                    .push(uid);
            }
        }
        let permanent = input.permanent;
        for ((account_id, folder_role), uids) in grouped {
            if let Ok(account) = state.db.get_account(&account_id) {
                let sync = state.sync_manager.clone();
                tokio::spawn(async move {
                    let res = if permanent {
                        sync.expunge_remote_messages_bulk(&account, &folder_role, &uids)
                            .await
                    } else {
                        sync.move_remote_messages_bulk(&account, &folder_role, &uids, "trash")
                            .await
                    };
                    if let Err(err) = res {
                        warn!("批量同步远端删除状态失败 ({account_id}/{folder_role}): {err}");
                    }
                });
            }
        }
    }
    Ok(count)
}

#[tauri::command]
pub async fn messages_empty_trash(
    state: State<'_, AppState>,
    account_id: Option<String>,
) -> AppResult<usize> {
    let affected = state.db.empty_trash(account_id.as_deref())?;
    let count = affected.len();
    if count > 0 {
        let mut grouped: BTreeMap<String, Vec<i64>> = BTreeMap::new();
        for (acc_id, _role, uid) in affected {
            if uid > 0 {
                grouped.entry(acc_id).or_default().push(uid);
            }
        }
        for (acc_id, uids) in grouped {
            if let Ok(account) = state.db.get_account(&acc_id) {
                let sync = state.sync_manager.clone();
                tokio::spawn(async move {
                    if let Err(err) = sync
                        .expunge_remote_messages_bulk(&account, "trash", &uids)
                        .await
                    {
                        warn!("清空远端废纸篓失败 ({acc_id}): {err}");
                    }
                });
            }
        }
    }
    Ok(count)
}

#[tauri::command]
pub async fn attachment_download(
    state: State<'_, AppState>,
    attachment_id: String,
) -> AppResult<String> {
    let saved = state
        .sync_manager
        .fetch_and_cache_attachment(&attachment_id)
        .await?;
    Ok(saved.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn outbox_enqueue(
    state: State<'_, AppState>,
    payload: SendEmailInput,
) -> AppResult<String> {
    let mut all_rcpts = Vec::with_capacity(payload.to.len() + payload.cc.len());
    all_rcpts.extend(payload.to.iter().cloned());
    all_rcpts.extend(payload.cc.iter().cloned());
    let id = state.db.enqueue_outbox(&payload)?;
    if let Err(err) = state.db.upsert_contacts(&all_rcpts) {
        warn!("自动保存常用联系人失败: {err}");
    }
    state.outbox_router.notify_new_outbox();
    Ok(id)
}

#[tauri::command]
pub async fn contacts_list(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> AppResult<Vec<SavedContact>> {
    state.db.list_contacts(limit.unwrap_or(200))
}

#[tauri::command]
pub async fn contacts_delete(state: State<'_, AppState>, email: String) -> AppResult<()> {
    state.db.delete_contact(&email)
}

#[tauri::command]
pub async fn remote_sync_save(
    state: State<'_, AppState>,
    payload: SaveRemoteSyncInput,
) -> AppResult<AppSettings> {
    let clean_server = payload.server_url.trim().to_string();
    let clean_dir = payload.remote_dir.trim().to_string();
    let clean_user = payload.username.trim().to_string();
    let clean_proxy = payload
        .proxy_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

    if !clean_server.is_empty() {
        let _ = normalize_remote_paths(&clean_server, &clean_dir)?;
    } else if payload.enabled {
        return Err(AppError::InvalidInput(
            "启用远程同步前请填写远程服务器地址（WebDAV URL）".to_string(),
        ));
    }

    let mut secret = state.vault.load_remote_sync_secret()?.unwrap_or_default();
    if let Some(pwd) = payload.password.as_deref() {
        let trimmed = pwd.trim();
        if !trimmed.is_empty() {
            secret.password = Some(trimmed.to_string());
        }
    }
    if let Some(pass) = payload.passphrase.as_deref() {
        let trimmed = pass.trim();
        if !trimmed.is_empty() {
            if trimmed.chars().count() < 6 {
                return Err(AppError::InvalidInput(
                    "端到端同步加密口令至少需要 6 个字符".to_string(),
                ));
            }
            secret.passphrase = Some(trimmed.to_string());
        }
    }

    if payload.enabled
        && secret
            .passphrase
            .as_deref()
            .map(|s| s.trim().chars().count() < 6)
            .unwrap_or(true)
    {
        return Err(AppError::InvalidInput(
            "启用远程同步前请设置至少 6 位的端到端加密口令".to_string(),
        ));
    }

    state.vault.save_remote_sync_secret(&secret)?;

    let mut settings = state.db.load_app_settings()?;
    settings.remote_sync = RemoteSyncConfig {
        enabled: payload.enabled,
        server_url: clean_server,
        remote_dir: clean_dir,
        username: clean_user,
        proxy_url: clean_proxy,
        auto_pull_on_startup: payload.auto_pull_on_startup,
        password_configured: false,
        passphrase_configured: false,
        last_sync_at: settings.remote_sync.last_sync_at,
        last_sync_status: settings.remote_sync.last_sync_status,
    };
    state.db.save_app_settings(&settings)?;
    settings_get(state).await
}

#[tauri::command]
pub async fn remote_sync_clear(state: State<'_, AppState>) -> AppResult<AppSettings> {
    state.vault.delete_remote_sync_secret()?;
    let mut settings = state.db.load_app_settings()?;
    settings.remote_sync = RemoteSyncConfig::default();
    state.db.save_app_settings(&settings)?;
    settings_get(state).await
}

#[tauri::command]
pub async fn remote_sync_test(
    state: State<'_, AppState>,
    payload: SaveRemoteSyncInput,
) -> AppResult<RemoteSyncTestResult> {
    let mut secret = state.vault.load_remote_sync_secret()?.unwrap_or_default();
    if let Some(pwd) = payload.password.as_deref() {
        let trimmed = pwd.trim();
        if !trimmed.is_empty() {
            secret.password = Some(trimmed.to_string());
        }
    }
    let cfg = RemoteSyncConfig {
        enabled: payload.enabled,
        server_url: payload.server_url.trim().to_string(),
        remote_dir: payload.remote_dir.trim().to_string(),
        username: payload.username.trim().to_string(),
        proxy_url: payload
            .proxy_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string()),
        auto_pull_on_startup: payload.auto_pull_on_startup,
        password_configured: false,
        passphrase_configured: false,
        last_sync_at: None,
        last_sync_status: None,
    };
    test_remote_sync(&cfg, &secret).await
}

#[tauri::command]
pub async fn remote_sync_push(state: State<'_, AppState>) -> AppResult<RemoteSyncActionResult> {
    let settings = state.db.load_app_settings()?;
    let secret = state.vault.load_remote_sync_secret()?.unwrap_or_default();
    push_remote_sync(&state.db, &state.vault, &settings.remote_sync, &secret).await
}

#[tauri::command]
pub async fn remote_sync_pull(state: State<'_, AppState>) -> AppResult<RemoteSyncActionResult> {
    let settings = state.db.load_app_settings()?;
    let secret = state.vault.load_remote_sync_secret()?.unwrap_or_default();
    pull_remote_sync(
        &state.db,
        &state.vault,
        &state.sync_manager,
        &settings.remote_sync,
        &secret,
    )
    .await
}

#[tauri::command]
pub async fn outbox_list(state: State<'_, AppState>) -> AppResult<Vec<OutboxItem>> {
    state.db.list_outbox()
}

#[tauri::command]
pub async fn outbox_retry(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.db.retry_outbox_item(id.trim())?;
    state.outbox_router.notify_new_outbox();
    Ok(())
}

#[tauri::command]
pub async fn outbox_delete(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.db.delete_outbox_item(id.trim())
}

#[tauri::command]
pub async fn window_open_compose(
    app: AppHandle,
    state: State<'_, AppState>,
    mode: String,
    reply_to_id: Option<String>,
    account_id: Option<String>,
) -> AppResult<()> {
    open_compose_window(
        &app,
        &state.db,
        &mode,
        reply_to_id.as_deref(),
        account_id.as_deref(),
    )
}

#[tauri::command]
pub async fn window_set_theme(app: AppHandle, theme: String) -> AppResult<()> {
    let tauri_theme = match theme.as_str() {
        "dark" => Some(tauri::Theme::Dark),
        "light" => Some(tauri::Theme::Light),
        _ => None,
    };
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.set_theme(tauri_theme);
        #[cfg(target_os = "windows")]
        {
            let dark_opt = match theme.as_str() {
                "dark" => Some(true),
                "light" => Some(false),
                _ => None,
            };
            let _ = window_vibrancy::apply_mica(&win, dark_opt);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn app_prepare_relaunch() -> AppResult<()> {
    crate::platform::window::QUITTING.store(true, std::sync::atomic::Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub async fn app_open_external_url(app: AppHandle, url: String) -> AppResult<()> {
    let parsed = url::Url::parse(url.trim())
        .map_err(|e| AppError::InvalidInput(format!("链接地址无效: {e}")))?;
    if !matches!(parsed.scheme(), "http" | "https" | "mailto") {
        return Err(AppError::InvalidInput(
            "仅允许打开 http / https / mailto 链接".to_string(),
        ));
    }
    app.opener()
        .open_url(parsed.as_str(), None::<&str>)
        .map_err(|e| AppError::Internal(format!("调起系统默认程序失败: {e}")))
}

#[tauri::command]
pub async fn ai_provider_save(
    state: State<'_, AppState>,
    payload: SaveAiProviderInput,
) -> AppResult<AppSettings> {
    let clean_id = payload.id.trim().to_string();
    let clean_name = payload.name.trim().to_string();
    let clean_base_url = payload.base_url.trim().trim_end_matches('/').to_string();
    let clean_model = payload.model.trim().to_string();
    if clean_id.is_empty() || clean_name.is_empty() {
        return Err(AppError::InvalidInput("AI 厂商标识与名称不能为空".to_string()));
    }
    if clean_model.is_empty() {
        return Err(AppError::InvalidInput("AI 模型名称不能为空".to_string()));
    }
    let _ = normalize_chat_completions_url(&clean_base_url)?;

    let clean_proxy = payload
        .proxy_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

    if let Some(raw_key) = payload.api_key.as_deref() {
        let trimmed = raw_key.trim();
        if !trimmed.is_empty() {
            state.vault.save_ai_api_key(&clean_id, trimmed)?;
        }
    }

    let mut settings = state.db.load_app_settings()?;
    let config = AiProviderConfig {
        id: clean_id.clone(),
        name: clean_name,
        base_url: clean_base_url,
        model: clean_model,
        proxy_url: clean_proxy,
        api_key_configured: false,
        api_key_preview: None,
    };

    if let Some(existing) = settings.ai_providers.iter_mut().find(|p| p.id == clean_id) {
        *existing = config;
    } else {
        settings.ai_providers.push(config);
    }

    if payload.set_active || settings.active_ai_provider_id.is_none() {
        settings.active_ai_provider_id = Some(clean_id);
    }

    state.db.save_app_settings(&settings)?;
    settings_get(state).await
}

#[tauri::command]
pub async fn ai_provider_delete_key(
    state: State<'_, AppState>,
    provider_id: String,
) -> AppResult<AppSettings> {
    let clean_id = provider_id.trim();
    state.vault.delete_ai_api_key(clean_id)?;
    let mut settings = state.db.load_app_settings()?;
    if settings.active_ai_provider_id.as_deref() == Some(clean_id) {
        settings.active_ai_provider_id = None;
    }
    state.db.save_app_settings(&settings)?;
    settings_get(state).await
}

#[tauri::command]
pub async fn ai_set_active_provider(
    state: State<'_, AppState>,
    provider_id: Option<String>,
) -> AppResult<AppSettings> {
    let mut settings = state.db.load_app_settings()?;
    settings.active_ai_provider_id = provider_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    state.db.save_app_settings(&settings)?;
    settings_get(state).await
}

#[tauri::command]
pub async fn ai_test_connection(
    state: State<'_, AppState>,
    payload: SaveAiProviderInput,
) -> AppResult<AiTestResult> {
    let clean_id = payload.id.trim().to_string();
    let provider = AiProviderConfig {
        id: clean_id.clone(),
        name: payload.name.trim().to_string(),
        base_url: payload.base_url.trim().trim_end_matches('/').to_string(),
        model: payload.model.trim().to_string(),
        proxy_url: payload
            .proxy_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string()),
        api_key_configured: true,
        api_key_preview: None,
    };

    let inline_key = payload
        .api_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

    let api_key = match inline_key {
        Some(k) => k,
        None => state
            .vault
            .load_ai_api_key(&clean_id)?
            .map(|z| z.as_str().to_string())
            .ok_or_else(|| AppError::InvalidInput("请先输入 API Key".to_string()))?,
    };

    test_ai_provider(&provider, &api_key).await
}

#[tauri::command]
pub async fn ai_digest_messages(
    state: State<'_, AppState>,
    payload: AiDigestInput,
) -> AppResult<AiDigestReport> {
    let settings = state.db.load_app_settings()?;
    let target_id = payload
        .provider_id
        .as_deref()
        .or(settings.active_ai_provider_id.as_deref());
    let mut provider_opt = target_id.and_then(|id| settings.ai_providers.iter().find(|p| p.id == id));
    if provider_opt.is_none() {
        provider_opt = settings
            .ai_providers
            .iter()
            .find(|p| state.vault.load_ai_api_key(&p.id).ok().flatten().is_some());
    }

    if !payload.use_ai {
        return generate_mail_digest(&state.db, state.vault.as_ref(), &payload, provider_opt).await;
    }

    let task_id = payload
        .task_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());

    let db_cloned = state.db.clone();
    let vault_cloned = Arc::clone(&state.vault);
    let payload_cloned = payload.clone();
    let provider_cloned = provider_opt.cloned();

    let join_handle = tokio::spawn(async move {
        generate_mail_digest(
            &db_cloned,
            vault_cloned.as_ref(),
            &payload_cloned,
            provider_cloned.as_ref(),
        )
        .await
    });
    let abort_handle = join_handle.abort_handle();

    if let Ok(mut guard) = state.ai_digest_tasks.lock() {
        if let Some(prev) = guard.insert(task_id.clone(), abort_handle.clone()) {
            prev.abort();
        }
    }

    let mut task_guard = DigestTaskGuard {
        tasks: Arc::clone(&state.ai_digest_tasks),
        task_id: task_id.clone(),
        abort_handle,
        completed: false,
    };

    let result = match join_handle.await {
        Ok(res) => {
            task_guard.completed = true;
            res
        }
        Err(join_err) if join_err.is_cancelled() => {
            task_guard.completed = true;
            return Err(AppError::InvalidInput("已取消 AI 摘要生成".to_string()));
        }
        Err(join_err) => {
            task_guard.completed = true;
            return Err(AppError::Internal(format!("AI 摘要后台任务异常退出: {join_err}")));
        }
    };
    drop(task_guard);

    let report = result?;
    if report.used_ai && report.ai_error.is_none() {
        let account_label = match payload.account_id.as_deref() {
            Some(aid) => state
                .db
                .get_account(aid)
                .map(|a| {
                    let dn = a.display_name.trim();
                    if dn.is_empty() {
                        a.email
                    } else {
                        dn.to_string()
                    }
                })
                .unwrap_or_else(|_| "指定账号".to_string()),
            None => "所有收件箱".to_string(),
        };
        let saved = SavedAiDigest {
            id: uuid::Uuid::new_v4().to_string(),
            range: payload.range.clone(),
            range_label: report.range_label.clone(),
            account_id: payload.account_id.clone(),
            account_label,
            provider_name: report.provider_name.clone(),
            model: report.model.clone(),
            total_count: report.total_count,
            unread_count: report.unread_count,
            used_ai: report.used_ai,
            report: report.clone(),
            created_at: report.generated_at,
        };
        if let Err(err) = state.db.insert_ai_digest(&saved) {
            warn!("Failed to persist AI digest history: {err}");
        }
    }

    Ok(report)
}

#[tauri::command]
pub async fn ai_digest_cancel(
    state: State<'_, AppState>,
    task_id: Option<String>,
) -> AppResult<usize> {
    let target = task_id.as_deref().map(str::trim).filter(|s| !s.is_empty());
    if let Some(tid) = target {
        let mut guard = state
            .ai_digest_tasks
            .lock()
            .map_err(|e| AppError::Internal(e.to_string()))?;
        if let Some(handle) = guard.remove(tid) {
            handle.abort();
            return Ok(1);
        }
        return Ok(0);
    }
    Ok(state.abort_all_ai_digest_tasks())
}

#[tauri::command]
pub async fn ai_digests_list(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> AppResult<Vec<SavedAiDigest>> {
    let lim = limit.unwrap_or(50).clamp(1, 100);
    state.db.list_ai_digests(lim)
}

#[tauri::command]
pub async fn ai_digest_delete(state: State<'_, AppState>, id: String) -> AppResult<()> {
    let clean = id.trim();
    if clean.is_empty() {
        return Err(AppError::InvalidInput("摘要记录 ID 不能为空".to_string()));
    }
    state.db.delete_ai_digest(clean)
}

#[tauri::command]
pub async fn ai_compose_draft(
    state: State<'_, AppState>,
    payload: AiComposeInput,
) -> AppResult<AiComposeDraft> {
    let settings = state.db.load_app_settings()?;
    let target_id = payload
        .provider_id
        .as_deref()
        .or(settings.active_ai_provider_id.as_deref())
        .ok_or_else(|| AppError::InvalidInput("请先在「设置 → AI 助手」配置并启用一个 AI 厂商".to_string()))?;

    let provider = settings
        .ai_providers
        .iter()
        .find(|p| p.id == target_id)
        .ok_or_else(|| AppError::NotFound("未找到指定的 AI 厂商配置".to_string()))?;

    let api_key = state
        .vault
        .load_ai_api_key(&provider.id)?
        .ok_or_else(|| AppError::InvalidInput(format!("厂商「{}」尚未存入 API Key", provider.name)))?;

    let reply_context = if let Some(reply_id) = payload.reply_to_id.as_deref() {
        state
            .db
            .get_message_detail(reply_id, Some(&state.file_crypto))
            .ok()
            .map(|d| format!("发件人: {}\n主题: {}\n正文: {}", d.sender_email, d.subject, d.body_text))
    } else {
        None
    };

    generate_ai_compose(provider, api_key.as_str(), &payload, reply_context.as_deref()).await
}

#[tauri::command]
pub async fn message_translate_direct(
    state: State<'_, AppState>,
    payload: DirectTranslateInput,
) -> AppResult<AiTranslateResult> {
    let detail = state
        .db
        .get_message_detail(&payload.message_id, Some(&state.file_crypto))?;
    let proxy_url = state
        .db
        .get_account(&detail.account_id)
        .ok()
        .and_then(|acc| acc.proxy_url);

    crate::translate::translate_message_direct(
        &detail.id,
        &detail.subject,
        &detail.body_text,
        &detail.body_html,
        &payload.target_lang,
        proxy_url.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn ai_translate_message(
    state: State<'_, AppState>,
    payload: AiTranslateInput,
) -> AppResult<AiTranslateResult> {
    let settings = state.db.load_app_settings()?;
    let target_id = payload
        .provider_id
        .as_deref()
        .or(settings.active_ai_provider_id.as_deref());
    let provider = target_id
        .and_then(|id| settings.ai_providers.iter().find(|p| p.id == id))
        .or_else(|| {
            settings
                .ai_providers
                .iter()
                .find(|p| state.vault.load_ai_api_key(&p.id).ok().flatten().is_some())
        })
        .ok_or_else(|| {
            AppError::InvalidInput("请先在「设置 → AI 助手」配置并启用一个 AI 厂商".to_string())
        })?;

    let api_key = state
        .vault
        .load_ai_api_key(&provider.id)?
        .ok_or_else(|| {
            AppError::InvalidInput(format!("厂商「{}」尚未存入 API Key", provider.name))
        })?;

    let detail = state
        .db
        .get_message_detail(&payload.message_id, Some(&state.file_crypto))?;

    generate_ai_translation(
        provider,
        api_key.as_str(),
        &detail.id,
        &detail.subject,
        &detail.body_text,
        &detail.body_html,
        &payload.target_lang,
    )
    .await
}

#[tauri::command]
pub async fn accounts_migration_export(
    state: State<'_, AppState>,
    payload: AccountMigrationExportInput,
) -> AppResult<AccountMigrationExportResult> {
    if state.vault.load_vault_pin()?.is_some() {
        let pin = payload.pin.as_deref().unwrap_or("");
        verify_existing_pin(&state, pin)?;
    }
    export_accounts_migration(
        &state.db,
        &state.vault,
        &payload.account_ids,
        &payload.passphrase,
    )
}

#[tauri::command]
pub async fn accounts_migration_preview(
    state: State<'_, AppState>,
    payload: AccountMigrationPreviewInput,
) -> AppResult<AccountMigrationPreview> {
    preview_accounts_migration(&state.db, &payload.content, &payload.passphrase)
}

#[tauri::command]
pub async fn accounts_migration_import(
    state: State<'_, AppState>,
    payload: AccountMigrationImportInput,
) -> AppResult<AccountMigrationImportResult> {
    import_accounts_migration(
        &state.db,
        &state.vault,
        Some(&state.sync_manager),
        &payload,
    )
}
