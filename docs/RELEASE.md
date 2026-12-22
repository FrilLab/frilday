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
bun run lint
bun run test
bun run build
cd ../..
cargo fmt --all -- --check
cargo check --workspace --locked
cargo test --workspace --locked
```

The strict RustSec release gate is:

```sh
cargo audit --file Cargo.lock --deny warnings
```

Do not treat this gate as passing while issue #124's unmaintained zbus paths
remain in the lockfile. The regular CI audit uses a less strict policy for pull
requests; it does not replace this release gate.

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

The repository has CI and lockfile audit workflows, but no GitHub Release
workflow yet. Add release automation only after the signing environment and
release artifact validation are ready. Keep the first release as a draft until
the maintainer reviews the signed artifacts, checksums, release notes and
platform evidence. Do not publish the draft automatically.

The current release gate is incomplete: strict Cargo audit, signed/notarized
macOS installation, Windows/Linux package smoke tests, the remaining local
daily-life features, backup/restore validation and mobile delivery all remain
open. See the linked GitHub issues from the release PR before preparing a
public release.
