#!/usr/bin/env bash
# Build the Rust vault for the PWA. Needs the wasm32-unknown-unknown target and
# a wasm-bindgen CLI matching the version in Cargo.lock.
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
target_dir="${CARGO_TARGET_DIR:-$root/target}"

CARGO_PROFILE_RELEASE_OPT_LEVEL=s \
CARGO_PROFILE_RELEASE_LTO=true \
CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1 \
CARGO_PROFILE_RELEASE_PANIC=abort \
  cargo build --manifest-path "$root/crates/frilday-web/Cargo.toml" \
  --release --locked --target wasm32-unknown-unknown

wasm-bindgen --target web --no-typescript \
  --out-dir "$root/apps/desktop/web/wasm" \
  "$target_dir/wasm32-unknown-unknown/release/frilday_web.wasm"
