# syntax=docker/dockerfile:1.7
# One image for the API and every worker pool (PRD §9.4) — only the command differs:
#   docker build -f infra/docker/server.Dockerfile -t qa-server .
#   docker run qa-server                      → API      (node dist/main.js)
#   docker run qa-server node dist/worker.js  → workers  (WORKER_QUEUES selects queues)
#   docker build --target migrate -t qa-migrate .  → one-off `prisma migrate deploy`

ARG NODE_VERSION=26

FROM node:${NODE_VERSION}-alpine AS base
RUN npm install -g pnpm@11.22.0 && npm cache clean --force
WORKDIR /repo

FROM base AS build
# Prisma's config requires a URL even for `generate`; no connection is made at build time.
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY apps/server/package.json apps/server/
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter "@qa/server..."
COPY packages/core packages/core
COPY apps/server apps/server
RUN pnpm --filter @qa/core build && pnpm --filter @qa/server build
# Self-contained production bundle: package files + pruned prod node_modules (incl. @qa/core).
RUN pnpm --filter @qa/server deploy --prod --legacy /out

FROM build AS migrate
WORKDIR /repo/apps/server
CMD ["pnpm", "exec", "prisma", "migrate", "deploy"]

FROM node:${NODE_VERSION}-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 4000
CMD ["node", "dist/main.js"]
