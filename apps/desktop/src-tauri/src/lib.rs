mod apple_calendar;
mod backup;
mod bootstrap;
mod caldav;
mod core_commands;
mod credentials;
mod desktop_shell;
pub mod external_calendar;
mod google_calendar;
mod http;
mod ics_import;
mod microsoft_calendar;
mod migration;
mod notifications;
mod oauth;
mod persistence;
mod plugins;
mod profile;
mod quick_actions;
mod session_authority;
mod system_open;
mod updates;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_store::Builder::new().build())
        .on_window_event(desktop_shell::handle_window_event)
        .invoke_handler(tauri::generate_handler![
            bootstrap::initialize_app_database,
            bootstrap::desktop_retry_startup,
            persistence::load_app_data,
            persistence::get_reading_due,
            persistence::import_legacy_app_data,
            persistence::save_task,
            persistence::save_plan,
            persistence::delete_plan,
            persistence::set_task_active,
            persistence::delete_task,
            persistence::set_completion,
            persistence::save_time_entries,
            persistence::save_task_daily_memo,
            persistence::save_journal_entry,
            persistence::delete_journal_entry,
            persistence::save_reminder_schedule,
            persistence::cancel_reminder_schedule,
            persistence::snooze_reminder_occurrence,
            persistence::complete_reminder_notification,
            persistence::claim_timer_target_notification,
            persistence::reconcile_today_reminders,
            persistence::list_reminders_for_date,
            persistence::save_reading_item,
            persistence::archive_reading_item,
            persistence::reorder_reading_items,
            persistence::set_reading_acknowledgement,
            persistence::get_setting,
            persistence::set_setting,
            persistence::get_migration_marker,
            persistence::set_migration_marker,
            updates::desktop_updates_enabled,
            updates::desktop_check_update,
            updates::desktop_download_update,
            updates::desktop_discard_update,
            updates::desktop_install_update,
            backup::export_readable_backup,
            backup::preview_readable_backup,
            backup::restore_readable_backup,
            core_commands::core_visible_schedule,
            core_commands::core_virtual_plan_exists,
            core_commands::core_toggle_completion,
            core_commands::core_statistics,
            core_commands::core_review,
            core_commands::core_routine_analytics,
            core_commands::core_routines_comparison,
            core_commands::core_time_totals,
            core_commands::core_running_task_id,
            core_commands::core_start_timer,
            core_commands::core_stop_timer,
            core_commands::core_pause_timer,
            core_commands::core_resume_timer,
            core_commands::core_shorten_session,
            core_commands::core_target_reached,
            session_authority::desktop_get_session_snapshot,
            session_authority::desktop_session_start,
            session_authority::desktop_session_pause,
            session_authority::desktop_session_resume,
            session_authority::desktop_session_finish,
            session_authority::desktop_session_shorten,
            notifications::desktop_show_notification,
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
            ics_import::ics_preview_import,
            ics_import::ics_commit_import,
            apple_calendar::apple_calendar_get_state,
            apple_calendar::apple_calendar_connect,
            apple_calendar::apple_calendar_refresh_calendars,
            apple_calendar::apple_calendar_set_selection,
            apple_calendar::apple_calendar_import,
            apple_calendar::apple_calendar_disconnect,
            microsoft_calendar::microsoft_calendar_get_state,
            microsoft_calendar::microsoft_calendar_connect,
            microsoft_calendar::microsoft_calendar_refresh_calendars,
            microsoft_calendar::microsoft_calendar_set_selection,
            microsoft_calendar::microsoft_calendar_import,
            microsoft_calendar::microsoft_calendar_disconnect,
            caldav::caldav_get_state,
            caldav::caldav_connect,
            caldav::caldav_refresh_calendars,
            caldav::caldav_set_selection,
            caldav::caldav_import,
            caldav::caldav_disconnect,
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
