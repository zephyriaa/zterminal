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
}
