# Website QA Intelligence

Shopify-first **Store Quality & Intelligence Platform**: connect a store, run an audit, and get
evidence-backed findings across five modules — **UI, UX, SEO, Content & Store Data, Security** —
with scores, history and reports. Built as a modular monolith so other ecommerce platforms can be
added through adapters later.

- **Progress & next steps:** [`docs/PLAN.md`](docs/PLAN.md) (single source of truth)
- **Why things are the way they are:** [`docs/DECISIONS.md`](docs/DECISIONS.md)
- **Engineering rules:** [`CLAUDE.md`](CLAUDE.md)
- **Guides:** [using it](docs/USER-GUIDE.md) · [administering it](docs/ADMIN-GUIDE.md) ·
  [installing and updating it](docs/DEPLOYMENT.md) · [API reference](docs/API.md)
- **Client spec (PRD):** [`../requirements.md`](../requirements.md)

## Stack

Node 26 · pnpm 11 · Turborepo · TypeScript 7 (strict, ESM) · Biome · Vitest 5 ·
NestJS 12 · Prisma 7 + PostgreSQL 18 · BullMQ 6 + Valkey 9 ·
Next.js 16 + React 19 + Tailwind 4 + shadcn/ui · TanStack Query · Zod 4

## Quick start

Prerequisites: Node 26 (`.nvmrc`), pnpm 11, Docker.

```bash
docker compose up -d                                # Postgres :5433, Valkey :6380 (+ qa_test DB)
pnpm install
cp apps/server/.env.example apps/server/.env         # API + worker settings
cp apps/web/.env.example apps/web/.env               # API_URL (+ E2E settings)
pnpm db:migrate                                     # apply migrations to the dev database
pnpm dev                                            # web :3000 · api :4000 · worker
```

Open http://localhost:3000, create an account, add a project and start an audit — the run flows
through the real queue pipeline and its progress streams live.

Addresses, origins and ports have no defaults in code: each app reads them from its own `.env`
(or the environment) and refuses to start without them. To serve the web app on another port, run
`PORT=3100 pnpm --filter @qa/web dev` and set the API's `WEB_ORIGIN` to match.

## Local demo store

Audits crawl real storefronts. To develop without touching anyone's store, run the bundled
Shopify-like fixture and route a demo hostname to it (development only — refused in production).
Each demo server reads its host and port from its package's `.env` (copy the `.env.example` next
to it); the values below are the examples':

```bash
cp packages/crawler/.env.example packages/crawler/.env   # DEMO_STORE_HOST, DEMO_STORE_PORT
pnpm --filter @qa/crawler fixture                        # serves http://demo-store.com on port 4500
# apps/server/.env
CRAWLER_HOST_OVERRIDES=demo-store.com=127.0.0.1:4500
```

Then create a project for `http://demo-store.com` and start an audit.

Browser checks (UI/UX) need Chromium once: `pnpm --filter @qa/browser install-browser`. A styled
demo storefront with seeded layout defects runs with `pnpm --filter @qa/browser shop`
(`DEMO_SHOP_HOST` / `DEMO_SHOP_PORT` in `packages/browser/.env`; map `demo-shop.com=127.0.0.1:4700`
in `CRAWLER_HOST_OVERRIDES`, then create a project for `http://demo-shop.com`).

To try the Shopify integration without a real store, run the mock Admin API too:

```bash
cp packages/shopify/.env.example packages/shopify/.env   # MOCK_SHOP_DOMAIN, MOCK_SHOP_PORT
pnpm --filter @qa/shopify mock                           # demo-store.myshopify.com on port 4600
# apps/server/.env (development only — both are refused in production)
CRAWLER_HOST_OVERRIDES=demo-store.com=127.0.0.1:4500,demo-store.myshopify.com=127.0.0.1:4600
SHOPIFY_INSECURE_HTTP=true
```

Open the project's **Store** tab, choose **Access token**, and use `demo-store` with the token the
mock prints. The mock catalogue contains deliberate data problems for the content audits.

To try the Figma design comparison without a Figma account, run the mock Figma API:

```bash
cp packages/figma/.env.example packages/figma/.env       # MOCK_FIGMA_HOST, MOCK_FIGMA_PORT
pnpm --filter @qa/figma mock                             # figma.local on port 4650
# apps/server/.env (development only)
FIGMA_API_URL=http://figma.local
CRAWLER_HOST_OVERRIDES=…,figma.local=127.0.0.1:4650
```

Open a project's **Design** tab, connect Figma with the token the mock prints and add the file link
it prints; its frames show up to choose from.

## Commands

| Command           | What it does                                                             |
| ----------------- | ------------------------------------------------------------------------ |
| `pnpm dev`        | Watch-builds packages and runs web, API and worker                       |
| `pnpm check`      | Biome (lint + format) → typecheck → all tests. Must pass before merging  |
| `pnpm build`      | Production builds of every package/app                                   |
| `pnpm test`       | Unit tests + API integration tests (against `qa_test`, never the dev DB) |
| `pnpm format`     | Auto-fix formatting and safe lint issues                                 |
| `pnpm docs:api`   | Write the API reference (`docs/API.md`, `docs/openapi.json`) from code   |
| `pnpm db:migrate` | Create/apply Prisma migrations (dev)                                     |
| `pnpm db:studio`  | Browse the dev database                                                  |

## Repository layout

```
apps/
  web/          Next.js dashboard (App Router). Calls the API same-origin via /api/v1 rewrites.
  server/       NestJS backend — two processes from one codebase:
                  src/main.ts    HTTP API
                  src/worker.ts  BullMQ workers (WORKER_QUEUES picks which queues to consume)
packages/
  core/         Shared contracts: enums, zod schemas, queue payloads, API response types
  ai/           OpenAI-compatible AI client (Model Studio): structured answers, sized requests
infra/docker/   Dockerfiles (server image runs API or worker; web is a Next standalone server)
infra/server/   The platform on one Linux server: Compose file, Caddy, backups and the `qa` script
docs/           PLAN.md, DECISIONS.md, guides, SHOPIFY-APP-STORE.md (what a listing would take)
```

## How an audit runs

```
POST /api/v1/projects/:id/test-runs → test_run + outbox row (one transaction)
  → outbox dispatcher → orchestrator `run.start`
  → BullMQ flow: one job per module (CONTENT fans out into 6) → `run.finalize`
  → COMPLETED | PARTIAL | FAILED, progress pushed over Valkey pub/sub → SSE → browser
```

Module engines arrive phase by phase (see the plan); until then their jobs finish as `SKIPPED`.

## Running it on a server

