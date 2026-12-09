use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tracing::warn;

use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::models::WindowBoundsState;

pub static QUITTING: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MonitorWorkArea {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f64,
}

impl From<&tauri::Monitor> for MonitorWorkArea {
    fn from(m: &tauri::Monitor) -> Self {
        let wa = m.work_area();
        Self {
            x: wa.position.x,
            y: wa.position.y,
            width: wa.size.width,
            height: wa.size.height,
            scale_factor: m.scale_factor(),
        }
    }
}

/// Validates saved window geometry against active monitor work areas.
/// If saved coordinates fall outside every active monitor (e.g. external display disconnected),
/// falls back safely inside the primary monitor's work area.
pub fn clamp_bounds_to_monitors(
    bounds: &WindowBoundsState,
    monitors: &[MonitorWorkArea],
    primary: Option<MonitorWorkArea>,
) -> (Option<(i32, i32)>, f64, f64) {
    let mut w = bounds.width.clamp(900.0, 3840.0);
    let mut h = bounds.height.clamp(600.0, 2160.0);

    let find_matching_monitor = |px: i32, py: i32, lw: f64, lh: f64| -> Option<MonitorWorkArea> {
        monitors
            .iter()
            .copied()
            .find(|m| {
                let scale = if m.scale_factor > 0.0 { m.scale_factor } else { 1.0 };
                let phys_w = (lw * scale) as i32;
                let phys_h = (lh * scale) as i32;
                let mx2 = m.x + m.width as i32;
                let my2 = m.y + m.height as i32;
                let wx2 = px + phys_w;
                let wy2 = py + phys_h;

                let overlap_x = wx2.min(mx2) - px.max(m.x);
                let overlap_y = wy2.min(my2) - py.max(m.y);
                overlap_x >= 120 && overlap_y >= 60 && py >= m.y - 16
            })
    };

    if let (Some(px), Some(py)) = (bounds.x, bounds.y) {
        if let Some(m) = find_matching_monitor(px, py, w, h) {
            let scale = if m.scale_factor > 0.0 { m.scale_factor } else { 1.0 };
            let max_lw = (m.width as f64 / scale).max(900.0);
            let max_lh = (m.height as f64 / scale).max(600.0);
            w = w.min(max_lw);
            h = h.min(max_lh);

            let phys_w = (w * scale) as i32;
            let clamped_x = px.clamp(m.x, (m.x + m.width as i32 - phys_w).max(m.x));
            let clamped_y = py.clamp(m.y, (m.y + m.height as i32 - 80).max(m.y));
            return (Some((clamped_x, clamped_y)), w, h);
        }
    }

    if let Some(p) = primary.or_else(|| monitors.first().copied()) {
        let scale = if p.scale_factor > 0.0 { p.scale_factor } else { 1.0 };
        let max_lw = (p.width as f64 / scale).max(900.0);
        let max_lh = (p.height as f64 / scale).max(600.0);
        w = w.min(max_lw);
        h = h.min(max_lh);
        let phys_w = (w * scale) as i32;
        let phys_h = (h * scale) as i32;
        let cx = p.x + ((p.width as i32 - phys_w).max(0) / 2);
        let cy = p.y + ((p.height as i32 - phys_h).max(0) / 2);
        return (Some((cx, cy)), w, h);
    }

    (None, w, h)
}

pub fn apply_platform_window_style(window: &WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        use tauri::TitleBarStyle;
        use window_vibrancy::{apply_vibrancy, NSVisualEffectMaterial};
        let _ = window.set_title_bar_style(TitleBarStyle::Overlay);
        let _ = window.set_title("");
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

pub fn restore_and_show_main_window(window: &WebviewWindow, db: &Database) {
    let bounds = db.load_window_bounds().unwrap_or_default();
    let monitors: Vec<MonitorWorkArea> = window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(MonitorWorkArea::from)
        .collect();
    let primary = window
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| MonitorWorkArea::from(&m));

    let (pos, w, h) = clamp_bounds_to_monitors(&bounds, &monitors, primary);

    let _ = window.set_size(LogicalSize::new(w, h));
    if let Some((x, y)) = pos {
        let _ = window.set_position(PhysicalPosition::new(x, y));
    } else {
        let _ = window.center();
    }

    if bounds.is_maximized {
        let _ = window.maximize();
    }

    let _ = window.show();
    let _ = window.set_focus();
}

