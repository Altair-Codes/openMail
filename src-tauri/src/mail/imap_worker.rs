use async_imap::extensions::idle::IdleResponse;
use futures::{future::join_all, TryStreamExt};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;
use tracing::{info, warn};

use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::mail::diagnostics::{diagnose_sync_error, format_diagnosis_detail, DiagnosisStatus};
use crate::mail::imap_client::{
    discover_and_store_folders, open_imap_session, parse_and_store_raw_email, ImapSession,
    ParseEmailInput,
};
use crate::mail::proxy_dial::connect_tcp_with_proxy_timeout;
use crate::models::{AccountSummary, AuthStatusEventPayload, NewMessagesEventPayload};
use crate::security::file_crypto::FileCrypto;
use crate::security::vault::VaultStore;

const INITIAL_SYNC_WINDOW: usize = 500;
const IDLE_HEARTBEAT_SECS: u64 = 60;
const IDLE_IO_TIMEOUT_SECS: u64 = 12;
const POLL_INTERVAL_SECS: u64 = 30;
const OFFLINE_HEARTBEAT_SECS: u64 = 15;
const HEARTBEAT_PROBE_TIMEOUT_SECS: u64 = 5;

enum BgJoinHandle {
    Tokio(JoinHandle<()>),
    Tauri(tauri::async_runtime::JoinHandle<()>),
}

impl BgJoinHandle {
    fn abort(&self) {
        match self {
            BgJoinHandle::Tokio(h) => h.abort(),
            BgJoinHandle::Tauri(h) => h.abort(),
        }
    }
}

struct WorkerHandle {
    cancel_tx: watch::Sender<bool>,
    sync_now_tx: watch::Sender<u64>,
    sync_done_rx: watch::Receiver<u64>,
    join: BgJoinHandle,
}

fn mark_sync_done_gen(handled_gen: u64, sync_done_tx: &watch::Sender<u64>) {
    if *sync_done_tx.borrow() < handled_gen {
        let _ = sync_done_tx.send(handled_gen);
    }
}

#[derive(Clone)]
pub struct SyncManager {
    db: Database,
    vault: Arc<dyn VaultStore>,
    file_crypto: FileCrypto,
    bodies_dir: PathBuf,
    attachments_dir: PathBuf,
    app_handle: Option<AppHandle>,
    workers: Arc<Mutex<HashMap<String, WorkerHandle>>>,
    heartbeat_interval: Duration,
    probe_timeout: Duration,
    outbox_wake_tx: Option<mpsc::UnboundedSender<()>>,
}

impl SyncManager {
    pub fn new(
        db: Database,
        vault: Arc<dyn VaultStore>,
        file_crypto: FileCrypto,
        bodies_dir: PathBuf,
        attachments_dir: PathBuf,
        app_handle: Option<AppHandle>,
    ) -> Self {
        Self {
            db,
            vault,
            file_crypto,
            bodies_dir,
            attachments_dir,
            app_handle,
            workers: Arc::new(Mutex::new(HashMap::new())),
            heartbeat_interval: Duration::from_secs(OFFLINE_HEARTBEAT_SECS),
            probe_timeout: Duration::from_secs(HEARTBEAT_PROBE_TIMEOUT_SECS),
            outbox_wake_tx: None,
        }
    }

    pub fn with_heartbeat_timings(
        mut self,
        heartbeat_interval: Duration,
        probe_timeout: Duration,
    ) -> Self {
        self.heartbeat_interval = heartbeat_interval;
        self.probe_timeout = probe_timeout;
        self
    }

    pub fn with_outbox_wake(mut self, tx: mpsc::UnboundedSender<()>) -> Self {
        self.outbox_wake_tx = Some(tx);
        self
    }

    fn wake_outbox(&self) {
        if let Some(tx) = &self.outbox_wake_tx {
            let _ = tx.send(());
        }
    }

    pub fn start_all_accounts(&self) -> AppResult<()> {
        let accounts = self.db.list_accounts()?;
        for acc in accounts {
            self.start_or_restart_worker(acc);
        }
        Ok(())
    }

    pub fn start_or_restart_worker(&self, account: AccountSummary) {
        self.stop_worker(&account.id);

        let (cancel_tx, cancel_rx) = watch::channel(false);
        let (sync_now_tx, sync_now_rx) = watch::channel(0u64);
        let (sync_done_tx, sync_done_rx) = watch::channel(0u64);
        let ctx = self.clone();
        let account_id = account.id.clone();

        let fut = async move {
            ctx.run_account_loop(account_id, cancel_rx, sync_now_rx, sync_done_tx)
                .await;
        };
        let join = if tokio::runtime::Handle::try_current().is_ok() {
            BgJoinHandle::Tokio(tokio::spawn(fut))
        } else {
            BgJoinHandle::Tauri(tauri::async_runtime::spawn(fut))
        };

        if let Ok(mut guard) = self.workers.lock() {
            guard.insert(
                account.id,
                WorkerHandle {
                    cancel_tx,
                    sync_now_tx,
                    sync_done_rx,
                    join,
                },
            );
        }
    }

