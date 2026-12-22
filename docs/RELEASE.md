# Desktop release preparation

## Identity and data compatibility

The desktop application is FrilDay `0.1.0`. Keep its bundle identifier
`com.frillab.frilday` and the existing application support directory when
building release candidates. Do not rename the SQLite database or legacy
storage identifiers without a tested migration.

## Local validation

From the repository root, run the checks before packaging:

```sh
cd apps/desktop
bun install --frozen-lockfile
bun audit --audit-level=low
bun run lint
bun run test
bun run build
cd ../..
cargo fmt --all -- --check
cargo check --workspace --locked
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --locked
```

The strict RustSec release gate is:

```sh
cargo audit --file Cargo.lock --deny warnings
```

Do not treat this gate as passing while issue #124's unmaintained zbus paths
remain in the lockfile. The regular CI audit uses a less strict policy for pull
requests; it does not replace this release gate.

Clippy also remains a release check. It currently reports two existing
`too_many_arguments` findings in `external_calendar.rs`; do not suppress them
or count the strict Clippy gate as passing.

## macOS arm64 package

The validated local build command creates the application bundle:

```sh
cd apps/desktop
bunx tauri build --bundles app
cd ../..
```

The bundle is written to
`target/release/bundle/macos/FrilDay.app`. To make a drag-to-Applications DMG
and verify its checksum:

```sh
stage_dir="$(mktemp -d)"
mkdir -p target/release/bundle/dmg
cp -R target/release/bundle/macos/FrilDay.app "$stage_dir/FrilDay.app"
ln -s /Applications "$stage_dir/Applications"
hdiutil create -volname FrilDay -srcfolder "$stage_dir" -ov -format UDZO \
  target/release/bundle/dmg/FrilDay_0.1.0_aarch64.dmg
hdiutil verify target/release/bundle/dmg/FrilDay_0.1.0_aarch64.dmg
shasum -a 256 target/release/bundle/dmg/FrilDay_0.1.0_aarch64.dmg \
  > target/release/bundle/dmg/FrilDay_0.1.0_aarch64.dmg.sha256
```

This host has only validated an arm64 macOS app launch and DMG integrity. It
has not validated installation through Gatekeeper or migration from a real
legacy database. Windows and Linux installers and both mobile platforms remain
unverified.

## Signing and publication

The local bundle is ad-hoc signed and is not a distributable signed release.
For macOS direct distribution, configure Developer ID signing and notarization
in release CI using repository secrets. Tauri accepts `APPLE_CERTIFICATE`,
`APPLE_CERTIFICATE_PASSWORD`, and `APPLE_SIGNING_IDENTITY`; notarization can
use the App Store Connect API variables `APPLE_API_KEY`, `APPLE_API_ISSUER`,
and `APPLE_API_KEY_PATH`. Never commit certificate or API private-key material.
See the [Tauri macOS signing guide](https://tauri.app/distribute/sign/macos/).

The manual release start is a maintainer-pushed `v*` tag. The
`.github/workflows/release.yml` workflow checks tag/version alignment, runs
frontend and Rust release checks including strict RustSec audit, then builds
macOS arm64 DMG, Windows x64 NSIS, and Linux x64 AppImage/DEB artifacts. It
generates SHA-256 files and GitHub build provenance. The workflow requires
`APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`,
`APPLE_API_KEY`, `APPLE_API_ISSUER`, and `APPLE_API_KEY_P8_BASE64` secrets before
building. It creates or updates a draft GitHub Release only; there is no
automatic publish step. The maintainer must review the signed artifacts,
checksums, release notes and platform evidence, then publish the draft manually.

This release workflow has not run yet. Local strict Clippy now passes after
grouping the provider and calendar scope in the reconciliation API. The strict
Cargo audit remains blocked by issue #124, and Apple signing/notarization
secrets are not available in this environment.

The current release gate is incomplete: strict Cargo audit, signed and
notarized macOS installation, Windows/Linux package smoke tests, the
remaining local daily-life features, backup/restore validation and mobile
delivery all remain open. See the linked GitHub issues from the release PR
before preparing a public release.

## Mobile store readiness (checked 2026-12-22)

There is no React Native project or iOS/Android package in this repository, so
store metadata and disclosures cannot be completed or verified yet.

- Apple requires a privacy policy URL for App Store apps and App Store Connect
  privacy disclosures that include third-party partner behavior. Review the
  current [App Store privacy requirements](https://developer.apple.com/help/app-store-connect/manage-app-information/manage-app-privacy/)
  and [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)
  against the actual mobile binary before writing the privacy label.
- Google Play requires an accurate Data safety form for apps on testing and
  production tracks. As of 2026-08-31, new apps and updates must target Android
  16 (API 36) or later. Personal developer accounts created after 2023-11-13
  must also complete a closed test with at least 12 testers opted in
  continuously for 14 days before applying for production access. See the
  official [Data safety](https://support.google.com/googleplay/android-developer/answer/10787469)
  and [target API requirements](https://support.google.com/googleplay/android-developer/answer/11926878)
  and [personal account testing requirements](https://support.google.com/googleplay/android-developer/answer/14151465).

Do not claim that no data is collected or shared until the complete mobile
application and its dependencies have been reviewed.