pub fn setup_tray(app: &AppHandle, db: Database) -> AppResult<()> {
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
        .on_menu_event(move |app_handle, event| match event.id().as_ref() {
            "tray_show" => {
                if let Some(win) = app_handle.get_webview_window("main") {
                    let _ = win.show();
                    let _ = win.unminimize();
                    let _ = win.set_focus();
                }
            }
            "tray_compose" => {
                let _ = open_compose_window(app_handle, &db, "new", None, None);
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

fn snapshot_window_bounds(win: &WebviewWindow, state: &mut WindowBoundsState) {
    let maximized = win.is_maximized().unwrap_or(false);
    state.is_maximized = maximized;
    if maximized {
        return;
    }
    let scale = win.scale_factor().unwrap_or(1.0);
    if let Ok(size) = win.inner_size() {
        let lw = size.width as f64 / scale;
        let lh = size.height as f64 / scale;
        if lw >= 900.0 && lh >= 600.0 {
            state.width = lw.round();
            state.height = lh.round();
        }
    }
    if let Ok(pos) = win.outer_position() {
        // Ignore Windows minimized sentinel coordinate (-32000, -32000)
        if pos.x > -10000 && pos.y > -10000 {
            state.x = Some(pos.x);
            state.y = Some(pos.y);
        }
    }
}

pub fn attach_main_window_lifecycle(window: &WebviewWindow, db: Database) {
    let initial = db.load_window_bounds().unwrap_or_default();
    let state_cache = Arc::new(Mutex::new(initial));
    let debounce_seq = Arc::new(AtomicU64::new(0));
    let win_clone = window.clone();

    window.on_window_event(move |event| match event {
        WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
            if let Ok(mut guard) = state_cache.lock() {
                snapshot_window_bounds(&win_clone, &mut guard);
            }
            let seq = debounce_seq.fetch_add(1, Ordering::SeqCst) + 1;
            let seq_ref = debounce_seq.clone();
            let cache_ref = state_cache.clone();
            let db_ref = db.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(320)).await;
                if seq_ref.load(Ordering::SeqCst) != seq {
                    return;
                }
                if let Ok(guard) = cache_ref.lock() {
                    let mut latest = db_ref.load_window_bounds().unwrap_or_default();
                    latest.width = guard.width;
                    latest.height = guard.height;
                    latest.x = guard.x;
                    latest.y = guard.y;
                    latest.is_maximized = guard.is_maximized;
                    let _ = db_ref.save_window_bounds(&latest);
                }
            });
        }
        WindowEvent::CloseRequested { api, .. } => {
            if let Ok(mut guard) = state_cache.lock() {
                snapshot_window_bounds(&win_clone, &mut guard);
                let mut latest = db.load_window_bounds().unwrap_or_default();
                latest.width = guard.width;
                latest.height = guard.height;
                latest.x = guard.x;
                latest.y = guard.y;
                latest.is_maximized = guard.is_maximized;
                let _ = db.save_window_bounds(&latest);
            }
            let minimize_to_tray = db
                .load_app_settings()
                .map(|s| s.minimize_to_tray_on_close)
                .unwrap_or(true);
            if !QUITTING.load(Ordering::SeqCst) && minimize_to_tray {
                api.prevent_close();
                let _ = win_clone.hide();
            }
        }
        _ => {}
    });
}

pub fn open_compose_window(
    app: &AppHandle,
    db: &Database,
    mode: &str,
    reply_to_id: Option<&str>,
    account_id: Option<&str>,
) -> AppResult<()> {
    let bounds = db.load_window_bounds().unwrap_or_default();
    let compose_w = bounds.compose_width.clamp(640.0, 1600.0);
    let compose_h = bounds.compose_height.clamp(500.0, 1200.0);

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
        .inner_size(compose_w, compose_h)
        .min_inner_size(640.0, 500.0)
        .center()
        .build()
        .map_err(|e| AppError::Internal(e.to_string()))?;

    let db_clone = db.clone();
    let win_ref = win.clone();
    let seq = Arc::new(AtomicU64::new(0));
    win.on_window_event(move |event| {
        if let WindowEvent::Resized(phys_size) = event {
            let scale = win_ref.scale_factor().unwrap_or(1.0);
            let lw = (phys_size.width as f64 / scale).round();
            let lh = (phys_size.height as f64 / scale).round();
            if lw < 640.0 || lh < 500.0 {
                return;
            }
            let cur_seq = seq.fetch_add(1, Ordering::SeqCst) + 1;
            let seq_ref = seq.clone();
            let db_inner = db_clone.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(320)).await;
                if seq_ref.load(Ordering::SeqCst) != cur_seq {
                    return;
                }
                if let Ok(mut b) = db_inner.load_window_bounds() {
                    b.compose_width = lw;
                    b.compose_height = lh;
                    let _ = db_inner.save_window_bounds(&b);
                }
            });
        }
    });

    let _ = win.set_focus();
    Ok(())
}

fn urlencoding_simple(input: &str) -> String {
    percent_encoding::utf8_percent_encode(input, percent_encoding::NON_ALPHANUMERIC).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restores_valid_monitor_bounds_and_falls_back_when_external_disconnected() {
        let primary = MonitorWorkArea {
            x: 0,
            y: 25,
            width: 1512,
            height: 957,
            scale_factor: 1.0,
        };
        let external = MonitorWorkArea {
            x: 1512,
            y: 0,
            width: 2560,
            height: 1440,
            scale_factor: 1.0,
        };

        // 1. Both monitors present -> preserves saved coordinates on external display
        let saved_ext = WindowBoundsState {
            width: 1320.0,
            height: 860.0,
            x: Some(1700),
            y: Some(120),
            is_maximized: false,
            compose_width: 840.0,
            compose_height: 660.0,
        };
        let (pos, w, h) = clamp_bounds_to_monitors(&saved_ext, &[primary, external], Some(primary));
        assert_eq!(pos, Some((1700, 120)));
        assert_eq!((w, h), (1320.0, 860.0));

        // 2. External monitor disconnected -> falls back centered inside primary safe bounds
        let (fallback_pos, fw, fh) = clamp_bounds_to_monitors(&saved_ext, &[primary], Some(primary));
        assert_eq!((fw, fh), (1320.0, 860.0));
        let (fx, fy) = fallback_pos.unwrap();
        assert!(fx >= primary.x && fx + fw as i32 <= primary.x + primary.width as i32);
        assert!(fy >= primary.y && fy + fh as i32 <= primary.y + primary.height as i32);
    }
}