    pub fn stop_worker(&self, account_id: &str) {
        if let Ok(mut guard) = self.workers.lock() {
            if let Some(handle) = guard.remove(account_id) {
                let _ = handle.cancel_tx.send(true);
                handle.join.abort();
            }
        }
    }

    pub fn stop_all_workers(&self) {
        if let Ok(mut guard) = self.workers.lock() {
            for (_, handle) in guard.drain() {
                let _ = handle.cancel_tx.send(true);
                handle.join.abort();
            }
        }
    }

    pub fn trigger_sync_now(&self, account_id: Option<&str>) {
        if let Ok(guard) = self.workers.lock() {
            for (id, handle) in guard.iter() {
                if account_id.is_none() || account_id == Some(id.as_str()) {
                    let next = *handle.sync_now_tx.borrow() + 1;
                    let _ = handle.sync_now_tx.send(next);
                }
            }
        }
    }

    pub async fn trigger_sync_now_and_wait(&self, account_id: Option<&str>, timeout: Duration) {
        let waiters: Vec<(u64, watch::Receiver<u64>)> = {
            let Ok(guard) = self.workers.lock() else {
                return;
            };
            let mut list = Vec::new();
            for (id, handle) in guard.iter() {
                if account_id.is_none() || account_id == Some(id.as_str()) {
                    let next = *handle.sync_now_tx.borrow() + 1;
                    let _ = handle.sync_now_tx.send(next);
                    list.push((next, handle.sync_done_rx.clone()));
                }
            }
            list
        };

        if waiters.is_empty() {
            return;
        }

        let futures = waiters.into_iter().map(|(target, mut done_rx)| async move {
            loop {
                let current = *done_rx.borrow();
                if current >= target {
                    break;
                }
                if done_rx.changed().await.is_err() {
                    break;
                }
            }
        });

        let _ = tokio::time::timeout(timeout, join_all(futures)).await;
    }

    fn emit_status(&self, account_id: &str, status: &str, detail: Option<&str>, last_sync: Option<i64>) {
        let _ = self
            .db
            .update_account_sync_status(account_id, status, detail, last_sync);
        if let Some(app) = &self.app_handle {
            let _ = app.emit(
                "auth:status_changed",
                AuthStatusEventPayload {
                    account_id: account_id.to_string(),
                    sync_status: status.to_string(),
                    detail: detail.map(|s| s.to_string()),
                },
            );
        }
    }

    fn emit_new_messages(&self, account_id: &str, folder_role: &str, added_count: usize) {
        if added_count == 0 {
            return;
        }
        if let Some(app) = &self.app_handle {
            let _ = app.emit(
                "mail:new_messages",
                NewMessagesEventPayload {
                    account_id: account_id.to_string(),
                    folder_role: folder_role.to_string(),
                    added_count,
                },
            );
        }
    }

