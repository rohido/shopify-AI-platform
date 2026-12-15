# syntax=docker/dockerfile:1
# The server as three images from one build (DECISIONS D-077):
#   --target api      the API                          (node dist/main.js)
#   --target worker   queue workers, with Chromium     (node dist/worker.js; WORKER_QUEUES selects queues)
#   --target migrate  `prisma migrate deploy`, run once before a new version starts
# Workers need the browser for more than the UI queues: a store behind a password is unlocked in it.

ARG NODE_VERSION=26
ARG PNPM_VERSION=11.22.0

FROM node:${NODE_VERSION}-trixie-slim AS node

# ---------- build ----------

FROM node AS build
ARG PNPM_VERSION
RUN npm install -g pnpm@${PNPM_VERSION} && npm cache clean --force
WORKDIR /repo
# Prisma's config requires a URL even for `generate`; no connection is made at build time.
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build
# Manifests first: dependencies are installed again only when one of them changes.
COPY pnpm-lock.yaml pnpm-workspace.yaml .pnpmfile.cjs package.json tsconfig.base.json ./
COPY --parents packages/*/package.json apps/server/package.json ./
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter "@qa/server..."
COPY packages packages
COPY apps/server apps/server
RUN pnpm --filter "@qa/server..." build
# A folder that runs on its own: compiled code and production dependencies.
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm --filter @qa/server deploy --prod --legacy /out
# What nothing loads at run time: types, source maps and manuals of dependencies, and Prisma's query
# compilers for other databases (70 MB). Licences stay.
RUN find /out/node_modules -type f \
      \( -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' -o -name '*.map' -o -name '*.md' \) \
      ! -iname 'licen[cs]e*' -delete \
    && find /out/node_modules/.pnpm/@prisma+client@*/ -type f -name 'query_compiler_*' \
      ! -name 'query_compiler_fast_bg.postgresql.*mjs' -delete

# ---------- migrate ----------

FROM node AS migrate
ENV NODE_ENV=production
WORKDIR /migrate
COPY --from=build /repo/apps/server/package.json /tmp/server.json
# Only Prisma's CLI, in the version the server was built with.
RUN npm install --no-audit --no-fund \
      "prisma@$(node -p "require('/tmp/server.json').devDependencies.prisma")" \
    && npm cache clean --force
COPY apps/server/prisma.config.ts ./
COPY apps/server/prisma prisma
USER node
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]

# ---------- worker ----------

FROM node AS chromium
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/browsers
COPY packages/browser/package.json /tmp/browser.json
# Chromium's headless shell, the ffmpeg that records journeys, the libraries and fonts they need, and
# an init that reaps the browser's processes. Rebuilt only when Playwright's version changes.
RUN apt-get update \
    && apt-get install -y --no-install-recommends tini \
    && npx --yes "playwright-core@$(node -p "require('/tmp/browser.json').dependencies['playwright-core']")" \
      install --with-deps chromium-headless-shell ffmpeg \
    && rm -rf /var/lib/apt/lists/* /root/.npm /tmp/*

FROM chromium AS worker
ENV NODE_ENV=production
# Where a volume for the stored files goes (ARTIFACTS_DIR): it takes over who owns the folder.
RUN mkdir /data && chown node:node /data
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
ENTRYPOINT ["tini", "--"]
CMD ["node", "--enable-source-maps", "dist/worker.js"]

# ---------- api (the default) ----------

FROM node AS api
ENV NODE_ENV=production
RUN mkdir /data && chown node:node /data
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 4000
CMD ["node", "--enable-source-maps", "dist/main.js"]
