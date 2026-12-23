# FrilDay repository guidance

This repository is for FrilDay, a timer-first personal day and time planning
application. Keep
the product and its architecture aligned with the rules below when adding or
changing code.

## Product identity

- FrilDay's core loop is **Plan → Execute → Track → Review → Adjust**.
- The primary comparison is **planned time vs actual time**.
- Completion is a secondary signal. Do not reduce the product or its success
  criteria to a binary done/not-done state.
- Desktop v0.1 is local-first. The active timer and today's executable plan
  have priority over analytics, configuration, and other secondary surfaces.
- Google Search Timer is an interaction and reference source for the timer
  surface only. It is not a FrilDay brand or asset source.

## Product and delivery principles

- Desktop-first: finish and validate Tauri + React desktop before delivering
  mobile. Desktop is a first-class product, not a stretched phone UI.
- Local-first: plans, timing, reading, journal and review work without an
  account, network, cloud or local HTTP server. Optional integrations may fail
  without blocking local work. Reminders use local OS scheduling without
  internet or push infrastructure; document permission and OS delivery limits.
- Timer-first: emphasize a 60-minute elapsed dial, readable elapsed/remaining
  time and uncapped overtime. Mini Timer, tray/menu bar and Quick Actions
  control the same durable Session; no independent timer state authority.
- Cross-platform by design: Desktop is the first-class native client and React
  Native is the preferred native mobile candidate. Rust remains the single
  source of domain rules. Validate native bindings before adopting a library;
  share contracts and design tokens only where a real consumer exists.
- One installable PWA is permitted as an interim iPhone client until native
  mobile ships. It reuses the React UI and calls the Rust rules through WASM;
  never reimplement those rules in TypeScript. It must work offline after
  installation, need no server or remote push, and state its storage and
  background-alarm limits. It is not a general browser product, and publishing
  it needs the maintainer's authorization.
- Daily Reading, Journal and Reminder reinforce the daily loop. Reading or
  completing an obligation never fabricates elapsed time; protect private
  notes, user-owned text and historical data. Review remains planned vs actual.
- Follow [FrilLab design principles](https://github.com/FrilLab/frillab/blob/main/DESIGN.md),
  the project-specific [design guidance](docs/DESIGN.md), and
  [FrilLab Engineering Standard](https://github.com/FrilLab/Engineering-Standard).
  Preserve stricter repository rules and do not weaken required checks.
- Follow the [roadmap and validation gates](docs/ROADMAP.md). Do not add empty
  packages, speculative adapters, dependencies or directories.

## Accountless identity, recovery and operating cost

- The approved foundation is per-installation Device Key plus a user-held
  Recovery Key. Generate random installation and vault IDs; UUIDs are
  identifiers, not authentication. Keep device private keys in platform
  secure storage; separate authentication keys from vault encryption keys.
- Use a reviewed threat model and standard cryptographic protocols/libraries.
  Never invent crypto or require registration, OAuth, personal profile or
  hardware fingerprint for base use. Recovery requires surviving ciphertext;
  a fresh installation enrolls a new device key.
- Local features, encrypted backup/restore, future direct device pairing
  and LAN synchronization stay free and independent of FrilLab servers.
  Managed Cloud Sync is a deferred, opt-in paid service (#103), not a release
  prerequisite. No hosting, billing or account infrastructure is approved now.
  Service failure or subscription expiry must not lock local data or export.
- Follow #105 key design, including its independent security review, before
  encrypted backup #26. A user-selected readable export and restore may ship
  earlier with a clear disclosure; it is never a fallback for a failed
  encrypted operation.
- Pairing #106 and LAN sync #107 may be designed and technically validated
  before mobile parity #101. They still require a reviewed protocol, a working
  backup, and per-platform validation #108 before release or any separately
  approved cloud implementation.

## Product anti-goals

Do not introduce work that turns FrilDay into a generic Todo, habit,
Pomodoro, calendar, or dashboard application. New product behavior should
reinforce the timer-first planning loop and make planned-versus-actual time
more useful. Do not turn Journal into a general-purpose document editor,
Reading into a content feed, or Reminder into a separate calendar product.

## Architecture boundaries

- The intended desktop v0.1 runtime is:

  `React → Tauri adapter → frilday-core → SQLite adapter`

- The desktop adapter already delegates reusable planning, timer and review
  rules to `crates/frilday-core`; keep further reusable rules there. SQLite,
  Tauri commands and legacy persistence mappings remain adapter concerns.
- The future Axum server is a separate delivery adapter. Desktop v0.1 does
  not require a local Axum HTTP server to run.
- Reusable domain rules belong in `crates/frilday-core`.
- UI and transport layers should remain thin and should not become alternate
  homes for core business rules.
- Do not add infrastructure unless it has a concrete release benefit.

## Repository and data safety

- Keep the FrilDay identity in package, product, and user-facing metadata.
- Preserve persisted storage keys, database filenames, and legacy identifiers
  unless an explicit, tested migration is included. Avoid broad renames that
  risk existing user data. Preserve legacy TaskDailyMemo, Plan identities,
  Sessions and Completions. Version and validate backup/restore transactionally;
  exclude credentials and platform scheduling handles.
- Keep documentation links repository-relative; never commit local absolute
  filesystem paths.
- Do not add a product feature as part of documentation or identity cleanup.
