# syntax=docker/dockerfile:1.7
#
# n8n built from THIS repository, for the EGEN platform. Nothing is pulled from n8nio images:
#   server : the n8n server + editor, built like scripts/build-n8n.mjs does (pnpm install, turbo build, pruned
#          production deploy), native addons compiled here, on the public Node Alpine image.
#   edge   : nginx in front of it; serves the EGEN declaration and carries the embedding headers.
#
#   docker build -f deploy/egen/Dockerfile --target server -t egen-n8n-server .
#   docker build -f deploy/egen/Dockerfile --target edge -t egen-n8n-edge .
#
# Versions follow the tree: Node from docker/docker-bake.hcl (NODE_VERSION), pnpm from package.json (packageManager).
ARG NODE_VERSION=26.14.0
ARG ALPINE_VERSION=3.24
ARG PNPM_VERSION=12.4.2
ARG NGINX_VERSION=1.31-alpine

# ---------------------------------------------------------------- build
FROM node:${NODE_VERSION}-alpine${ALPINE_VERSION} AS build
ARG PNPM_VERSION
# The editor build needs a large heap (see packages/frontend/editor-ui build script): give the Docker host >= 8 GB.
ENV NODE_OPTIONS=--max-old-space-size=8192 \
    CI=true \
    PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN apk add --no-cache python3 make g++ git libc6-compat librdkafka-dev \
 && npm install -g pnpm@${PNPM_VERSION}
WORKDIR /src
# The pnpm store is a BuildKit cache mount: a network reset (or a source change) never refetches what is cached.
COPY . .
RUN --mount=type=cache,id=egen-n8n-pnpm,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store \
 && pnpm install --frozen-lockfile
# scripts/build-n8n.mjs runs its commands through zx, which needs bash (Alpine ships only busybox sh). Own layer, so the
# install above stays cached.
RUN apk add --no-cache bash
# install + build + pruned production deploy into /src/compiled (the script's own steps).
RUN --mount=type=cache,id=egen-n8n-pnpm,target=/pnpm/store \
    node scripts/build-n8n.mjs

# ---------------------------------------------------------------- native addons
# Same three rebuilds as docker/images/n8n/Dockerfile, against the Node we ship.
FROM build AS native-builder
ENV NODE_GYP=/usr/local/lib/node_modules/npm/node_modules/node-gyp/bin/node-gyp.js
RUN set -eu; \
    cd /src/compiled/node_modules/.pnpm; \
    d=$(echo isolated-vm@*/node_modules/isolated-vm); \
    mkdir -p /build/isolated-vm && cp -RL "$d"/. /build/isolated-vm/; \
    cd /build/isolated-vm && rm -rf prebuilds && node "$NODE_GYP" rebuild --release -j max
RUN set -eu; \
    cd /src/compiled/node_modules/.pnpm; \
    mkdir -p /build/node_modules; \
    for p in sqlite3@*/node_modules/node-addon-api sqlite3@*/node_modules/tar sqlite3@*/node_modules/sqlite3 \
             tar@*/node_modules/@isaacs/fs-minipass tar@*/node_modules/chownr tar@*/node_modules/minipass \
             tar@*/node_modules/minizlib tar@*/node_modules/yallist; do \
      for src in $p; do \
        rel="${src#*/node_modules/}"; mkdir -p "/build/node_modules/$(dirname "$rel")"; \
        cp -RL "$src" "/build/node_modules/$rel"; \
      done; \
    done; \
    cd /build/node_modules/sqlite3 && node "$NODE_GYP" rebuild --release
# Confluent has no prebuild for this Node: compile it against the system librdkafka.
RUN set -eu; \
    cd /src/compiled/node_modules/.pnpm; \
    d=$(echo @confluentinc+kafka-javascript@*/node_modules); \
    mkdir -p /build/node_modules/@confluentinc && cp -RL "$d/nan" /build/node_modules/nan \
 && cp -RL "$d/@confluentinc/kafka-javascript" /build/node_modules/@confluentinc/kafka-javascript; \
    cd /build/node_modules/@confluentinc/kafka-javascript && BUILD_LIBRDKAFKA=0 node "$NODE_GYP" rebuild --release

# ---------------------------------------------------------------- server
FROM node:${NODE_VERSION}-alpine${ALPINE_VERSION} AS server
ARG N8N_VERSION=egen
ENV NODE_ENV=production \
    N8N_RELEASE_TYPE=dev \
    SHELL=/bin/sh \
    MAGICK_CODER_STABILITY=PRIMARY \
    NODE_PATH=/usr/local/lib/node_modules
