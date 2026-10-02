FROM rust:1.97.1-bookworm@sha256:14bc9c5966e7b3a385794b3d5389a8765668342025fbcc7b2e3d2866ac4bd8c3 AS builder

WORKDIR /build
COPY . .
ENV CARGO_BUILD_JOBS=2
RUN cargo build --locked --release --package moksha-sync-server

FROM debian:bookworm-slim@sha256:88200866dfff7ea7f5cbcb6ec7c8a701889efe6fe859fe64d6990e4b07ea4171 AS runner

COPY --from=builder /build/target/release/moksha-sync-server /usr/local/bin/moksha-sync-server

VOLUME ["/data"]
EXPOSE 8110
ENTRYPOINT ["moksha-sync-server"]
