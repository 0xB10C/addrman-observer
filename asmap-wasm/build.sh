#!/bin/sh
# Builds the WebAssembly module into the given directory (relative to this
# directory), by default ../www/asmap, where the frontend loads it from.
#
# Requires cargo with the wasm32-unknown-unknown target and wasm-bindgen in
# the version pinned in Cargo.toml. With nix, run it in `nix-shell` in this
# directory. The module isn't optimized further with wasm-opt: almost all of
# it is the embedded AS names, and wasm-opt only made it 0.5% smaller.
set -eu
cd "$(dirname "$0")"
out="${1:-../www/asmap}"

cargo build --locked --release --target wasm32-unknown-unknown

wasm-bindgen \
  --target web \
  --no-typescript \
  --out-dir "$out" \
  target/wasm32-unknown-unknown/release/asmap_wasm.wasm

echo "built $out/asmap_wasm_bg.wasm ($(wc -c < "$out/asmap_wasm_bg.wasm") bytes)"