    async fn run_account_loop(
        self,
        account_id: String,
        mut cancel_rx: watch::Receiver<bool>,
        mut sync_now_rx: watch::Receiver<u64>,
        sync_done_tx: watch::Sender<u64>,
    ) {
        let mut consecutive_failures: u32 = 0;
        let mut idle_supported = true;

        loop {
            if *cancel_rx.borrow() {
                break;
            }

            let account = match self.db.get_account(&account_id) {
                Ok(a) => a,
                Err(_) => break,
            };

            self.emit_status(&account_id, "syncing", Some("正在连接并增量同步..."), None);

            match self
                .sync_and_idle_cycle(
                    &account,
                    &mut idle_supported,
                    &mut cancel_rx,
                    &mut sync_now_rx,
                    &sync_done_tx,
                )
                .await
            {
                Ok(()) => {
                    consecutive_failures = 0;
                }
                Err(err) => {
                    let hb_secs = self.heartbeat_interval.as_secs().max(1);
                    let diag = diagnose_sync_error(&account, &err, consecutive_failures, hb_secs);
                    let detail = format_diagnosis_detail(&diag, hb_secs);
                    match diag.status {
                        DiagnosisStatus::AuthError => {
                            consecutive_failures = 0;
                            warn!("Account {} auth error: {}", account.email, detail);
                            self.emit_status(&account_id, "auth_error", Some(&detail), None);
                            mark_sync_done_gen(*sync_now_rx.borrow(), &sync_done_tx);

                            tokio::select! {
                                _ = tokio::time::sleep(Duration::from_secs(60)) => {}
                                _ = cancel_rx.changed() => {
                                    if *cancel_rx.borrow() { break; }
                                }
                                _ = sync_now_rx.changed() => {}
                            }
                        }
                        DiagnosisStatus::Reconnecting => {
                            consecutive_failures = consecutive_failures.saturating_add(1);
                            warn!("Account {} transient sync error: {}", account.email, detail);
                            self.emit_status(&account_id, "reconnecting", Some(&detail), None);
                            mark_sync_done_gen(*sync_now_rx.borrow(), &sync_done_tx);

                            tokio::select! {
                                _ = tokio::time::sleep(Duration::from_secs(2)) => {}
                                _ = cancel_rx.changed() => {
                                    if *cancel_rx.borrow() { break; }
                                }
                                _ = sync_now_rx.changed() => {}
                            }
                        }
                        DiagnosisStatus::Offline => {
                            warn!(
                                "Account {} offline (heartbeat every {}s): {}",
                                account.email, hb_secs, detail
                            );
                            self.emit_status(&account_id, "offline", Some(&detail), None);
                            mark_sync_done_gen(*sync_now_rx.borrow(), &sync_done_tx);

                            let recovered = self
                                .wait_for_network_recovery(
                                    &account,
                                    &mut cancel_rx,
                                    &mut sync_now_rx,
                                    &sync_done_tx,
                                )
                                .await;
                            if !recovered {
                                break;
                            }
                            consecutive_failures = 0;
                            self.wake_outbox();
                            self.emit_status(
                                &account_id,
                                "syncing",
                                Some("心跳检测到网络已恢复，正在重连并同步..."),
                                None,
                            );
                        }
                    }
                }
            }
        }
    }

    async fn wait_for_network_recovery(
        &self,
        account: &AccountSummary,
        cancel_rx: &mut watch::Receiver<bool>,
        sync_now_rx: &mut watch::Receiver<u64>,
        sync_done_tx: &watch::Sender<u64>,
    ) -> bool {
        loop {
            tokio::select! {
                _ = tokio::time::sleep(self.heartbeat_interval) => {}
                _ = cancel_rx.changed() => {
                    if *cancel_rx.borrow() {
                        return false;
                    }
                }
                _ = sync_now_rx.changed() => {}
            }

            if *cancel_rx.borrow() {
                return false;
            }

            let handled_gen = *sync_now_rx.borrow();
            let latest = match self.db.get_account(&account.id) {
                Ok(a) => a,
                Err(_) => return false,
            };

            if probe_account_reachability(&latest, self.probe_timeout)
                .await
                .is_ok()
            {
                info!("Heartbeat detected network recovery for {}", latest.email);
                return true;
            }
            mark_sync_done_gen(handled_gen, sync_done_tx);
        }
    }

    async fn sync_folders_pass(
        &self,
        session: &mut ImapSession,
        account: &AccountSummary,
        folders: &[(String, String)],
        phase_label: &str,
    ) -> AppResult<()> {
        for (remote, role) in folders {
            match sync_single_folder(
                session,
                &self.db,
                account,
                remote,
                role,
                &self.bodies_dir,
                &self.file_crypto,
            )
            .await
            {
                Ok(added) => self.emit_new_messages(&account.id, role, added),
                Err(err) if role != "inbox" && is_non_fatal_aux_folder_error(&err) => {
                    warn!(
                        "Skipping auxiliary folder {}:{} on {} during {}: {}",
                        role, remote, account.email, phase_label, err
                    );
                }
                Err(err) => return Err(err),
            }
        }
        Ok(())
    }

    async fn run_noop_polling_loop(
        &self,
        session: &mut ImapSession,
        account: &AccountSummary,
        folders: &[(String, String)],
        inbox_remote: &str,
        cancel_rx: &mut watch::Receiver<bool>,
        sync_now_rx: &mut watch::Receiver<u64>,
        sync_done_tx: &watch::Sender<u64>,
    ) -> AppResult<()> {
        let online_detail = if account.proxy_url.is_some() {
            "IMAP 定时轮询已保活 · 独立代理通道"
        } else {
            "IMAP 定时轮询已保活 · 直连"
        };

        loop {
            if *cancel_rx.borrow() {
                let _ = session.logout().await;
                return Ok(());
            }

            let manual_sync = tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(POLL_INTERVAL_SECS)) => false,
                _ = cancel_rx.changed() => {
                    if *cancel_rx.borrow() {
                        let _ = session.logout().await;
                        return Ok(());
                    }
                    false
                }
                _ = sync_now_rx.changed() => true,
            };

