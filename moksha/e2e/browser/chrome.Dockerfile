FROM debian:trixie-slim

# Branded Chrome ignores `--load-extension`; Chrome for Testing accepts it.
ARG CHROME_VERSION=159.0.8154.112
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates curl ffmpeg fonts-dejavu-core unzip xdotool xvfb \
    && case "$(dpkg --print-architecture)" in \
        amd64) platform=linux64 ;; \
        arm64) platform=linux-arm64 ;; \
        *) echo "No Chrome build for $(dpkg --print-architecture)" >&2; exit 1 ;; \
    esac \
    && for part in chrome chromedriver; do \
        curl -fsSL -o /tmp/part.zip "https://storage.googleapis.com/chrome-for-testing-public/${CHROME_VERSION}/$platform/$part-$platform.zip" \
        && unzip -q /tmp/part.zip -d /opt \
        && mv "/opt/$part-$platform" "/opt/$part" \
        && rm /tmp/part.zip || exit 1; \
    done \
    && xargs -a /opt/chrome/deb.deps -d '\n' apt-get satisfy -y --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*

COPY entrypoint.sh /usr/local/bin/moksha-e2e-browser
LABEL org.eigenwallet.moksha-test="chrome"

ENTRYPOINT ["/usr/local/bin/moksha-e2e-browser"]