# What docker/images/n8n-base/Dockerfile installs at runtime (no compiler, no fonts pack: add them if you need them).
RUN apk add --no-cache busybox-binsh tini tzdata ca-certificates libc6-compat librdkafka openssh graphicsmagick \
 && for coder in msl mvg pcd svg url; do \
      rm -f /usr/lib/GraphicsMagick-*/modules-*/coders/$coder.la /usr/lib/GraphicsMagick-*/modules-*/coders/$coder.so; \
    done
WORKDIR /home/node
COPY --from=build --chown=node:node /src/compiled /usr/local/lib/node_modules/n8n
COPY --from=build /src/docker/images/n8n/docker-entrypoint.sh /docker-entrypoint.sh
# Destinations are pnpm symlinks: copy through them (the module would not load otherwise).
COPY --from=native-builder /build/node_modules/sqlite3/build/Release/node_sqlite3.node \
     /usr/local/lib/node_modules/n8n/node_modules/sqlite3/build/Release/node_sqlite3.node
COPY --from=native-builder /build/isolated-vm/build/Release/isolated_vm.node \
     /usr/local/lib/node_modules/n8n/node_modules/isolated-vm/build/Release/isolated_vm.node
COPY --from=native-builder /build/node_modules/@confluentinc/kafka-javascript/build/Release/confluent-kafka-javascript.node /tmp/
RUN set -eu; \
    N8N=/usr/local/lib/node_modules/n8n; \
    kafka=$(echo "$N8N"/node_modules/.pnpm/@confluentinc+kafka-javascript@*/node_modules/@confluentinc/kafka-javascript); \
    install -D /tmp/confluent-kafka-javascript.node "$kafka/build/Release/confluent-kafka-javascript.node"; \
    rm -rf "$N8N"/node_modules/.pnpm/isolated-vm@*/node_modules/isolated-vm/prebuilds; \
    chmod 0755 /docker-entrypoint.sh; \
    ln -s "$N8N/bin/n8n" /usr/local/bin/n8n; \
    mkdir -p /home/node/.n8n; \
    chown -R node:node /home/node; \
    rm -rf /root/.npm /tmp/*
EXPOSE 5678/tcp
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=5 \
  CMD wget -qO- http://127.0.0.1:5678/healthz/readiness >/dev/null || exit 1
ENTRYPOINT ["tini", "--", "/docker-entrypoint.sh"]
LABEL org.opencontainers.image.title="egen-n8n" \
      org.opencontainers.image.source="https://github.com/amourgit/egen-n8n-workflow" \
      org.opencontainers.image.licenses="SEE LICENSE IN LICENSE.md" \
      org.opencontainers.image.version=${N8N_VERSION}

# ---------------------------------------------------------------- edge
FROM nginx:${NGINX_VERSION} AS edge
COPY deploy/egen/edge/nginx.conf /etc/nginx/conf.d/default.conf
COPY deploy/egen/edge/embed.conf.default /etc/nginx/snippets/egen-embed.conf
COPY deploy/egen/edge/sso/ /usr/share/nginx/egen-sso/
COPY --chmod=755 deploy/egen/edge/egen-guard.sh /docker-entrypoint.d/45-egen-guard.sh
ENV EGEN_CORE_ROUTE=automations \
    EGEN_GUARD_DEFAULT_EXCLUDE="/form/ /form-test/ /form-waiting/ /oauth/ /mcp-oauth /rest/" \
    EGEN_GUARD_OUT=/usr/share/nginx/egen-sso/egen-guard.js
RUN /docker-entrypoint.d/45-egen-guard.sh
COPY deploy/egen/edge/egen-config.json.template /usr/share/egen/egen-config.json.template
COPY --chmod=755 deploy/egen/edge/40-egen-embed.sh /docker-entrypoint.d/40-egen-embed.sh
RUN mkdir -p /usr/share/nginx/egen \
 # The build fails here, not at first start, if the config (with embedding on) is not valid nginx.
 && EGEN_FRAME_ANCESTORS="https://core.example.org http://localhost:8080" EGEN_PUBLIC_URL="https://n8n.example.org" \
    /docker-entrypoint.d/40-egen-embed.sh \
 && nginx -t \
 && : > /etc/nginx/snippets/egen-embed.conf \
 && nginx -t \
 && rm -rf /usr/share/nginx/egen/*
EXPOSE 80
