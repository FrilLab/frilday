# FrilDay Architecture

FrilDay is a timer-first time planning application. Its core loop is
**Plan → Execute → Track → Review → Adjust**, with planned time compared
against actual time. Completion is a secondary signal rather than the product
definition.

Desktop v0.1 is local-first. The active timer and today's executable plan take
priority over analytics and configuration. The future server is a separate
delivery adapter, not a prerequisite for the desktop application.

## Goals

- Release and refine the local-first desktop experience first.
- Keep planned-time and actual-time rules reusable across delivery adapters.
- Keep UI and transport layers thin.
- Leave room for future mobile and optional service delivery without coupling
  the core to a specific runtime.
- Avoid infrastructure without a concrete release benefit.

## Delivery strategy (approved direction, not implemented platform support)

Desktop-first, local-first, timer-first and cross-platform by design.

- Desktop: existing Tauri + React + SQLite; primary release surface.
- Mobile: React Native preferred, subject to a narrow native Rust binding
  spike. Native module/FFI and database/notification adapters are platform
  concerns. Do not assume Tauri commands can be reused directly.
- Interim iPhone client: one installable PWA built from the existing React UI,
  with the Rust rules compiled to WASM and a browser persistence adapter.
  Platform differences stay in adapters. It has no server, remote push or
  background alarm guarantee, and its datasets are independent of Desktop
  until the user transfers a backup or validated synchronization exists.
- Axum: separate optional delivery adapter; remote persistence, accounts and
  cross-device synchronization require a separately approved design.

Keep one authoritative Rust domain implementation with equivalent fixtures at
each boundary. Share stable contracts, semantic tokens and locale resources
only when needed; React Native uses platform-appropriate UI. Do not add empty
packages or scaffold mobile ahead of its release gate. No claim of feature or
storage parity until demonstrated on each advertised platform.

Local scheduling must not depend on internet connectivity, remote push,
accounts or Axum. Each OS adapter owns notification permissions and scheduling,
including background/lock, restart/reboot reconciliation, and explicit missed
or delayed reminders. Distinguish normal background operation from force-stop,
full quit, power-off and OS battery restrictions; do not promise exact or
unconditional delivery where the OS does not support it.

## High-level structure

```text
frilday/

apps/
  desktop/       Tauri + React desktop client
  server/        Future Axum delivery adapter

crates/
  frilday-core/  Reusable domain and application rules
```

## Runtime flow

### Target desktop v0.1 architecture

```text
React → Tauri adapter → frilday-core → SQLite adapter
```

This is the desktop v0.1 boundary. Tauri handles native capabilities,
`frilday-core` owns reusable domain rules, and the SQLite adapter owns local
persistence. Desktop v0.1 does **not** require a local Axum HTTP server.

The desktop Tauri adapter now translates the persisted `Task`, `Completion`,
and `TimeEntry` shapes into core inputs for schedule visibility, completion
transitions, durable session lifecycle transitions, target-reached feedback,
and statistics. SQLite
schema, queries, typed writes, and legacy-data import live in the Rust-side
desktop persistence adapter. React only calls typed Tauri persistence commands
and never constructs application SQL or owns a full-table replacement.

The existing localStorage collections (`dailycheck.tasks.v2`,
`dailycheck.completions.v1`, `dailycheck.timeEntries.v1`, and
`dailycheck.taskDailyMemos.v1`) are imported once into the existing
`daily_check.db` file. The import is transactional and idempotent: corrupted
legacy JSON is left in place for recovery, an existing SQLite dataset wins,
and legacy keys are cleared only after the Rust adapter commits the migration.

The stable Routine/Plan/Session/Completion vocabulary and the compatibility
mapping for the current desktop records are defined in
[DOMAIN_MODEL.md](DOMAIN_MODEL.md).

External calendar integration follows a narrow provider boundary:

