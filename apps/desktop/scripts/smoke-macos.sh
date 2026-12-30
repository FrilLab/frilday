#!/usr/bin/env bash
# Exercise the copy a user would drag out of the disk image.
set -euo pipefail
case "${1:-}" in
  aarch64-apple-darwin) arch=arm64 ;;
  x86_64-apple-darwin) arch=x86_64 ;;
  *) echo "Expected a macOS Rust target" >&2; exit 1 ;;
esac
[[ $# == 2 && -f "$2" ]] || { echo "Expected exactly one DMG" >&2; exit 1; }
scripts="$(cd "$(dirname "$0")" && pwd)"
stage="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/FrilDay-install.XXXXXX")"
mounted=false
cleanup() {
  if $mounted; then
    hdiutil detach -quiet "$stage/volume" || return 1
  fi
  rm -rf "$stage"
}
trap cleanup EXIT
mkdir "$stage/volume" "$stage/Installed Apps"
hdiutil attach -readonly -nobrowse -quiet -mountpoint "$stage/volume" "$2"
mounted=true
test "$(readlink "$stage/volume/Applications")" = /Applications
app="$stage/Installed Apps/FrilDay.app"
ditto "$stage/volume/FrilDay.app" "$app"
hdiutil detach -quiet "$stage/volume"
mounted=false

codesign --verify --deep --strict "$app"
plist="$app/Contents/Info.plist"
exe="$app/Contents/MacOS/$(plutil -extract CFBundleExecutable raw "$plist")"
test "$(lipo -archs "$exe")" = "$arch"
icon="$(plutil -extract CFBundleIconFile raw "$plist")"
cmp "$scripts/../src-tauri/icons/icon.icns" "$app/Contents/Resources/$icon"
python3 "$scripts/smoke-package.py" "$exe"
