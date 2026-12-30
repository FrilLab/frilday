#!/usr/bin/env bash
# Both local DMGs and signed release archives use the same bundle metadata.
set -euo pipefail
target="${1:?expected a Rust macOS target}"
case "$target" in
  aarch64-apple-darwin) minimum=11.0 ;;
  x86_64-apple-darwin) minimum=10.13 ;;
  *) echo "Unsupported macOS target: $target" >&2; exit 1 ;;
esac
config=$(printf '{"bundle":{"macOS":{"minimumSystemVersion":"%s"}}}' "$minimum")
bunx tauri build --target "$target" --bundles app --config "$config"

app="${CARGO_TARGET_DIR:-../../target}/$target/release/bundle/macos/FrilDay.app"
plist="$app/Contents/Info.plist"
test "$(plutil -extract CFBundleIdentifier raw "$plist")" = com.frillab.frilday
test "$(plutil -extract LSMinimumSystemVersion raw "$plist")" = "$minimum"
icon="$(plutil -extract CFBundleIconFile raw "$plist")"
cmp src-tauri/icons/icon.icns "$app/Contents/Resources/$icon"
codesign --verify --deep --strict "$app"