[`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md): one ordinary Linux server, `./qa setup` and `./qa update` in
`infra/server`.

## Docker

```bash
docker build -f infra/docker/server.Dockerfile --target api -t qa-api .          # 120 MB compressed
docker build -f infra/docker/server.Dockerfile --target worker -t qa-worker .    # with Chromium, 365 MB
docker build -f infra/docker/server.Dockerfile --target migrate -t qa-migrate .  # run once per release
docker build -f infra/docker/web.Dockerfile --build-arg API_URL=http://api:4000 -t qa-web .
```

The images run as the non-root `node` user and stop cleanly on SIGTERM. Configuration is
environment-only (see `apps/server/.env.example`); the API and workers refuse to start with an
invalid one. `NODE_ENV=development` doesn't work in an image (its pretty logs are a dev dependency).
The web image needs `--build-arg API_URL=…` (no default; the build fails without it).

## Performance checks

The SEO module measures one page per key template with PageSpeed Insights and the Chrome UX Report.
Both need one free Google Cloud API key: create a project, enable "PageSpeed Insights API" and "Chrome
UX Report API", create an API key (no billing needed) and set `PAGESPEED_API_KEY` in
`apps/server/.env`.

Without the key, and for password-protected stores, the worker runs Lighthouse itself (the same
mobile lab settings, no real-user data) through an egress proxy that only reaches public addresses.
It needs the headless shell (`pnpm --filter @qa/browser install-browser`); set `LOCAL_LIGHTHOUSE=false`
to skip performance instead.

## AI analysis

AI features (Phase 12) use Qwen on Alibaba Cloud Model Studio through its OpenAI-compatible API
(DECISIONS D-026). Create an API key in Model Studio's international (Singapore) console and set
`AI_API_KEY` in `apps/server/.env`; the other `AI_*` settings in `.env.example` have working defaults.
Without a key the platform runs without AI. Every request is metered against the audit's and the
workspace's monthly budget (`AI_AUDIT_BUDGET_USD`, `AI_ORG_MONTHLY_BUDGET_USD`; admins can set their
workspace's own on the **Settings** page, which shows this month's usage), unchanged content is
answered from a cache, and email addresses, phone numbers and credentials are masked before anything
is sent. Tests never reach a real provider: they use the mock in `@qa/ai/testing`.

To compare models on content quality (P12-05), run the eval against the configured provider; it
sends about 120 small requests per model (a fraction of a cent on `qwen3.7-flash`):

```bash
pnpm --filter @qa/server build
pnpm --filter @qa/server ai:eval -- --models qwen3.7-flash,qwen3.8-flash --out ai-eval.json
```

It prints precision, recall, false alarms on clean texts and the projected cost of an audit for each
model, against the quality bar in DECISIONS D-064.

## Plans and usage

What a workspace may use depends on its plan (DECISIONS D-073). `INTERNAL`, the default, has no
limits; `FREE`, `STARTER`, `PRO` and `AGENCY` are built in. Settings shows a workspace's plan and this
month's use.

- `DEFAULT_PLAN` sets the plan of workspaces without one of their own: a public launch uses `FREE`.
- `PLANS` changes a built-in plan in part or adds a new one, as JSON (`null` means no limit):
  `PLANS={"FREE":{"pagesPerAudit":100}}`.
- `plan:set` puts a workspace on a plan, by the slug Settings shows; without arguments it lists the
  plans:

```bash
pnpm --filter @qa/server build
pnpm --filter @qa/server plan:set my-workspace-k3x9 PRO      # or DEFAULT to go back
```

### Selling plans

With a Stripe account, owners buy, change and cancel their workspace's plan in Settings (DECISIONS
D-079). Without the keys nothing is offered.

1. In Stripe, create a product per plan with a monthly and/or a yearly price.
2. Set these for the API **and** the workers (they end the subscriptions of erased workspaces):

   ```bash
   DEFAULT_PLAN=FREE          # what a workspace falls back to; it must have limits
   STRIPE_SECRET_KEY=…        # a restricted key will do: write Customers, Checkout Sessions,
                              # Subscriptions and Customer portal, read Prices
   STRIPE_WEBHOOK_SECRET=…    # of the endpoint in step 3
   STRIPE_PRICES={"STARTER":{"month":"price_…"},"PRO":{"month":"price_…","year":"price_…"}}
   BILLING_TRIAL_DAYS=14      # optional: the first subscription starts free
   STRIPE_TAX=true            # optional: after setting up Stripe Tax
   ```

3. Add a webhook endpoint at `<PUBLIC_URL>/api/v1/webhooks/stripe` with the events
   `checkout.session.completed`, `checkout.session.async_payment_succeeded` and
   `customer.subscription.created`, `.updated`, `.deleted`, `.paused` and `.resumed`.
4. In the customer portal's settings allow switching between these products, cancelling at the end of
   the period, updating payment methods and seeing invoices.
5. Let Stripe cancel a subscription after the last failed retry: until then the plan stays.

To change a price, create the new one in Stripe and put it first, keeping the old one:
`"month":["price_new","price_old"]`. New customers pay the first; those on the old price keep their
plan.

## Connecting client stores

A client's store connects through an app made for it in Shopify's Dev Dashboard (D-027). Shopify lets
that app's tokens work only from the addresses on its **IP allowlist**, and requires a list for every
app installed on another organization's store (from 2027-01-01 also for older apps). Set the addresses
this server's requests leave from, and the connect form tells people what to add:

```bash
OUTBOUND_ADDRESSES=203.0.113.7,198.51.100.0/24   # IPs or CIDR ranges
```

On a developer's machine that is the office or home connection's public address.

## Stored files

Page copies, screenshots, recordings and PDF reports go to the folder `ARTIFACTS_DIR`. When more than one
server needs them, any storage that speaks S3 can hold them (MinIO, Cloudflare R2, Hetzner…), in a private
bucket:

```bash
ARTIFACTS_DRIVER=s3
S3_ENDPOINT=…            # address of the storage
S3_BUCKET=…
S3_REGION=…              # what the storage calls its region
AWS_ACCESS_KEY_ID=…      # its keys, under the names every S3 client knows
AWS_SECRET_ACCESS_KEY=…
```

## How long things are kept

A nightly job on the `maintenance` queue (so one worker must consume it) erases what was deleted and
ages evidence:

| Setting                    | Default | What it covers                                                                                                 |
| -------------------------- | ------- | -------------------------------------------------------------------------------------------------------------- |
| `ERASURE_GRACE_DAYS`       | 14      | Deleted projects and workspaces, and the data of a store whose app is gone, until they are erased (30 at most) |
| `EVIDENCE_RETENTION_DAYS`  | 180     | Screenshots, recordings, reports and page details of audits; scores and issues stay                            |
| `PAGE_COPY_RETENTION_DAYS` | 14      | Copies of crawled pages                                                                                        |

Admins restore a deleted project from the Projects page. A deleted workspace comes back with
`pnpm --filter @qa/server workspace:restore <slug>` (without a slug it lists them).

## Operating the platform

```bash
pnpm --filter @qa/server operator:set you@example.com on   # you need an account first
```

Operators see the **Operations** page (queues, workers, failed jobs). They get an email when jobs fail, when
jobs wait too long (`ALERT_QUEUE_WAIT_MINUTES`), when the disk fills up (`ALERT_DISK_FREE_PERCENT`) and
when `BACKUP_DIR` has no database dump of the last day. `/api/v1/health/platform` answers 503 with the same
reasons, for an uptime monitor. With `SENTRY_DSN` set, unexpected errors of the API, workers and web app
also go to Sentry, or to anything that takes its reports (GlitchTip…). Logs are JSON lines on stdout;
`DEPLOYMENT_NAME` and `RELEASE` mark them.

## Email

The API and worker send email through the SMTP server of any mail provider:
`SMTP_URL=smtps://user:password@smtp.example.com:465`, or `smtp://…:587` with STARTTLS. Production needs it.
Without it, in development, every message is written to `MAIL_DIR` (`apps/server/.data/mail`, one `.json` +
`.html` per email — open the HTML to see invitations and audit notifications). `MAIL_FROM` is always
required. Every attempt is logged in the `email_messages` table.

## Testing

Integration tests boot the real NestJS app against `TEST_DATABASE_URL` / `TEST_REDIS_URL`. The
suite applies migrations with `prisma migrate deploy` and truncates tables between tests, and it
refuses to run against any database whose name doesn't contain `test`.

## End-to-end smoke tests

With the local stack running (web app, API, worker and the demo storefront from
`pnpm --filter @qa/browser shop`, mapped with `CRAWLER_HOST_OVERRIDES`) and the `E2E_*` settings
in `apps/web/.env` (see `apps/web/.env.example`; no defaults, the suite stops if one is missing):

```bash
pnpm --filter @qa/web e2e     # register → project → audit → live completion, roles, 390 px, dark mode,
                              # schedule + notifications, invite → sign up from the link → join
```

| Variable        | What it is                                                                      |
| --------------- | ------------------------------------------------------------------------------- |
| `E2E_BASE_URL`  | The web app under test; the API's `WEB_ORIGIN` must be the same origin          |
| `E2E_STORE_URL` | The store the suite audits (its host mapped to the demo storefront)             |
| `E2E_PASSWORD`  | Password of the throwaway accounts the suite registers (10+ characters)         |
| `E2E_MAIL_DIR`  | The API's `MAIL_DIR`, relative to `apps/web`; invitation links are read from it |

The suite is not part of `pnpm check` because it needs live servers.
