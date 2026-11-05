FROM debian:trixie-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates curl ffmpeg firefox-esr fonts-dejavu-core xvfb \
    && rm -rf /var/lib/apt/lists/*

ARG GECKODRIVER_VERSION=0.36.0
RUN case "$(dpkg --print-architecture)" in \
        amd64) asset=linux64 ;; \
        arm64) asset=linux-aarch64 ;; \
        *) echo "No geckodriver build for $(dpkg --print-architecture)" >&2; exit 1 ;; \
    esac \
    && curl -fsSL "https://github.com/mozilla/geckodriver/releases/download/v${GECKODRIVER_VERSION}/geckodriver-v${GECKODRIVER_VERSION}-${asset}.tar.gz" \
        | tar -xz -C /usr/local/bin geckodriver

COPY entrypoint.sh /usr/local/bin/moksha-e2e-firefox
LABEL org.eigenwallet.moksha-test="firefox"

ENTRYPOINT ["/usr/local/bin/moksha-e2e-firefox"]
