#!/usr/bin/env bash
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export VERSION=1.2.3
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""
bunx tauri signer generate --ci -w "$tmp/test.key" >/dev/null
FRILDAY_UPDATER_PUBLIC_KEY="$(cat "$tmp/test.key.pub")"
export FRILDAY_UPDATER_PUBLIC_KEY
sign() {
  bunx tauri signer sign --private-key-path "$tmp/test.key" --app-version "$1" "$2" >/dev/null
}
for suffix in aarch64.app.tar.gz x64.app.tar.gz x64-setup.exe amd64.AppImage amd64.deb; do
  file="$tmp/FrilDay_${VERSION}_$suffix"
  echo "$suffix" > "$file"
  sign "$VERSION" "$file"
done
echo unrelated > "$tmp/unrelated.sig"
bash scripts/update-manifest.sh "$tmp"
(
  cd "$tmp"
  sha256sum -c SHA256SUMS-updater.txt
  # Each URL must have both its exact payload and its signature covered.
  jq -r '"latest.json", (.platforms[].url | split("/") | last | ., . + ".sig")' latest.json | sort > expected
  awk '{print $2}' SHA256SUMS-updater.txt | sort > listed
  diff -u expected listed
)
jq -e '.platforms | length == 5 and has("linux-x86_64-deb") and has("linux-x86_64-appimage")' "$tmp/latest.json"
echo changed >> "$file"
if (cd "$tmp" && sha256sum -c SHA256SUMS-updater.txt) >/dev/null 2>&1; then exit 1; fi
if bash scripts/update-manifest.sh "$tmp" 2>/dev/null; then exit 1; fi
sign 1.2.2 "$file"
if bash scripts/update-manifest.sh "$tmp" 2>/dev/null; then exit 1; fi
