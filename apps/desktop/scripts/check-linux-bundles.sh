#!/usr/bin/env bash
# Inspect the actual packages without installing them on the runner.
set -euo pipefail
bundle="${1:?expected the Tauri bundle directory}"
icons="$(cd "$(dirname "$0")/../src-tauri/icons" && pwd)"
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
  theme="$root/usr/share/icons/hicolor"
  for size in 32 48 64 128 256 512; do
    source_icon="${size}x${size}.png"
    if [[ "$size" = 512 ]]; then source_icon=icon.png; fi
    cmp "$icons/$source_icon" "$theme/${size}x${size}/apps/frilday-desktop.png"
  done
  cmp "$icons/frilday-app-icon.svg" "$theme/scalable/apps/frilday-desktop.svg"
done
# The AppImage file manager icon is selected separately by linuxdeploy.
appdir="$tmp/squashfs-root"
cmp "$icons/frilday-app-icon.svg" "$appdir/frilday-desktop.svg"
cmp -s "$icons/frilday-app-icon.svg" "$appdir/.DirIcon" || cmp "$icons/icon.png" "$appdir/.DirIcon"
