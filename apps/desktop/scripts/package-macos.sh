#!/usr/bin/env bash
# Both local DMGs and signed release archives use the same bundle metadata.
set -euo pipefail
target="${1:?expected a Rust macOS target}"
case "$target" in
  aarch64-apple-darwin|x86_64-apple-darwin) ;;
  *) echo "Unsupported macOS target: $target" >&2; exit 1 ;;
esac
# Both builds need a WebKit version capable of the app's CSS. Safari 16.4
# is available from Big Sur, including on Intel Macs.
minimum="$(plutil -extract bundle.macOS.minimumSystemVersion raw src-tauri/tauri.conf.json)"
MACOSX_DEPLOYMENT_TARGET="$minimum" bunx tauri build --target "$target" --bundles app

app="${CARGO_TARGET_DIR:-../../target}/$target/release/bundle/macos/FrilDay.app"
plist="$app/Contents/Info.plist"
test "$(plutil -extract CFBundleIdentifier raw "$plist")" = com.frillab.frilday
test "$(plutil -extract LSMinimumSystemVersion raw "$plist")" = "$minimum"
executable="$(plutil -extract CFBundleExecutable raw "$plist")"
actual="$(otool -l "$app/Contents/MacOS/$executable" | awk '$1 == "minos" {print $2}')"
test "$actual" = "$minimum" || { echo "Expected a macOS $minimum executable, got $actual" >&2; exit 1; }
icon="$(plutil -extract CFBundleIconFile raw "$plist")"
cmp src-tauri/icons/icon.icns "$app/Contents/Resources/$icon"
codesign --verify --deep --strict "$app"
