use std::path::Path;

use sqlx::{sqlite::SqliteConnectOptions, SqlitePool};
use tauri::{App, AppHandle, Manager, WebviewWindow};

use crate::{
    desktop_shell::{setup_desktop_shell, DesktopShellState, MAIN_WINDOW_LABEL},
    migration::migrate,
    persistence::initialize_schema,
    plugins::register_plugins,
    profile::Profile,
    quick_actions::{setup_quick_actions, QuickActionsState},
    session_authority::SessionAuthorityState,
};

struct StorageUnavailable;

async fn open_profile(
    directory: &Path,
) -> Result<Option<(Profile, SqlitePool)>, Box<dyn std::error::Error>> {
    let Some(profile) = Profile::acquire(directory)? else {
        return Ok(None);
    };
    migrate(directory).await?;
    let options = SqliteConnectOptions::new()
        .filename(directory.join("daily_check.db"))
        .create_if_missing(true);
    let pool = SqlitePool::connect_with(options).await?;
    initialize_schema(&pool).await?;
    Ok(Some((profile, pool)))
}

pub fn setup(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    // Closing the recovery window also goes through the desktop event handler.
    app.manage(DesktopShellState::default());
    let result =
        tauri::async_runtime::block_on(async { open_profile(&app.path().app_config_dir()?).await });
    let (profile, pool) = match result {
        Ok(Some(ready)) => ready,
        // The first process will focus the existing editor.
        Ok(None) => std::process::exit(0),
        Err(_) => {
            // Tauri aborts on a setup error. Keep just the recovery window.
            // Never start a tray, timer writer or empty replacement profile.
            app.manage(StorageUnavailable);
            return Ok(());
        }
    };
    app.manage(profile);
    app.manage(pool);
    app.manage(SessionAuthorityState::default());
    app.manage(QuickActionsState::default());
    register_plugins(app.handle())?;
    setup_desktop_shell(app);
    setup_quick_actions(app);
    Ok(())
}

#[tauri::command]
pub fn initialize_app_database(app: AppHandle) -> Result<(), &'static str> {
    // The schema must already be ready before the tray can read a session.
    app.try_state::<SqlitePool>()
        .map(|_| ())
        .ok_or("Storage unavailable")
}

#[tauri::command]
pub fn desktop_retry_startup(app: AppHandle, window: WebviewWindow) -> bool {
    // Reloading the WebView alone cannot retry the native lock and migration.
    // This path must never restart a healthy app with pending edits.
    if window.label() != MAIN_WINDOW_LABEL || app.try_state::<StorageUnavailable>().is_none() {
        return false;
    }
    app.request_restart();
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn a_failed_open_preserves_the_file_and_releases_the_profile_for_retry() {
        tauri::async_runtime::block_on(async {
            let root = tempfile::tempdir().unwrap();
            let directory = root.path().join("FrilDay 기록");
            fs::create_dir(&directory).unwrap();
            let database = directory.join("daily_check.db");
            let lock = directory.join(".frilday.lock");
            fs::create_dir(&lock).unwrap();
            assert!(open_profile(&directory).await.is_err());
            assert!(!database.exists());
            fs::remove_dir(&lock).unwrap();

            let (profile, pool) = open_profile(&directory).await.unwrap().unwrap();
            sqlx::query("INSERT INTO app_meta (key, value) VALUES ('original', 'kept')")
                .execute(&pool)
                .await
                .unwrap();
            pool.close().await;
            drop(profile);
            let original = directory.join("original");
            fs::rename(&database, &original).unwrap();
            fs::write(&database, b"damaged").unwrap();
            assert!(open_profile(&directory).await.is_err());
            assert_eq!(fs::read(&database).unwrap(), b"damaged");
            // Simulate the user making the original, healthy file accessible.
            fs::rename(&database, directory.join("damaged")).unwrap();
            fs::rename(original, database).unwrap();
            let (_profile, pool) = open_profile(&directory).await.unwrap().unwrap();
            let marker: String =
                sqlx::query_scalar("SELECT value FROM app_meta WHERE key='original'")
                    .fetch_one(&pool)
                    .await
                    .unwrap();
            assert_eq!(marker, "kept");
            pool.close().await;
        });
    }
}
