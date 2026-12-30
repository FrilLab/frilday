use std::time::Duration;

use sqlx::SqlitePool;
use tauri::utils::{config::BundleType, platform::bundle_type};
use tauri::{AppHandle, Manager, Resource, ResourceId, State, WebviewWindow};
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
    window.label() == crate::desktop_shell::MAIN_WINDOW_LABEL && public_key().is_some()
}

fn is_release_asset(url: &str, version: &str, bundle: Option<BundleType>, arch: &str) -> bool {
    let suffix = match (bundle, arch) {
        (Some(BundleType::App), "aarch64") => "aarch64.app.tar.gz",
        (Some(BundleType::App), "x86_64") => "x64.app.tar.gz",
        (Some(BundleType::Nsis), "x86_64") => "x64-setup.exe",
        (Some(BundleType::AppImage), "x86_64") => "amd64.AppImage",
        (Some(BundleType::Deb), "x86_64") => "amd64.deb",
        _ => return false,
    };
    url == format!(
        "https://github.com/FrilLab/frilday/releases/download/v{version}/FrilDay_{version}_{suffix}"
    )
}

async fn check(app: &AppHandle, window: &WebviewWindow) -> Result<Option<Update>, &'static str> {
    if !desktop_updates_enabled(window.clone()) {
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
        if !is_release_asset(
            next.download_url.as_str(),
            &next.version,
            bundle_type(),
            std::env::consts::ARCH,
        ) {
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
    Ok(check(&app, &window).await?.map(|update| update.version))
}

// Keep installer bytes out of JavaScript. The main webview must explicitly
// consume or release the handle after rechecking edits made during the download.
struct Download {
    update: Update,
    bytes: Vec<u8>,
}
impl Resource for Download {}

#[tauri::command]
pub async fn desktop_download_update(
    app: AppHandle,
    window: WebviewWindow,
    version: String,
) -> Result<ResourceId, &'static str> {
    let _download = INSTALLING.try_lock().map_err(|_| "failed")?;
    // Re-check rather than accepting URLs, signatures or binaries from JS.
    let mut update = check(&app, &window)
        .await?
        .filter(|next| next.version == version)
        .ok_or("failed")?;
    update.timeout = Some(Duration::from_secs(300));
    let bytes = update
        .download(|_, _| {}, || {})
        .await
        .map_err(|_| "failed")?;
    let rid = window.resources_table().add(Download { update, bytes });
    Ok(rid)
}

#[tauri::command]
pub fn desktop_discard_update(window: WebviewWindow, rid: ResourceId) {
    let _ = window.resources_table().take::<Download>(rid);
}

#[tauri::command]
pub async fn desktop_install_update(
    app: AppHandle,
    window: WebviewWindow,
    database: State<'_, SqlitePool>,
    authority: State<'_, SessionAuthorityState>,
    version: String,
    rid: ResourceId,
) -> Result<(), &'static str> {
    let download = window
        .resources_table()
        .take::<Download>(rid)
        .map_err(|_| "failed")?;
    if !desktop_updates_enabled(window) || download.update.version != version {
        return Err("failed");
    }
    let _install = INSTALLING.try_lock().map_err(|_| "failed")?;
    // The download never blocks timer controls. Check again under the same
    // lock as the tray and Mini Timer before allowing the process to exit.
    let _guard = authority.lock().await;
    let directory = app.path().app_config_dir().map_err(|_| "backup")?;
    crate::backup::before_update(&database, &directory, now_utc_millis_and_iso().0).await?;
    download
        .update
        .install(&download.bytes)
        .map_err(|_| "failed")?;
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_exact_release_asset_urls_for_the_approved_version() {
        let url =
            "https://github.com/FrilLab/frilday/releases/download/v1.2.3/FrilDay_1.2.3_amd64.deb";
        let deb = |url: &str, version: &str| {
            is_release_asset(url, version, Some(BundleType::Deb), "x86_64")
        };
        assert!(deb(url, "1.2.3"));
        assert!(!deb(url, "1.2.4"));
        assert!(!deb(&url.replace("FrilLab", "another"), "1.2.3"));
        assert!(!deb(&format!("{url}?other"), "1.2.3"));
        assert!(!is_release_asset(
            url,
            "1.2.3",
            Some(BundleType::AppImage),
            "x86_64"
        ));
        let mac = url.replace("amd64.deb", "x64.app.tar.gz");
        assert!(is_release_asset(
            &mac,
            "1.2.3",
            Some(BundleType::App),
            "x86_64"
        ));
        assert!(!is_release_asset(
            &mac,
            "1.2.3",
            Some(BundleType::App),
            "aarch64"
        ));
    }
}
