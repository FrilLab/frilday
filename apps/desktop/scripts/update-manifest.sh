#!/usr/bin/env bash
# Run on the draft-release runner. Verify the signed files against the same
# public key embedded in the applications before exposing their URLs.
set -euo pipefail
cd "${1:?expected a release assets folder}"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
printf '%s' "$FRILDAY_UPDATER_PUBLIC_KEY" | base64 --decode > "$tmp/key.pub"
checksums=(latest.json)
add_platform() {
  local platform="$1" asset="FrilDay_${VERSION}_$2"
  test -s "$asset"
  base64 --decode < "$asset.sig" > "$tmp/signature"
  minisign -V -q -p "$tmp/key.pub" -m "$asset" -x "$tmp/signature"
  grep '^trusted comment:' "$tmp/signature" | tr '\t' '\n' | grep -Fx "version:$VERSION" >/dev/null
  checksums+=("$asset" "$asset.sig")
  jq -n --arg key "$platform" --arg signature "$(cat "$asset.sig")" \
    --arg url "https://github.com/FrilLab/frilday/releases/download/v$VERSION/$asset" \
    '{($key): {url: $url, signature: $signature}}' >> "$tmp/platforms"
}

add_platform darwin-aarch64 aarch64.app.tar.gz
add_platform darwin-x86_64 x64.app.tar.gz
add_platform windows-x86_64 x64-setup.exe
add_platform linux-x86_64-appimage amd64.AppImage
add_platform linux-x86_64-deb amd64.deb
jq -s --arg version "$VERSION" '{version: $version, platforms: add}' "$tmp/platforms" > latest.json
sha256sum -- "${checksums[@]}" > SHA256SUMS-updater.txt