```text
provider API DTO + auth, or an .ics file
          ↓
calendar adapter: NormalizedExternalEvent
          ↓
frilday-contract: import convention + Plan reconciliation (native and WASM)
          ↓
frilday-core: PlanSource / identity / history invariants
```

The normalized event contains only opaque provider, calendar, event, and
optional recurring-occurrence identifiers plus the normalized title, date, and
planned duration. The desktop import command fetches an inclusive date window
from each selected Google calendar, expands recurring events into
date-specific occurrences, and atomically reconciles the resulting Plans.
The core has no Google, OAuth, HTTP, or SDK dependency. Reconciliation uses a
deterministic source identity to avoid duplicates and retains an unavailable
Plan when an upstream event disappears so Sessions and Completions remain
reviewable.

### Google event import semantics

The import convention is deterministic and intentionally small:

- A title beginning with the case-sensitive [frilday] prefix is imported
  from any selected calendar; the prefix and surrounding whitespace are
  removed from the Plan title.
- A selected calendar whose exact display name is FrilDay is a dedicated
  source; its timed events do not need the prefix. The two mechanisms are
  alternatives, not a requirement to use both.
- All-day events, cancelled events, missing/empty titles, malformed times,
  zero/negative durations, durations above FrilDay's supported 720-minute
  limit, and events outside the requested inclusive date window are skipped.
  Calendar dates without a finite timed duration do not become invented
  24-hour Plans.
- Timed events crossing midnight use the event's start date and the full
  elapsed start-to-end duration. Durations are whole minutes, floored from
  provider timestamps; a result below one minute is skipped.
- Google recurring instances use the recurring series id plus
  originalStartTime as the external occurrence identity. They become
  standalone Plans and never create FrilDay Routines.
- Re-importing an occurrence updates one deterministic Plan. A Plan with
  Session or Completion history keeps its prior date, title, and planned
  duration; no calendar duration is written as actual tracked time.
- Reconciliation only marks missing Google Plans unavailable inside the
  requested window. Plans outside that window and local Plans are preserved,
  also when the event itself is reported from outside it.

Google Calendar sync stores one provider sync cursor per selected calendar in
the versioned settings record. The first sync reads the complete event
collection and filters it locally; successful later syncs use the provider's
incremental `syncToken`. A `410 Gone`/expired cursor discards only that
calendar's cursor and retries a complete rescan. A cursor is stored with the
period it was read for, which reaches 30 days past the requested end. Once the
requested period leaves it, the calendar is read in full again, because an
incremental answer never mentions unchanged events. Missing, cancelled, deleted,
untagged, invalid, and moved-out-of-window events become unavailable source
states rather than deleted Plans. A full rescan only reconciles absence for
the calendar that was fully read, while an incremental response applies only
the returned upserts/tombstones.

Changing the selected-calendar set marks Plans from deselected calendars
unavailable and clears their cursors so re-selection performs a fresh import.
Sync writes Plans, in one transaction, and then cursor state, only after all
selected-calendar reads have succeeded. Network, auth, or provider errors retain the last successful local
Plans and cursor, record a last-sync error, and remain retryable through
`Sync now`.

### Google Calendar connection boundary

The desktop Google Calendar adapter keeps authentication and provider
configuration outside both React state and `frilday-core`:

```text
Settings UI
    ↓ typed Tauri command
Rust Google adapter ── OAuth 2.0 PKCE + loopback callback ── Google
    ├─ OS credential store: access/refresh token
    └─ SQLite settings_kv: selected ids, cached choices, sync cursors, and last-sync state
```

The adapter requests only Google's focused read-only scopes:
`calendar.calendarlist.readonly` to show source choices and
`calendar.events.readonly` for the later event import boundary. It uses a
desktop OAuth client id supplied through `FRILDAY_GOOGLE_CLIENT_ID` at runtime
or build time; no client secret or token is committed. Access and refresh
tokens are stored through the platform credential store (macOS Keychain,
Windows Credential Manager, or Linux Secret Service) and are never returned to
React, written to `frilday-core`, or included in logs.

