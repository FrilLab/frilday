# FrilDay on iPhone (interim PWA)

An installable web app for iPhone until the native client (#97) ships. It uses
the desktop React UI and the same Rust rules, compiled to WebAssembly. There is
no server, account or remote push: the host only serves static files, and your
data stays in the browser on your phone.

## Build

Needs Bun, Rust with the `wasm32-unknown-unknown` target, and the
`wasm-bindgen` CLI at the version in `Cargo.lock`.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
cd apps/desktop
bun install --frozen-lockfile
bun run build:web     # writes apps/desktop/dist-web
bun run preview:web   # check it on this computer
```

## Host

iPhone installs offline apps only from an HTTPS address, so a plain
`http://` address on the local network is not enough. `dist-web` is ready for
any static HTTPS host; `_headers` sets the security headers on Cloudflare Pages.
Publishing, DNS and `day.frillab.com` need the maintainer's authorization.

Keep the address stable. Browser data belongs to the exact origin, so moving to
another address starts empty until you restore a backup there.

## Install

1. Open the address in Safari on the iPhone.
2. Tap Share, then **Add to Home Screen**.
3. Open FrilDay from the Home Screen while still online, once, so it can store
   itself for offline use.
4. In Settings → Data, tap **Protect data**.

Use only the Home Screen app after installing: it does not share data with the
Safari tab.

## Move data between Mac and iPhone

Settings → Data → **Export** on one device, send the file with AirDrop or Files,
then **Restore** on the other. Restore replaces everything on that device; it
does not merge. This is a manual transfer, not synchronization. The file is not
encrypted, so delete copies you no longer need.

If a restore was a mistake, Settings → Data offers the previous data back. On
the Mac, the previous database is kept beside the current one as
`daily_check.before-restore-<time>.db`.

## Limits

- iOS can delete browser data when storage runs low, or when you clear website
  data. Export backups regularly.
- Reminders and timer alerts appear only while FrilDay is open. Tracked time is
  calculated from saved timestamps, so it stays correct while the app is closed.
- Calendar files (`.ics`) can be imported. Google, Apple, Microsoft and CalDAV
  connections, the Mini Timer and the menu bar are desktop only.
- A new version downloads in the background and waits for you to tap **Update**.

## Validation

Automated runs used Playwright's WebKit build at iPhone size and Chromium. They
do not replace a check on a real iPhone, which is still required for: Home
Screen installation, offline launch, storage protection, the share sheet, and
notifications.
