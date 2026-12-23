FROM rust:1-alpine AS builder

WORKDIR /app
RUN apk add musl-dev

COPY proxy ./proxy/

RUN cargo install --locked --path proxy

# The WebAssembly module for the AS lookups of the frontend, and the latest
# asmap of bitcoin-core/asmap-data, at the time the image is built.
FROM rust:1-alpine AS asmap-builder

WORKDIR /app
RUN apk add musl-dev curl
RUN rustup target add wasm32-unknown-unknown

COPY asmap-wasm ./asmap-wasm/

RUN ./asmap-wasm/install-wasm-bindgen.sh \
  && ./asmap-wasm/build.sh /app/asmap \
  && curl -sSfL -o /app/asmap/latest_asmap.dat https://raw.githubusercontent.com/bitcoin-core/asmap-data/main/latest_asmap.dat

FROM alpine:3
WORKDIR /app

COPY --from=builder /usr/local/cargo/bin/proxy /usr/local/bin/
COPY www ./www/
COPY --from=asmap-builder /app/asmap ./www/asmap/

CMD ["/usr/local/bin/proxy"]
