#!/usr/bin/env bash
# Inspect the actual packages without installing them on the runner.
set -euo pipefail
bundle="${1:?expected the Tauri bundle directory}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
dpkg-deb --extract "$bundle"/deb/*.deb "$tmp/deb"
image=$(realpath "$bundle"/appimage/*.AppImage)
(cd "$tmp" && "$image" --appimage-extract >/dev/null)
for root in "$tmp/deb" "$tmp/squashfs-root"; do
  launcher="$root/usr/share/applications/FrilDay.desktop"
  grep -Fxq 'Name=FrilDay' "$launcher"
  grep -Eq '^Categories=[^;[:space:]]+' "$launcher"
  grep -Fxq 'Icon=frilday-desktop' "$launcher"
  test -x "$root/usr/bin/frilday-desktop"
  for size in 32 48 64 128 512; do
    test -s "$root/usr/share/icons/hicolor/${size}x${size}/apps/frilday-desktop.png"
  done
done
test -s "$tmp/squashfs-root/.DirIcon"
