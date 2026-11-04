# STL.Hub app image: Next.js standalone server + the OpenSCAD CLI it shells out to.
#
# Debian rather than Alpine on purpose: OpenSCAD is packaged for Debian, and
# better-sqlite3's prebuilds cover linux-x64 (glibc) without a node-gyp toolchain.

FROM node:22-bookworm-slim AS deps
WORKDIR /app
# better-sqlite3's install script is `node-gyp rebuild`. This image ships npm 10,
# which runs it unconditionally — unlike npm 12 on a dev machine, which blocks it
# and falls back to the package's own prebuilt binding. So the toolchain has to be
# here or `npm ci` fails. It stays in this stage; the runner never sees it.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        python3 \
        make \
        g++ \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY tools/minimatch-compat ./tools/minimatch-compat
RUN npm ci

FROM node:22-bookworm-slim AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:22-bookworm-slim AS runner
WORKDIR /app

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    STORAGE_ROOT=/data \
    DISPLAY=:99

# openscad renders both the STL and the PNG preview. The STL path is headless,
# but the PNG path needs an X display — hence xvfb, started by the entrypoint.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        openscad \
        xvfb \
        x11-utils \
        ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Next's standalone output already contains the pruned node_modules it needs.
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public

COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh \
    && groupadd -g 10001 app \
    && useradd -u 10001 -g app -m -s /usr/sbin/nologin app \
    && mkdir -p /data \
    && chown -R app:app /data /app

USER 10001:10001
EXPOSE 3000

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "server.js"]