            let handled_gen = *sync_now_rx.borrow();
            tokio::time::timeout(Duration::from_secs(IDLE_IO_TIMEOUT_SECS), session.noop())
                .await
                .map_err(|_| AppError::Network("IMAP NOOP 保活超时，连接已断开".to_string()))?
                .map_err(|e| AppError::Network(format!("IMAP NOOP 保活失败: {e}")))?;

            if manual_sync {
                self.emit_status(&account.id, "syncing", Some("正在拉取新邮件..."), None);
            }
            self.sync_folders_pass(session, account, folders, "polling sync")
                .await?;

            let ts = chrono::Utc::now().timestamp();
            self.emit_status(&account.id, "online", Some(online_detail), Some(ts));
            mark_sync_done_gen(handled_gen, sync_done_tx);

            session
                .select(inbox_remote)
                .await
                .map_err(|e| AppError::Network(format!("重新选择收件箱失败: {e}")))?;
        }
    }

    async fn sync_and_idle_cycle(
        &self,
        account: &AccountSummary,
        idle_supported: &mut bool,
        cancel_rx: &mut watch::Receiver<bool>,
        sync_now_rx: &mut watch::Receiver<u64>,
        sync_done_tx: &watch::Sender<u64>,
    ) -> AppResult<()> {
        let initial_gen = *sync_now_rx.borrow();
        let (mut session, _) = open_imap_session(account, &self.vault).await?;
        let folders = discover_and_store_folders(&mut session, &self.db, &account.id).await?;

        let inbox_remote = folders
            .iter()
            .find(|(_, role)| role == "inbox")
            .map(|(remote, _)| remote.clone())
            .unwrap_or_else(|| "INBOX".to_string());

        self.sync_folders_pass(&mut session, account, &folders, "initial sync")
            .await?;

        if *idle_supported {
            if let Ok(Ok(caps)) = tokio::time::timeout(
                Duration::from_secs(IDLE_IO_TIMEOUT_SECS),
                session.capabilities(),
            )
            .await
            {
                if !caps.is_empty() && !(caps.has_str("IDLE") || caps.has_str("idle")) {
                    info!(
                        "Account {} server capabilities omit IDLE; using NOOP polling",
                        account.email
                    );
                    *idle_supported = false;
                }
            }
        }

        let now = chrono::Utc::now().timestamp();
        let online_detail = match (*idle_supported, account.proxy_url.is_some()) {
            (true, true) => "IMAP IDLE 已保活 · 独立代理通道",
            (true, false) => "IMAP IDLE 已保活 · 直连",
            (false, true) => "IMAP 定时轮询已保活 · 独立代理通道",
            (false, false) => "IMAP 定时轮询已保活 · 直连",
        };
        self.emit_status(&account.id, "online", Some(online_detail), Some(now));
        mark_sync_done_gen(initial_gen, sync_done_tx);

        // Enter IDLE or NOOP polling loop on INBOX
        session
            .select(&inbox_remote)
            .await
            .map_err(|e| AppError::MailProtocol(format!("选择收件箱失败: {e}")))?;

        if !*idle_supported {
            return self
                .run_noop_polling_loop(
                    &mut session,
                    account,
                    &folders,
                    &inbox_remote,
                    cancel_rx,
                    sync_now_rx,
                    sync_done_tx,
                )
                .await;
        }

        loop {
            if *cancel_rx.borrow() {
                let _ = session.logout().await;
                return Ok(());
            }

            let mut idle = session.idle();
            if let Err(err) = tokio::time::timeout(
                Duration::from_secs(IDLE_IO_TIMEOUT_SECS),
                idle.init(),
            )
            .await
            .map_err(|_| AppError::Network("IMAP IDLE 初始化超时，连接已断开".to_string()))?
            {
                let err_str = err.to_string();
                if is_idle_unsupported_error(&err_str) {
                    info!(
                        "Account {} rejected IDLE ({}); downgrading to NOOP polling",
                        account.email, err_str
                    );
                    *idle_supported = false;
                    return Ok(());
                }
                return Err(AppError::Network(format!("IMAP IDLE 初始化失败: {err_str}")));
            }

            let (wait_fut, stop_src) =
                idle.wait_with_timeout(Duration::from_secs(IDLE_HEARTBEAT_SECS));

            let idle_outcome = tokio::select! {
                res = wait_fut => res,
                _ = cancel_rx.changed() => {
                    drop(stop_src);
                    if let Ok(Ok(mut s)) = tokio::time::timeout(
                        Duration::from_secs(5),
                        idle.done(),
                    ).await {
                        let _ = s.logout().await;
                    }
                    return Ok(());
                }
                _ = sync_now_rx.changed() => {
                    drop(stop_src);
                    Ok(IdleResponse::ManualInterrupt)
                }
            }
            .map_err(|e| AppError::Network(format!("IMAP IDLE 等待异常: {e}")))?;

            session = tokio::time::timeout(Duration::from_secs(IDLE_IO_TIMEOUT_SECS), idle.done())
                .await
                .map_err(|_| AppError::Network("IMAP IDLE 心跳退出超时，连接已断开".to_string()))?
                .map_err(|e| AppError::Network(format!("IMAP IDLE 退出失败: {e}")))?;

            match idle_outcome {
                IdleResponse::NewData(_) | IdleResponse::ManualInterrupt => {
                    let handled_gen = *sync_now_rx.borrow();
                    self.emit_status(&account.id, "syncing", Some("正在拉取新邮件..."), None);
                    self.sync_folders_pass(&mut session, account, &folders, "incremental sync")
                        .await?;
                    let ts = chrono::Utc::now().timestamp();
                    self.emit_status(&account.id, "online", Some("IMAP IDLE 已保活"), Some(ts));
                    mark_sync_done_gen(handled_gen, sync_done_tx);
                    session
                        .select(&inbox_remote)
                        .await
                        .map_err(|e| AppError::Network(format!("重新选择收件箱失败: {e}")))?;
                }
                IdleResponse::Timeout => {
                    tokio::time::timeout(
                        Duration::from_secs(IDLE_IO_TIMEOUT_SECS),
                        session.noop(),
                    )
                    .await
                    .map_err(|_| AppError::Network("IMAP NOOP 心跳超时，连接已断开".to_string()))?
                    .map_err(|e| AppError::Network(format!("IMAP NOOP 心跳失败: {e}")))?;
                    let ts = chrono::Utc::now().timestamp();
                    self.emit_status(&account.id, "online", Some("IMAP IDLE 心跳正常"), Some(ts));
                }
            }
        }
    }

    pub async fn sync_flags_to_remote(
        &self,
        account: &AccountSummary,
        folder_role: &str,
        uid: i64,
        unread: Option<bool>,
        flagged: Option<bool>,
    ) -> AppResult<()> {
        let remote_name = self
            .db
            .get_folder_remote_name(&account.id, folder_role)?
            .unwrap_or_else(|| "INBOX".to_string());
        let (mut session, _) = open_imap_session(account, &self.vault).await?;
        session
            .select(&remote_name)
            .await
            .map_err(|e| AppError::MailProtocol(e.to_string()))?;

        if let Some(is_unread) = unread {
            let cmd = if is_unread { "-FLAGS.SILENT (\\Seen)" } else { "+FLAGS.SILENT (\\Seen)" };
            let s = session
                .uid_store(uid.to_string(), cmd)
                .await
                .map_err(|e| AppError::MailProtocol(e.to_string()))?;
            let _: Vec<_> = s.try_collect().await.map_err(|e| AppError::MailProtocol(e.to_string()))?;
        }
        if let Some(is_flagged) = flagged {
            let cmd = if is_flagged { "+FLAGS.SILENT (\\Flagged)" } else { "-FLAGS.SILENT (\\Flagged)" };
            let s = session
                .uid_store(uid.to_string(), cmd)
                .await
                .map_err(|e| AppError::MailProtocol(e.to_string()))?;
            let _: Vec<_> = s.try_collect().await.map_err(|e| AppError::MailProtocol(e.to_string()))?;
        }
        let _ = session.logout().await;
        Ok(())
    }

    pub async fn sync_bulk_seen_to_remote(
        &self,
        account: &AccountSummary,
        folder_role: &str,
        uids: &[i64],
    ) -> AppResult<()> {
        let chunks = format_imap_uid_chunks(uids, 200);
        if chunks.is_empty() {
            return Ok(());
        }
        let remote_name = self
            .db
            .get_folder_remote_name(&account.id, folder_role)?
            .unwrap_or_else(|| "INBOX".to_string());
        let (mut session, _) = open_imap_session(account, &self.vault).await?;
        session
            .select(&remote_name)
            .await
            .map_err(|e| AppError::MailProtocol(e.to_string()))?;

        for seq_set in chunks {
            let s = session
                .uid_store(seq_set, "+FLAGS.SILENT (\\Seen)")
                .await
                .map_err(|e| AppError::MailProtocol(e.to_string()))?;
            let _: Vec<_> = s
                .try_collect()
                .await
                .map_err(|e| AppError::MailProtocol(e.to_string()))?;
        }
        let _ = session.logout().await;
        Ok(())
    }

    async fn resolve_remote_folder_name(
        &self,
        session: &mut ImapSession,
        account: &AccountSummary,
        role: &str,
    ) -> AppResult<String> {
        if let Some(name) = self.db.get_folder_remote_name(&account.id, role)? {
            return Ok(name);
        }

        let _ = discover_and_store_folders(session, &self.db, &account.id).await;
        if let Some(name) = self.db.get_folder_remote_name(&account.id, role)? {
            return Ok(name);
        }

        Ok(match role {
            "trash" if account.provider == "gmail" => "[Gmail]/Trash".to_string(),
            "trash" => "Trash".to_string(),
            "archive" => "Archive".to_string(),
            "junk" => "Junk".to_string(),
            _ => "INBOX".to_string(),
        })
    }

    pub async fn move_remote_message(
        &self,
        account: &AccountSummary,
        from_role: &str,
        uid: i64,
        to_role: &str,
    ) -> AppResult<()> {
        let (mut session, _) = open_imap_session(account, &self.vault).await?;
        let from_remote = self
            .resolve_remote_folder_name(&mut session, account, from_role)
            .await?;
        let to_remote = self
            .resolve_remote_folder_name(&mut session, account, to_role)
            .await?;

        session
            .select(&from_remote)
            .await
            .map_err(|e| AppError::MailProtocol(e.to_string()))?;

        if session.uid_mv(uid.to_string(), &to_remote).await.is_err() {
            session
                .uid_copy(uid.to_string(), &to_remote)
                .await
                .map_err(|e| AppError::MailProtocol(e.to_string()))?;
            let s = session
                .uid_store(uid.to_string(), "+FLAGS.SILENT (\\Deleted)")
                .await
                .map_err(|e| AppError::MailProtocol(e.to_string()))?;
            let _: Vec<_> = s.try_collect().await.map_err(|e| AppError::MailProtocol(e.to_string()))?;
            let exp = session
                .expunge()
                .await
                .map_err(|e| AppError::MailProtocol(e.to_string()))?;
            let _: Vec<_> = exp.try_collect().await.map_err(|e| AppError::MailProtocol(e.to_string()))?;
        }
        let _ = session.logout().await;
        Ok(())
    }

    pub async fn move_remote_messages_bulk(
        &self,
        account: &AccountSummary,
        from_role: &str,
        uids: &[i64],
        to_role: &str,
    ) -> AppResult<()> {
        if from_role == to_role {
            return Ok(());
        }
        let chunks = format_imap_uid_chunks(uids, 200);
        if chunks.is_empty() {
            return Ok(());
        }

        let (mut session, _) = open_imap_session(account, &self.vault).await?;
        let from_remote = self
            .resolve_remote_folder_name(&mut session, account, from_role)
            .await?;
        let to_remote = self
            .resolve_remote_folder_name(&mut session, account, to_role)
            .await?;

        session
            .select(&from_remote)
            .await
            .map_err(|e| AppError::MailProtocol(e.to_string()))?;

        let mut need_expunge = false;
        for seq_set in chunks {
            if session.uid_mv(&seq_set, &to_remote).await.is_err() {
                session
                    .uid_copy(&seq_set, &to_remote)
                    .await
                    .map_err(|e| AppError::MailProtocol(e.to_string()))?;
                let s = session
                    .uid_store(&seq_set, "+FLAGS.SILENT (\\Deleted)")
                    .await
                    .map_err(|e| AppError::MailProtocol(e.to_string()))?;
                let _: Vec<_> = s
                    .try_collect()
                    .await
                    .map_err(|e| AppError::MailProtocol(e.to_string()))?;
                need_expunge = true;
            }
        }
        if need_expunge {
            let exp = session
                .expunge()
                .await
                .map_err(|e| AppError::MailProtocol(e.to_string()))?;
            let _: Vec<_> = exp
                .try_collect()
                .await
                .map_err(|e| AppError::MailProtocol(e.to_string()))?;
        }

        let _ = session.logout().await;
        Ok(())
    }

    pub async fn expunge_remote_messages_bulk(
        &self,
        account: &AccountSummary,
        folder_role: &str,
        uids: &[i64],
    ) -> AppResult<()> {
        let chunks = format_imap_uid_chunks(uids, 200);
        if chunks.is_empty() {
            return Ok(());
        }

        let (mut session, _) = open_imap_session(account, &self.vault).await?;
        let remote_name = self
            .resolve_remote_folder_name(&mut session, account, folder_role)
            .await?;

        session
            .select(&remote_name)
            .await
            .map_err(|e| AppError::MailProtocol(e.to_string()))?;

        for seq_set in chunks {
            let s = session
                .uid_store(&seq_set, "+FLAGS.SILENT (\\Deleted)")
                .await
                .map_err(|e| AppError::MailProtocol(e.to_string()))?;
            let _: Vec<_> = s
                .try_collect()
                .await
                .map_err(|e| AppError::MailProtocol(e.to_string()))?;
        }
        let exp = session
            .expunge()
            .await
            .map_err(|e| AppError::MailProtocol(e.to_string()))?;
        let _: Vec<_> = exp
            .try_collect()
            .await
            .map_err(|e| AppError::MailProtocol(e.to_string()))?;

        let _ = session.logout().await;
        Ok(())
    }

    pub async fn fetch_and_cache_attachment(
        &self,
        attachment_id: &str,
    ) -> AppResult<PathBuf> {
        let (meta, folder_role, uid, existing_path) = self.db.get_attachment_info(attachment_id)?;
        if let Some(p) = existing_path {
            let pb = PathBuf::from(&p);
            if pb.exists() {
                return Ok(pb);
            }
        }

        let account = self.db.get_account(&meta.account_id)?;
        let remote_name = self
            .db
            .get_folder_remote_name(&account.id, &folder_role)?
            .unwrap_or_else(|| "INBOX".to_string());
        let (mut session, _) = open_imap_session(&account, &self.vault).await?;
        session
            .select(&remote_name)
            .await
            .map_err(|e| AppError::MailProtocol(e.to_string()))?;

        let stream = session
            .uid_fetch(uid.to_string(), "(BODY.PEEK[])")
            .await
            .map_err(|e| AppError::MailProtocol(e.to_string()))?;
        let fetches: Vec<_> = stream
            .try_collect()
            .await
            .map_err(|e| AppError::MailProtocol(e.to_string()))?;
        let _ = session.logout().await;

        let raw = fetches
            .first()
            .and_then(|f| f.body())
            .ok_or_else(|| AppError::NotFound("无法拉取邮件原始内容".to_string()))?;

        let parsed = mail_parser::MessageParser::default()
            .parse(raw)
            .ok_or_else(|| AppError::MailProtocol("解析邮件附件失败".to_string()))?;
        let part_idx: usize = meta.part_id.parse().unwrap_or(0);
        let part = parsed
            .attachments()
            .nth(part_idx)
            .ok_or_else(|| AppError::NotFound("未找到目标附件分片".to_string()))?;

        let safe_name = format!(
            "{}_{}",
            meta.id.replace(':', "_"),
            meta.filename.replace(['/', '\\', ':'], "_")
        );
        let enc_path = self
            .attachments_dir
            .join(&account.id)
            .join(format!("{safe_name}.enc"));
        let payload = part.decoded();
        self.file_crypto.write_encrypted_file(&enc_path, payload.as_ref())?;
        self.db
            .set_attachment_cache_path(attachment_id, &enc_path.to_string_lossy())?;

        // Export decrypted copy into Downloads for user opening
        let download_dir = dirs_download_fallback().join("openMail Attachments");
        std::fs::create_dir_all(&download_dir)?;
        let out_path = download_dir.join(meta.filename.replace(['/', '\\'], "_"));
        std::fs::write(&out_path, payload.as_ref())?;
        Ok(out_path)
    }
}

