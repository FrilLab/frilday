# FrilDay

FrilDay is a **timer-first time planning application**. It helps people plan
executable time, focus with a timer, record actual investment, review the gap
between planned and actual time, and adjust future plans.

The product loop is:

```text
Plan → Execute → Track → Review → Adjust
```

Completion is useful context, but it is secondary to time investment. The
desktop v0.1 release is local-first, and the active timer plus today's
executable plan are the primary product surface. The approved direction adds
visual timing, native desktop controls, daily reading, journal and reminders
without replacing the core time-planning loop.

## Workspace

```text
apps/
  desktop/        Tauri + React desktop client
  server/         Future Axum delivery adapter

crates/
  frilday-core/   Reusable domain and application rules

docs/
  ARCHITECTURE.md
```

The intended desktop v0.1 runtime is:

```text
React → Tauri adapter → frilday-core → SQLite adapter
```

The server is not required for the desktop runtime. See
[AGENTS.md](AGENTS.md) for the permanent product guardrails and
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the layer boundaries. The
domain vocabulary and legacy-record mapping are documented in
[docs/DOMAIN_MODEL.md](docs/DOMAIN_MODEL.md).

## Product direction

Desktop-first (Tauri + React), local-first, timer-first and cross-platform by
design. React Native is the preferred future native mobile candidate, subject
to validated integration with the same Rust core; it is not yet shipped or
scaffolded. An installable PWA is an approved interim iPhone client that reuses
the same React UI and Rust rules. No required account or server, and no
implicit cross-device synchronization. Local OS reminders must work without internet within documented
platform permission and scheduling limits.

See [design guidance](docs/DESIGN.md), [development roadmap](docs/ROADMAP.md)
and [FrilLab Engineering Standard](https://github.com/FrilLab/Engineering-Standard).
The roadmap distinguishes planned capabilities from implemented status.

## Privacy and cost direction

The approved foundation for future device trust and recovery is a per-device
key pair and user-held Recovery Key. No required account or personal profile.
Local features, encrypted backups, future direct pairing and LAN sync remain
free. Managed Cloud Sync is a deferred optional paid service; no mandatory
FrilLab server. Recovery requires a surviving encrypted backup. These are
roadmap commitments, not claims of shipped synchronization or encryption.

## Rust validation

The repository-level Cargo workspace includes the core crate, future server
adapter, and Tauri Rust crate. From the repository root:

The workspace requires Rust 1.85 or newer because the core and server use
Edition 2024.

```bash
cargo fmt --all -- --check
cargo check --workspace
cargo test --workspace
```

## Current status

- `apps/desktop` is the active application surface.
- `apps/server` is a thin future delivery adapter and is not required by the
  desktop runtime.
- The desktop React layer uses the Tauri adapter for schedule, completion,
  session, timer, and statistics calculations backed by `frilday-core`;
  typed SQLite persistence commands are implemented by the Rust-side local
  adapter.

## Desktop app

From the repository root:

```bash
cd apps/desktop
bun run build
bunx tauri build
```

Google Calendar connection is optional. To enable the desktop OAuth flow,
provide a Google OAuth desktop-client id without committing it:

```bash
FRILDAY_GOOGLE_CLIENT_ID=your-desktop-client-id bunx tauri dev
```

The same environment variable must be present when packaging a build. The
integration requests read-only calendar access, stores tokens in the operating
system credential store, and stores only selected calendar configuration in
SQLite.

Microsoft Outlook works the same way with `FRILDAY_MICROSOFT_CLIENT_ID`. In the
Microsoft Entra app registration, support work and personal accounts, add
`http://127.0.0.1/oauth2/callback` as a *Mobile and desktop* redirect URI (in
the manifest, because the form does not accept it), and add the delegated
permission `Calendars.Read`. No client secret is used.

Apple Calendar, CalDAV and `.ics` files need no build configuration.

The macOS bundle is generated at:

```text
apps/desktop/src-tauri/target/release/bundle/macos/FrilDay.app
```

## Workflow

- Keep `main` buildable.
- Use short-lived branches and small, focused changes.
- Keep UI and adapters thin; put reusable rules in `crates/frilday-core`.
- Avoid committing generated outputs.
