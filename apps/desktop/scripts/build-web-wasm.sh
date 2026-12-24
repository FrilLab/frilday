#!/usr/bin/env bash
# Build the Rust vault for the PWA. Needs the wasm32-unknown-unknown target and
# a wasm-bindgen CLI matching the version in Cargo.lock.
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
target_dir="${CARGO_TARGET_DIR:-$root/target}"

# Print the problem and the exact command that fixes it.
need() {
  printf '%s Run:\n\n  %s\n\n' "$1" "$2" >&2
  exit 1
}

command -v cargo >/dev/null || need 'Rust is not installed.' \
  "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh"

# Ask rustc, so toolchains installed without rustup work too.
if [[ ! -d "$(rustc --print target-libdir --target wasm32-unknown-unknown 2>/dev/null)" ]]; then
  need 'The wasm32-unknown-unknown target is not installed.' \
    'rustup target add wasm32-unknown-unknown'
fi

# The CLI refuses output of another version, but only after a full build.
locked="$(awk '/^name = "wasm-bindgen"$/ { getline; gsub(/[^0-9.]/, ""); print; exit }' "$root/Cargo.lock")"
[[ -n "$locked" ]] || { echo 'Cargo.lock has no wasm-bindgen version.' >&2; exit 1; }
install="cargo install wasm-bindgen-cli --version $locked --locked --force"
command -v wasm-bindgen >/dev/null || need 'The wasm-bindgen CLI is not installed.' "$install"
installed="$(wasm-bindgen --version | awk '{ print $2 }')"
[[ "$installed" == "$locked" ]] ||
  need "wasm-bindgen $installed is installed, but Cargo.lock uses $locked." "$install"

CARGO_PROFILE_RELEASE_OPT_LEVEL=s \
CARGO_PROFILE_RELEASE_LTO=true \
CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1 \
CARGO_PROFILE_RELEASE_PANIC=abort \
  cargo build --manifest-path "$root/crates/frilday-web/Cargo.toml" \
  --release --locked --target wasm32-unknown-unknown

wasm-bindgen --target web --no-typescript \
  --out-dir "$root/apps/desktop/web/wasm" \
  "$target_dir/wasm32-unknown-unknown/release/frilday_web.wasm"
