use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tracing::warn;

use crate::error::{AppError, AppResult};

pub static QUITTING: AtomicBool = AtomicBool::new(false);

pub fn apply_platform_window_style(window: &WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        use tauri::TitleBarStyle;
        use window_vibrancy::{apply_vibrancy, NSVisualEffectMaterial};
        let _ = window.set_title_bar_style(TitleBarStyle::Overlay);
        if let Err(err) = apply_vibrancy(window, NSVisualEffectMaterial::Sidebar, None, None) {
            warn!("macOS vibrancy fallback: {err}");
        }
    }

    #[cfg(target_os = "windows")]
    {
        use window_vibrancy::{apply_acrylic, apply_mica};
        let _ = window.set_decorations(false);
        if apply_mica(window, None).is_err() {
            if let Err(err) = apply_acrylic(window, Some((242, 243, 246, 200))) {
                warn!("Windows vibrancy fallback: {err}");
            }
        }
    }
}

pub fn setup_tray(app: &AppHandle) -> AppResult<()> {
    let show_item = MenuItem::with_id(app, "tray_show", "显示 openMail 主窗口", true, None::<&str>)
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let compose_item = MenuItem::with_id(app, "tray_compose", "撰写新邮件", true, None::<&str>)
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let sync_item = MenuItem::with_id(app, "tray_sync", "立即同步全部账号", true, None::<&str>)
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let quit_item = MenuItem::with_id(app, "tray_quit", "退出 openMail", true, None::<&str>)
        .map_err(|e| AppError::Internal(e.to_string()))?;

    let menu = Menu::with_items(app, &[&show_item, &compose_item, &sync_item, &quit_item])
        .map_err(|e| AppError::Internal(e.to_string()))?;

    let mut builder = TrayIconBuilder::with_id("openmail-tray")
        .menu(&menu)
        .tooltip("openMail — 多账号加密邮件客户端")
        .show_menu_on_left_click(false);

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder
        .on_menu_event(|app_handle, event| match event.id().as_ref() {
            "tray_show" => {
                if let Some(win) = app_handle.get_webview_window("main") {
                    let _ = win.show();
                    let _ = win.unminimize();
                    let _ = win.set_focus();
                }
            }
            "tray_compose" => {
                let _ = open_compose_window(app_handle, "new", None, None);
            }
            "tray_sync" => {
                let _ = app_handle.emit("mail:tray_sync_requested", ());
            }
            "tray_quit" => {
                QUITTING.store(true, Ordering::SeqCst);
                app_handle.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app_handle = tray.app_handle();
                if let Some(win) = app_handle.get_webview_window("main") {
                    let _ = win.show();
                    let _ = win.unminimize();
                    let _ = win.set_focus();
                }
            }
        })
        .build(app)
        .map_err(|e| AppError::Internal(e.to_string()))?;

    Ok(())
}

pub fn attach_main_window_close_handler(
    window: &WebviewWindow,
    should_minimize_to_tray: impl Fn() -> bool + Send + Sync + 'static,
) {
    let win_clone = window.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            if !QUITTING.load(Ordering::SeqCst) && should_minimize_to_tray() {
                api.prevent_close();
                let _ = win_clone.hide();
            }
        }
    });
}

pub fn open_compose_window(
    app: &AppHandle,
    mode: &str,
    reply_to_id: Option<&str>,
    account_id: Option<&str>,
) -> AppResult<()> {
    let label = format!("compose-{}", uuid::Uuid::new_v4().simple());
    let mut query = format!("compose.html?mode={}", urlencoding_simple(mode));
    if let Some(id) = reply_to_id {
        query.push_str(&format!("&replyToId={}", urlencoding_simple(id)));
    }
    if let Some(acc) = account_id {
        query.push_str(&format!("&accountId={}", urlencoding_simple(acc)));
    }

    let win = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(query.into()))
        .title("撰写邮件 - openMail")
        .inner_size(840.0, 660.0)
        .min_inner_size(640.0, 500.0)
        .center()
        .build()
        .map_err(|e| AppError::Internal(e.to_string()))?;

    let _ = win.set_focus();
    Ok(())
}

fn urlencoding_simple(input: &str) -> String {
    percent_encoding::utf8_percent_encode(input, percent_encoding::NON_ALPHANUMERIC).to_string()
}
