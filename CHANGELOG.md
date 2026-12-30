# Changelog

All notable changes to FrilDay are recorded here.

## Unreleased

### Added

- Desktop releases configured for signed updates can check GitHub on request
  or at startup by choice. Installation requires confirmation, a finished timer
  and a verified, readable local backup. The backup is unencrypted.

- Read-only calendar import from `.ics` files on desktop and iPhone, and from
  Apple Calendar (macOS), Microsoft Outlook and CalDAV on desktop. Imported
  plans with tracked time are never rewritten, and removed events stay as
  unavailable plans.
- Keyboard-first Quick Actions access from the system tray and an optional,
  configurable global shortcut that restores the main window and opens the
  Command Palette.
- An interim installable iPhone client (PWA) that works offline with the same
  Rust rules as the desktop app. It is not hosted yet; see
  [the iPhone guide](docs/IPHONE.md) for the build, limits and open checks.
- The iPhone client explains storage protection and its limits, and names the
  cause when storage is full, unreadable or changed in another window. Data it
  cannot read is never deleted, and a copy can be saved.
- A CI job that builds the iPhone client and confirms that the desktop bundle
  contains none of its code.
- A script that builds an ad-hoc signed macOS DMG for personal use, and
  development builds for macOS (arm64 and x64), Windows and Linux from a manual
  run of the release workflow.

- A finished session that recorded too much time, such as a timer left running
  overnight, can be shortened from **Review → History**. The result is shown
  before it is saved, and time can never be added.

### Changed

- Today shows actual and planned time with labels. At the default desktop
  window size, the dial and plan list sit side by side. On phones, Review
  puts planned and actual time on the same row with the difference below.
- Missing Apple credentials no longer stop the Windows and Linux release
  builds. A draft release still needs a signed and notarized macOS app.
- CI rejects Clippy warnings.
- The browser checks of the iPhone client run every night in their own workflow
  instead of on every pull request.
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

### Fixed

- Keep recent SQLite writes when moving data from older installations and
  stop before replacing data that changed during a restore.
- Use FrilDay icons for Windows setup and uninstall, Linux launchers and
  masked home screen icons. Windows setup includes the offline WebView2 installer.

- Selecting a plan on a phone brings the timer controls back into view.
  Remaining mode pairs the countdown or overtime with elapsed time.
- An unsaved quick journal memo survives page changes in the same window,
  keeps its original date through midnight and stays out of backups.
- An error message, such as a failed save, stays until it is dismissed or the
  next action succeeds. While a timer was running, it disappeared within a
  second.
- Google Calendar events that already existed are imported when their week
  comes up. Until now only events changed after the first sync arrived. The
  first sync after this update reads each selected calendar again in full.
- Reading a calendar again no longer marks imported plans of earlier periods as
  unavailable, which removed their planned time from Review.
- Accounts with more than one page of Google calendars show all of them.
- A tap beside a form, Escape or its close button asks before discarding what was
  entered. Journal entries, passages, plans, routines and reminders were lost
  without a question.
- Turning off a repeating reminder from Today asks first, because it ends the
  reminder for every day. Reminders that are off are marked in Manage reminders
  and can be turned on again.
- Notifications that are blocked or unavailable say what to do instead of
  offering a button without effect.
- Title suggestions no longer cover the date and time when a plan form opens, and
  the routine form keeps its buttons in view on a phone.
- Journal links and memos show activity names and times instead of internal ids.
- Archiving a routine confirms it and says where to restore it.
- Keep waiting for the Google sign-in redirect on macOS when it arrives just
  after the browser connects.
- iPhone updates wait until a change in progress is stored, never reload another
  open window, and can be tried again if they do not finish.
- The iPhone client opens again after the first visit on hosts that redirect
  `/index.html` to `/`, such as Cloudflare Pages. It also checks every downloaded
  file, so a partly published update is never installed.
- On a phone, long words no longer push screens sideways, controls are at least
  44 points tall, and dialogs stay clear of the system areas.
- Show the missing labels for adding a reminder and deleting a journal entry.
- A reminder that the desktop system refuses to show is recorded as missed
  instead of delivered.
- Errors and notices follow the chosen language. About 50 messages were always
  in English. Technical details after a message can still be in English.
- The first start uses the device language when it is Korean or Japanese. A
  chosen language always wins.
- Leaving a memo without changing it no longer saves it or shows a notice.
- An empty Today screen offers adding a plan and creating a routine in one
  place instead of showing the same message and button twice.
- Durations read the same everywhere (1h 27m instead of 87m), English counts use
  the singular for one, and Review says when a period has no plans.
- The iPhone Schedule header fits in one row.

### Security

- Refresh the locked versions of field-offset, zbus and minimatch.

- Remove the unmaintained `zbus_names`, `zvariant` and `zvariant_derive` crates.
  Notifications now go through `notify-rust` directly, and Linux credentials
  through the Secret Service without the kernel keyring in front of it.
- Update the locked frontend dependency resolutions so `bun audit
  --audit-level=low` reports no known vulnerabilities.
