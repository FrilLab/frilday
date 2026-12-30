use tauri::{AppHandle, Result};

pub fn register_plugins(app: &AppHandle) -> Result<()> {
    if cfg!(debug_assertions) {
        app.plugin(
            tauri_plugin_log::Builder::default()
                .level(log::LevelFilter::Info)
                .build(),
        )?;
    }

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    if crate::quick_actions::global_shortcut_supported() {
        let shortcuts = tauri_plugin_global_shortcut::Builder::new()
            .with_handler(|app, _shortcut, event| {
                if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                    crate::quick_actions::request_open(app);
                }
            })
            .build();
        if app.plugin(shortcuts).is_err() {
            log::warn!("Global shortcuts unavailable. In-app Quick Actions remain available.");
        }
    }

    if let Some(key) = crate::updates::public_key() {
        app.plugin(tauri_plugin_updater::Builder::new().pubkey(key).build())?;
    }

    Ok(())
}
