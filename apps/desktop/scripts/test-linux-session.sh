#!/usr/bin/env bash
# Check notifications and stored secrets against real D-Bus sessions. The
# normal test run skips these tests because they need services of their own.
#
# Needs: dbus, gnome-keyring, python3-dbusmock
set -euo pipefail

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
export XDG_DATA_HOME="$work/data" XDG_RUNTIME_DIR="$work/runtime"
mkdir -p "$XDG_DATA_HOME" "$XDG_RUNTIME_DIR"
chmod 700 "$XDG_RUNTIME_DIR"

cd "$(dirname "$0")/../src-tauri"
cargo test --lib --locked --no-run

check() {
  echo "== $1"
  cargo test --lib --locked -- --ignored --exact "$1" | tee "$work/log"
  grep -q '^test result: ok. 1 passed' "$work/log"
}
export -f check
export work

# A bus that can start no service: every call must fail with an error.
cat > "$work/empty-bus.conf" <<XML
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
  "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <listen>unix:tmpdir=$work</listen>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
XML
timeout 120 dbus-run-session --config-file="$work/empty-bus.conf" -- bash -euo pipefail -c '
  check credentials::linux_tests::a_missing_secret_service_is_an_error
  check notifications::tests::a_missing_notification_server_is_an_error
'

# shellcheck disable=SC2016 # expanded by the inner shell
timeout 120 dbus-run-session -- bash -euo pipefail -c '
  gnome-keyring-daemon --components=secrets --daemonize --unlock <<< "test" > /dev/null
  check credentials::linux_tests::secret_service_keeps_replaces_and_deletes_one_secret
'

# shellcheck disable=SC2016 # expanded by the inner shell
timeout 120 dbus-run-session -- bash -euo pipefail -c '
  python3 -m dbusmock --template notification_daemon > "$work/notifications" &
  gdbus wait --session --timeout 20 org.freedesktop.Notifications
  check notifications::tests::session_bus_accepts_a_notification
  grep -q "Notify .*FrilDay" "$work/notifications"
'
echo "Linux session checks passed"