async fn probe_account_reachability(
    account: &AccountSummary,
    timeout: Duration,
) -> AppResult<()> {
    let stream = connect_tcp_with_proxy_timeout(
        &account.imap_host,
        account.imap_port,
        account.proxy_url.as_deref(),
        timeout,
    )
    .await?;
    drop(stream);
    Ok(())
}

fn is_idle_unsupported_error(msg: &str) -> bool {
    let low = msg.to_ascii_lowercase();
    if low.contains("timed out")
        || low.contains("超时")
        || low.contains("connection reset")
        || low.contains("broken pipe")
        || low.contains("unexpected eof")
    {
        return false;
    }
    low.contains("command not support")
        || low.contains("not supported")
        || low.contains("unsupported")
        || low.contains("unknown command")
        || low.contains("unrecognized")
        || low.contains("not implemented")
        || low.contains("bad command")
}

fn is_non_fatal_aux_folder_error(err: &AppError) -> bool {
    if !matches!(err, AppError::MailProtocol(_)) {
        return false;
    }
    let low = err.to_string().to_ascii_lowercase();
    !(low.contains("unsafe login")
        || low.contains("timed out")
        || low.contains("超时")
        || low.contains("connection")
        || low.contains("broken pipe")
        || low.contains("unexpected eof")
        || low.contains("连接")
        || low.contains("tls")
        || low.contains("ssl"))
}