The persisted non-secret configuration is versioned as
`integration.googleCalendar.config.v1`. Disconnect removes the local
credential and selection but never deletes Plans, Sessions, or Completions.
Expired or revoked credentials transition to a reconnect-required state.
Network, permission, and provider failures are surfaced in Settings while the
local timer and existing FrilDay data remain usable.

### Other calendar sources

Every source below uses the same import convention, reconciliation and history
rules as Google Calendar, and is read-only and optional.

| Source | Clients | Reads through | Occurrence identity |
| --- | --- | --- | --- |
| Calendar file (`.ics`) | Desktop, iPhone | `frilday-contract::ics` | UID + original start |
| Apple Calendar | macOS | EventKit, full access required | external id + original start |
| Microsoft Outlook | Desktop | Microsoft Graph `calendarView` | Graph event id |
| CalDAV | Desktop | `PROPFIND` and `REPORT` | UID + original start |

- **Time**: a Plan has a local date and minute, so absolute times are converted
  to the device's zone. The client sends the device's UTC offsets for the
  period, including clock changes; floating times stay as written. An event in
  a zone the file does not describe is skipped, not guessed.
- **Files**: an import is previewed, then checked again and stored in one
  transaction. A damaged or cut-off file is refused, because its missing events
  would look removed. Only `.ics` offers importing all timed events. Files are
  limited to 16 MiB and 5,000 matching occurrences.
- **Transactions**: `external_calendar::Provider` stores Plans, selection and
  positions together, after every selected calendar was read. A failure only
  records the last sync error.
- **Incremental reads**: Graph positions and CalDAV tags are kept with the
  period and time zone they were read for, and are dropped when a calendar is
  renamed, deselected or restored from a backup. To keep them usable as days
  pass, these two sources read 30 days past the requested end.
- **Apple Calendar**: a missing permission is an error, because EventKit would
  otherwise report empty calendars. Disconnecting does not withdraw the macOS
  permission.
- **Microsoft Outlook**: a PKCE public client with `Calendars.Read` and
  `offline_access`. Only the refresh token is stored. The access token is sent
  to `graph.microsoft.com` only, including for paging links.
- **CalDAV**: HTTPS only, with Basic authentication. The password is sent only
  to the origin the person entered. When an account's calendars are on another
  origin, as with iCloud, FrilDay names it and the person decides whether to
  connect there.

