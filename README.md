# addrman-observer

Bitcoin Core IP address manager visualization

## Docker

A Docker image is published as `b10c/addrman-observer`. It reads its
configuration from `/app/config.toml` (or the path in `CONFIG_FILE`). Start
from [`proxy/config.toml`](proxy/config.toml), but listen on all interfaces
and point `www_path` to the bundled frontend:

```toml
address = "0.0.0.0:24822"
www_path = "/app/www"
```

```
docker run -p 24822:24822 -v $PWD/config.toml:/app/config.toml:ro b10c/addrman-observer
```

If you use `rpc_cookie_file`, mount the cookie file into the container too.

## AS lookups

The frontend can look up the AS (autonomous system) number, name and
country of the addresses with a WebAssembly module built from
[`asmap-wasm`](asmap-wasm) and the latest asmap of
[bitcoin-core/asmap-data](https://github.com/bitcoin-core/asmap-data). Both
are loaded from `www/asmap/`. They aren't committed: the Pages workflow and
the Docker image build the module and download the asmap. To build them for
a local checkout, run the following with
[rustup](https://rustup.rs) or in `nix-shell` in `asmap-wasm/`:

```
rustup target add wasm32-unknown-unknown         # not needed in nix-shell
./asmap-wasm/install-wasm-bindgen.sh ~/.local/bin # not needed in nix-shell
./asmap-wasm/build.sh
curl -sSfL -o www/asmap/latest_asmap.dat https://raw.githubusercontent.com/bitcoin-core/asmap-data/main/latest_asmap.dat
```

Without them, the frontend works as before, but can't look up AS names.

The frontend only downloads the module (4.5 MB, mostly AS names) and the
asmap (1.6 MB) when you click "Look up ASes". Then the AS names and countries
are shown in the tooltip. If the loaded addrman data has no AS numbers
(`mapped_as`), as the node doesn't use an asmap, they are looked up in the
latest asmap.
