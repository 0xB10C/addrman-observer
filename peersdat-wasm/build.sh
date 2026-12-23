#!/bin/sh
# Builds the WebAssembly module into the given directory (relative to this
# directory), by default ../www/peersdat, where the frontend loads it from.
#
# Requires cargo with the wasm32-unknown-unknown target and wasm-bindgen in
# the version pinned in Cargo.toml, the same as for asmap-wasm, which
# ../asmap-wasm/install-wasm-bindgen.sh installs. With nix, run it in
# `nix-shell` in this directory.
set -eu
cd "$(dirname "$0")"
out="${1:-../www/peersdat}"

cargo build --locked --release --target wasm32-unknown-unknown

wasm-bindgen \
  --target web \
  --no-typescript \
  --out-dir "$out" \
  target/wasm32-unknown-unknown/release/peersdat_wasm.wasm

echo "built $out/peersdat_wasm_bg.wasm ($(wc -c < "$out/peersdat_wasm_bg.wasm") bytes)"
