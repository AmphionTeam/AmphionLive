FROM node:24-bookworm-slim@sha256:c86ecead9e55a5210ac1727de38a4ca840bf03dcaf34dc9749addbf383b1920c
RUN sed -i 's|http://deb.debian.org/debian|http://mirrors.cloud.tencent.com/debian|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::Retries=1 -o Acquire::https::Timeout=30 update \
    && apt-get install -y --no-install-recommends git python3 ca-certificates ripgrep tini bubblewrap \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/livecode
COPY runtime/package.json runtime/package-lock.json /opt/livecode/
RUN npm ci --omit=dev --legacy-peer-deps --no-audit --no-fund
COPY worker.mjs bridge.mjs policy.mjs agent-policy.json /opt/livecode/
RUN mkdir -p /run/livecode && ln -s /run/livecode/workspace /workspace
ENV HOME=/tmp NODE_ENV=production
WORKDIR /tmp
USER 1000:1000
ENTRYPOINT ["node", "/opt/livecode/worker.mjs"]
