//! Hand a web page or a file to the operating system.

use std::path::Path;

/// Open the sign-in page in the default browser.
pub fn browser(url: &str) -> Result<(), String> {
    open::that_detached(url).map_err(|error| error.to_string())
}

/// Show a file in the file manager, selected where the system can do that.
pub fn reveal(path: &Path) -> Result<(), String> {
    reveal_selected(path).or_else(|_| {
        let folder = path.parent().ok_or("The file has no folder")?;
        open::that_detached(folder).map_err(|error| error.to_string())
    })
}

#[cfg(target_os = "macos")]
fn reveal_selected(path: &Path) -> Result<(), String> {
    let status = std::process::Command::new("/usr/bin/open")
        .arg("-R")
        .arg(path)
        .status()
        .map_err(|error| error.to_string())?;
    status
        .success()
        .then_some(())
        .ok_or_else(|| "The file could not be shown".to_owned())
}

#[cfg(target_os = "windows")]
fn reveal_selected(path: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;

    // Explorer reads its own command line, and a file name cannot hold a quote.
    std::process::Command::new("explorer.exe")
        .raw_arg(format!("/select,\"{}\"", path.display()))
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn reveal_selected(path: &Path) -> Result<(), String> {
    let uri = url::Url::from_file_path(path).map_err(|()| "The path is not absolute")?;
    let connection =
        dbus::blocking::Connection::new_session().map_err(|error| error.to_string())?;
    let manager = connection.with_proxy(
        "org.freedesktop.FileManager1",
        "/org/freedesktop/FileManager1",
        std::time::Duration::from_secs(5),
    );
    manager
        .method_call(
            "org.freedesktop.FileManager1",
            "ShowItems",
            (vec![uri.as_str()], ""),
        )
        .map_err(|error: dbus::Error| error.to_string())
}