Credentials are kept in the operating system credential store under
`com.frillab.frilday.<provider>`. On Linux that is the Secret Service only, with
no fallback when it is missing or locked. Non-secret settings are kept in
`integration.<provider>.config.v1` and are not part of a readable backup.
An Android calendar source is deferred to
[#97](https://github.com/FrilLab/frilday/issues/97) and will use
`frilday-contract::external_calendar`.

### Future server delivery

```text
Desktop / Mobile
            ↓ HTTP
      Axum server adapter
            ↓
      frilday-core
            ↓
      Remote persistence
```

The Axum server can later provide cloud delivery and synchronization. It is a
separate adapter and must not be inserted into the desktop v0.1 runtime just
to mirror a future API.

## Planned desktop extensions

The following are implementation targets, not claims of existing functionality.
See [ROADMAP.md](ROADMAP.md) for dependencies and validation gates and
[DOMAIN_MODEL.md](DOMAIN_MODEL.md) for the additive contracts.

- Active timer: the main window, Mini Timer, tray/menu bar and Quick Actions
  observe and command a single durable Session authority through the Tauri
  adapter. The dial is presentation; its 60-minute cycle is distinct from
  goal progress. Repaint timers never own elapsed time. Preserve pause,
  overtime, restart recovery, independent Completion and existing session
  transition policy. Quick Actions reuse the Command Palette and its Session
  transition confirmations. The optional OS global shortcut is off by default,
  restores the main window before opening the palette, and reports unsupported
  platforms or registration conflicts without disabling local actions. Define
  close versus quit and opt-in always-on-top behavior; OS capabilities may differ.
- Daily Reading, Journal and Reminder: core owns reusable recurrence, identity,
  acknowledgement and due rules. Adapter persists user text, resolves local
  date/timezone and schedules OS notifications using stable occurrence keys.
  Reconcile edits and cancellations idempotently; snooze and late delivery
  cannot create duplicate tracked time. Document denied permissions, OS
  scheduling guarantees and app-closed limitations. No private text in logs
  or remote telemetry; use privacy-safe notification previews.
- Storage: preserve existing database filename, keys and legacy memo mapping.
  Add only justified migrations, transactional/versioned export and restore,
  and tests against old and new fixtures. Keep credentials in platform secure
  storage; backup excludes secrets and native notification handles.
- Review: use existing core aggregates; daily records join by stable IDs/date
  without duplicating Session duration or creating opaque productivity scores.


## Shared contract and readable backup

`crates/frilday-contract` owns serialized record shapes, command logic over
`frilday-core` and the readable backup format. It has no SQLite, Tauri or
browser dependency. Clients supply storage and transport.

Each client stores data in its own way, so one scripted day checks that they
agree: `crates/frilday-contract/tests/fixtures/daily-loop-v1.json` lists the
commands, the records they must leave and the schedule and Review that follow.
The desktop replays it through SQLite and the web client through its vault. A new
client must replay it too. Like the UI, it stores the day's Plan before it starts
a Session.

A readable backup is versioned JSON holding every user-owned collection and the
`locale`, timer notification and daily capacity settings. It is not encrypted;
the UI says so before export. It never contains credentials, calendar connection
state, device metadata or notification handles. It is separate from, and never a
fallback for, the encrypted backup that waits for the key design review.

Restore replaces, never merges:

1. Validate format, version, every record, identities and uniqueness. References
   to deleted records are legitimate history, so they are kept and reported.
2. Refuse while any Session is unfinished. Exports refuse a running Session.
3. Write a copy of the current database beside it and read that copy back.
4. Replace all collections in one transaction and verify the counts. Any failure
   rolls back. Calendar sync positions reset so the next import rescans.

## Interim iPhone PWA

`crates/frilday-web` compiles the contract to WebAssembly and answers the same
command names as the desktop adapter over an in-memory state. JavaScript stores
that state in IndexedDB before a command resolves, so a change is never shown as
saved when it is not. Tabs coordinate through a revision checked inside the
write transaction. Timer actions name an activity and a time; the shared contract
applies them to the stored Session, as on desktop, so a window that fell behind
cannot overwrite newer time. The service worker installs each build as a complete set and
switches only when the person asks, after pending writes are stored. The desktop
bundle contains none of this code; `bun run check:web` verifies that. See
[the iPhone guide](IPHONE.md).

## Accountless device trust and recovery (approved direction, not implemented)

The local application does not require registration or an online identity.
The approved foundation (#104/#105) separates:

- Random Vault ID and installation Device ID: identifiers, not credentials.
- Device key pair: proof of possession and device trust; private material
  is protected by platform secure storage.
- Vault encryption key(s): protect data exchanged/backed up, with reviewed
  wrapping, versioning, rotation and revocation rules.
- High-entropy user-held Recovery Key: unlocks surviving encrypted backup
  material; it is not a device credential and cannot recreate missing data.

Review the proposed [device identity and recovery ADR](adr/0001-device-identity-and-recovery-key.md)
before implementing encrypted local backup #26. A restored installation gets a new device
identity. Never export device private keys, OAuth tokens or unwrapped vault
secrets. Use vetted standard cryptographic libraries and authenticated
encryption. Backup encryption does not itself establish SQLite at-rest
encryption; document the actual protection scope.

#106 and #107 may be designed and validated before mobile parity #101, but not
released before their reviewed protocol, backup and #108 gates pass. #106
implements accountless authenticated local
pairing with explicit approval and expiring, one-time invitations. #107 adds
free LAN synchronization without a FrilLab relay or internet requirement.
Define conflicts, idempotency, tombstones, overlapping offline Sessions and
reminder ownership; retain history and reconcile rather than claiming a
global single active Session across disconnected devices. Revocation limits
future access but cannot erase previously copied data. #108 is the mandatory
security and recovery validation.

Managed Cloud Sync (#103) is a deferred optional paid service, only after
#108 and separate cost, security and entitlement approval. Client-held keys,
end-to-end encrypted content and minimized service metadata are required.
No infrastructure deployment or billing integration is approved now.
Local features and export remain available during outages or subscription
expiry. Keep the existing Axum adapter outside the required app runtime.

## Layer responsibilities

### `apps/desktop`

Responsible for:

- React UI and user interaction
- Tauri integration and native capabilities
- desktop packaging
- adapting local persistence to the application
- translating legacy persisted records to and from `frilday-core` commands

The desktop layer should prioritize the active timer and today's executable
plan. It should not become a second home for reusable core business rules.

### `apps/server`

Responsible for the future delivery boundary:

- Axum routes
- HTTP request/response handling
- transport-level validation
- authentication and synchronization when that delivery path is implemented
- calling `frilday-core`

It is not part of the desktop v0.1 runtime and should not own domain rules.

### `crates/frilday-core`

Responsible for reusable rules such as:

- Routine, Plan, Session, and Completion domain semantics
- task and time-planning logic
- schedule rules
- timer and time-entry rules
- completion rules
- planned-versus-actual statistics
- core services and repository traits

It must not depend on React, Tauri, Axum, SQLite, PostgreSQL, or HTTP.

## Dependency direction

```text
apps/desktop ─┐
              ├──▶ crates/frilday-core
apps/server  ─┘
```

`frilday-core` must not know whether it is used by Desktop, Server or Mobile.

## Development direction

1. Complete existing foundation/migration and calendar validation.
2. Refine Desktop shell, Visual Timer and native surfaces; validate.
3. Add daily-life features; integrate existing Review and backup issues.
4. Validate the packaged desktop product and engineering/release requirements.
5. Deliver the interim iPhone PWA alongside desktop validation; it does not
   replace a desktop release gate.
6. Validate and implement React Native mobile after the desktop release, with
   common core fixtures and platform-specific storage, lifecycle and offline
   reminder tests.
7. Consider remote persistence and synchronization only under a separate
   approved scope.

The authoritative issue sequence is in [ROADMAP.md](ROADMAP.md).

## Design principles

```text
Plan executable time.
Execute with a timer.
Track actual investment.
Review planned versus actual time.
Adjust the next plan.
```

UI and transport layers may change; core rules should remain stable. Avoid
turning FrilDay into a generic Todo, habit, Pomodoro, calendar, or dashboard
application.

## Git workflow

Changes should be grouped by layer so the monorepo remains reviewable.

### Branch strategy

- `main` stays deployable and buildable.
- Short-lived feature branches start from `main`.
- Prefer small PRs that touch one concern: desktop UI, server adapter, shared
  core, or docs/tooling.

Suggested branch names:

- `feat/desktop-timer`
- `feat/server-health-route`
- `refactor/core-task-rules`
- `docs/architecture-readme`
- `chore/gitignore-workspace`

### Commit scope

Keep commits intentional and easy to revert. Separate file moves, wiring,
behavior changes, and documentation updates when practical.

Suggested commit prefixes:

- `feat:`
- `fix:`
- `refactor:`
- `docs:`
- `chore:`

### Pull request checklist

- desktop build still passes
- server compiles if touched
- core tests pass if touched
- docs reflect structural changes
- no generated build outputs are committed unless intentional
