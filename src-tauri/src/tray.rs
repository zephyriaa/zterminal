use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, Runtime, WebviewUrl, WebviewWindowBuilder,
};

pub const MENU_SHOW_FOCUS: &str = "show_focus";
pub const MENU_MARKET_STATUS: &str = "market_status";
pub const MENU_QUIT: &str = "quit";

pub struct TrayStatusState<R: Runtime = tauri::Wry>(Mutex<Option<MenuItem<R>>>);

pub fn format_market_status(active: usize, connected: usize, degraded: usize) -> String {
    if active == 0 {
        "Market Feeds: Idle (0 active)".to_string()
    } else if degraded > 0 {
        format!("Market Feeds: {connected} live, {degraded} degraded ({active} active)")
    } else {
        format!("Market Feeds: {connected} live ({active} active)")
    }
}

pub fn update_market_status<R: Runtime>(app: &AppHandle<R>, text: &str) {
    if let Some(state) = app.try_state::<TrayStatusState<R>>() {
        if let Ok(guard) = state.0.lock() {
            if let Some(item) = guard.as_ref() {
                let _ = item.set_text(text);
            }
        }
    }
}

fn focus_or_recreate_primary_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        return;
    }

    if let Some((_, window)) = app
        .webview_windows()
        .into_iter()
        .find(|(label, _)| label.starts_with("workspace-"))
    {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        return;
    }

    if let Ok(window) = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("workspaces".into()))
        .title("ZTerminal - Linux")
        .inner_size(1440.0, 900.0)
        .min_inner_size(1024.0, 680.0)
        .decorations(false)
        .build()
    {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn should_initialize_tray_with_env(
    disable_env: Option<&str>,
    display: Option<&str>,
    wayland: Option<&str>,
    dbus: Option<&str>,
    lib_search_dirs: &[PathBuf],
) -> Result<(), String> {
    if disable_env.is_some_and(|v| matches!(v.trim(), "1" | "true" | "TRUE")) {
        return Err("disabled via ZTERMINAL_DISABLE_TRAY".to_string());
    }
    let has_display = display.is_some_and(|v| !v.trim().is_empty())
        || wayland.is_some_and(|v| !v.trim().is_empty());
    if !has_display {
        return Err("no graphical display (DISPLAY or WAYLAND_DISPLAY) detected".to_string());
    }
    if !dbus.is_some_and(|v| !v.trim().is_empty()) {
        return Err("DBUS_SESSION_BUS_ADDRESS is not set".to_string());
    }
    let has_lib = lib_search_dirs.iter().any(|dir| {
        dir.join("libayatana-appindicator3.so.1").exists()
            || dir.join("libappindicator3.so.1").exists()
    });
    if !has_lib {
        return Err(
            "neither libayatana-appindicator3.so.1 nor libappindicator3.so.1 found".to_string(),
        );
    }
    Ok(())
}

pub fn should_initialize_tray() -> Result<(), String> {
    let disable_env = std::env::var("ZTERMINAL_DISABLE_TRAY").ok();
    #[cfg(target_os = "linux")]
    {
        let display = std::env::var("DISPLAY").ok();
        let wayland = std::env::var("WAYLAND_DISPLAY").ok();
        let dbus = std::env::var("DBUS_SESSION_BUS_ADDRESS").ok();
        let mut search_dirs: Vec<PathBuf> = std::env::var_os("LD_LIBRARY_PATH")
            .map(|val| std::env::split_paths(&val).collect())
            .unwrap_or_default();
        for standard in [
            "/usr/lib/x86_64-linux-gnu",
            "/usr/lib/aarch64-linux-gnu",
            "/usr/lib64",
            "/usr/lib",
        ] {
            search_dirs.push(PathBuf::from(standard));
        }
        should_initialize_tray_with_env(
            disable_env.as_deref(),
            display.as_deref(),
            wayland.as_deref(),
            dbus.as_deref(),
            &search_dirs,
        )
    }
    #[cfg(not(target_os = "linux"))]
    {
        if disable_env.is_some_and(|v| matches!(v.trim(), "1" | "true" | "TRUE")) {
            return Err("disabled via ZTERMINAL_DISABLE_TRAY".to_string());
        }
        Ok(())
    }
}

/// Builds the system tray menu and event handlers for window visibility toggle and actions.
pub fn create_tray<R: Runtime>(app: &AppHandle<R>) -> Result<TrayIcon<R>, Box<dyn std::error::Error>> {
    let show_item = MenuItem::with_id(
        app,
        MENU_SHOW_FOCUS,
        "Show / Focus ZTerminal",
        true,
        None::<&str>,
    )?;
    let status_item = MenuItem::with_id(
        app,
        MENU_MARKET_STATUS,
        format_market_status(0, 0, 0),
        false,
        None::<&str>,
    )?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(
        app,
        MENU_QUIT,
        "Quit",
        true,
        None::<&str>,
    )?;

    let menu = Menu::with_items(app, &[&show_item, &status_item, &separator, &quit_item])?;
    app.manage(TrayStatusState(Mutex::new(Some(status_item))));

    let icon = if let Some(default_icon) = app.default_window_icon() {
        Some(default_icon.clone())
    } else {
        tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png")).ok()
    };

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .tooltip("ZTerminal - Linux")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            MENU_SHOW_FOCUS => focus_or_recreate_primary_window(app),
            MENU_MARKET_STATUS => {
                // Status menu entry indicates active market feed connectivity
            }
            MENU_QUIT => {
                app.exit(0);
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
                let app = tray.app_handle();
                if let Some(window) = app.get_webview_window("main") {
                    if window.is_visible().unwrap_or(false) {
                        let _ = window.hide();
                    } else {
                        let _ = window.show();
                        let _ = window.unminimize();
                        let _ = window.set_focus();
                    }
                } else {
                    focus_or_recreate_primary_window(app);
                }
            }
        });

    if let Some(icon) = icon {
        builder = builder.icon(icon);
    }

    let tray = builder.build(app)?;
    Ok(tray)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_menu_id_constants() {
        assert_eq!(MENU_SHOW_FOCUS, "show_focus");
        assert_eq!(MENU_MARKET_STATUS, "market_status");
        assert_eq!(MENU_QUIT, "quit");
    }

    #[test]
    fn formats_market_status_for_idle_live_and_degraded() {
        assert_eq!(format_market_status(0, 0, 0), "Market Feeds: Idle (0 active)");
        assert_eq!(format_market_status(2, 2, 0), "Market Feeds: 2 live (2 active)");
        assert_eq!(
            format_market_status(3, 2, 1),
            "Market Feeds: 2 live, 1 degraded (3 active)"
        );
    }

    #[test]
    fn tray_preflight_respects_disable_flag() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("libayatana-appindicator3.so.1"), b"").unwrap();
        let err = should_initialize_tray_with_env(
            Some("1"),
            Some(":0"),
            None,
            Some("unix:path=/tmp/bus"),
            &[dir.path().to_path_buf()],
        )
        .unwrap_err();
        assert!(err.contains("ZTERMINAL_DISABLE_TRAY"), "unexpected error: {err}");
    }

    #[test]
    fn tray_preflight_requires_display_dbus_and_appindicator_library() {
        let dir = tempfile::tempdir().unwrap();
        let missing_display = should_initialize_tray_with_env(
            None,
            None,
            None,
            Some("unix:path=/tmp/bus"),
            &[dir.path().to_path_buf()],
        );
        assert!(missing_display.is_err());

        let missing_dbus = should_initialize_tray_with_env(
            None,
            Some(":0"),
            None,
            None,
            &[dir.path().to_path_buf()],
        );
        assert!(missing_dbus.is_err());

        let missing_lib = should_initialize_tray_with_env(
            None,
            Some(":0"),
            None,
            Some("unix:path=/tmp/bus"),
            &[dir.path().to_path_buf()],
        );
        assert!(missing_lib.is_err());

        std::fs::write(dir.path().join("libayatana-appindicator3.so.1"), b"").unwrap();
        let ok = should_initialize_tray_with_env(
            None,
            None,
            Some("wayland-0"),
            Some("unix:path=/tmp/bus"),
            &[dir.path().to_path_buf()],
        );
        assert!(ok.is_ok(), "expected Ok with Wayland + D-Bus + appindicator, got {ok:?}");
    }
}
