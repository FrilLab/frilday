# FrilDay delivery roadmap

Status: approved product direction; issue closure requires evidence. This is
not a claim that planned features or platforms already ship. Use
[AGENTS.md](../AGENTS.md), [architecture](ARCHITECTURE.md), [domain model](DOMAIN_MODEL.md),
[design](DESIGN.md), and [FrilLab Engineering Standard](https://github.com/FrilLab/Engineering-Standard).

## P0 — existing foundation

- [#4](https://github.com/FrilLab/frilday/issues/4) / [#10](https://github.com/FrilLab/frilday/issues/10): core boundaries and migration validation.
- Preserve completed timer [#11–#16](https://github.com/FrilLab/frilday/issues/11)
  and planning [#17–#22](https://github.com/FrilLab/frilday/issues/17) behavior.
- [#48](https://github.com/FrilLab/frilday/issues/48) / [#54](https://github.com/FrilLab/frilday/issues/54): Google Calendar import validation; may run in parallel, required before desktop release.
- Do not recreate or close existing issues merely for roadmap cleanup.

## P0 — Desktop Experience (#86)

- [#89](https://github.com/FrilLab/frilday/issues/89): Desktop shell / Today.
- [#90](https://github.com/FrilLab/frilday/issues/90): Visual Timer, 60-minute dial and elapsed/remaining views.
- [#91](https://github.com/FrilLab/frilday/issues/91): Mini Timer and system tray/menu bar.
- [#92](https://github.com/FrilLab/frilday/issues/92): Quick Actions and opt-in shortcut.
- [#99](https://github.com/FrilLab/frilday/issues/99): mandatory final validation.

After #10, #89/#90 may proceed independently; #91 follows #90; #92 follows
#89/#91. All surfaces share one persisted Session. No new independent clock.

## P0 — Daily Life (#87)

- [#93](https://github.com/FrilLab/frilday/issues/93): Daily Reading and acknowledgements.
- [#94](https://github.com/FrilLab/frilday/issues/94): Journal and legacy memo preservation.
- [#95](https://github.com/FrilLab/frilday/issues/95): one-off timing and reminders.
- [#96](https://github.com/FrilLab/frilday/issues/96): Today / Review integration.
- [#100](https://github.com/FrilLab/frilday/issues/100): mandatory final validation.

After #99, #93–#95 establish data contracts; #96 integrates them. Coordinate
#25 and #26 in parallel once contracts are stable; #100 requires their relevant
coverage and #54 regression checks.

## P0 — Review, backup and desktop release (existing #23)

- [#24](https://github.com/FrilLab/frilday/issues/24): existing core calculations; reuse, do not duplicate.
- [#25](https://github.com/FrilLab/frilday/issues/25): day/week Review, linked daily context, planned/actual/variance.
- [#26](https://github.com/FrilLab/frilday/issues/26): transactional versioned backup and restore, legacy and new data; exclude credentials.
- [#27](https://github.com/FrilLab/frilday/issues/27): metadata, CI/security, packaging, license/provenance and release procedure after #100.
- [#28](https://github.com/FrilLab/frilday/issues/28): mandatory final desktop release gate, after #10/#54/#99/#100/#25/#26/#27.

Desktop functional readiness requires real packaged-app evidence for advertised
platforms, clean and legacy dataset checks, timer recovery, calendar failure,
reminders and backup round trip. Record exact checks, revision and OS. Public
signing, notarization, publishing and any unavailable credentials are explicit
limitations, not reasons to lower validation. Do not change existing protected
main, CI or release controls to make checks pass. Use human-approved publication,
reviewed tags, checksums and provenance. Keep a repository-owned changelog.

## P1 — Interim iPhone PWA

Approved exception while native iOS distribution is unavailable: one
installable PWA using the existing React UI and Rust rules through WASM. It may
proceed before #28. Requirements: offline use after installation, durable
Session timestamps instead of background JavaScript timers, versioned asset
updates, backup and restore compatible with Desktop, and documented storage
eviction and notification limits. Evidence must come from Safari on a real
iPhone. Hosting, DNS and publication need separate maintainer authorization.

Storage: GlueSQL may be evaluated as a shared engine in a timeboxed spike.
Adopt it only for a demonstrated benefit; the existing SQLite adapter and
database file stay in place otherwise.

## P2 — Mobile delivery (#88), gated by #28

- [#97](https://github.com/FrilLab/frilday/issues/97): React Native binding spike and mobile delivery.
  The proposed [binding ADR](adr/0002-native-mobile-binding.md) is preparation only.
- [#101](https://github.com/FrilLab/frilday/issues/101): mandatory desktop/mobile parity validation.

Native desktop and mobile remain the product clients. The former general web
delivery issue #98 stays cancelled; the interim iPhone PWA below replaces
neither client.

React Native is preferred, not a commitment to a binding library. Reuse Rust
domain rules, versioned portable data and parity fixtures; native permissions,
lifecycle and storage remain adapters. Prove offline local reminders without
server/push dependency on real supported devices, including background/lock,
restart/reboot reconciliation, denied permission and OS scheduling limits.
Do not guarantee delivery after force-stop, power-off or where OS policies
prevent it. No empty packages, speculative shared UI or mobile implementation
before Desktop validation. Advertise only tested OS targets. Without separate
sync implementation, local device datasets are independent. Widgets, watch support and long-range goals are deferred; do not add
infrastructure until justified.

## Accountless trust and free local synchronization (#104)

- [#105](https://github.com/FrilLab/frilday/issues/105): key lifecycle,
  threat model and [recovery ADR](adr/0001-device-identity-and-recovery-key.md)
  before encrypted backup #26.
- [#26](https://github.com/FrilLab/frilday/issues/26): free versioned local
  encrypted backup/restore with user-held Recovery Key and legacy preservation.
- [#106](https://github.com/FrilLab/frilday/issues/106): authenticated local
  QR device pairing. Design and validation may start now; release follows #26
  and an independently reviewed protocol.
- [#107](https://github.com/FrilLab/frilday/issues/107): free conflict-safe
  LAN synchronization after #106.
- [#108](https://github.com/FrilLab/frilday/issues/108): mandatory trust,
  recovery and LAN validation before cloud design/implementation proceeds.

Device keys + Recovery Key are the approved foundation, not shipped
functionality. No required registration or personal profile. UUIDs identify;
keys authenticate. Recovery requires a retained encrypted backup. No mandatory
FrilLab service, relay, remote identity or speculative infrastructure.
Only key design and encrypted backup are in the initial desktop release
scope; pairing and sync do not block desktop/mobile parity. Prioritize
Mac-to-iPhone transfer. A hosted HTTPS PWA cannot be assumed to reach LAN
endpoints or native sockets, so verify real browser behavior before choosing a
transport and use user-controlled backup transfer until then.

## Deferred — optional paid Cloud Sync (#103)

[#103](https://github.com/FrilLab/frilday/issues/103) records the decision
to offer managed remote synchronization as a future opt-in paid service.
No hosting, billing or cloud implementation is approved now. After #108,
require separate approval of threat model, E2EE, metadata minimization,
storage/traffic/retention quotas, abuse and cost ceilings, payment and
entitlement rules. Pricing is not set. Subscription expiry or service
failure must not lock or delete local data or prevent export. Local
capabilities, backup/restore, pairing and LAN sync remain free.

## Working rules

Each implementation PR links its Feature/Validation issue and records exact
checks, screenshots where useful, migration evidence and limitations.
Each Epic closes only after its mandatory Validation passes. Missing or skipped
tests are not passing evidence. Use focused branches and preserve all existing
history, security checks and user-facing behavior unless a reviewed migration
or explicit behavior decision is included.
