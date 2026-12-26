# ADR 0002 — How the native mobile client calls Rust

**Status** — Proposed for [#97](https://github.com/FrilLab/frilday/issues/97).
This is preparation only. Mobile work starts after desktop validation
([#28](https://github.com/FrilLab/frilday/issues/28)), and nothing here says that
FrilDay runs on Android or as a native iOS app.

## Decision

Call Rust through a small C interface that carries the existing commands as JSON
text. On the React Native side, use one C++ module for both Android and iOS.
Do not adopt UniFFI for now.

The interface has four operations, the same as the iPhone web client uses today:
open stored state, run a command, ask whether anything changed, and take a
snapshot. Commands, their arguments and their results stay defined in
`frilday-contract`, so a new command needs no change to the interface.

## What was compared

Both candidates wrapped the same Rust code and were called from Swift on macOS
arm64 with an optimized build. The trial code is not in the repository.

| | C interface | UniFFI 0.33.0 |
| --- | --- | --- |
| Same results for errors, damaged state, a restored backup, reopening and eight threads | Yes | Yes |
| Dynamic library | 1.3 MB | 1.8 MB |
| Static library before linking | 8.0 MB | 37.4 MB |
| Smallest call | 7 ns | 63 ns |
| Reading a small dataset | 6 µs | 20 µs |
| Code to maintain | About 40 dense lines of Rust, C header and Swift, with `unsafe` | 17 lines of Rust, no `unsafe` |
| Generated code | None | 1,445 lines for Swift, 1,542 for Kotlin |
| Extra Android runtime | None | JNA for the Kotlin bindings |
| React Native | Its documented C++ modules serve both platforms | Needs the separate `uniffi-bindgen-react-native` |

Speed does not decide this: both are far faster than needed. The React Native
generator does. Its current version, 0.31.0-8, requires exactly UniFFI 0.31 while
UniFFI is at 0.33, so FrilDay would wait for two projects before each upgrade.
Generating thousands of lines to pass text through four functions is not worth
that.

The cost of the C interface is that memory and panics are our responsibility. The
implementation must meet these rules:

- Rust allocates and frees every returned text, and the C++ side frees it once.
- A panic in Rust becomes an error and never crosses into C++.
- Null and invalid UTF-8 input return an error.
- Tests cover each rule and also run under a memory checker.

## Reconsider UniFFI when

- the interface needs typed objects, callbacks or async calls instead of text; or
- the app uses Swift and Kotlin directly rather than React Native; or
- the React Native generator follows current UniFFI versions with stable releases.

## Consequences for the mobile client

- Rust stays the only place for planning, timer, recurrence and review rules.
- The vault now lives in `frilday-web` next to its WebAssembly bridge. Move it to
  a crate without `wasm-bindgen` when a second client uses it, not before.
- Calls are synchronous. With three years of data (5,475 sessions, 4.2 MB), a
  timer change took about 20 ms, a full read 27 ms and a snapshot 7 ms on a Mac.
  Measure this on a real phone, and keep it off the UI thread if it is slower.
- Storage is still open: the vault with one stored snapshot, or the desktop SQLite
  adapter. Either must pass the shared parity fixture.
- Notifications are scheduled with the operating system ahead of time and
  reconciled when the app opens. A JavaScript timer never decides whether a
  reminder appears.

## Not tested

- Any build for Android or iOS, React Native itself, or a real device. The machine
  used had no Xcode and no Android SDK.
- Library size inside an app, startup time, and battery use.

The first mobile change must build this interface for both platforms, run the
shared fixture on a real device, and only then add screens.

## Installing without a store

These are platform rules, checked on 2026-12-27. Check them again before planning
around them.

- **iPhone with a free Apple account.** An app installed from Xcode stops opening
  after 7 days and must be installed again. Apple allows 3 devices and 3 apps per
  device ([memberships](https://developer.apple.com/support/compare-memberships/)).
  The data stays if the app is installed over the old one with the same identifier,
  but export a backup first. TestFlight needs the paid membership.
- **Android.** An APK signed with a private key can be installed directly or with
  `adb`. Google requires verified developers for installs in Brazil, Indonesia,
  Singapore and Thailand since 2026-09-30, and plans to extend this worldwide in
  2027. Unverified apps remain installable with `adb` or an extra on-device
  confirmation, and a free limited account covers up to 50 devices
  ([developer verification](https://developer.android.com/developer-verification/guides)).
  Losing the signing key means that updates no longer install over the old app.
