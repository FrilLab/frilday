mod bootstrap;
mod core_commands;
mod desktop_shell;
pub mod external_calendar;
mod google_calendar;
mod migration;
mod persistence;
mod plugins;
mod quick_actions;
mod session_authority;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .on_window_event(desktop_shell::handle_window_event)
        .invoke_handler(tauri::generate_handler![
            persistence::initialize_app_database,
            persistence::load_app_data,
            persistence::import_legacy_app_data,
            persistence::save_task,
            persistence::save_plan,
            persistence::delete_plan,
            persistence::set_task_active,
            persistence::delete_task,
            persistence::set_completion,
            persistence::save_time_entries,
            persistence::save_task_daily_memo,
            persistence::get_setting,
            persistence::set_setting,
            persistence::get_migration_marker,
            persistence::set_migration_marker,
            core_commands::core_visible_schedule,
            core_commands::core_virtual_plan_exists,
            core_commands::core_toggle_completion,
            core_commands::core_statistics,
            core_commands::core_review,
            core_commands::core_time_totals,
            core_commands::core_running_task_id,
            core_commands::core_start_timer,
            core_commands::core_stop_timer,
            core_commands::core_pause_timer,
            core_commands::core_resume_timer,
            core_commands::core_target_reached,
            session_authority::desktop_get_session_snapshot,
            session_authority::desktop_session_start,
            session_authority::desktop_session_pause,
            session_authority::desktop_session_resume,
            session_authority::desktop_session_finish,
            desktop_shell::desktop_get_capabilities,
            desktop_shell::desktop_open_mini_timer,
            desktop_shell::desktop_close_mini_timer,
            desktop_shell::desktop_focus_main_window,
            desktop_shell::desktop_set_mini_timer_always_on_top,
            desktop_shell::desktop_set_close_to_tray,
            desktop_shell::desktop_set_tray_show_activity_title,
            desktop_shell::desktop_quit_app,
            quick_actions::desktop_get_global_shortcut,
            quick_actions::desktop_set_global_shortcut,
            quick_actions::desktop_take_pending_request,
            google_calendar::google_calendar_get_state,
            google_calendar::google_calendar_begin_auth,
            google_calendar::google_calendar_refresh_calendars,
            google_calendar::google_calendar_import,
            google_calendar::google_calendar_set_selection,
            google_calendar::google_calendar_disconnect
        ])
        .setup(bootstrap::setup)
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(desktop_shell::handle_run_event);
}
