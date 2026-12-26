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

CI runs the same strict Clippy command on every pull request.

The browser checks run every night, not on every pull request. Run the **Browser**
workflow on the release commit and wait for it to pass before tagging.

The strict RustSec release gate is:

```sh
cargo audit --file Cargo.lock --deny warnings
```

It passes since the unmaintained zbus crates were removed (#124, #156). Run it
again for each release, because new advisories appear over time. The regular CI
audit uses a less strict policy for pull requests; it does not replace this
release gate.

## Kinds of artifact

| Kind | File name | Where from | Trust |
| --- | --- | --- | --- |
| Development | `FrilDay_0.1.0-dev.<commit>_...` | `build-macos-dev.sh`, or a manual workflow run | Unsigned, or ad-hoc signed on macOS. For the person who built it. |
| Release | `FrilDay_0.1.0_...` | A `v*` tag | macOS signed and notarized. Windows and Linux are not code signed. All have checksums and provenance. |

Never publish or pass on a development build as a release.

## macOS for personal use

```sh
cd apps/desktop
bun install --frozen-lockfile
bash scripts/build-macos-dev.sh                      # Apple silicon
bash scripts/build-macos-dev.sh x86_64-apple-darwin  # Intel
```

This writes an ad-hoc signed DMG and its checksum to `target/dev-artifacts`.
Export a backup in Settings → Data, quit FrilDay, then open the DMG and drag
FrilDay to Applications. The database stays in
`~/Library/Application Support/com.frillab.frilday`, so replacing the app keeps
your data.

A DMG built on the same Mac opens normally. One that was downloaded is
quarantined, and macOS blocks it because it is not notarized. Because each
ad-hoc build has a different signature, macOS can ask again for calendar and
keychain access after an update.

## Development builds for every platform

A maintainer can run the **Desktop release** workflow by hand from any branch:

```sh
gh workflow run release.yml --ref <branch>
```

It runs the same checks as a release and keeps macOS arm64 and x64, Windows x64
(NSIS) and Linux x64 (AppImage and DEB) files on the workflow run for 14 days.
It never creates a release.

## Signing and publication

For macOS direct distribution, configure Developer ID signing and notarization
with repository secrets. The workflow needs all of `APPLE_CERTIFICATE`,
`APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_API_KEY`,
`APPLE_API_ISSUER` and `APPLE_API_KEY_P8_BASE64`. Never commit certificate or
API private-key material. See the
[Tauri macOS signing guide](https://tauri.app/distribute/sign/macos/).

A release starts with a maintainer-pushed `v*` tag.
`.github/workflows/release.yml` then:

1. checks that the tag matches every version, and runs the frontend and Rust
   checks, including strict Clippy and RustSec;
2. builds macOS arm64 and x64, Windows x64, and Linux x64, with SHA-256 files
   and GitHub build provenance;
3. creates or updates a **draft** GitHub Release.

Without the Apple secrets, the tag still builds Windows and Linux, macOS is
built as a development artifact, and the draft step fails on purpose. The
maintainer reviews the artifacts, checksums, notes and platform evidence, and
publishes the draft by hand. Nothing is published automatically.

## Status

- No tag has been pushed and no release exists.
- The Apple signing secrets are not configured, so signing, notarization and
  Gatekeeper installation are untested.
- Windows and Linux installers have not been installed on a real machine.
- The gates in [ROADMAP.md](ROADMAP.md) for #28, #54, #99 and #100 are open.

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
