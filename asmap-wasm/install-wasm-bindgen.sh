#!/bin/sh
# Downloads the prebuilt wasm-bindgen CLI of the version that Cargo.toml pins
# from its GitHub release, checks its SHA-256 hash and installs it into the
# given directory, by default /usr/local/bin. Used by the workflows and the
# Dockerfile. When wasm-bindgen is updated in Cargo.toml, update the version
# and hashes here too: the CLI must have the same version as the crate.
set -eu
cd "$(dirname "$0")"
dest="${1:-/usr/local/bin}"

version=0.2.130
case "$(uname -m)" in
  x86_64) sha256=9687f3bb551b9f66f37ed32a40d7913a00f7962db653054e56857bc306c3227f ;;
  aarch64) sha256=99ffc93ce80081b91632e2b539b782821a8f3439ab0fddc645287462b2f55d3d ;;
  *) echo "no prebuilt wasm-bindgen for $(uname -m)" >&2; exit 1 ;;
esac

locked="$(grep -A1 '^name = "wasm-bindgen"$' Cargo.lock | sed -n 's/^version = "\(.*\)"$/\1/p')"
if [ "$locked" != "$version" ]; then
  echo "Cargo.lock has wasm-bindgen $locked, but this script installs $version: update it" >&2
  exit 1
fi

name="wasm-bindgen-$version-$(uname -m)-unknown-linux-musl"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl -sSfL -o "$tmp/$name.tar.gz" \
  "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/$version/$name.tar.gz"
echo "$sha256  $tmp/$name.tar.gz" | sha256sum -c -
tar -xzf "$tmp/$name.tar.gz" -C "$tmp"
mkdir -p "$dest"
cp "$tmp/$name/wasm-bindgen" "$dest/"
"$dest/wasm-bindgen" --version
