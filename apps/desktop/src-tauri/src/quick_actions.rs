use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::SqlitePool;
use tauri::{App, AppHandle, Emitter, Manager, State};

use crate::{
    desktop_shell::{focus_main_window, MAIN_WINDOW_LABEL},
    persistence::{get_setting_value, set_setting_value},
};

pub const EVENT_OPEN_QUICK_ACTIONS: &str = "frilday://open-quick-actions";
const SETTING_GLOBAL_SHORTCUT: &str = "settings.desktop.globalQuickActionsShortcut";
const DEFAULT_GLOBAL_SHORTCUT: &str = "CommandOrControl+Shift+Space";

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum GlobalShortcutError {
    UnsupportedPlatform,
    InvalidShortcut,
    ShortcutConflict,
    RegistrationFailed,
    StorageFailed,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GlobalShortcutSettings {
    pub supported: bool,
    pub enabled: bool,
    pub accelerator: String,
    pub registered: bool,
    pub error: Option<GlobalShortcutError>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetGlobalShortcutRequest {
    pub enabled: bool,
    pub accelerator: String,
}

pub struct QuickActionsState {
    runtime: Mutex<GlobalShortcutSettings>,
    update_lock: tokio::sync::Mutex<()>,
    pending_request: AtomicBool,
}

impl Default for QuickActionsState {
    fn default() -> Self {
        Self {
            runtime: Mutex::new(GlobalShortcutSettings {
                supported: global_shortcut_supported(),
                enabled: false,
                accelerator: DEFAULT_GLOBAL_SHORTCUT.to_owned(),
                registered: false,
                error: None,
            }),
            update_lock: tokio::sync::Mutex::new(()),
            pending_request: AtomicBool::new(false),
        }
    }
}

// The global-hotkey backend on Linux only receives X11 events. An XWayland
// display alone cannot deliver a shortcut while a Wayland app has focus.
#[cfg(any(target_os = "linux", test))]
fn x11_desktop(display: &str, session: &str, wayland_display: &str) -> bool {
    !display.trim().is_empty()
        && (session.eq_ignore_ascii_case("x11")
            || (!session.eq_ignore_ascii_case("wayland") && wayland_display.is_empty()))
}

pub(crate) fn global_shortcut_supported() -> bool {
    #[cfg(target_os = "linux")]
    {
        x11_desktop(
            &std::env::var("DISPLAY").unwrap_or_default(),
            &std::env::var("XDG_SESSION_TYPE").unwrap_or_default(),
            &std::env::var("WAYLAND_DISPLAY").unwrap_or_default(),
        )
    }
    #[cfg(not(target_os = "linux"))]
    {
        cfg!(any(target_os = "macos", target_os = "windows"))
    }
}

fn settings_snapshot(state: &QuickActionsState) -> GlobalShortcutSettings {
    state
        .runtime
        .lock()
        .expect("quick actions runtime lock")
        .clone()
}

/// Load the user's opt-in setting and attempt startup registration without
/// preventing the rest of the local app from opening when the OS rejects it.
pub fn setup_quick_actions(app: &App) {
    let pool = app.state::<SqlitePool>().inner().clone();
    let (enabled, accelerator) = tauri::async_runtime::block_on(async {
        let saved = get_setting_value(&pool, SETTING_GLOBAL_SHORTCUT)
            .await
            .ok()
            .flatten();
        let enabled = saved
            .as_ref()
            .and_then(|value| value.get("enabled"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let accelerator = saved
            .as_ref()
            .and_then(|value| value.get("accelerator"))
            .and_then(Value::as_str)
            .unwrap_or(DEFAULT_GLOBAL_SHORTCUT)
            .to_owned();
        (enabled, accelerator)
    });

    let state = app.state::<QuickActionsState>();
    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    let supported = app
        .try_state::<tauri_plugin_global_shortcut::GlobalShortcut<tauri::Wry>>()
        .is_some();
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    let supported = false;
    // Keep the stored preference intact when the current desktop cannot
    // register it. Returning to a supported desktop will use it again.
    let mut settings = GlobalShortcutSettings {
        supported,
        enabled: enabled && supported,
        accelerator: accelerator.clone(),
        registered: false,
        error: None,
    };

    if settings.enabled {
        match validate_global_shortcut(&accelerator)
            .and_then(|()| register_global_shortcut(app.handle(), &accelerator))
        {
            Ok(()) => {
                settings.registered = true;
                log::info!("Global Quick Actions shortcut registered.");
            }
            Err(error) => {
                log::warn!("Global Quick Actions shortcut registration failed: {error:?}");
                settings.error = Some(error);
            }
        }
    }

    *state.runtime.lock().expect("quick actions runtime lock") = settings;
}

#[tauri::command]
pub fn desktop_get_global_shortcut(state: State<'_, QuickActionsState>) -> GlobalShortcutSettings {
    settings_snapshot(state.inner())
}

#[tauri::command]
pub async fn desktop_set_global_shortcut(
    app: AppHandle,
    database: State<'_, SqlitePool>,
    state: State<'_, QuickActionsState>,
    request: SetGlobalShortcutRequest,
) -> Result<GlobalShortcutSettings, String> {
    let _update = state.update_lock.lock().await;
    let previous = settings_snapshot(state.inner());

    if !previous.supported {
        return Ok(record_error(
            state.inner(),
            GlobalShortcutError::UnsupportedPlatform,
        ));
    }

    if request.enabled {
        if let Err(error) = validate_global_shortcut(&request.accelerator) {
            return Ok(record_error(state.inner(), error));
        }
    }

    if previous.enabled == request.enabled
        && previous.accelerator == request.accelerator
        && (!request.enabled || previous.registered)
    {
        let mut current = state.runtime.lock().expect("quick actions runtime lock");
        current.error = None;
        return Ok(current.clone());
    }

    if previous.registered && unregister_global_shortcut(&app, &previous.accelerator).is_err() {
        return Ok(record_error(
            state.inner(),
            GlobalShortcutError::RegistrationFailed,
        ));
    }

    let registered = if request.enabled {
        if let Err(error) = register_global_shortcut(&app, &request.accelerator) {
            let restored = restore_previous_shortcut(&app, &previous);
            let mut current = previous;
            current.registered = restored;
            current.error = Some(error);
            *state.runtime.lock().expect("quick actions runtime lock") = current.clone();
            return Ok(current);
        }
        true
    } else {
        false
    };

    let pool = database.inner().clone();
    let persisted = set_setting_value(
        &pool,
        SETTING_GLOBAL_SHORTCUT,
        &json!({
            "enabled": request.enabled,
            "accelerator": request.accelerator,
        }),
    )
    .await;

    if persisted.is_err() {
        if registered {
            let _ = unregister_global_shortcut(&app, &request.accelerator);
        }
        let restored = restore_previous_shortcut(&app, &previous);
        let mut current = previous;
        current.registered = restored;
        current.error = Some(GlobalShortcutError::StorageFailed);
        *state.runtime.lock().expect("quick actions runtime lock") = current.clone();
        return Ok(current);
    }

    let current = GlobalShortcutSettings {
        supported: true,
        enabled: request.enabled,
        accelerator: request.accelerator,
        registered,
        error: None,
    };
    *state.runtime.lock().expect("quick actions runtime lock") = current.clone();
    Ok(current)
}

#[tauri::command]
pub fn desktop_take_pending_request(state: State<'_, QuickActionsState>) -> bool {
    state.pending_request.swap(false, Ordering::SeqCst)
}

/// Restore the main window and ask its existing Command Palette to open. The
/// pending bit covers a shortcut pressed before the frontend listener mounts.
pub fn request_open(app: &AppHandle) {
    let state = app.state::<QuickActionsState>();
    state.pending_request.store(true, Ordering::SeqCst);

    if let Err(error) = focus_main_window(app, None) {
        state.pending_request.store(false, Ordering::SeqCst);
        log::warn!("Could not restore the main window for Quick Actions: {error}");
        return;
    }

    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        if let Err(error) = window.emit(EVENT_OPEN_QUICK_ACTIONS, ()) {
            log::warn!("Could not dispatch the Quick Actions request: {error}");
        }
    }
}

fn record_error(state: &QuickActionsState, error: GlobalShortcutError) -> GlobalShortcutSettings {
    let mut settings = state.runtime.lock().expect("quick actions runtime lock");
    settings.error = Some(error);
    settings.clone()
}

fn restore_previous_shortcut(app: &AppHandle, previous: &GlobalShortcutSettings) -> bool {
    if previous.registered {
        register_global_shortcut(app, &previous.accelerator).is_ok()
    } else {
        false
    }
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn validate_global_shortcut(accelerator: &str) -> Result<(), GlobalShortcutError> {
    use std::str::FromStr;
    use tauri_plugin_global_shortcut::Shortcut;

    let candidate =
        Shortcut::from_str(accelerator).map_err(|_| GlobalShortcutError::InvalidShortcut)?;
    let reserved = [
        "CommandOrControl+K",
        "Alt+Shift+S",
        "Alt+Shift+P",
        "Alt+Shift+F",
        "Alt+Shift+T",
    ];
    if reserved.iter().any(|shortcut| {
        Shortcut::from_str(shortcut)
            .map(|reserved| reserved == candidate)
            .unwrap_or(false)
    }) {
        return Err(GlobalShortcutError::ShortcutConflict);
    }
    Ok(())
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn validate_global_shortcut(_accelerator: &str) -> Result<(), GlobalShortcutError> {
    Err(GlobalShortcutError::UnsupportedPlatform)
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn register_global_shortcut(app: &AppHandle, accelerator: &str) -> Result<(), GlobalShortcutError> {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;

    app.global_shortcut()
        .register(accelerator)
        .map_err(|_| GlobalShortcutError::RegistrationFailed)
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn register_global_shortcut(
    _app: &AppHandle,
    _accelerator: &str,
) -> Result<(), GlobalShortcutError> {
    Err(GlobalShortcutError::UnsupportedPlatform)
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn unregister_global_shortcut(
    app: &AppHandle,
    accelerator: &str,
) -> Result<(), GlobalShortcutError> {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;

    app.global_shortcut()
        .unregister(accelerator)
        .map_err(|_| GlobalShortcutError::RegistrationFailed)
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn unregister_global_shortcut(
    _app: &AppHandle,
    _accelerator: &str,
) -> Result<(), GlobalShortcutError> {
    Err(GlobalShortcutError::UnsupportedPlatform)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn global_shortcut_is_opt_in_and_defaults_to_a_supported_candidate() {
        let state = QuickActionsState::default();
        let settings = settings_snapshot(&state);

        assert!(!settings.enabled);
        assert!(!settings.registered);
        assert_eq!(settings.accelerator, DEFAULT_GLOBAL_SHORTCUT);
        assert_eq!(settings.supported, global_shortcut_supported());
        if cfg!(any(
            target_os = "macos",
            target_os = "windows",
            target_os = "linux"
        )) {
            assert_eq!(validate_global_shortcut(DEFAULT_GLOBAL_SHORTCUT), Ok(()));
        } else {
            assert_eq!(
                validate_global_shortcut(DEFAULT_GLOBAL_SHORTCUT),
                Err(GlobalShortcutError::UnsupportedPlatform)
            );
        }
    }

    #[test]
    fn global_registration_requires_an_x11_session_on_linux() {
        assert!(x11_desktop(":99", "", ""));
        assert!(x11_desktop(":0", "x11", ""));
        assert!(!x11_desktop("", "", ""));
        assert!(!x11_desktop("", "x11", ""));
        assert!(!x11_desktop("", "wayland", "wayland-0"));
        assert!(!x11_desktop(":0", "wayland", "wayland-0"));
        assert!(!x11_desktop(":1", "", "wayland-1"));
    }

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    #[test]
    fn global_shortcut_rejects_existing_command_palette_and_timer_bindings() {
        assert_eq!(
            validate_global_shortcut("CommandOrControl+K"),
            Err(GlobalShortcutError::ShortcutConflict)
        );
        assert_eq!(
            validate_global_shortcut("Alt+Shift+S"),
            Err(GlobalShortcutError::ShortcutConflict)
        );
        assert_eq!(
            validate_global_shortcut("CommandOrControl+Shift+Space"),
            Ok(())
        );
        assert_eq!(validate_global_shortcut("Cmd+Shift+space"), Ok(()));
        assert_eq!(validate_global_shortcut("Ctrl+Alt+up"), Ok(()));
    }

    #[test]
    fn pending_request_is_consumed_once() {
        let state = QuickActionsState::default();
        state.pending_request.store(true, Ordering::SeqCst);

        assert!(state.pending_request.swap(false, Ordering::SeqCst));
        assert!(!state.pending_request.swap(false, Ordering::SeqCst));
    }
}
