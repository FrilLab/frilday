//! Local desktop notifications. Nothing here needs a network or a push service.

use notify_rust::Notification;
use tauri::AppHandle;

/// Hand one notification to the operating system. An error means it was not
/// accepted, so the caller can record the reminder as missed. Success does not
/// prove it was seen: the system can still hide it, for example in Focus mode.
#[tauri::command]
pub async fn desktop_show_notification(
    app: AppHandle,
    title: String,
    body: String,
) -> Result<(), String> {
    let identifier = app.config().identifier.clone();
    tauri::async_runtime::spawn_blocking(move || show(&identifier, &title, &body))
        .await
        .map_err(|_| "The notification could not be sent.".to_owned())?
}

fn show(identifier: &str, title: &str, body: &str) -> Result<(), String> {
    let mut notification = Notification::new();
    notification.summary(title).body(body).auto_icon();
    attribute(&mut notification, identifier);
    let handle = notification
        .show()
        .map_err(|error| format!("The notification could not be sent: {error}"))?;
    keep(handle);
    Ok(())
}

/// Show the notification as FrilDay's own.
#[cfg(target_os = "macos")]
fn attribute(_: &mut Notification, identifier: &str) {
    // Fails after the first call, which already set it.
    let _ = notify_rust::set_application(if tauri::is_dev() {
        "com.apple.Terminal"
    } else {
        identifier
    });
}

/// Windows drops toasts with an identifier that no installed app registered, so
/// a build started from the target folder keeps the default one.
#[cfg(target_os = "windows")]
fn attribute(notification: &mut Notification, identifier: &str) {
    let in_target_folder = std::env::current_exe().is_ok_and(|path| {
        path.parent().is_some_and(|folder| {
            (folder.ends_with("debug") || folder.ends_with("release"))
                && folder
                    .ancestors()
                    .any(|folder| folder.file_name().is_some_and(|name| name == "target"))
        })
    });
    if !in_target_folder {
        notification.app_id(identifier);
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn attribute(notification: &mut Notification, _: &str) {
    notification.appname("FrilDay");
}

/// Some servers, such as GNOME's, close a notification when the connection that
/// sent it goes away, so it is held until the server reports it closed.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn keep(handle: notify_rust::NotificationHandle) {
    let _ = std::thread::Builder::new()
        .name("notification".to_owned())
        .spawn(move || handle.on_close(|| {}));
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn keep<T>(_: T) {}

/// Needs a session bus with a notification server, so CI runs it by name.
#[cfg(all(test, target_os = "linux"))]
mod tests {
    #[test]
    #[ignore = "needs a session bus"]
    fn session_bus_accepts_a_notification() {
        super::show("com.frillab.frilday", "FrilDay", "Test").unwrap();
    }

    #[test]
    #[ignore = "needs a session bus"]
    fn a_missing_notification_server_is_an_error() {
        assert!(super::show("com.frillab.frilday", "FrilDay", "Test").is_err());
    }
}
