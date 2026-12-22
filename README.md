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