fn dirs_download_fallback() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("USERPROFILE").map(PathBuf::from))
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Downloads")
}

/// Core UIDVALIDITY + sliding-window incremental sync shared with integration tests.
pub async fn sync_single_folder(
    session: &mut ImapSession,
    db: &Database,
    account: &AccountSummary,
    remote_name: &str,
    folder_role: &str,
    bodies_dir: &PathBuf,
    file_crypto: &FileCrypto,
) -> AppResult<usize> {
    let mailbox = session
        .select(remote_name)
        .await
        .map_err(|e| AppError::MailProtocol(format!("SELECT {remote_name} 失败: {e}")))?;

    let (stored_validity, mut max_uid) = db.get_folder_uid_state(&account.id, folder_role)?;
    if let Some(remote_validity) = mailbox.uid_validity {
        let rv = remote_validity as i64;
        if let Some(sv) = stored_validity {
            if sv != rv {
                info!(
                    "UIDVALIDITY changed on {}:{} ({} -> {}), clearing stale folder cache",
                    account.email, remote_name, sv, rv
                );
                db.clear_folder_messages(&account.id, folder_role)?;
                max_uid = 0;
            }
        }
        db.set_folder_uid_validity(&account.id, folder_role, rv)?;
    }

    let search_query = if max_uid == 0 {
        "ALL".to_string()
    } else {
        format!("UID {}:*", max_uid + 1)
    };
    let uids_set = session
        .uid_search(&search_query)
        .await
        .map_err(|e| AppError::MailProtocol(format!("UID SEARCH 失败: {e}")))?;

    let mut uids: Vec<u32> = uids_set
        .into_iter()
        .filter(|&u| (u as i64) > max_uid)
        .collect();
    uids.sort_unstable();

    if uids.is_empty() {
        return Ok(0);
    }

    // Sliding window cap on initial sync for instant startup across 6-10+ accounts
    if max_uid == 0 && uids.len() > INITIAL_SYNC_WINDOW {
        uids = uids.split_off(uids.len() - INITIAL_SYNC_WINDOW);
    }

    let mut added = 0usize;
    for chunk in uids.chunks(25) {
        let uid_list = chunk
            .iter()
            .map(|u| u.to_string())
            .collect::<Vec<_>>()
            .join(",");
        let fetch_stream = session
            .uid_fetch(&uid_list, "(UID FLAGS INTERNALDATE BODY.PEEK[])")
            .await
            .map_err(|e| AppError::MailProtocol(format!("UID FETCH 失败: {e}")))?;

        let fetches: Vec<_> = fetch_stream
            .try_collect()
            .await
            .map_err(|e| AppError::MailProtocol(format!("读取 FETCH 流失败: {e}")))?;

        for fetch in fetches {
            let Some(uid) = fetch.uid else { continue };
            let Some(raw_body) = fetch.body() else { continue };
            let flags: Vec<_> = fetch.flags().collect();
            let internal_ts = fetch.internal_date().map(|dt| dt.timestamp());

            match parse_and_store_raw_email(ParseEmailInput {
                account_id: &account.id,
                folder_role,
                uid: uid as i64,
                flags: &flags,
                internal_ts,
                raw_bytes: raw_body,
                bodies_dir,
                file_crypto,
            }) {
                Ok(record) => {
                    if db.upsert_message(&record)? {
                        added += 1;
                    }
                }
                Err(err) => {
                    warn!("Skipping malformed email UID {} on {}: {}", uid, account.email, err);
                }
            }
        }
    }

    Ok(added)
}

/// 将 UID 列表过滤排序去重后按批次拆分为压缩的 IMAP UID 序列（例如 `1:3,5,7:8`）。
pub fn format_imap_uid_chunks(uids: &[i64], chunk_size: usize) -> Vec<String> {
    let mut valid: Vec<i64> = uids.iter().copied().filter(|&u| u > 0).collect();
    if valid.is_empty() {
        return Vec::new();
    }
    valid.sort_unstable();
    valid.dedup();

    let step = chunk_size.max(1);
    valid
        .chunks(step)
        .map(|chunk| {
            let mut parts: Vec<String> = Vec::new();
            let mut start = chunk[0];
            let mut prev = chunk[0];
            for &u in &chunk[1..] {
                if u == prev + 1 {
                    prev = u;
                } else {
                    parts.push(if start == prev {
                        start.to_string()
                    } else {
                        format!("{start}:{prev}")
                    });
                    start = u;
                    prev = u;
                }
            }
            parts.push(if start == prev {
                start.to_string()
            } else {
                format!("{start}:{prev}")
            });
            parts.join(",")
        })
        .collect()
}
