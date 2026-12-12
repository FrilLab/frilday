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
- Cross-platform by design: Desktop and Mobile are the only product clients.
  React Native is the preferred mobile candidate. Rust remains the single
  source of domain rules. Validate native bindings before adopting a library;
  share contracts and design tokens only where a real consumer exists.
  Browser apps, PWAs and web-specific bindings are out of scope.
- Daily Reading, Journal and Reminder reinforce the daily loop. Reading or
  completing an obligation never fabricates elapsed time; protect private
  notes, user-owned text and historical data. Review remains planned vs actual.
- Follow [FrilLab design principles](https://github.com/FrilLab/frillab/blob/main/DESIGN.md),
  the project-specific [design guidance](docs/DESIGN.md), and
  [FrilLab Engineering Standard](https://github.com/FrilLab/Engineering-Standard).
  Preserve stricter repository rules and do not weaken required checks.
- Follow the [roadmap and validation gates](docs/ROADMAP.md). Do not add empty
  packages, speculative adapters, dependencies or directories.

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
