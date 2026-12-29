#![forbid(unsafe_code)]

mod alerts;
mod auth;
mod calendar;
mod commands;
mod gex;
mod helper;
mod hyperliquid;
mod market_stream;
mod options_flow;
mod screener;
mod tray;

use std::sync::Mutex;
use tauri::Manager;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let app_data_dir = app.path().app_local_data_dir().ok();
            let store = app
                .path()
                .app_local_data_dir()
                .map_err(|e| e.to_string())
                .and_then(zt_workstation_local::Store::open);
            let paper = app
                .path()
                .app_local_data_dir()
                .map_err(|e| e.to_string())
                .and_then(zt_workstation_local::paper::PaperStore::open);
            // Storage failures remain visible in the shell instead of causing a startup panic.
            app.manage(commands::LocalState(std::sync::Arc::new(Mutex::new(store))));
            app.manage(commands::PaperState(std::sync::Arc::new(Mutex::new(paper))));
            app.manage(alerts::AlertManager::open(app_data_dir));
            app.manage(Mutex::new(commands::SyncRegistry::default()));
            app.manage(helper::HelperSupervisor::default());
            app.manage(market_stream::MarketStreamManager::default());
            app.manage(options_flow::OptionsFlowManager::default());
            app.manage(auth::AuthManager::default());

            // Initialize system tray optionally so missing D-Bus or appindicator libs never block startup.
            match tray::should_initialize_tray() {
                Ok(()) => {
                    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        tray::create_tray(app.handle())
                    })) {
                        Ok(Ok(_tray)) => {}
                        Ok(Err(e)) => {
                            eprintln!("[ZTerminal] Warning: Failed to initialize system tray: {e}");
                        }
                        Err(_) => {
                            eprintln!("[ZTerminal] Warning: System tray initialization panicked; continuing without tray");
                        }
                    }
                }
                Err(reason) => eprintln!("[ZTerminal] System tray skipped: {reason}"),
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_workspaces,
            commands::restore_workspace,
            commands::open_workspace,
            commands::create_workspace,
            commands::save_workspace,
            commands::import_history,
            commands::load_scene,
            commands::resize_window,
            commands::minimize_window,
            commands::maximize_window,
            commands::close_window,
            commands::open_workspace_window,
            commands::focus_main_window,
            commands::open_external_url,
            commands::save_export_file,
            commands::save_binary_export_file,
            commands::fetch_dashboard_data,
            commands::trigger_sync,
            commands::ensure_local_helper,
            commands::get_helper_pairing_code,
            commands::mirror_workspace_snapshot,
            commands::list_mirrored_workspaces,
            commands::delete_mirrored_workspace,
            commands::fetch_deribit_gex,
            commands::compute_deribit_gex_profile,
            commands::fetch_and_compute_deribit_gex,
            commands::compute_indicators,
            commands::compute_volume_profile,
            commands::compute_order_flow,
            commands::compute_open_levels,
            commands::compute_footprint_candles,
            commands::stream_options_flow,
            commands::stop_options_flow,
            commands::get_options_flow_snapshot,
            commands::list_price_alerts,
            commands::upsert_price_alert,
            commands::delete_price_alert,
            commands::evaluate_price_alert_tick,
            commands::evaluate_price_alert_closed_bar,
            commands::get_alert_daemon_status,
            commands::set_alert_daemon_feed_state,
            commands::list_triggered_alerts,
            commands::clear_triggered_alerts,
            commands::send_test_notification,
            commands::archive_market_bars,
            commands::read_archived_market_bars,
            commands::list_archived_market_datasets,
            commands::delete_archived_market_dataset,
            commands::paper_get_state,
            commands::paper_place_order,
            commands::paper_cancel_order,
            commands::paper_on_tick,
            commands::paper_flatten_position,
            commands::paper_reset_account,
            commands::paper_toggle_kill_switch,
            commands::fetch_hyperliquid_catalogue,
            commands::fetch_hyperliquid_bars,
            commands::screen_markets_native,
            commands::stop_market_stream,
            commands::start_native_sign_in,
            commands::get_native_session,
            commands::sign_out_native,
            commands::cloud_api_request,
            commands::fetch_local_economic_calendar,
            commands::stream_market_data
        ])
        .build(tauri::generate_context!())
        .expect("failed to build ZTerminal local workstation")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                app.state::<helper::HelperSupervisor>().shutdown();
                app.state::<market_stream::MarketStreamManager>().stop_all();
                app.state::<options_flow::OptionsFlowManager>().stop_all();
            }
        });
}
