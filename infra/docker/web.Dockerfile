# syntax=docker/dockerfile:1.7
# Next.js standalone server. API_URL is baked into the /api rewrite at build time and has no
# default (the build fails without it); in production the load balancer usually routes /api/* to
# the API service directly.
#   docker build -f infra/docker/web.Dockerfile --build-arg API_URL=http://api:4000 -t qa-web .

ARG NODE_VERSION=26

FROM node:${NODE_VERSION}-alpine AS base
RUN npm install -g pnpm@11.22.0 && npm cache clean --force
WORKDIR /repo

FROM base AS build
ARG API_URL
ENV API_URL=${API_URL} NEXT_TELEMETRY_DISABLED=1
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter "@qa/web..."
COPY packages/core packages/core
COPY apps/web apps/web
RUN pnpm --filter @qa/core build && pnpm --filter @qa/web build

FROM node:${NODE_VERSION}-alpine AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
