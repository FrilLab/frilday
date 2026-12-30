use std::time::Duration;

use sqlx::SqlitePool;
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::session_authority::{now_utc_millis_and_iso, SessionAuthorityState};

static INSTALLING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub(crate) fn public_key() -> Option<&'static str> {
    option_env!("FRILDAY_UPDATER_PUBLIC_KEY")
        .map(str::trim)
        .filter(|key| !key.is_empty() && !cfg!(debug_assertions))
}

#[tauri::command]
pub fn desktop_updates_enabled(window: WebviewWindow) -> bool {
    window.label() == "main" && public_key().is_some()
}

fn is_release_asset(url: &str, version: &str) -> bool {
    let prefix = format!(
        "https://github.com/FrilLab/frilday/releases/download/v{version}/FrilDay_{version}_"
    );
    matches!(
        url.strip_prefix(&prefix),
        Some(
            "aarch64.app.tar.gz"
                | "x64.app.tar.gz"
                | "x64-setup.exe"
                | "amd64.AppImage"
                | "amd64.deb"
        )
    )
}

async fn check(app: &AppHandle, window: WebviewWindow) -> Result<Option<Update>, &'static str> {
    if !desktop_updates_enabled(window) {
        return Err("disabled");
    }
    let update = app
        .updater_builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| "failed")?
        .check()
        .await
        .map_err(|_| "failed")?;
    if let Some(next) = &update {
        if !is_release_asset(next.download_url.as_str(), &next.version) {
            return Err("failed");
        }
    }
    Ok(update)
}

#[tauri::command]
pub async fn desktop_check_update(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Option<String>, &'static str> {
    Ok(check(&app, window).await?.map(|update| update.version))
}

#[tauri::command]
pub async fn desktop_install_update(
    app: AppHandle,
    window: WebviewWindow,
    database: State<'_, SqlitePool>,
    authority: State<'_, SessionAuthorityState>,
    version: String,
) -> Result<(), &'static str> {
    let _install = INSTALLING.try_lock().map_err(|_| "failed")?;
    // Re-check rather than accepting URLs, signatures or binaries from JS.
    let mut update = check(&app, window)
        .await?
        .filter(|next| next.version == version)
        .ok_or("failed")?;
    update.timeout = Some(Duration::from_secs(300));
    let bytes = update
        .download(|_, _| {}, || {})
        .await
        .map_err(|_| "failed")?;
    // The download never blocks timer controls. Check again under the same
    // lock as the tray and Mini Timer before allowing the process to exit.
    let _guard = authority.lock().await;
    let directory = app.path().app_config_dir().map_err(|_| "backup")?;
    crate::backup::before_update(&database, &directory, now_utc_millis_and_iso().0).await?;
    update.install(bytes).map_err(|_| "failed")?;
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_exact_release_asset_urls_for_the_approved_version() {
        let url =
            "https://github.com/FrilLab/frilday/releases/download/v1.2.3/FrilDay_1.2.3_amd64.deb";
        assert!(is_release_asset(url, "1.2.3"));
        assert!(!is_release_asset(url, "1.2.4"));
        assert!(!is_release_asset(
            &url.replace("FrilLab", "another"),
            "1.2.3"
        ));
        assert!(!is_release_asset(&format!("{url}?other"), "1.2.3"));
    }
}
