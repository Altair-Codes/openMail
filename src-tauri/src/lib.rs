pub mod account_migration;
pub mod ai;
pub mod auth;
pub mod commands;
pub mod db;
pub mod error;
pub mod mail;
pub mod models;
pub mod platform;
pub mod privacy;
pub mod remote_sync;
pub mod security;
pub mod translate;

#[cfg(test)]
mod integration_tests;

use std::sync::Arc;
use tauri::Manager;
use tracing::{error, info};

use crate::commands::AppState;
use crate::db::Database;
use crate::mail::imap_worker::SyncManager;
use crate::mail::smtp_router::OutboxRouter;
use crate::platform::window::{
    apply_platform_window_style, attach_main_window_lifecycle, focus_main_window,
    restore_and_show_main_window, setup_tray,
};
use crate::privacy::img_proxy::ImageProxyService;
use crate::security::file_crypto::FileCrypto;
use crate::security::vault::{KeyringVault, VaultStore};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .try_init();

    // Pre-initialize shared TLS crypto provider
    let _ = crate::mail::proxy_dial::shared_tls_config();

    let builder = tauri::Builder::default();

    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        info!("Secondary openMail instance detected; focusing existing main window");
        focus_main_window(app);
    }));

    builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .register_asynchronous_uri_scheme_protocol("mail-img", |ctx, request, responder| {
            let app_handle = ctx.app_handle();
            if let Some(proxy_svc) = app_handle.try_state::<ImageProxyService>() {
                proxy_svc.handle_protocol_request(request, responder);
            } else {
                responder.respond(
                    tauri::http::Response::builder()
                        .status(tauri::http::StatusCode::SERVICE_UNAVAILABLE)
                        .body(b"Image proxy not initialized".to_vec())
                        .unwrap(),
                );
            }
        })
        .setup(|app| {
            let vault: Arc<dyn VaultStore> = Arc::new(KeyringVault);
            let master_key = vault
                .get_or_create_master_key()
                .map_err(|e| std::io::Error::other(format!("Failed to initialize OS Keyring / DPAPI master key: {e}")))?;
            let file_crypto = FileCrypto::derive_from_master(&master_key)
                .map_err(|e| std::io::Error::other(format!("Failed to derive file encryption subkey: {e}")))?;

            let app_data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&app_data_dir)?;

            let db_path = app_data_dir.join("mail.db");
            let bodies_dir = app_data_dir.join("cache").join("bodies");
            let attachments_dir = app_data_dir.join("cache").join("attachments");
            let img_cache_dir = app_data_dir.join("cache").join("images");
            std::fs::create_dir_all(&bodies_dir)?;
            std::fs::create_dir_all(&attachments_dir)?;
            std::fs::create_dir_all(&img_cache_dir)?;

            let db = Database::open_encrypted(&db_path, &master_key)
                .map_err(|e| std::io::Error::other(e.to_string()))?;

            let img_proxy = ImageProxyService::new(db.clone(), file_crypto.clone(), img_cache_dir);
            app.manage(img_proxy);

            let app_handle = app.handle().clone();
            let outbox_router = OutboxRouter::spawn_with_cache(
                db.clone(),
                vault.clone(),
                Some(app_handle.clone()),
                Some(file_crypto.clone()),
                Some(bodies_dir.clone()),
            );

            let sync_manager = SyncManager::new(
                db.clone(),
                vault.clone(),
                file_crypto.clone(),
                bodies_dir.clone(),
                attachments_dir,
                Some(app_handle.clone()),
            )
            .with_outbox_wake(outbox_router.wake_sender());

            if let Err(err) = sync_manager.start_all_accounts() {
                error!("Failed starting background IMAP workers: {err}");
            }

            let db_for_win = db.clone();
            app.manage(AppState {
                db,
                vault,
                vault_lock: std::sync::Mutex::new(crate::security::vault_lock::VaultLockGuard::new()),
                file_crypto,
                sync_manager,
                outbox_router,
                bodies_dir,
                ai_digest_tasks: Arc::new(std::sync::Mutex::new(std::collections::HashMap::new())),
            });

            if let Some(main_win) = app.get_webview_window("main") {
                if let Ok(settings) = db_for_win.load_app_settings() {
                    let tauri_theme = match settings.theme.as_str() {
                        "dark" => Some(tauri::Theme::Dark),
                        "light" => Some(tauri::Theme::Light),
                        _ => None,
                    };
                    let _ = main_win.set_theme(tauri_theme);
                }
                apply_platform_window_style(&main_win);
                restore_and_show_main_window(&main_win, &db_for_win);
                attach_main_window_lifecycle(&main_win, db_for_win.clone());
            }

            if let Err(err) = setup_tray(app.handle(), db_for_win) {
                error!("Failed to initialize system tray: {err}");
            }

            info!("openMail initialized cleanly (SQLCipher + Keyring + mail-img:// ready)");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::system_proxy_detect,
            commands::settings_get,
            commands::settings_update,
            commands::settings_set_gmail_oauth_client,
            commands::vault_pin_set,
            commands::vault_pin_clear,
            commands::account_reveal_password,
            commands::accounts_list,
            commands::accounts_reorder,
            commands::folders_list,
            commands::account_add_app_password,
            commands::account_start_gmail_oauth,
            commands::account_update,
            commands::account_update_color,
            commands::account_update_proxy,
            commands::account_update_signature,
            commands::account_delete,
            commands::account_test_connection,
            commands::account_sync_now,
            commands::messages_list,
            commands::messages_search,
            commands::message_get_detail,
            commands::message_update_flags,
            commands::messages_mark_all_read,
            commands::message_move,
            commands::messages_bulk_delete,
            commands::messages_empty_trash,
            commands::attachment_download,
            commands::outbox_enqueue,
            commands::outbox_list,
            commands::outbox_retry,
            commands::outbox_delete,
            commands::contacts_list,
            commands::contacts_delete,
            commands::remote_sync_save,
            commands::remote_sync_clear,
            commands::remote_sync_test,
            commands::remote_sync_push,
            commands::remote_sync_pull,
            commands::window_open_compose,
            commands::window_set_theme,
            commands::app_prepare_relaunch,
            commands::app_open_external_url,
            commands::ai_provider_save,
            commands::ai_provider_delete_key,
            commands::ai_set_active_provider,
            commands::ai_test_connection,
            commands::ai_digest_messages,
            commands::ai_digest_cancel,
            commands::ai_digests_list,
            commands::ai_digest_delete,
            commands::ai_compose_draft,
            commands::message_translate_direct,
            commands::ai_translate_message,
            commands::accounts_migration_export,
            commands::accounts_migration_preview,
            commands::accounts_migration_import,
        ])
        .build(tauri::generate_context!())
        .expect("error while building openMail application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(state) = app_handle.try_state::<AppState>() {
                    state.abort_all_ai_digest_tasks();
                    state.sync_manager.stop_all_workers();
                }
            }
        });
}
