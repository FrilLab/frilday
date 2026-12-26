#!/usr/bin/env bash
# Build an ad-hoc signed macOS app and DMG for personal use and testing.
#
# The result is NOT a release: it has no Developer ID and is not notarized, and
# its file name says so. Signed releases come from .github/workflows/release.yml.
#
# usage: scripts/build-macos-dev.sh [aarch64-apple-darwin|x86_64-apple-darwin]
#        OUT_DIR=<folder> changes where the DMG goes (default: target/dev-artifacts)
set -euo pipefail

[[ "$(uname -s)" == Darwin ]] || { echo "This script needs macOS." >&2; exit 1; }

desktop_dir="$(cd "$(dirname "$0")/.." && pwd)"
root_dir="$(cd "$desktop_dir/../.." && pwd)"
target="${1:-aarch64-apple-darwin}"
case "$target" in
  aarch64-apple-darwin) arch=aarch64 ;;
  x86_64-apple-darwin) arch=x64 ;;
  *) echo "Unsupported target: $target" >&2; exit 1 ;;
esac

cd "$desktop_dir"
version="$(bun -e 'console.log(require("./src-tauri/tauri.conf.json").version)')"
revision="$(git -C "$root_dir" rev-parse --short=7 HEAD)"
[[ -z "$(git -C "$root_dir" status --porcelain)" ]] || revision="$revision.modified"

# An ad-hoc identity seals the bundle, so the calendar entitlement applies.
env -u APPLE_CERTIFICATE -u APPLE_CERTIFICATE_PASSWORD -u APPLE_API_KEY -u APPLE_API_ISSUER \
  APPLE_SIGNING_IDENTITY=- bunx tauri build --target "$target" --bundles app

target_dir="${CARGO_TARGET_DIR:-$root_dir/target}"
app="$target_dir/$target/release/bundle/macos/FrilDay.app"
codesign --verify --deep --strict "$app"

out_dir="${OUT_DIR:-$root_dir/target/dev-artifacts}"
mkdir -p "$out_dir"
name="FrilDay_${version}-dev.${revision}_${arch}.dmg"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
cp -R "$app" "$stage/FrilDay.app"
ln -s /Applications "$stage/Applications"
hdiutil create -quiet -volname "FrilDay (development)" -srcfolder "$stage" -ov -format UDZO "$out_dir/$name"
hdiutil verify -quiet "$out_dir/$name"
(cd "$out_dir" && shasum -a 256 "$name" > "$name.sha256")

echo "Development build, ad-hoc signed and not notarized:"
echo "  $out_dir/$name"
