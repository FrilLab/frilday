use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use tauri::{App, Manager};

use crate::{
    desktop_shell::{setup_desktop_shell, DesktopShellState},
    migration::migrate_legacy_app_config_dir,
    plugins::register_plugins,
    quick_actions::{setup_quick_actions, QuickActionsState},
    session_authority::SessionAuthorityState,
};

pub fn setup(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    migrate_legacy_app_config_dir(app.handle())?;
    let config_directory = app.path().app_config_dir()?;
    std::fs::create_dir_all(&config_directory)?;
    let options = SqliteConnectOptions::new()
        .filename(config_directory.join("daily_check.db"))
        .create_if_missing(true);
    let pool = tauri::async_runtime::block_on(SqlitePoolOptions::new().connect_with(options))?;
    app.manage(pool);
    app.manage(SessionAuthorityState::default());
    app.manage(DesktopShellState::default());
    app.manage(QuickActionsState::default());
    register_plugins(app.handle())?;
    setup_desktop_shell(app);
    setup_quick_actions(app);
    Ok(())
}
