# Changelog

All notable changes to FrilDay are recorded here.

## Unreleased

### Added

- Read-only calendar import from `.ics` files on desktop and iPhone, and from
  Apple Calendar (macOS), Microsoft Outlook and CalDAV on desktop. Imported
  plans with tracked time are never rewritten, and removed events stay as
  unavailable plans.
- Keyboard-first Quick Actions access from the system tray and an optional,
  configurable global shortcut that restores the main window and opens the
  Command Palette.

### Fixed

- Keep waiting for the Google sign-in redirect on macOS when it arrives just
  after the browser connects.

### Changed

- Refresh the desktop application icon on macOS, Windows and Linux, and load
  the macOS menu bar icon from a PNG template image that follows light and dark
  mode.
- Replace the unmaintained Chrono crate with `time` for RFC3339 session and
  Google Calendar timestamp parsing, preserving offsets and millisecond output.
- Restrict the desktop WebView Content Security Policy and remove the unused
  frontend permission to open arbitrary URLs; Google OAuth still opens through
  the native Tauri adapter.
- Align desktop and Rust package metadata with the FrilDay 0.1.0 version and
  the repository's existing Apache-2.0 license.
- Add a multi-platform release workflow with strict preflight checks, checksums,
  macOS signing and notarization, and draft-only GitHub Release creation.

### Security

- Update the locked frontend dependency resolutions so `bun audit
  --audit-level=low` reports no known vulnerabilities.
