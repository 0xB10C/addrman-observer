FROM rust:1-alpine AS builder

WORKDIR /app
RUN apk add musl-dev

COPY proxy ./proxy/

RUN cargo install --locked --path proxy

FROM alpine:3
WORKDIR /app

COPY --from=builder /usr/local/cargo/bin/proxy /usr/local/bin/
COPY www ./www/

CMD ["/usr/local/bin/proxy"]
