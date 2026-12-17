# Decision Log

Short, dated records of decisions that shape the code. Add a new entry instead of rewriting an old
one; mark superseded entries. Format: context → decision → consequences.

---

## Product decisions (open questions from the PRD review)

### D-001 · Password-protected storefronts · 2026-11-26

**Context.** Development and staging Shopify stores usually sit behind the storefront password page;
an anonymous crawler only sees `/password`.
**Decision.** Projects get an optional _storefront password_, stored encrypted (same envelope
encryption as integration tokens, D-016) and never returned by the API. Before crawling, the crawler
detects the password page (redirect to `/password` or the password template), POSTs the Shopify
password form, and reuses the resulting `storefront_digest` session cookie for the whole run
(crawler, browser engine, link checks of internal URLs). Missing/wrong password fails the discovery
job fast with an actionable message instead of producing a misleading audit.
**Consequences.** PageSpeed Insights cannot reach such stores → performance falls back to local
Lighthouse (D-018).

### D-002 · Public URL audits and domain ownership · 2026-11-26

**Context.** A public-URL audit (no Shopify connection) means anyone could point the platform at any
website. Passive checks are harmless; heavier crawling and any active security testing require
consent from the site owner.
**Decision.** Three trust levels per project:

| Level                                                                                                 | How obtained                                                                                             | Allowed                                                                                                           |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `UNVERIFIED`                                                                                          | default                                                                                                  | passive checks only (SEO, UI/UX rendering, passive security), robots.txt respected, max 50 pages, low concurrency |
| `VERIFIED`                                                                                            | DNS TXT record `qa-verify=<token>` **or** connected Shopify store whose primary/myshopify domain matches | configured crawl limits, standard security checks                                                                 |
| `AUTHORIZED_ACTIVE`                                                                                   | verified **plus** explicit per-run consent ("I am authorized to test this site"), audit-logged           | non-destructive active security checks (Phase 11)                                                                 |
| SSRF protection applies at every level.                                                               |
| **Consequences.** DNS verification + trust level live on `projects`; the orchestrator enforces limits |
| server-side regardless of what the client requests.                                                   |

### D-003 · Pricing model · 2026-11-26 · _recommendation, to confirm with client_

**Decision.** Per-store subscription tiers with metered limits; an agency tier bundles many stores.
Indicative structure (prices to validate against the market):

| Tier                                                                                                    | Stores | Pages / audit | Audits  | Modules                           |
| ------------------------------------------------------------------------------------------------------- | ------ | ------------- | ------- | --------------------------------- |
| Free                                                                                                    | 1      | 50            | monthly | SEO + Security passive            |
| Starter                                                                                                 | 1      | 500           | weekly  | + Shopify data audit              |
| Pro                                                                                                     | 1      | 2,000         | daily   | + UI/UX, Figma, AI                |
| Agency                                                                                                  | 15+    | 2,000         | daily   | all + white-label PDF, team seats |
| We build **usage metering** (audits, pages crawled, browser minutes, AI tokens, stores) and             |
| **config-driven plan limits** (Phase 13) so the final prices can change without code changes.           |
| **Consequences.** Billing provider: Stripe for direct agency subscriptions; Shopify Billing API only if |
| the app is listed on the Shopify App Store (App Store apps must charge through Shopify).                |

### D-004 · AI provider and per-audit cost budget · 2026-11-26 · _model choice superseded by D-008, then D-026_

**Decision.** Claude via the official `@anthropic-ai/sdk` behind a small provider interface.

- Default model `claude-opus-5-5` ($4 / $20 per MTok), configurable with `AI_MODEL`.
- Deterministic engines first; AI only explains, groups, summarizes and recommends (PRD §13).
- Cost levers, in order: Message Batches API for all non-interactive analysis (−50%); prompt caching of
  stable instructions; content-hash cache so unchanged content is never re-analyzed; analyze only the
  top grouped findings and changed content; vision only on cropped diff regions; per-audit budget
  (default $1.00) and per-org monthly cap, hard-enforced; AI entirely optional (feature flag).
- Estimated AI cost per typical audit with the defaults above: **≈ $0.50–1.00** on Opus 5.5 via Batches.
  **Pending user decision.** Bulk per-item analysis (hundreds of product descriptions/articles) could run
  on `claude-haiku-5-5` ($0.10 / $0.50 per MTok), cutting that part ~40×. This trades quality for cost, so
  it's Aditya's call; until then everything uses the configured default model.

### D-005 · Shopify app distribution · 2026-11-26 · _connection modes and token rules updated by D-027_

**Decision.** The code implements the standard OAuth authorization-code flow (identical for custom,
unlisted and public distribution — distribution is a Partner/Dev Dashboard setting) **plus** a manual
Admin API access-token mode (merchant/agency-created custom app). Read-only scopes only
(`read_products`, `read_inventory`, `read_locations`, `read_content`, optional `read_themes`); no
customer/order scopes, so no protected-customer-data review is needed.
Go-to-market: internal agency phase → custom-distribution install links or manual tokens per client
store; SaaS phase → public App Store submission (mandatory compliance webhooks are built in Phase 3).
**Consequences.** Re-verify the then-current Shopify distribution/scope rules at the start of Phase 3
(P3-01) and record them here.

### D-006 · Figma frame mapping effort · 2026-11-26

**Decision.** Map at **template level** (page type × viewport), not per URL: Shopify renders all
products from the product template, so ~5 templates × 3 viewports ≈ 15 mappings cover a store.
Mappings are auto-suggested from frame names (home, product/PDP, collection/PLP, cart, blog, article,
page) and frame widths (≈1440 desktop, ≈768 tablet, ≈375–430 mobile); the user only confirms or
corrects. Manual reference-screenshot upload is the no-Figma alternative. Personal access token first;
Figma OAuth when going SaaS.

### D-007 · First delivery scope · 2026-11-26

**Decision.** All five modules are delivered, each complete, in the basic → advanced order of
`PLAN.md` (agreed with Aditya: "pehle jo easily ban sakta hai, phir advanced"). Each phase ends in a
demoable, tested increment.

### D-008 · AI models: cheapest-that-holds-quality, pluggable providers · 2026-11-26 · _provider and routing superseded by D-026_

**Context.** Aditya asked whether a cheap Chinese model could be used instead ("sasta aur best").
Prices compared on 2026-11-26, per 1M tokens input / output (Chinese model prices from third-party
aggregators — verify on official pages before committing; Claude prices from Anthropic's rate card):

| Model                              | Input  | Output      | Notes                                                             |
| ---------------------------------- | ------ | ----------- | ----------------------------------------------------------------- |
| Claude Haiku 5.5                   | $0.10  | $0.50       | Batch API −50% → $0.05 / $0.25; vision; strict structured outputs |
| Claude Opus 5.5                    | $4.00  | $20.00      | Batch → $2 / $10                                                  |
| DeepSeek V4.1 Flash                | $0.30  | $1.20       | peak; off-peak half; China-hosted API                             |
| Qwen 3.8 Flash                     | ~$0.15 | ~$0.47      | Alibaba Model Studio (Singapore region available)                 |
| GLM-5.3 Flash / MiniMax M3.1 Flash | ~$0.15 | ~$0.50–0.60 |                                                                   |
| Qwen3 32B on AWS Bedrock           | $0.20  | $0.78       | open weights, stays inside our AWS account                        |

Our heaviest AI job (content QA over ~500 products + 50 articles ≈ 0.9M input / 0.09M output tokens
per audit) costs ≈ **$0.07** on Haiku 5.5 Batch, ≈ $0.09–0.18 on Qwen Flash, ≈ $0.19–0.38 on DeepSeek
Flash. The workload is input-heavy, so the low input price decides; every option is cents per audit.

**Decision.**

1. Provider-agnostic AI layer with exactly two adapters: Anthropic (official SDK — prompt caching,
   Batches, strict structured outputs) and **OpenAI-compatible** (covers DeepSeek, Qwen, GLM, MiniMax,
   Kimi, OpenRouter, or a self-hosted vLLM serving open weights).
2. Per-task routing in config, no code change to switch:
   `bulk` (content QA, linking candidates) → `claude-haiku-5-5` via Batch;
   `summary` (executive summary, issue grouping, explanations — low volume, client-facing) →
   `claude-opus-5-5` via Batch; `vision` (cropped diff regions) → `claude-haiku-5-5`.
   Any task can point at a Chinese model instead.
3. Data-residency guard: prompts containing non-public Shopify Admin data (drafts, unpublished
   products, inventory) only go to providers flagged `residencyApproved` (default: Anthropic; Bedrock or
   Singapore-region Qwen if enabled). Public storefront content may use any enabled provider.
4. "Best" is measured, not assumed: Phase 12 ships a labelled eval (≈100 product descriptions + 20
   articles with known problems) scoring precision/recall and cost per audit for each candidate model;
   routing defaults are set from those results.

**Consequences.** Estimated AI cost ≈ **$0.15–0.25 per audit** (was $0.50–1.00). Switching providers is a
config change. AI code still lands in Phase 12, after the engines whose findings it explains.

---

## Engineering decisions

### D-010 · Stack (verified on npm, 2026-11-26)

Node 26 LTS · pnpm 11 · Turborepo 2.11 · TypeScript 7.0 (strict, ESM) · Biome 2.6 · Vitest 5 ·
NestJS 12 (ESM, Express 5 adapter, Standard Schema validation) · Zod 4 · Prisma 7.10 + `@prisma/adapter-pg`
· PostgreSQL 18 · Valkey 9 + BullMQ 6 · Next.js 16.4 + React 19.3 · Tailwind CSS 4.3 + shadcn/ui ·
TanStack Query 5 · Playwright 1.65 · Cheerio 1.2 · undici 8 · Sharp 0.35 · Pixelmatch 8 · Lighthouse 13
(+ puppeteer-core 25, its driver) · pino 10 · AI: Model Studio's OpenAI-compatible API (client picked in P12-01, see D-026).
Verified: Next 16.4.6 builds with TS 7.0.2; TS 7 emits decorator metadata for NestJS DI.
Prisma 8 is still RC (`8.0.0-rc.*`) → stay on 7.10 stable until 8.0 GA.

### D-011 · One backend app, two entrypoints (modular monolith)

`apps/server` is a NestJS app with `src/main.ts` (HTTP API) and `src/worker.ts` (BullMQ workers,
queues selected by `WORKER_QUEUES`). Same image, different command — exactly PRD §9.4. Feature modules
own their controller, service and processor. Pure engines live in `packages/*` so they are testable
without Nest and reusable for future platforms.

### D-012 · In-house crawler instead of Crawlee

We need per-hop redirect evidence (status of every hop), SSRF validation of the IP actually connected
to, DB-backed state per tenant, and polite single-domain crawling. Crawlee's strengths (proxy rotation,
browser fingerprinting, autoscaling) don't apply, and its auto-redirect handling hides hop statuses.
A focused crawler on undici + cheerio is less code than adapting Crawlee. Deviation from PRD §9.2.

### D-013 · Opaque DB sessions instead of JWT

Random 256-bit token in an httpOnly cookie, SHA-256 hash stored in `sessions`; sliding expiry;
`/auth/refresh` rotates the token. Instant revocation, no key management, nothing sensitive in the
browser. Satisfies the PRD auth endpoints.

### D-014 · Valkey instead of Redis

Protocol-compatible with BullMQ, BSD-licensed, and cheaper on AWS ElastiCache. Same client code.

### D-015 · Artifact storage drivers

Local filesystem driver in development, S3 in production, behind one small interface. No MinIO
container (licensing/distribution changes make it a poor default).

### D-016 · Envelope encryption for integration secrets

One master key (env in dev, KMS/Secrets Manager in prod); each token encrypted with AES-256-GCM and
stored in the DB with key id + nonce. Avoids $0.40/secret/month per connected store in Secrets
Manager while keeping tokens encrypted at rest, out of logs and away from the frontend.
Deviation from PRD §18.3 wording, same security goal.

### D-017 · Infrastructure in two stages · _replaced by D-083_

Starter: single ARM EC2 + Docker Compose (api, web, workers, Postgres or small RDS, Valkey) + S3 —
roughly $40–70/month. Scale: PRD target (ECS Fargate with Fargate Spot for retryable browser workers,
RDS, ElastiCache, ALB + WAF, CloudFront). Same container images; Terraform for both in Phase 13.
No AWS spend before it's needed.

### D-018 · Performance data source

PageSpeed Insights API (free) gives Lighthouse lab data **and** CrUX field data — the only way to report
INP, which lab tests can't measure. Local Lighthouse 13 is the fallback for password-protected or
otherwise unreachable stores (lab only; TBT as diagnostic).

### D-019 · Biome instead of ESLint + Prettier

One fast tool for lint + format across the monorepo; Next.js 16 no longer ships `next lint`.

### D-020 · Template sampling for browser work

Browser checks (UI, UX, performance) run on representative URLs per page type rather than every page.
Shopify renders pages from shared templates, so this keeps coverage while cutting browser minutes ~10×.

### D-021 · Naming

Repo folder `website-qa-intelligence` (PRD §10), package scope `@qa/*`, DB tables snake_case plural,
rule ids `module.area.check`.

### D-022 · Issues are verified only with proof

An open issue that a run didn't detect becomes VERIFIED only if its rule ran without error **and**
either re-evaluated that exact entity (rules report the entity keys they checked) or the crawl was
complete. Entities outside a page-capped crawl, errored rules and disabled rules never close issues.
A fixed/verified issue detected again is REOPENED; IGNORED stays ignored. Recording is idempotent
per run, so retried jobs never double-count occurrences.

### D-023 · Platform-aware security findings

A storefront served by Shopify (`x-shopid` / `powered-by: Shopify` headers or theme globals) can't
set its own response headers or platform cookies, so gaps there are INFO ("platform-managed"), not
merchant defects. Transport (HTTPS, redirect, certificate), mixed content, third-party scripts and
exposed secrets stay real findings. Headless/custom hosting is judged normally.

### D-024 · Crawl canonical targets, report each problem once

Like search engines, the crawler fetches internal canonical URLs (discovery source `CANONICAL`), so
"canonical points to an error page / redirect" works on real data. A URL reached _only_ as a
canonical target (no links, not in the sitemap) is reported through the canonical checks of the
pages declaring it — not again as a broken URL.

### D-025 · Rule configuration lives in the audit configuration

Per-project rule overrides (`enabled`, `severity`, `weight`, `options`) are part of
`AuditConfiguration.rules`, so every run snapshots the exact rule settings it used. Options are
validated by each rule's own zod schema at run time and fall back to defaults when invalid; the
settings UI with write-time validation is P6-08.

### D-026 · AI provider: Qwen on Alibaba Cloud Model Studio (Singapore) · 2026-11-30

**Context.** Aditya chose a Chinese model instead of Claude ("badhiya aur sasta, ek choose karo").
Prices verified 2026-11-30 on Alibaba Cloud's official Model Studio pages (International / Singapore
deployment; pages updated 13–27 Nov 2026), USD per 1M tokens:

| Model           | Input                                                | Output                | Notes                                                                                             |
| --------------- | ---------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------- |
| `qwen3.7-flash` | $0.03 (prompt ≤ 32K) · $0.10 (≤ 256K) · $0.20 (≤ 1M) | $0.13 · $0.40 · $0.80 | image + text + video input; structured outputs; function calling; 1M context; cached input $0.006 |
| `qwen3.8-flash` | $0.15                                                | $0.47                 | newer generation, same capabilities; cached input $0.016; batch unsupported in Singapore          |

DeepSeek V4.1 Flash: reported $0.30 / $1.20 peak, $0.15 / $0.60 off-peak (not confirmed on DeepSeek's
own page) and hosted in mainland China. GLM / MiniMax: prices not verified on official pages.

**Decision.**

1. One provider and one model for every AI task (content QA, linking suggestions, summaries and
   explanations, vision on cropped diff regions): **`qwen3.7-flash`** through Model Studio's
   OpenAI-compatible API on the international (Singapore) endpoint.
2. Every request stays under 32K tokens (one product, article or finding group per request), so all
   traffic bills at the lowest tier.
3. `qwen3.8-flash` is the in-family upgrade: if the P12-05 eval shows 3.7 missing too much, change the
   configured model — same key, same code.
4. Only the OpenAI-compatible adapter is built; DeepSeek, GLM, MiniMax or a self-hosted vLLM stay
   reachable through it by configuration. D-008's Anthropic adapter is dropped (no unused code).
5. Batch is not relied on (the model pages list it as unsupported or unclear in Singapore); the
   provider's implicit cache, our content-hash cache and hard budgets do the cost control.
6. Data: inference runs in Alibaba Cloud's international deployment (Singapore, `ap-southeast-1`).
   Before non-public Shopify Admin data (drafts, unpublished products, inventory) is sent, confirm
   Alibaba Cloud's data-processing terms (no training on API data, retention) — P12-02; list Alibaba
   Cloud as a sub-processor in the privacy policy (P13-06).

**Consequences.** Phase 12 needs an Alibaba Cloud Model Studio (international) API key instead of an
Anthropic key. Cost model (estimate, 2026-11-30 — replace with metered numbers once P12 runs):

- Assumptions: per product ≈ 1.4K input / 150 output tokens (instructions + content → JSON findings),
  per article ≈ 2.4K / 250, description rewrites for ~20% of products, linking ranks per article,
  grouping + explanations + executive summary per audit, ~10 diff crops + ~18 screenshots for vision;
  non-thinking mode (structured outputs require it); every request < 32K tokens; repeat audits
  re-analyze only changed content (~10% per week). Provider cache discounts not counted (upside).

| Store                         | Tokens, first audit (in / out) | First audit | Weekly repeat | Per month, weekly audits |
| ----------------------------- | ------------------------------ | ----------- | ------------- | ------------------------ |
| 500 products + 50 articles    | 1.07M / 0.14M                  | ≈ $0.05     | ≈ $0.008      | ≈ $0.03–0.21             |
| 5,000 products + 300 articles | 9.45M / 1.19M                  | ≈ $0.44     | ≈ $0.05       | ≈ $0.21–1.89             |

- Monthly range = change-only analysis vs. every audit fully re-analyzed. Fleet of 1,000 stores (80%
  typical, 20% large) ≈ $68–550 per month for AI; servers (D-017) remain the larger bill.
- Worst cases are bounded by hard caps (per audit, per org per month — P12-02); `qwen3.8-flash` would be
  ≈ 4.5× these AI figures.

### D-027 · Shopify connection, tokens and API (verified on shopify.dev, 2026-11-30)

P3-01 re-check of D-005 against Shopify's current docs. What changed and what we build:

- **API:** GraphQL Admin API only (REST is legacy). Pin **`2026-10`** (latest stable, accessible until
  2027-10-16; 2027-01 is the release candidate). Upgrade quarterly; a response `X-Shopify-API-Version`
  that differs from the request means Shopify fell forward — log it.
- **Admin-created custom apps can no longer be created.** Existing ones (now managed in the Dev
  Dashboard) keep their non-expiring Admin API tokens. New apps come from the Dev Dashboard or CLI.
- **Expiring offline tokens:** required for public apps and for every custom app created on or after
  2026-12-01. Authorization-code exchange sends `expiring=1`; the access token lives 3600 s, the refresh
  token 90 days. Refresh = `POST https://{shop}/admin/oauth/access_token` (form: `client_id`,
  `client_secret`, `grant_type=refresh_token`, `refresh_token`) → new access **and** refresh token
  (rotation). A `401 {"error":"invalid_request"}` is terminal → connection needs re-authorization.
  Transient failures retry with the same refresh token. **One refresh per store at a time**
  (distributed lock), never refresh and re-acquire concurrently.
- **Distribution:** custom distribution installs on one store or the stores of one Plus organization
  per app; installing one app on unrelated stores needs public distribution (App Store review).
- **Connection modes we support** (all tokens encrypted at rest, D-016):
  1. `OAUTH` — authorization code grant with expiring tokens, using either the platform's app (env
     `SHOPIFY_CLIENT_ID/SECRET`, public phase) or a per-project app's client ID/secret (agency phase:
     one Dev Dashboard app per client store, custom distribution).
  2. `CLIENT_CREDENTIALS` — app and store in the same Shopify organization (merchant- or agency-owned
     Dev Dashboard app): `grant_type=client_credentials` with that app's ID/secret, 24 h tokens re-minted
     on expiry, no refresh token. Merchant custom apps must enable bulk operations in the app's Dev
     Dashboard settings.
  3. `ACCESS_TOKEN` — an existing legacy admin-created custom app's non-expiring token, pasted once.
- **Scopes (read-only):** `read_products` (products, variants, collections, media), `read_inventory`,
  `read_locations`, `read_content` (blogs, articles, pages, redirects), `read_online_store_navigation`
  (menus, URL redirects), `read_publications` (sales-channel publication). Optional later: `read_themes`,
  `read_markets`. A granted `write_*` satisfies the matching `read_*`. No customer/order scopes.
- **Rate limits:** cost-based leaky bucket per app + store — 100 / 200 / 1,000 / 2,000 points/s for
  Standard / Advanced / Plus / Enterprise; throttle from `extensions.cost.throttleStatus`.
- **Bulk operations:** `bulkOperationRunQuery` (≥ 1 and ≤ 5 connections, nesting ≤ 2 levels) with
  `groupObjects: true` (each child line directly follows its parent, so the sync streams one parent at a
  time with flat memory) → poll `bulkOperation(id:)` → stream the JSONL at `url` (expires after 7 days).
- **Collections model changed in 2026-07:** membership comes from `Collection.sources` (typed
  conditions, manual selections, sub-collections); `ruleSet` is deprecated but still served in 2026-10.
  Phase 3 stores memberships (the facts audits need) plus the legacy `ruleSet` as raw metadata; the
  smart-collection evaluator (P8-02) must use `sources`.
- **Sync model:** a full sync runs at connect, on "Sync now" and as an audit stage (so every audit records
  its snapshot time); webhooks schedule an incremental sync per 30 s window (`updated_at` filter with a
  5-minute overlap; inventory filters its levels, since a quantity change need not touch the item) and
  apply deletes directly. Syncs of one project are serialized with a Valkey lock (overlapping full
  syncs raced on upserts/pruning); a full sync prunes rows not written since it started, and only when
  no line failed validation. Legacy-token connections get no webhooks (no app secret to verify them).
- **Validator note:** the Shopify schema validator lists `read_orders`/`read_files`/`read_themes` for
  product `media` because the `Media` interface spans other owners, and `read_markets_home` for the
  inventory export; we request only the scopes above and confirm on a dev store during Phase 3
  acceptance (P3-11).
- **Webhooks:** subscribed per shop with `webhookSubscriptionCreate` after connecting (works for every
  mode); HMAC = base64 HMAC-SHA256 of the raw body with the app's client secret
  (`X-Shopify-Hmac-SHA256`), constant-time compare, invalid → 401, deduplicate by delivery id. The three
  mandatory compliance topics (`customers/data_request`, `customers/redact`, `shop/redact`) are app
  configuration (Dev Dashboard / `shopify.app.toml`), not API subscriptions — our endpoint handles them.

### D-028 · Content & Store Data engine (Phase 4) · 2026-11-30

- **Five sub-module jobs, one module.** `product-audit`, `inventory-audit`, `collection-audit`,
  `blog-audit` and `media-audit` (PRD §14 queues) each run their rule pack on the synced snapshot
  and fail independently. The issue recorder is job-aware: it replaces only its own rules'
  executions, stores each execution's score weight, and rebuilds the CONTENT module summary from
  every job recorded so far (runs record one at a time under a per-run advisory lock), so the module
  score is always the aggregate. Each job keeps its own sub-module score for the dashboard.
- **Fresh data only.** Content jobs read the snapshot of the audit's own sync; if that sync failed
  they skip (never judge stale data). Without a crawl, CONTENT still runs on a synced store and the
  run ends PARTIAL. A store snapshot is complete, so issues of deleted records verify as fixed.
- **What is judged.** Live products (ACTIVE + UNLISTED); duplicate SKU/barcode checks also include
  drafts (not archived). Store-wide observations that would be noise per record (untracked
  inventory, non-taxable products, unpublished collections, products in no collection, stock
  uneven across locations) are one store-level finding with a list. "Where applicable" checks
  (missing barcode, missing tags) are opt-in (`defaultEnabled: false`). Tax findings are
  configuration observations, never compliance claims; product tax overrides aren't readable with
  read-only scopes.
- **Evidence.** Every record finding carries a `record` evidence item (source, platform id, key
  fields, admin deep link built by the platform adapter); issue titles name the record.
- **Pure rules.** Descriptions and article bodies are reduced to `HtmlFacts` (text, words,
  headings, images, links) by the crawler's fragment extractor while loading; rules stay parser- and
  I/O-free. Image file sizes come from HEAD requests to the platform's own CDN only
  (`cdn.shopify.com`, ≤ 200 per audit, SSRF-guarded fetcher).
- **Settings.** Rule overrides (D-025) are edited per project; options are validated against the
  rule's own schema and invalid values are rejected (400) instead of silently falling back.
- **Exports.** CSV downloads stream page by page; text cells that a spreadsheet would execute
  (`= + - @`) are prefixed to block CSV injection.
- **Deferred to P8:** the "variant without image" check needs `ProductVariant.media`, a third
  bulk-connection level (`ProductVariant.image` is deprecated); evaluating smart-collection
  conditions is P8-02.

### D-029 · Browser engine (Phase 5) · 2026-11-30 · _network path superseded by D-046_

- **Chromium never touches the network.** Every request of a page (documents, scripts, images,
  XHR) is intercepted and served through the same SSRF-guarded fetcher as the crawler; only the
  store's hosts and Shopify's asset CDN are allowed, websockets and service workers are blocked.
  Redirects are followed inside the guard hop by hop (allow-list and safety checks on every hop):
  Chromium follows a fulfilled 3xx by itself, outside the interception, so it never receives one.
  Trade-off: third-party widgets (reviews, chat, analytics) don't render in audits; findings are
  about the store's own theme, and the request log shows what was blocked.
- **Isolation and determinism.** One Chromium per worker, a fresh context per page or test,
  reduced motion, animations frozen, fonts awaited, lazy content scrolled in, popups dismissed,
  dynamic regions (carousels, timers, iframes, video) masked. Browser work runs on sampled
  templates (D-020): home, cart, search and up to N pages per template, capped per audit.
- **Measure in the page, judge in the engine.** An in-page probe records layout facts (overflow,
  covered controls by hit-testing, clipped text, mobile tap targets/text size, image natural vs
  rendered size); pure UI rules decide. Screenshots are stored as WebP at device resolution but
  sized in CSS px, the space element boxes are measured in.
- **Visual regression** compares against an accepted baseline per page × viewport (the first
  capture), WebP to WebP so identical pages compare equal; changes stay flagged until fixed or
  accepted as the new baseline.
- **UX tests verify outcomes** (PRD §4.7): add to cart is judged by `/cart.js`, checkout by the
  checkout redirect — a successful click is never enough. Safety: POSTs only to cart endpoints,
  checkout/payment never loaded, carts emptied afterwards, one test at a time per store.
- **E2E smoke suite** for the web app runs against a live local stack (`pnpm --filter @qa/web
  e2e`), outside `pnpm check`, reusing the engine's headless shell.

### D-030 · Schedules, email and invitations (Phase 6) · 2026-11-30

- **Schedules live in BullMQ.** A project's schedule (weekly on a weekday or monthly on day 1–28,
  at a full hour, UTC) is stored in `audit_schedules` and mirrored into a BullMQ job scheduler
  (`schedule__<projectId>`), so audits fire with nobody signed in and survive restarts. A firing
  creates the run through `TestRunsService.create` like a member would (outbox, one active run per
  project) with `trigger = SCHEDULE`; a slot that finds an audit running is skipped and noted in
  `lastError`, and schedules of archived or deleted projects remove themselves on their next firing.
- **Email has two drivers behind one interface:** `file` (development and tests; each message is
  written to `MAIL_DIR`) and Amazon SES v2 (production; standard AWS credential chain). Every
  attempt is logged in `email_messages`; failures are rethrown so queue jobs retry them. Templates
  are inline-styled HTML with a text part, every value escaped, subjects forced onto one line.
- **Notifications are a job per finished audit,** queued by the orchestrator when a run reaches
  COMPLETED/PARTIAL/FAILED (job id per run). A completion summary and a new-critical-issues alert
  are configured per project; recipients are any addresses (agencies notify clients who have no
  account), at most 20, de-duplicated, and only their count reaches the audit log. A retried job
  never re-sends what it already sent: sent kinds are stored on the job (`job.updateData`).
- **Invitations replace "add an existing account" in the UI.** A 256-bit single-use token (only its
  SHA-256 hash is stored), valid 7 days, bound to the invited address: accepting requires signing in
  with that email. A new invitation for the same address revokes the pending one; admins can revoke;
  owners are made by promotion, never invited. The preview is public and returns the same 404 for
  unknown, used and revoked tokens. The direct add-member API stays as an admin API (and test
  fixture). Non-members calling an organization's routes get 403 (OrgGuard), foreign resource ids 404.

### D-031 · Structured data checks (Phase 7) · 2026-11-30

- **One normalized model for both formats.** JSON-LD (arrays, `@graph`, WebPage `mainEntity` and
  `breadcrumb`) and microdata (converted to the same node shape) become typed Product, Breadcrumb,
  Article and Organization items on the page snapshot. A ProductGroup's variants are folded into its
  offers (current Shopify themes). Values stay as written so format checks can judge them.
- **Only pages indexed as themselves are judged** (no noindex, canonical self), so collection-scoped
  and `?variant=` URLs don't repeat their canonical's findings; snapshots captured before P7-01 are
  skipped, never reported as "missing".
- **Cross-check with the store admin only on fresh data:** the catalogue must come from a store sync
  that completed in the same audit. Offers are matched to variants by the storefront variant id
  (derived by the platform adapter, so the engine stays platform-neutral), then by SKU, then by the
  only variant; unmatched offers and price ranges are compared with the variant prices. Offers in
  another currency than the shop's (Markets) are not compared.
- **Availability: definite contradictions only.** "In stock" for a tracked, no-overselling variant
  with nothing available, or "out of stock" for one that can always be bought. Stock that exists only
  at locations that can't ship may legitimately read "sold out", so that case is never flagged.

### D-032 · Shopify URL patterns and hreflang (Phase 7) · 2026-11-30

- **Shopify's own URL patterns are judged by their canonical, not by their existence.** Collection-
  scoped product URLs, `?variant=` links and filtered views are normal in themes; they are only a
  problem when they canonicalize to themselves (or, for page 2+, when pagination points to page 1
  or is noindexed). Tag pages and `/collections/all` can be deliberate landing pages, so indexable
  ones are a warning/recommendation, never a defect.
- **The platform domain is probed only for connected stores.** The `*.myshopify.com` domain comes from
  the store connection (never guessed from page scripts), so audits of unconnected sites and test
  fixtures make no extra requests. One request through the SSRF guard, redirects not followed; a
  permanent redirect to the audited site passes, content or a redirect elsewhere is a defect, a
  temporary redirect a warning, and errors or password pages are not judged.
- **hreflang codes are validated with the runtime's ICU data** (`Intl.DisplayNames`), not a copied
  ISO table; the few codes ICU names but ISO 3166-1 doesn't assign (UK, EU, …) are rejected
  explicitly. Return links and target health are only judged for alternates the crawl fetched.
- **Limitation:** the crawl frontier de-duplicates `?variant=` URLs with their product URL, so a
  variant URL is fetched only when it is the first one seen for that product; variant canonicals
  are checked whenever such a URL was crawled.

### D-033 · Own-text fingerprints and on-screen checks (Phase 7) · 2026-12-01

- **Pages are compared on their own text.** The crawler stores per-block fingerprints of the main
  text (exact hash, 64-bit SimHash of 3-word shingles, word count), never the text. Blocks shared by
  at least half of a template’s pages (4+ pages) or of the site (6+ pages) are theme boilerplate and
  are removed before judging, so shipping notes and “you may also like” sections don’t make every
  product a near-duplicate — and don’t hide a missing description. A description repeated on most
  products therefore reads as boilerplate: those products show up as thin rather than duplicate.
- **Near-duplicates use a short-text threshold.** The page SimHash is the word-weighted majority of
  its own blocks’ fingerprints. 3 of 64 bits (the web-scale rule) misses short product copy with a
  word or two changed (measured 5–10 bits); unrelated copy sits at 24+, so the default is 12 bits
  (≈ 80% similar, cos(π·d/64)), configurable 0–20. All pairs are compared (a few thousand pages are a
  few million popcounts, so no LSH index is needed), within one template only (a product and the
  collection listing it are not duplicates), and clusters use complete linkage: a page joins only
  when it is within the distance of every member, so chains of similar listings don’t snowball.
- **Thin content is per template** (own words below 50 product / 150 article; pages and collections
  off by default because contact, brand, tool and listing pages are often short on purpose).
- **Layout checks judge what is on screen.** Controls and text count only when Chromium reports them
  visible (`checkVisibility`: closed `<details>`, content-visibility, opacity), larger than 1 px
  (screen-reader-only text is hidden on purpose) and not cut off by overflow-clipping ancestors
  (collapsed accordions, off-track carousel slides). Fixed layers are exempt, so a floating chat button
  covering footer links is still reported.
- **robots.txt-blocked URLs don’t use the page budget:** they cost no request; they are still recorded
  (up to the page cap) so reports show what was skipped.

### D-034 · Performance via PageSpeed Insights and CrUX (Phase 7) · 2026-12-01

- **Google measures, we judge.** Lab data comes from PageSpeed Insights (Lighthouse on Google’s
  servers) and real-user data from the Chrome UX Report API (Google recommends it over the CrUX block
  inside PSI, which it plans to drop). Google fetches the store, so performance adds no request from
  our network to user-supplied URLs and needs no browser isolation.
- **A free API key is required.** Keyless PSI calls share a global quota that was already exhausted
  (HTTP 429) on our first call; one free Google Cloud key with both APIs enabled covers PSI (25k
  queries/day) and CrUX (150 queries/minute). Without it the job is skipped with instructions — never
  retried against the shared quota, and tests never reach the internet.
- **Cheap sampling:** one page per key template (home, product, collection, article — the shallowest
  crawled), mobile only, two Lighthouse runs at a time.
- **Real users first.** Each metric is judged on the URL’s CrUX 75th percentile when Chrome has it, else
  on the lab run; INP only exists for real users, TBT only in the lab. Google’s good/poor boundaries:
  needs improvement is a MEDIUM warning, poor a HIGH defect. Opportunities are Lighthouse audits and
  insights that did not pass with ≥ 300 ms or ≥ 100 KiB estimated savings.
- **Not covered by PSI:** password-protected stores. A local Lighthouse fallback (P7-06) must not give
  Chrome open network access — it needs pinned, pre-verified public IPs or an egress-isolated worker.

### D-035 · Historical SEO comparison from page snapshots (Phase 7) · 2026-12-02

- **Page by page, not issue by issue.** The issue diff (new/fixed, P6-01) misses changes no rule
  flags — a rewritten title, a canonical that moved, a page that quietly became `noindex`. The SEO
  diff compares what each audit recorded per URL: a pure engine function over two snapshot
  projections, computed when the comparison is requested; nothing extra is stored.
- **Snapshots record the HTTP status.** Audits from before this change have none, so the comparison
  reports `statusesKnown: false` and skips errors, indexability and page edits instead of guessing.
- **Indexability is explained in words** with one precedence: HTTP ≥ 400 → redirect → `noindex`
  (meta robots or `X-Robots-Tag`) → canonical to another URL → indexable. A page only counts as lost
  or gained between a known indexable and a known non-indexable state.
- **Title, description and canonical changes need the page served by both audits** (2xx, no
  redirect) and ignore whitespace, so an error page’s title is never a “title change”.
- **Missing pages only when both crawls covered the whole site** (discovery stopped because it
  finished, not at a page or time cap): a capped crawl can’t tell “gone” from “not reached”. New pages
  are always listed.
- **Cheap reads:** a raw SQL projection pulls only status, title, description, robots, first
  canonical and last redirect location from the snapshot JSON, which also holds heavy structured
  data and content blocks. Both runs are loaded through the tenant-scoped run lookup first.
- **Bounded output:** at most 50 URLs per group, with full counts alongside; the UI opens
  regressions and collapses improvements and edits.

### D-036 · Local Lighthouse fallback behind an egress proxy (Phase 7) · 2026-12-02

- **When:** PageSpeed Insights can’t measure the store — no `PAGESPEED_API_KEY`, or a storefront
  password Google can’t get past. The performance job then runs Lighthouse 13 on the worker with
  PSI’s settings (performance category, mobile, simulated throttling) on the same sampled
  templates. Lab only: CrUX needs the key, and a locked store has no real users anyway.
  `LOCAL_LIGHTHOUSE=false` turns it off (and is the test default).
- **Chromium gets exactly one way out: a per-run egress proxy.** Lighthouse drives Chromium over CDP
  itself, so D-029’s request-by-request interception can’t be used. Each run starts a loopback HTTP
  proxy and a fresh headless Chromium with `--proxy-server` (loopback included via `<-loopback>`),
  `--host-resolver-rules=MAP * ~NOTFOUND` (no name resolves outside the proxy) and WebRTC limited
  to proxied TCP. The proxy applies the crawler’s guard to every connection: the DNS answer must be
  public and that exact address is dialled (rebinding-safe), IP literals must be public, ports 80
  and 443 only, and per-run caps (1,500 connections, 150 MB, 2 minutes). HTTPS passes as an opaque
  CONNECT tunnel; plain HTTP is forwarded one hop at a time, so every redirect comes back through
  the proxy. Chosen over host-resolver pinning alone (it doesn’t stop IP literals) and over an
  egress-isolated container (infrastructure we don’t have in dev/tests).
- **Third parties load here, unlike in UI audits.** Apps, payment widgets and trackers are often the
  largest cost of a Shopify page, and PSI loads them, so the fallback must too (a real store’s home
  page: 561 requests across 25 hosts). Reaching any public host is SSRF-safe; the caps bound abuse.
  UI audits keep their store-only allow-list (D-029) for deterministic screenshots.
- **The storefront password** is unlocked like discovery does it; the cookie is set host-only in
  that Chromium, so it never travels to other hosts.
- **One run at a time per worker** (parallel runs skew each other’s CPU-bound metrics) and a fresh
  browser profile per page (cold cache, as PSI measures).
- **Honest labels:** facts record `source: LOCAL`; lab readings from our worker carry confidence 0.8,
  because CPU-bound metrics (TBT, LCP) scale with our hardware rather than Google’s reference
  machines; the dashboard says where the numbers come from and why real-user data is missing.

### D-037 · Storefront ↔ store admin reconciliation (Phase 8) · 2026-12-02

- **Both sides from the same audit.** Content’s `content-linking` job compares this audit’s crawl
  with this audit’s store sync; a sync that didn’t complete skips the job, so nothing is judged on
  stale data. Without a crawl only the navigation menus can be judged.
- **Matching pages to records:** Shopify pages print the record’s `resourceId`, compared with the
  numeric id of the admin GID (exact). Pages that failed print nothing, so their URL handle is used:
  `/products/<h>` (also collection-scoped and market-prefixed), `/collections/<h>` (not the
  built-in `all`, `vendors`, `types`), `/pages/<h>`, `/blogs/<blog>/<article>`.
- **Live means what an anonymous shopper gets:** products active or unlisted with an Online Store
  URL or publication; collections published on the Online Store; pages and articles published with
  their publish date passed. Everything else is hidden, with the admin’s own reason.
- **Only checks that need both sides** — admin-only checks (empty or unpublished collections,
  article links to hidden products) stay in the Content rules, structured-data prices and stock in
  P7-01: a live record whose URL fails or lands on another record (market redirects to the same
  record are fine; fetch errors and the password page prove nothing); a hidden record whose page
  still renders (exact id only); pages linking to hidden records, grouped per record (menu targets
  are reported once, as the menu problem); a collection’s plain first page listing no product while
  the admin has purchasable members (links on at least half of at least four pages are navigation
  and don’t count; confidence 0.7); menu items pointing to hidden, deleted or product-less records,
  and menu URLs that failed in the crawl.
- **Menus come from the Admin API** (`menus`, `read_online_store_navigation`, three levels), read
  in full on every sync. A connection without the scope only loses the menu checks (sync warning).
- **Lifecycle:** each rule returns the records or menu items it judged; “links to hidden items”
  only resolve after a complete crawl, when a missing link really means it’s gone.
- **Not used: `/products/<handle>.js`.** It is the platform’s own copy of the admin data, so a
  difference would be sync lag or market pricing rather than a store problem. What the product page
  visibly shows per variant is P9-01.

### D-038 · Automated collections evaluated from their sources (Phase 8) · 2026-12-02

- **The 2026-07 model, not `ruleSet`.** After the collections bulk export, a paginated
  `collections { sources }` query (validated against 2026-10) reads condition sources — typed
  inclusion conditions (aliased per type, since their relation enums differ), manual selections and
  exclusions by tag, type, vendor, category, product or collection — and sub-collection sources.
  Not part of the bulk export: selections are connections inside a list. Ten collections per page,
  halved whenever Shopify finds a page too costly; 25 selections per source, more marks the source
  partial. The collection type now follows the sources (new-model collections expose no rule set).
- **Evaluated the way the platform defines it:** a product joins a condition source when one of its
  variants satisfies the conditions (all or any, per source; product attributes are shared by every
  variant; all or any of a condition’s values), or by manual selection; exclusions then remove it
  (collection exclusions always apply); sub-collection sources add the other collections’ members.
  Text ignores case and repeated spaces; prices compare to the cent.
- **Modelled conditions:** product tag, title, type, vendor and status; variant title, price,
  compare-at price and inventory. Metafield, category, weight and price-reduced conditions — and any
  type the API adds later — are kept but not evaluated: such a collection isn’t compared at all and
  counts as “not checkable”.
- **Two checks.** _Condition matches no product_: a positive text condition value no product has,
  with the closest existing value (same letters, or one or two typos away) — the typo finder.
  _Members differ from conditions_: expected against actual membership for fully modelled
  collections, at confidence 0.7, because the platform updates membership asynchronously and the
  evaluator doesn’t see everything (e.g. market-specific data).
- **Manual collections** keep the Phase 4 checks; expectations merchants define for them (PRD §6.6)
  are P8-06.

### D-039 · Internal link graph (Phase 8) · 2026-12-02

- **Built from the audit’s own crawl.** Crawled pages are nodes (keyed by the path they were served
  from; a redirected URL is an alias of its target) and their internal links are edges; a
  breadth-first walk from the home page gives each page’s click depth. A record is as near as its
  nearest page, or one click past the nearest page linking to any of its URLs — collection-scoped
  product links count even when the crawl didn’t fetch that exact URL. It runs in the
  `content-linking` job with the reconciliation (D-037): same input, one pass.
- **Orphans need a complete crawl.** “No page links here” is only concluded when discovery finished
  rather than stopping at a page or time cap. Unlisted products are left out (kept out of
  navigation on purpose). One finding per record kind: products and collections are warnings,
  pages and articles recommendations.
- **Depth:** products and collections more than three clicks away (a project option), or reachable
  only from pages the home page doesn’t lead to, as one finding per kind; records nothing links to
  are the orphan finding’s.
- **Navigation coverage:** live collections with live products that no menu item leads to, as one
  site-level recommendation (collections that only feed page sections may stay out).
- **Articles with no commercial link:** published articles of at least 150 words linking to no
  product or collection (a Content blog rule; it needs no crawl).
- **Dashboard:** the Storefront tab became “Storefront & linking”, with an orphans column and an
  internal-linking card (click-depth table, hub pages, collections in no menu). The interactive
  graph explorer of the original plan was left out: the tables answer the same questions at a
  fraction of the UI weight.
- **Layout fix found on the way:** the app shell’s main area could grow to the widest table and
  scroll the whole page sideways at laptop widths; it now shrinks and tables scroll in place.

### D-040 · Media intelligence on downloaded images (Phase 8) · 2026-12-02

- **Bounded downloads.** The media audit downloads up to 120 images per audit — every live
  product’s main image first, then further gallery images, then collection and article images —
  as 512-px CDN copies (Shopify’s image CDN resizes on request and never enlarges), four at a time,
  through the SSRF-guarded fetcher, only from the platform’s image CDN (a provider tests point at
  a local CDN), with a size cap and a timeout. A failed download just leaves an image unmeasured.
- **Measured with sharp, judged in the engine:** sharpness is the variance of the Laplacian of the
  grey image at 512 px (no score for smaller files: scores wouldn’t compare); contrast flags flat
  images; a 64-bit difference hash finds near-identical pictures; a 4×4 colour thumbnail tells
  colour variants of one photo set-up apart (the whole-image average is dominated by the
  background — measured: re-encoded copy < 24, colour variant > 48 on the largest cell gap).
- **Blurry is relative.** An image is blurry below a quarter of the store’s median sharpness and
  below 60 (with at least eight measured images), or below 15 with fewer; flat images aren’t
  judged. Confidence 0.6: plain studio shots score low too.
- **Duplicates:** the same picture (≤ 4 of 64 hash bits apart and no colour cell more than 24 apart)
  on different products — a copy-paste slip or a placeholder — and pictures repeated within one
  product’s gallery.
- **Delivery size from the browser checks (UI):** images whose file has at least twice the pixels
  the slot draws (device pixel ratio included), at least 800 px wide, with no smaller alternative.
  Responsive images (srcset, `<picture>`) are left alone: the browser picks — and may reuse a
  cached larger file, which costs nothing. The advice is Shopify-aware: `image_url: width:` with
  `srcset`/`sizes`; the CDN already serves WebP/AVIF, so no format conversion is suggested.
- **Fixed on the way:** for srcset images the browser’s `naturalWidth` is density-corrected (an
  800-px file picked at 2× reports 400), so the layout probe now decodes each image file again
  from the cache to record its real pixels — the P5 “upscaled” check misread responsive images on
  real themes. The demo shop now serves srcset images like a theme.

### D-041 · Similar products, title naming and measurement units (Phase 8) · 2026-12-07

- **One product split into several.** Live products of one vendor and type whose titles share a
  name and differ only in a trailing option — after a dash, pipe or slash, in brackets, or a size
  (“Shampoo 250 ml” / “Shampoo 500 ml”) — are reported as one product split into several
  (recommendation, confidence 0.7). Not a split: a suffix longer than the name (“Acme – Linen
  Shirt” is a brand prefix), a name that is the vendor’s own, copy markers (“– Copy”), and products
  whose descriptions are about different things (more than 24 of 64 SimHash bits apart).
- **Duplicates beyond identical titles.** Two live products look like one item listed twice when
  their titles have the same words regardless of order, punctuation, case, a plural “s” and copy
  markers (“Copy of …”, also in a few admin languages) without being identical (identical titles
  are the duplicate-title rule’s), and their descriptions match: at most 16 of 64 SimHash bits apart
  for 30+ words (one changed word flips up to ~13 bits, measured on the mock catalogue), identical
  for shorter ones. Titles that differ in any word — a number, a colour — name different products,
  so templated catalogues (“Print No. 1”, “Print No. 2”) are not duplicates. No fuzzy title
  matching: one-letter differences are often real products (“Mini” / “Midi” dress).
- **Naming (PRD §6.3 E “similar products with inconsistent naming”).** A term written several ways
  across titles — the same letters of one to three words with different hyphens, spaces or
  apostrophes (“T-Shirt”, “Tshirt”, “T Shirt”); case-only differences and terms with digits don’t
  count. Per product type, titles that break the capitalisation most of the type uses (ALL CAPS,
  all lowercase, Title Case, Sentence case; at least 3 classifiable titles, 60% for the
  convention, confidence 0.7). Titles the classifier can’t read (brand casing such as “iPhone”,
  mixed styles, too short) are skipped rather than guessed.
- **Units.** A small parser in the engine reads lengths, weights and volumes (mm cm m in ft yd ·
  mg g kg oz lb · ml cl l fl oz qt gal) from titles, descriptions and option values: decimal
  commas and thousands, fractions (1/2, 11 3/4, ½), compact, hyphenated and inch-mark forms,
  dimensions (“30 x 20 x 10 cm”, lengths only — “2 x 500 ml” is a pack count) and ranges
  (“15–18 cm”). Bare “in” counts as inches only before punctuation, the end, “x”/“by” or a
  dimension word (“3 in 1”, “10 in stock” are prepositions); single-letter units stay lowercase
  (3M, 5G, size M are not measurements); ounces next to a volume are fluid ounces.
  - A value written next to its conversion (“30 cm (11.8 in)”, value by value for dimensions and
    ranges) is wrong when the two differ by more than both rounding steps and 5% — a MEDIUM
    warning, since shoppers get the wrong size.
  - Per product type (at least 3 products with units), products that give a dimension only in the
    other system than the rest are listed.
  - Metric and imperial mixed within one product is opt-in (off by default): screens, wheels and
    bike frames mix systems by convention.
- **Shared building blocks:** SimHash and hex distance moved to `@qa/core` (`fingerprint.ts`) for
  page text (crawler), product descriptions and image hashes; `linkedGroups` (groups of linked
  pairs) is shared by the image and product duplicate rules.

### D-042 · Collection membership expectations and typed rule settings (Phase 8) · 2026-12-07

- **Expectations are rule settings.** PRD §6.6 asks that manual collections be checked against
  “configured expectations or user-defined business rules”. They are the options of one rule,
  `content.collection.expectation_mismatch`, stored per project like every other tunable (D-025):
  no new tables or endpoints, validated on save by the rule’s schema (shared in `@qa/core`) and
  copied onto each audit.
- **Shape:** per expectation, a collection handle (a pasted `/collections/<handle>` path or URL
  also works), what to check — exactly the matching products, every matching product, or only
  matching products — whether products must match all or any of the conditions, and 1–20
  conditions in the store admin’s terms: product tag, title, type, vendor, status, variant title,
  price, compare-at price, inventory, with the relations the automated-collection evaluator models
  (P8-02, D-038). A relation a field can’t use, a missing value and a non-numeric amount are
  rejected with the path to the field.
- **Evaluation reuses P8-02:** a product matches when one of its variants meets all conditions (or
  any, as set). Only active products count either way — drafts, archived and unlisted products
  never show in collections. Missing products and members that don’t belong come as one MEDIUM
  warning per collection, listing the expectations. An expectation for a handle that no
  collection has (a typo, a deleted collection) is reported with the closest handle, since it
  checks nothing. Any collection can have expectations, though manual ones are the reason.
- **Typed settings editors.** The rule catalogue now says how each tunable is edited, read from the
  options schema: number, on/off, text, one value per line, JSON — or a dedicated editor named in
  the schema’s metadata (`.meta({ editor })`). Guessing from default values had a bug: an empty
  list (`required_metafields.requirements`) was edited as one value per line, so structured
  entries could not be saved. Expectations get a form (collection handle with suggestions from
  the synced collections, what to check, all/any, condition rows whose relations follow the
  field).
- **Evidence names products unambiguously:** a product whose title another product shares is listed
  as “title (handle)”, in this rule and in the automated-collection mismatch.

### D-043 · Real stores: browser politeness, blocked pages and platform quirks · 2026-12-07

The first audits of a real store (Rohido Media's demo store: Shopify, Horizon theme, password
protected) found problems no fixture showed:

- **Browser bursts get throttled.** Routing every request through the guard turns Chromium's HTTP
  cache off, so each viewport downloaded the theme's 100+ files again, and three contexts at once
  looked like a flood: the store's Cloudflare answered 429 with a bot challenge for the rest of the
  audit (the HTTP crawler, one request at a time, was never throttled). Now every browser session
  of a worker shares:
  - a `HostGate`: at most 4 requests in flight per host, 2 s between page loads, and a pause for
    the whole host after a 429 (its Retry-After, 1–60 s);
  - an asset cache of the platform CDN's versioned files (`/cdn/…`, `cdn.shopify.com`; 150 MB,
    15 min), as a shopper's browser would keep them;
  - for UI captures only, a 2-minute page cache, so the viewports of one URL render one document.
    Journeys never share pages: their state (cart, cookies) must be real.
- **Blocked pages are never judged.** A 429 or a challenge page (Cloudflare markers) is retried
  after a pause (since D-054: stop, wait, go on); if it is still blocked, the capture records “blocked by the store’s rate
  limiting or bot protection” without layout or screenshot (UI rules skip it, `ui.capture.failed`
  reports it as INFO), and UX tests end ERRORED (INFO), not FAILED. Before, the challenge page's
  small text and missing menu became UI and UX defects. All checks navigate with `gotoUnblocked`.
  The same goes for the journeys' cart reads: a `/cart.js` answered with the 429 page instead of
  JSON is a blocked store (2026-12-10; before, the journey ended “could not finish”).
- **Our own blocks aren't the store's errors.** Requests the guard refuses log
  `net::ERR_BLOCKED_BY_CLIENT`; they no longer count as console errors.
- **Shopify quirks:**
  - API 2026-10 titles the Online Store catalog “Channel Catalog 191107629210 for Online Store”.
    The adapter names the channel after “for”; before, every product looked unpublished.
  - `onlineStoreUrl` is null on password-protected stores, so visibility relies on publications.
  - New customer accounts link `/customer_authentication/redirect`, which leaves the store for the
    platform's sign-in. The crawler skips sign-in paths; browser samples skip pages that ended on
    another host.
- **Dev transport:** `SHOPIFY_INSECURE_HTTP` (the local mock over plain HTTP) applies only to shops
  mapped by the network host overrides. A real store connected from a dev machine keeps HTTPS; it
  had answered the plain-HTTP token request with a redirect, shown as a bare 502. A redirected
  token request now says so.
- **Limit:** a store's bot protection can still stop browser checks after a while. The audit then
  reports that it was blocked instead of reporting defects; the next audit retries.

### D-044 · Variant matrix: what a product page must do when a variant is picked (Phase 9) · 2026-12-07

- **Reference is the platform's own product data, in the session.** Per product the browser reads
  `/products/<handle>.js` (Shopify's product JSON: variants, prices in cents, availability, each
  variant's photo) in the same session as the page. It is generated from the admin data, not by
  the theme, and it is already in the visitor's market currency. A real store showed why:
  admin ₹699.95, storefront $8.00 through Shopify Markets — comparing the page with the admin
  price would call every international store wrong. Admin values (when the store is connected and
  synced in this audit) pick the products and stand next to each row for reference; admin vs
  platform data is P8-01's reconciliation.
- **Bounded:** up to 3 products — the sampled product pages first, then live products with the
  most variants — and up to 8 variants each (the first, sold-out ones, other photos, other prices).
  One page load per product; picking a variant happens in that page.
- **Picking like a shopper:** a radio/swatch (clicking its label) or a dropdown per option, or the
  theme's single variant dropdown; the pick counts once the product form's `id` is the variant's.
  A variant that can't be picked is noted, not judged.
- **Checks per variant:** the price shown in the product block contains the variant's price
  (currency-aware parsing: `$1,299.00`, `1.299,00 €`, `₹1,29,999`); the link carries
  `?variant=<id>` (not for the variant already selected on load); add to cart is enabled exactly
  when the variant is available (disabled, `aria-disabled` or “sold out” text count as off); a
  variant with its own photo shows it as the largest photo near the top (same file, allowing the
  theme's size suffix and CDN parameters). Plus one `?variant=` deep link per product must open
  with that variant selected and its price shown — ads and shopping feeds land there.
- **Results:** a `variant.matrix` UX result carries the whole matrix (JSON column on the UX
  result) for the dashboard table; four results — price (HIGH), add to cart vs stock (HIGH),
  links (MEDIUM), photo (MEDIUM) — feed one rule each, with a line per wrong variant.

### D-045 · Audits stay out of the store's analytics · 2026-12-07

Measured on a real store (Horizon theme): one page load makes ~200 requests; ~175 are CDN files
(cached since D-043) and ~22 go to the store itself — of those, ~17 are the platform's analytics:
Shopify's monorail beacons, `/api/collect` and `/api/event/collect`, web-pixel sandboxes, the
“Sign in with Shop” prompt and checkout preloads. Browser sessions now refuse these
(`isTelemetry`, logged as TELEMETRY): an audit must not appear as store visits, page views or
add-to-cart events in the merchant's analytics, and they were most of the requests to the store
host. What themes and apps need (section rendering, `cart.js`, the Storefront API, app proxies)
still loads. Script errors caused by refused calls (“Failed to fetch”) aren't counted as the
store's console errors.

### D-046 · Browser checks use Chromium's own networking, through the egress proxy · 2026-12-07 · _supersedes D-029's request interception_

D-029 served every browser request through the Node fetcher. A real store's bot management then
saw a strange client: a browser running the theme's scripts whose requests carried Node's TLS and
HTTP fingerprint, and no HTTP cache (D-043 added politeness and a shared cache, which helped but
didn't stop the challenges). Lighthouse (D-036) — Chromium on its own network stack behind the
egress proxy — loaded the same store without trouble. Aditya chose the same model for all browser
checks.

- **One network path: the session's egress proxy.** Chromium starts with a placeholder proxy and
  D-036's isolation flags (no loopback bypass, no name resolution outside the proxy, WebRTC only
  over proxied TCP); every context gets the proxy of its storefront session (`startEgressProxy`:
  the store's hosts, the platform CDN and the bot-check host; public addresses; ports 80 and 443;
  5,000 connections and 750 MB per session). Chromium does its own TLS, HTTP/2, redirects and
  cookies, as for shoppers. The SSRF boundary is the proxy, as for Lighthouse.
- **The request guard only decides:** refuse (other hosts, the platform's analytics, forbidden
  requests), serve a shared copy (CDN files, the UI page cache) or let Chromium fetch it. Redirect
  hops Chromium follows itself pass the proxy, which refuses other hosts (logged as NOT_ALLOWED).
- **Journey POSTs come from Chromium too.** The first version sent them through the guarded Node
  fetcher, hop by hop, so a cart form that redirects to checkout would stop at the redirect. On the
  real store those were exactly the requests Shopify's bot protection refused (`/cart/add.js` and
  `/cart/clear.js` answered 429 “Verifying your connection…”), so the cart journey could never
  pass. Now `fetch`/XHR POSTs go out natively. In UX sessions (`isForbidden` set) a form
  submission waits in the guard while a helper page of the same context and origin sends it with
  `redirect: 'manual'`. Its blank page is made up locally, so the store sees only the POST. The
  page itself can't run scripts while its navigation waits, and Playwright doesn't report an
  unfollowed redirect, so the redirect's status and `Location` are read from Chromium's network
  log (CDP `Network.responseReceivedExtraInfo`). An allowed redirect is handed to the page as its
  next hop. A refused one (checkout, another host) cancels the navigation and is logged as
  FORBIDDEN, which is what the checkout test looks for. CDP `Network.setBlockedURLs` was tried
  first and didn't stop redirect hops. The cart is emptied from the page afterwards.
- **Journeys may also POST to the Storefront API** (`/api/<version>/graphql.json`): themes and the
  platform's own components read menus and recommendations through it on every page. Refusing it
  made Shopify's account component log “Menu … not found” on every page of the real store — a
  console error we caused. `/.well-known/shopify/fec/` (another analytics collector) joins the
  telemetry list.
- **The storefront password is unlocked in the browser**, on first use by a module that needs it
  (`storefrontCookies()`): Chromium opens the store, fills and submits the form in the page (themes
  keep it in a closed “Enter using password” dialog) and keeps the store's cookies. The HTTP unlock
  is the fallback. It no longer reads a 429 or 5xx home page as “not protected” — that silently
  dropped the unlock on the real store, and every check saw the password page. It now raises
  `StorefrontUnavailableError` (discovery retries the job).
- **A locked page is reported as locked.** When the password page answers instead of the page,
  checks stop with “The storefront password page was shown instead of the page”, without the
  wait-and-retry used for throttling.
- **Link checks run in the page** (`fetch` HEAD, GET on 405) through the same path and the host
  gate. When links answer 429 and none is broken, the test is blocked, not failed. A link whose
  redirect leaves the hosts the audit may load (new customer accounts send `/account/…` to the
  platform's sign-in) is reported as leading off the store, not as broken.
- **The cart journey adds the first product that can be added.** It tries the sampled product
  pages, then the variant-matrix products, up to 4. Before, a sold-out first sample failed the
  journey.
- **Waits see requests already under way.** The real store answered `/cart/add.js` about 3 s
  after the click, and the “network is quiet” wait only counted requests that started after it
  was called, so the cart was read too early (“0 → 0”). Sessions now follow every request of
  their page from the start (`trackRequests`), and the add step waits up to 10 s. The fixture's
  `slowCart` fault keeps this covered.
- **Shared copies are served with headers Chromium accepts.** Over HTTP/2 Chromium reports a
  repeated header (Shopify sends `vary` and `server-timing` twice) as one value joined with a
  newline. A fulfilled response carrying such a value is refused, Playwright swallows the refusal
  and the request never finishes: every tablet and mobile capture of the real store timed out on
  the shared page copy. Cached copies are now fulfilled with repeated values joined by commas (the
  same meaning in HTTP list syntax). Fixtures speak HTTP/1.1, where Chromium joins with commas
  itself, so the test puts such a copy in the cache directly.

- **Nothing may wait forever** (added 2026-12-08, after a UX job hung for 40 minutes on the real
  store). The egress proxy closed an idle upstream after 60 s but left the browser's side of the
  tunnel open, so Chromium sent its next request into a dead tunnel and waited for good. Any end
  of the upstream other than a normal one now closes the browser's side too. On top of that,
  requests made from the page (`/cart.js`, product JSON, link checks) give up after 15 s
  (`PAGE_FETCH_MS`; a timed-out cart read is tried once more), and a journey session is stopped
  after 4 minutes with its unfinished steps reported, never the job held.

### D-047 · Cart journeys: the cart page step by step (Phase 9) · 2026-12-07 · _sessions merged in D-054_

- **One session, one item, a test per step.** The product the add-to-cart test managed to add is
  added again in a fresh session, then the cart page is checked step by step: it lists the item
  (`cart.page_line`), keeps it when opened again (`cart.persistence`), follows +1 and −1 in the
  cart and on the page (`cart.quantity`), shows the cart's total in every state
  (`cart.subtotal`), keeps free-shipping progress consistent (`cart.free_shipping`), explains a
  made-up discount code (`cart.discount_invalid`) and removes the line (`cart.remove`). Each step
  is recorded with its own screenshot and time (`inSessionSteps`). A cart lost on the way back is
  put back so the later steps still run. Three more page loads per audit than before.
- **The truth is `/cart.js` and the page together.** Quantities and item count from the
  platform's cart; totals compared with its `total_price` or `items_subtotal_price` in the
  visitor's currency (the money parsing is shared with the variant matrix, `money.ts`).
- **Store limits are not defects.** When the cart API refuses a higher quantity (422) or the page
  says “only N”, the quantity test is not applicable and quotes the store.
- **Free-shipping math without knowing the setting.** The threshold is the one the message states,
  or what's left plus the total in the first state. Every state must ask for exactly the rest, or
  say it's reached once the total passes it. A policy line (“Free shipping over $100”) is not
  progress. With one total and no stated threshold nothing is checked.
- **Discount codes only where it's safe** (PRD §4.4): a random `QA-INVALID-…` code in the cart's
  own discount field, applied with its Apply button. Enter is pressed only in a form of its own,
  because Enter in the cart form would press “Check out”. Passing means a message that the code
  isn't valid and an unchanged total; the code is taken off the cart afterwards. Themes without
  a cart discount field: not applicable (codes go in at checkout). Horizon folds the field into an
  accordion that animates open and shows its error beside the field's form (“Discount code cannot
  be applied to your cart”), so the journey waits for the field and reads the whole discount
  block, quoting its most specific message.
- **The drawer is opened from the header's cart control**, drawer toggles before plain cart links.
  A theme that opens the cart page instead: not applicable. Nothing opening, or a drawer without
  the item: defect. Opening the drawer on add to cart is a theme setting and isn't required.
- **Themes debounce cart changes.** After a click the journey polls `/cart.js` (up to 5 s) until
  the change shows, then waits for the re-render before reading the page.
- **Rules:** quantity, total, remove and persistence are HIGH defects; free-shipping math and the
  drawer MEDIUM; an unexplained invalid code is a LOW warning.
- **Modules:** `ux-session.ts` (sessions, safety policy), `cart-state.ts` (`/cart.js`),
  `cart-page.ts` (this journey and its pure judges), `cart.ts` (add, drawer, checkout, empty
  cart); `ux.ts` keeps the other journeys and the runner.

### D-048 · No CI/CD pipeline · 2026-12-08 · _supersedes the CI part of P0-13_

Aditya doesn't want CI/CD for this project. The GitHub Actions workflow (Biome, typecheck, tests
with Postgres/Valkey services, build on every push) is removed; its first run started with the
first push to GitHub. The gate stays the same: `pnpm check` green on the developer's machine
before every commit (CLAUDE.md). No deploy pipeline either: the server and web Dockerfiles stay,
for building the production images by hand (Phase 13).

### D-049 · Collection journeys: filters, price sort, pagination (Phase 9) · 2026-12-08

- **One session on the biggest sampled collection.** Candidates are the sampled collection pages
  and `/collections/all`; the platform's `/collections/<handle>/products.json` says how many
  products each holds. About four page loads and at most 28 small JSON requests per audit.
- **Filters are checked against the product data.** Shopify's storefront filters (`filter.*`
  URL parameters, set up in Search & Discovery) are offered by the theme. The journey picks one
  the product JSON (`/products/<handle>.js`) can confirm: availability (in stock), product type,
  vendor, a variant option or a tag. Price ranges and metafield filters can't be confirmed and
  are never picked. A filter whose shown count proves it narrows the list goes first. It is
  chosen like a shopper would: the dropdown or accordion opened, the label clicked, “Apply”
  pressed when the theme waits for it. Every product then shown (up to 12) must meet it. A filter
  that changes nothing although its count says it should is a defect too.
- **Price sort.** “Price, low to high” is chosen from the theme's sort control (dropdown, radio
  list or link). The order is checked by each product's lowest variant price from its product
  JSON, which is what Shopify sorts by: on the real store the ski wax card shows its first
  variant (₹24.95) while its cheapest variant costs ₹9.95, so judging by card prices called a
  correct sort wrong. Card prices (lowest amount on the card, `Shopify.currency.active`) are the
  fallback when the product JSON is missing. No product may cost less than the one before it.
  Sold-out products listed last (a Search & Discovery setting) are checked as their own run.
- **Pagination only when it's needed.** When the collection holds more products than the first
  page shows, a next page (`rel="next"`), a “Load more” button or infinite scroll must bring new
  products, none repeated from the first page. No way past the first page is a defect.
- **The grid, not the address, says when a choice took effect.** Horizon writes the parameter
  into the address first and fetches the new grid about a second later, so the journey waits for
  the grid to change before reading it. When the theme's control doesn't respond to the click
  (Horizon's “In stock” label didn't tick its checkbox for us), the choice is applied through the
  page address — exactly what the control sends, since Shopify's filters and sorting are URL
  parameters — and the result says so. The finding is about the products shown, not the click.
- **Rules:** filters and pagination are HIGH defects, price sort MEDIUM.

### D-050 · Navigation journeys: menus, sticky header, breadcrumbs (Phase 9) · 2026-12-09

- **Every menu item must be reachable on a phone** (`nav.mobile_reach`). At phone width the
  journey opens the menu and marks the smallest element holding the links that appeared. It then
  works depth first: every submenu toggle a shopper can tap (`summary`, `aria-expanded="false"`,
  `aria-haspopup` buttons; shown and not covered, at most 15) is opened once, and when none is
  left it backs out of the open submenu. Drill-down menus slide the submenu over the list, so the
  toggles below it can't be tapped until then. The way back is a button named or classed “back”
  (Horizon's is an icon labelled “Back to main menu”), else an expanded button (Dawn's shows the
  parent's title); never a link (it would leave the page) or a “close” button. Search, cart,
  account and close controls aren't submenus. The theme's animations are awaited before links
  are read (at most 1.5 s): Horizon keeps each drawer item hidden until its turn, 0.1 s after the
  previous one. Only header and menu links count, never the page's content.
- **What must be reached.** The merchant's main menu (`main-menu`, from the store sync in the
  same audit; leaves only, since themes often render parents as toggles) when the page shows at
  least half of it, because a theme may be set to another menu; else the desktop menu the page
  carries hidden at phone width; else the menu's own links. Cart, account and search links are
  tools, not items. The result names its source. A menu that doesn't open is left to
  `nav.mobile_menu` (not applicable here).
- **Header submenus open and show their links** (`nav.mega_menu`, desktop). Submenus are found in
  the header: `details`/`summary`, `aria-haspopup`/`aria-expanded` buttons with the panel they
  control (Horizon's disclosure buttons), and list items holding a nested list (hover menus), at
  most 6. Each is hovered first, then clicked when it's a toggle; a top-level link is never
  clicked, because it would leave the page. A closed panel is often only hidden
  (`visibility: hidden` in Horizon) or transparent, so such links don't count as shown. A
  submenu that shows none of its links is a defect.
- **A sticky header must not cover where in-page links land** (`nav.sticky_header`). After a
  scroll, the element at the top of the window with a sticky or fixed ancestor is the header.
  Each in-page link whose target exists (skip links, “jump to reviews”; at most 4) is followed;
  more than 4 px of the target's first text under the header means the theme lacks
  `scroll-margin-top`/`scroll-padding-top`. Not applicable without a sticky header or such links.
- **Breadcrumbs lead where they say** (`nav.breadcrumbs`), on the first sampled product page,
  else collection page. Every crumb's page is fetched from the page (one GET each): it must answer
  and its title must carry most of the crumb's words (Home exempt), and the last crumb must name
  the page. Themes without breadcrumbs (Horizon has none): not applicable.
- **Rules:** unreachable menu items are a HIGH defect, submenus that don't open and wrong
  breadcrumbs MEDIUM, a covering sticky header a LOW warning.
- **One phone session and one desktop session** (`inSessionSteps`, a screenshot per step): about
  four more page loads per audit, plus one GET per crumb.

### D-051 · Form journeys: validation through submissions the store must refuse (Phase 9) · 2026-12-10

- **Which forms.** The platform's own newsletter signup (`form_type=customer`) and contact form
  (`form_type=contact`). The signup sits in every page's footer, so the contact page (the admin
  menu's contact item, else `/pages/contact`) usually serves both; without a contact form there,
  the home page's signup and its contact links are used. Search forms are covered by
  `search.results`. Account forms are left out: with Shopify's new customer accounts they live on
  Shopify's own sign-in domain, off the store, and classic accounts are legacy. App forms
  (Klaviyo, Shopify Forms) post to their own services, which the browser never reaches.
- **Two probes per form:** the required fields left empty, then an email without an “@”
  (`qa-invalid-email`) with the other required fields given an obvious filler, so the email is
  the only thing wrong. The shopper must be told: the browser stops the submission (its message
  is quoted, from the `invalid` event), the theme shows a message, or the store answers with its
  error (`form.errors`). Horizon's contact email is only `aria-required`, so its empty email goes
  to the store, which says “Email can't be blank”. A success state (`contact_posted=true`,
  `customer_posted=true` or a success message) or no message at all is a defect.
- **Never a successful submission (PRD §4.5).** The session's guard lets a form POST reach the
  store only when the platform is sure to refuse it: to `/contact`, as a plain urlencoded form of
  type `contact` or `customer`, with every email field empty or without an “@”. Anything else
  stays in the browser (refused, and the probe is not judged). Shopify requires a valid email for
  both forms, so nothing reaches the merchant, nobody is subscribed and no email goes out. The
  fixture store records what reached it, and the tests check that no submission with an address
  ever does.
- **Bot protection is not judged.** A store answering with its captcha page (`/challenge`), or a
  page whose forms use a captcha this audit doesn't load (hCaptcha isn't an allowed host), leaves
  the probe not applicable unless the browser or the theme already answered. So does another
  required field stopping the form before the email is checked.
- **The helper page sends the form's page as referrer.** `submitFromPage` (D-046) replays a form
  POST from a helper page. Its `fetch` sent the helper's address as `Referer`, and stores send the
  shopper back to the referrer after a contact or newsletter submission, so the journey landed on
  a page that doesn't exist. Now the original page goes along (same site only).
- **Market language prefixes.** Cart endpoints and the form endpoint are matched under a prefix
  (`/fr/cart/add.js`, `/en-ca/contact`), as theme routes carry it.
- **Rules:** each probe is a MEDIUM defect.
- **Cost and order.** One desktop session, usually one page load (the contact page), plus one per
  submission that reaches the store. The forms run after the cart and variant journeys, so a
  store that starts throttling mid-audit (Rohido did on 2026-12-10) costs the lighter checks
  first.

### D-052 · Accessibility essentials with axe-core (Phase 9) · 2026-12-10

- **axe-core 4.14.1** (MPL-2.0, used unmodified as a library; Deque's engine, which Lighthouse's
  accessibility audit also runs) is injected into pages the UX audit already loaded and runs its
  WCAG 2.0/2.1/2.2 A and AA rules. Only violations with critical or serious impact are reported;
  moderate and minor ones, best-practice rules and "needs review" results are left out.
- **No extra page loads.** The page-health journey scans each sampled page it visits (up to six,
  desktop) and resizes the home page to phone width for one more scan, because menu buttons and
  drawers only phones see are often where a name or label is missing. Stores throttle bursts
  (D-043), so the scans ride on loads that happen anyway.
- **Not twice.** Three axe rules are switched off because other modules report the same thing:
  `target-size` (UI tap targets), `document-title` (SEO title) and `html-has-lang` (SEO language).
- **One test, one issue per broken rule.** The `a11y.violations` test passes when nothing critical
  or serious is broken; its report lists each broken rule once with its pages, element count and
  up to ten elements (selector, axe's explanation of what's wrong, HTML). Two rules turn it into issues: `ux.a11y.critical` (HIGH)
  and `ux.a11y.serious` (MEDIUM), one finding per axe rule (`ux:a11y:<rule>`), with the elements,
  the WCAG success criteria and the axe-core rule page as evidence. Every axe rule that ran is
  reported as checked, so an issue whose rule ran and wasn't broken again verifies as fixed.
- **The report isn't stored on the result.** Rules read it from the run; issues keep what they
  need as evidence, and the result's details list one line per broken rule. No new column.

### D-053 · Failure videos: every journey recorded, kept only when it failed (Phase 9) · 2026-12-10

- **Recorded by Playwright.** Every UX journey session records its page as WebM (VP8, scaled to
  fit 800 × 800) through Chromium's ffmpeg, which `install-browser` now installs with the headless
  shell. When the session closes, the recording goes with its failed results only; whatever
  happens, every recording is deleted from the job's scratch directory.
- **One file per session.** The tests of one session (the cart page steps, the forms) share the
  recording. The worker stores it once, under the session's first failed result
  (`runs/<run>/ux/<result>.webm`), and every failed result of the session points to it
  (`video_key`): the screenshots' storage and expiry, no new storage path.
- **Shown where the failure is read.** `GET /test-runs/:id/ux-results/:resultId/video` serves it
  (`?organizationId=`, like the screenshot, because `<video>` can't send headers), and the result
  view and the issue evidence (`hasVideo` on the `ux_test` item) show a player under the
  screenshot.
- **No ffmpeg, no video, no failure.** A machine without it runs the sessions unrecorded (noticed
  once per process) instead of failing the audit.
- **Cost:** encoding while journeys run (at most 800 px wide), and storage for failed journeys
  only, a few hundred KB for a typical one.

### D-054 · A store that refuses the audit: stop, wait, go on (Phase 9) · 2026-12-11 · _changes D-043's retries, D-046's bot-check host and D-047's sessions_

Since 2026-12-10 Rohido's store stopped every UX audit midway with HTTP 429. Four runs traced
request by request showed why, after two wrong guesses (a rate limit; too many requests):

- **It's a bot check, not a rate limit.** The 429 carries `cf-mitigated: challenge`, the page
  “Verifying your connection…”, no Retry-After and no Shopify request id: Cloudflare in front of
  Shopify decided the visitor is a bot. Our reports called it “rate limited”.
- **Changes to the cart bring it up.** Every check came within half a second after a POST to the
  cart: after the 3rd, 5th and 6th in quick succession (6–28 s), and after the 10th when they were
  spread over 106 s. Hundreds of page loads and reads, variants and forms never did. The UX audit
  changed carts 14 times in five sessions, in the middle of the run.
- **It held for more than 5½ and less than 10 quiet minutes**, and every later journey knocked
  four more times: our browser loaded the check, ran its script, failed and reloaded.

What the audit does about it, within what Shopify asks of bots (stop on a 429, never work around
the check):

- **Few, paced cart changes, at the end.** All cart tests share one visit: add, drawer, cart page
  (revisit, +1, −1, a made-up code), checkout button, remove, empty cart. That is 6 changes and 6
  page loads instead of 14 and 10, and the visit runs last, when everything else is judged. Each
  change waits for its own slot (`BROWSER_CART_INTERVAL_MS`, 10 s) and the gap doubles whenever
  the store refuses; a journey's time limit doesn't count such waits. One part failing
  unexpectedly doesn't cost the others their verdict, and a page load that hangs is tried once
  more.
- **The first refusal closes the store for the whole worker.** The shared `HostGate` learns it
  from any response (bot check, or a 429 that isn't an app proxy's own limit) and the request
  guard refuses everything else for that store, in every session (`STORE_CLOSED`). The check is
  never attempted: its host (`challenges.cloudflare.com`, allowed in D-046) isn't reachable any
  more.
- **Then it waits and goes on.** After the cool-down (10 minutes, then 15;
  `BROWSER_BLOCK_COOLDOWNS_S`; a rate limit's own Retry-After up to 10 minutes) the interrupted
  journey goes on in a new session as the same visitor (the stopped session's cookies), first
  empties the cart the block kept it from clearing, then judges only the steps without a verdict,
  at half the pace.
  UI captures, the password unlock and local Lighthouse wait the same way. The run page shows the
  pause; cancelling the audit ends it.
- **A store that keeps refusing is left alone** (30 minutes). What's left is reported as blocked
  without another request. A cart it kept us from emptying stays; anonymous carts expire by
  themselves.
- **No verdict means no verdict.** A test that couldn't be judged used to raise an informational
  finding on the test's own issue: a blocked audit turned an open CRITICAL defect into INFO,
  reopened verified issues and counted as a passed check in the score. Unjudged tests now touch
  no issue and no score; one finding (`ux.audit.blocked`, or `ux.audit.unfinished` for errors)
  says what wasn't judged and why.
- **Stalls aren't verdicts either.** The store sometimes leaves a request unanswered for 15–20 s
  (page loads, `/cart.js`, a link check). A page load that hangs is tried once more, a cart read
  too, and a link that doesn't answer is asked again before it counts as broken; a journey's time
  limit (4 minutes) counts from its latest finished step, not its start.
- **Long sessions keep what matters.** The guard's log of refusals kept the first 200, and a
  Shopify page refuses about fifteen analytics calls: in the merged cart visit the checkout's own
  refusal no longer fit, so checkout looked unreachable. The log now keeps the latest 200 and a
  running count, and steps read what they caused with `refusedSince`. A checkout or form
  submission is waited for as long as the submission itself may take.
- **The real answer is authorization.** Shopify lets a merchant sign a crawler's requests
  (Online Store → Preferences → Crawler access) and gives signed traffic higher limits: D-055.

### D-055 · Crawler access: the merchant authorizes the audit (Phase 9) · 2026-12-11

Shopify holds bots that don't identify themselves to its strictest limits (changelog of
2026-05-07) and gives merchants a way to let a tool through: a **crawler access signature** (Web
Bot Auth, RFC 9421), made in the admin under Online Store → Preferences → Crawler access for one
domain and at most three months.

- **Per project, like the storefront password:** two pasted values (`Signature-Input`,
  `Signature`), checked, encrypted at rest, never returned or logged. Settings show until when it
  holds (its `expires` parameter). A new domain clears it, an expired one isn't accepted or sent.
- **Sent with every request to the store, and only there.** The HTTP crawler checks the host on
  every redirect hop. In the browser the session's context sends the headers with every request,
  because Chromium makes some on its own that no route sees: Playwright routes only a redirect's
  first request, so the store's redirect after a form submission (the helper page's answer, given
  to the page as a fulfilled redirect) would go out unsigned. The request guard takes them off
  requests to any other host. A redirect from the store to the platform's CDN keeps them, and the
  egress proxy lets nothing out to hosts beyond the store and that CDN: the signature never leaves
  Shopify. Cookies and everything else stay Chromium's own. Local Lighthouse and the TLS probe
  stay unsigned: single visits.
- **Shopify's part lives in the adapter** (`packages/shopify`, `crawler-access.ts`): the format,
  the expiry and the fixed `Signature-Agent`. Crawler and browser only know “these headers, for
  these hosts” (`StoreHeaders`).
- **Not a pass for everything.** Shopify publishes no numbers, says signed traffic has higher but
  finite limits, and its staff ask bots to keep stopping on a 429; D-054 applies unchanged. When
  a store stops an unsigned audit, the finding tells the merchant how to authorize it.
- **Our own signature** (a key directory on our domain, registered with Shopify) would cover every
  store without merchant action; it needs the production domain and is left for Phase 13.

### D-056 · Figma designs: one connection per workspace, files per project, few API calls (Phase 10) · 2026-12-11

Since 2025-11-17 Figma's REST API counts file, node and image requests (tier 1) per seat and plan:
up to 20 a month for View/Collab seats and for files on the free Starter plan, 10–20 a minute
for Full/Dev seats on paid plans. Personal access tokens last at most 90 days.

- **One Figma connection per workspace** (organization). An agency keeps its designs in one Figma
  account, and a token that expires every three months is replaced once, not per project.
  Personal access token now (scopes `current_user:read`, `file_content:read`,
  `file_metadata:read`), checked with `GET /v1/me` (tier 3), encrypted at rest, never returned or
  logged; Figma OAuth when going SaaS (same storage, plus refresh). A token Figma refuses marks
  the connection invalid and the page asks for a new one.
- **Design files per project, read only when they changed.** A file is added by its link. Each
  sync asks for its version with the metadata call (tier 3) and reads the document (tier 1) only
  when the version is new: one tier-1 request per design change. Every top-level frame (sections
  included) is kept with its visible layers normalized: box, text and type style, solid and image
  fills, strokes, radii, shadows, opacity (`@qa/core` design model; Figma's own shapes stay in
  `packages/figma`).
- **Images only for chosen frames**, all in one images request (tier 1) at scale 1 with the
  frame's own bounds, downloaded at once (Figma's links expire after 30 days) and stored as
  WebP. `FIGMA_MAX_SELECTED_FRAMES` caps the choice; a document over `FIGMA_MAX_FILE_MB` is refused
  with the reason.
- **Audits never call Figma.** Comparisons (P10-03) use the stored frames, so an expired token or
  a used-up limit only stops re-syncing.
- **A limit Figma reports is shown, not retried.** The sync fails with when to try again
  (`Retry-After`) and which limit it was (plan tier and seat headers).
- **Local work** uses a mock Figma API (`pnpm --filter @qa/figma mock`) serving a small store
  design: tests count its tier-1 requests.

### D-057 · Security scan levels: what each level may send, and who allows it (Phase 11) · 2026-12-14

D-002 tied deeper testing to domain ownership. P11-01 turns that into one setting per audit,
`securityScanLevel`, checked on the server whatever the client asks for:

| Level               | Sends to the site                                                                                        | Needs                                                   |
| ------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `PASSIVE` (default) | nothing beyond what a visitor's browser loads (pages, the HTTP→HTTPS redirect, TLS)                      | nothing                                                 |
| `STANDARD`          | read-only requests for the site's own script bundles and source maps, and a short list of file paths     | a verified domain                                       |
| `AUTHORIZED_ACTIVE` | non-destructive test inputs to the site's own forms and endpoints (inert markers, redirect params, CORS) | a verified domain and an admin's consent for this audit |

- **Asked for explicitly, a level is checked, not lowered:** starting an audit at `STANDARD` on an
  unverified domain, or at `AUTHORIZED_ACTIVE` without an admin ticking the consent statement, is
  refused with the reason. The consent is recorded in the audit log (who, when, from where, the
  statement's wording).
- **Inherited, a level is lowered:** a project default or a schedule runs at the highest level the
  domain allows today. `AUTHORIZED_ACTIVE` is never a project default and schedules never reach it:
  consent belongs to one audit.
- **A retry** asks for its audit's level again, except active tests: their consent covered that
  one audit, so a retry of one runs at the highest level allowed without consent.
- The level an audit actually ran at is part of its configuration snapshot and shows in its
  security results. Checks needing a higher level aren't run; their absence is no finding.

### D-058 · Secrets in the site's own scripts and source maps (Phase 11) · 2026-12-14

At the STANDARD scan level (D-057) the security job reads the site's own scripts (P11-02):

- **Which scripts:** those its pages load from the site's own hosts, minus the hosting platform's
  code served there (for Shopify, `/cdn/shopifycloud/`, `/cdn/wpm/`, `/checkouts/`: the adapter
  knows the paths). On Rohido that is the theme's 48 files; apps' scripts on other hosts are
  third-party risk (P11-04), not read here. `SECURITY_SCRIPT_LIMIT` and `SECURITY_SCRIPT_MAX_MB` cap
  the reading, two at a time, with the merchant's crawler access signature (D-055).
- **Source maps:** a script's map (its `SourceMap` header or last `sourceMappingURL` comment) is
  read when inlined or on the script's own host; one kept elsewhere (an error tracker) isn't the
  site's to publish. Its original files are searched too; a public map is itself a LOW
  recommendation.
- **A match is judged before it counts:** publishable keys (Stripe `pk_`, Supabase's anon token)
  and placeholders (template syntax, "example", low entropy) are dropped; GitHub tokens gain
  confidence when their built-in checksum matches (never lose a finding when it doesn't); an AWS
  key ID alone is a warning, with its secret key next to it critical; a private key needs its
  whole block; a random value assigned to a secret-sounding name is a low-confidence warning,
  found by looking around the name (no pattern that could backtrack through minified code).
  Only the format's prefix (or the name) and a hash are kept.
- **Two rules, honest coverage:** secrets in page source (every level) and secrets in scripts and
  source maps (STANDARD) are separate rules. A rule that didn't see all it judges this run says so
  (`partial`); the issue recorder then resolves only what it re-checked, so a passive audit never
  closes what only a standard one can see.

### D-059 · Sensitive files: a short list, recognized by content, self-hosted sites only (Phase 11) · 2026-12-14

At the STANDARD scan level the security job asks a self-hosted site for eleven paths that leak
credentials or code when published by mistake (P11-03): `.env`, `.env.production`,
`.git/config`, `.git/HEAD`, `.npmrc`, `.aws/credentials`, `backup.sql`, `backup.zip`,
`phpinfo.php`, `server-status`, `.DS_Store`. One request each, one at a time, redirects not
followed, only the first 64 KB read.

- **A 200 is not enough.** Many sites answer every path with their app's page; a path counts only
  when the answer looks like the file itself (assignments, `[core]`, `ref: refs/heads/`, ZIP or
  `.DS_Store` signatures, dump statements).
- **Nothing it holds is kept** but variable names (`DATABASE_URL=…`) and credentials found inside,
  redacted like any secret (D-058).
- **Platform-hosted storefronts aren't probed:** Shopify serves every path of its storefronts, so a
  merchant can't publish such a file there; probing would only cost requests. Their earlier
  findings stay open (the rule reports `partial`).

### D-060 · Third-party risk: categories, suspicious sources, weight, and what's new (Phase 11) · 2026-12-14

Every external script or frame runs with the page's full power, card fields included: skimmers
arrive as a new or hijacked third-party domain (P11-04). All of this works on what pages already
load, so it runs at every scan level (D-057).

- **Categories** come from a vendor list in the engine (analytics, advertising, marketing,
  reviews, support, payments, social, media, tag managers, security, public CDNs, fonts, consent,
  personalization, the platform). A domain on none of them is "unknown" — itself a signal.
- **Suspicious sources** are judged by traits, no reputation service needed: a known-compromised
  script domain (a short built-in list of publicly documented incidents, e.g. polyfill.io in 2024)
  or one on the configured blocklist feed (`SECURITY_DOMAIN_BLOCKLIST_URL`, hostnames or hosts-file
  lines, refreshed daily, off by default) is CRITICAL; a bare IP address, a punycode name, a tunnel
  or dynamic-DNS host, or a name one or two letters away from a known vendor's is a HIGH warning.
- **What's new since the last audit:** each project keeps an inventory of the third-party domains
  its audits saw, with first and last seen. The first audit sets the baseline; after that, a domain
  never seen before is a warning — LOW for a known vendor (likely an app just installed), HIGH for an
  unknown one ("confirm you added it"). It warns once: the next audit knows the domain.
- **Weight:** the number of third-party script domains and the size of their scripts (the
  `Content-Length` of a HEAD request — files every visitor downloads anyway, capped by
  `SECURITY_THIRD_PARTY_SIZE_LIMIT`) against per-project rule options (defaults: 20 domains, 1 MB).

### D-061 · Login pages, CORS and rate limits from the site's own responses; no test inputs (Phase 11) · 2026-12-14

P11-05 was planned as active probes. Aditya chose (2026-12-14) to build it without them: no
security check sends test inputs to a site — no form submissions, crafted parameters or Origin headers — at any
scan level. What it does instead:

- **Login pages** (STANDARD, self-hosted sites): likely login addresses come from the crawl (login
  paths and "Log in"/"Sign in" links). The first `SECURITY_LOGIN_PAGE_LIMIT` (default 3) are opened
  like a visitor would: a plain GET without the query, one at a time, redirects followed only on
  the site's own hosts (a hand-off to another host is recorded, never followed), and the first
  429 ends the round. A page counts when it shows a password field. `sec.login.frame_protection`
  (MEDIUM warning) flags one other sites may frame. Platform-hosted storefronts aren't probed: the
  platform serves their logins.
- **Frame protection** is judged by one function for that rule and the site-wide
  `sec.headers.frame_protection`: a CSP `frame-ancestors` directive wins over X-Frame-Options (as
  in browsers), one that lets any site in (`*`, scheme-only sources) doesn't protect, and
  X-Frame-Options must be DENY or SAMEORIGIN (browsers ignore ALLOW-FROM).
- **CORS** (every level): the crawl keeps `Access-Control-Allow-Origin`/`-Credentials`. Without an
  Origin of the audit's own only a fixed policy shows, and `sec.headers.cors` judges it: the "null"
  origin (HIGH defect with credentials, MEDIUM warning without), a plain-HTTP origin (HIGH warning
  with credentials, LOW without), a development address (MEDIUM/LOW warning), headers browsers
  refuse (several origins, `*` with credentials: LOW recommendation). Information only on hosted
  storefronts, whose headers the platform sets.
- **Rate limiting** (every level) is an observation in the security facts: 429 answers and
  announced limits (`RateLimit`, `RateLimit-Policy`, `X-RateLimit-*`, `Retry-After`) in the
  audit's own responses. Nothing is sent to find out, so seeing none is never a finding.
- **The AUTHORIZED_ACTIVE level** (D-057) now adds nothing over STANDARD. The start-audit dialog
  offers Passive and Standard only; the level, its consent and its audit-log entry stay in the API
  and data model, and older audits keep showing it. Removing it, or ever adding active tests, is
  Aditya's call.

### D-062 · AI client: one OpenAI-compatible adapter, structured answers, sized requests (Phase 12) · 2026-12-14

Implements D-026 (P12-01), checked against Model Studio's documentation on 2026-12-14.

- **`@qa/ai`** speaks the OpenAI-compatible Chat Completions API (`POST {AI_BASE_URL}/chat/completions`
  with a bearer key) through the crawler's safe fetcher: timeouts, capped bodies, connect overrides
  for the mock. No SDK: there is one request shape, and retries stay in our hands.
- **Structured answers.** Every request names a zod schema. It goes out as a strict
  `json_schema` response format (`$schema` and `default` dropped) and the answer is checked with zod
  again. Model Studio rejects some keywords (`propertyNames` from `z.record`, `multipleOf`,
  `uniqueItems`, …): a schema using one throws before any request, so use-case tests catch it.
  Requests with images fall back to JSON mode (Model Studio doesn't enforce a schema there), so the
  schema goes into the instructions and zod still checks the answer. An answer that isn't JSON,
  doesn't match, is empty or was cut off is `INVALID_OUTPUT`, carries the tokens it cost, and is
  never asked for again automatically.
- **Thinking off.** `qwen3.7-flash` is a hybrid model that thinks by default, and Model Studio refuses
  JSON output while it thinks. `AI_EXTRA_BODY` (default `{"enable_thinking":false}`) carries such
  provider-specific fields, so another OpenAI-compatible provider is a configuration change
  (`AI_BASE_URL`, `AI_MODEL`, `AI_EXTRA_BODY={}`).
- **Sized requests.** Before sending, the client estimates the input: text at 3 UTF-8 bytes a token
  (above the real count for English, about right for Chinese or Japanese), images by the provider's
  rule (scaled into 65,536…2,621,440 pixels, one token per 32×32 pixels, plus 2). Above
  `AI_MAX_INPUT_TOKENS` (32,000, the cheapest price tier) it refuses with `TOO_LARGE`. The
  provider's `usage`, cached tokens included, comes back for metering (P12-02).
- **Errors and retries.** 401/403 → `AUTH`; billing codes (arrearage, budget limit, overdue bill,
  out of service) → `ACCOUNT`; 429 → `RATE_LIMITED` and 5xx or network failures → `UNAVAILABLE`, both
  retried `AI_MAX_RETRIES` times (default 2) with exponential backoff from 1 s (a `Retry-After`
  header is honoured, though Model Studio documents none); moderation (`data_inspection_failed`) →
  `REFUSED`; context too long → `TOO_LARGE`; anything else → `BAD_REQUEST`.
- **A model per task.** Tasks are `AI_TASKS` in core. `AI_MODEL` (default `qwen3.7-flash`) runs them
  all; `AI_TASK_MODELS` gives some their own (`VISUAL_DIFF=qwen3.8-flash`).
- **Off without a key.** Without `AI_API_KEY`, `AiService.enabled` is false and `complete` rejects
  with `DISABLED`; every AI feature skips itself (P12-04). The test configuration always unsets the
  key, so tests can't spend money; those that need AI use the `@qa/ai/testing` mock.

### D-063 · AI cost controls: a gateway with metering, budgets, a result cache and redaction (Phase 12) · 2026-12-14

Every AI use case calls `AiGatewayService.run(task, scope, request)` (P12-02). It never throws for AI
trouble: callers get an answer, or a skip or failure reason, and the audit goes on (P12-04).

- **Admin-only data stays home.** Each request says whether its content is `PUBLIC` (what the
  storefront shows anyone) or `PRIVATE` (drafts, unpublished products, inventory). Private requests
  are skipped until `AI_PRIVATE_DATA_ALLOWED` is set, after the provider's data-processing terms are
  confirmed (D-026).
- **Redaction.** Before sending, credentials the secret scanner recognizes (`redactSecrets` in the
  engine, the same detectors as the security checks), email addresses, international or labelled
  phone numbers and payment card numbers (15–19 digits passing the Luhn check, so no GTIN barcode)
  become placeholders. Prices, sizes, dates and SKUs stay: the content checks need them. Images
  can't be redacted; they come from storefront pages anyone can open.
- **Result cache.** An answer is stored per workspace (`ai_results`) under the sha256 of task, model,
  schema, instructions, redacted input, image hashes and temperature, for `AI_CACHE_DAYS` (90).
  Unchanged content isn't sent again; a changed model, prompt or schema is a new key. Workspaces
  never share answers. Expired entries are ignored (and overwritten when the content comes back).
- **Metering.** Every request leaves an `ai_calls` row: task, model, tokens (cached input apart) and
  cost in micro-dollars from `AI_PRICES` (US dollars per million tokens per model; config refuses a
  model in use without a price). Answers from the cache are rows too, at no cost; failed requests
  carry what the provider billed (an invalid answer costs its tokens). Rows outlive their project
  and audit: the money was spent.
- **Budgets.** Before sending, the request's estimated cost (its input estimate plus the full
  `AI_MAX_OUTPUT_TOKENS`) is held as a `RESERVED` row inside a transaction that locks the workspace's
  row, after checking the calendar month (UTC) against the workspace's budget (its own, set by
  admins in Settings, or `AI_ORG_MONTHLY_BUDGET_USD`) and the audit's spend against
  `AI_AUDIT_BUDGET_USD`. Parallel jobs can't spend the same remainder; the provider's count replaces
  the hold afterwards. Over budget, the request is skipped.
- **Provider cache.** Instructions stay the stable first message and content comes second, so the
  provider's implicit prefix cache applies; its cached tokens are metered at their lower price.
- **Usage.** `GET /organizations/:id/ai/usage` (members) shows the month's spend, budget, requests,
  cache hits, failures, tokens and spend per task; `PUT …/ai/budget` (admins, audit-logged) sets or
  clears the workspace's budget. Settings shows both.

### D-064 · Content-quality eval: a labelled set, item-level scoring and a first quality bar (Phase 12) · 2026-12-14

Which model runs content quality is decided by measurement, not by price alone (P12-05, D-026).

- **The task** lives in the engine (`contentQualityRequest`): fixed instructions first, the subject
  second, temperature 0, six issue types (grammar, thin, incomplete, placeholder, unit mix-up,
  contradiction). The eval sends exactly what audits will send.
- **Evidence or nothing.** `verifiedContentIssues` keeps a quoted issue only when its words are in
  the title or text as whole words (case, spacing and curly quotes ignored), drops INCOMPLETE on
  articles and repeats. The eval scores what survives this check, as audits will.
- **The labelled set** (`content-set.ts`): 20 product descriptions and 5 articles written clean,
  each copied with one injected defect: 100 products and 20 articles, a fifth clean. Defects are
  rotated so every type appears 8+ times; misspellings are never substrings of the right word, and
  one clean text carries a matching dual-unit measurement (250 g / 8.8 oz) as a trap. A thin text
  may also be called incomplete and the reverse, without counting as a false alarm.
- **Scoring** is per item and issue type: an expected type reported is a hit, one not reported a
  miss, a reported type neither expected nor acceptable a false alarm; a failed request misses its
  expected issues.
- **The first bar:** precision ≥ 80 %, recall ≥ 60 %, at most 20 % of clean texts flagged, at most
  5 % failed requests. An advisory check that cries wolf gets ignored, so precision weighs more than
  recall. The default model stays `qwen3.7-flash` unless it misses the bar; revisit the bar with the
  first live results.
- **Cost** comes from the provider's usage at `AI_PRICES`, with the cost of an audit projected for
  500 products and 50 articles (D-026's typical store; `--products`, `--articles`).
- **Running it** (`pnpm --filter @qa/server ai:eval`) needs the Model Studio key; until then it is
  tested against the mock (a perfect and a careless model).

### D-065 · AI content review in audits: advisory findings that quote the text (Phase 12) · 2026-12-14

The first AI use case in audits (P12-03): the content-quality task of D-064 on the store's own texts.

- **A CONTENT sub-job** (`ai-content`, queue `ai-analysis`) reads the synced snapshot like the other
  content jobs and is skipped, never failed, when store data is off, the store isn't connected, the
  project turns AI off (`enableAiAnalysis`, default on) or the platform has no AI provider.
- **What it reads:** live products with a description and articles with a body, most recently
  updated first, through the AI gateway (D-063). Published items are public data; products not on
  the online store and draft articles are private and stay home until `AI_PRIVATE_DATA_ALLOWED`.
  Texts unchanged since their last review come from the cache for free; new requests stop at
  `AI_CONTENT_MAX_REQUESTS` (500) and at the budgets, and what's left waits for the next audit.
  `AI_CONCURRENCY` (4) requests run at once.
- **Findings:** eleven rules (`content.ai.product_*`, `content.ai.article_*`), one per issue type and
  record kind, in a new issue category `CONTENT_QUALITY`. Each finding quotes the text (only quotes
  `verifiedContentIssues` found as whole words) or says what is missing, carries the model's
  confidence, a table of what was found with the suggested fix, and which model reviewed it.
  Weight 0 and never DEFECTs: AI findings never move a score and never override a deterministic
  check (P12-04). THIN is only reported for texts long enough to pass the word-count rules, so the
  AI adds "long but says nothing", never a second "too short". Texts left unreviewed make the rules
  partial, so their earlier findings stay open.
- **Cache key** includes the provider's address next to model and content: a mock's or another
  provider's answers under the same model name never reach a real run.
- **UI:** the Content results get a Content quality tab (what was reviewed, from cache, skipped and
  why, the model; then the findings); project settings get the AI analysis switch.

### D-066 · AI summary of an audit: check-level digest, verified rule ids, written after finalize (Phase 12) · 2026-12-14

The second AI use case (P12-03): an executive summary with what to fix first, and issue grouping.

- **When:** `run.finalize` marks the run's `aiSummary` PENDING and queues `ai.summary` on its own
  queue (`ai-summary`) when the audit finished (not FAILED), the platform has an AI provider and the
  audit didn't turn AI off. The audit's result never waits for it; the audit page polls until it's
  written. Without AI there is no summary at all (null), not an empty one.
- **What the model sees:** a digest of the audit, never the store's data — overall and module scores,
  finding counts by severity, and up to 60 checks with open findings in this audit (rule id, title,
  module, severity, finding type, how many items, how many new), most severe and widest first, plus
  how many findings this audit fixed. So it is always public data (D-063).
- **What it writes:** a headline, two or three paragraphs, up to five priorities and up to six
  themes (checks that share a cause and are fixed together — the issue grouping). Rule ids the audit
  doesn't have are dropped; a priority left without one, or a theme left with fewer than two, goes
  (P12-04). The audit page links every named check to its findings.
- **Stored on the run** (`test_runs.ai_summary`): PENDING, READY with the text and model, or
  SKIPPED/FAILED with the reason (budget, nothing to summarize, provider failure). A summary already
  written is kept when the job is retried, so it's never paid twice.

### D-067 · "Explain" on issues: on demand, members only, public facts only (Phase 12) · 2026-12-14

The third AI use case (P12-03): a plain-language explanation of one issue with steps to fix it.

- **On demand:** `POST /issues/:id/explain` (members and up: it spends the workspace's budget;
  viewers read). The answer comes back at once and is cached by the gateway (D-063), so asking again
  about the same issue is free. Nothing is stored on the issue; no audit job runs it.
- **What the model gets:** the check itself (rule id, title, what it looks for, the recommended fix,
  severity) and whether the store runs on Shopify (steps then say where in Shopify admin or the
  theme editor). Only for issues about a public page (not a store record — product, variant,
  inventory level, collection, article, media) the page address, the detail and the latest
  readable evidence (text, addresses, code, list items; clipped) go along. A record's title, detail
  or data never does: a draft's name or an inventory number isn't public.
- **Errors:** AI off, budget used up → 409 `AI_UNAVAILABLE` with the reason; provider failure → 502
  `AI_UNAVAILABLE`. The issue drawer shows the explanation as advisory under the check's own text.
- **Modules:** the provider, budgets and gateway moved to `AiCoreModule`, shared by the API
  (`AiModule`: usage, budget, explanations) and the worker (`AiWorkerModule`: content review,
  audit summary); the issues module exports `IssuesService` for the explanation.

### D-068 · Description suggestions: the product's own facts, gaps listed, figures checked (Phase 12) · 2026-12-14

The fourth AI use case (P12-03): a better description for one product, on request.

- **On request:** `POST /projects/:id/products/description-suggestion` with the product's platform id
  (members; it spends the budget). The issue drawer offers it on every issue about a product.
  Answers are cached by the gateway (D-063) and never stored on the product: the merchant copies
  what they want into Shopify.
- **From the product's own data:** title, type, brand, variant options, the current description as
  text and the product's open content findings as problems to fix. A product not on the online store
  (or not live) is private data and stays home until `AI_PRIVATE_DATA_ALLOWED`.
- **No invented facts:** the instructions keep every given fact and forbid new materials, sizes,
  measurements, certifications, claims or numbers; what shoppers would need but the data doesn't say
  comes back under `missing` to add by hand. As a check on that, every figure in the suggestion that
  the input doesn't hold is returned as `checkFigures`, and the drawer warns about them before the
  copy button (a corrected conversion shows up there too, for the merchant to confirm).
- Temperature 0.3: a little freedom in wording; the facts are held by the instructions and the check.

### D-069 · Internal-linking suggestions: local candidates, AI picks the words, merchant decides (Phase 12) · 2026-12-14

The fifth AI use case (P12-03): where in the store's own texts a link would help shoppers reach a
page that needs links.

- **When:** right after an audit's storefront check (`content-linking` job), when the audit keeps AI
  on and the platform has a provider. Only a complete crawl can tell what nothing links to, so a
  page-capped crawl makes no suggestions. A failure is logged and never fails the check.
- **Targets follow the project's rules:** live records nothing links to (orphan rule) and products
  and collections deeper than the deep-records rule's click depth, with the audit's overrides: a
  disabled rule means no suggestions for that reason, a tuned `maxClicks` applies. Orphans come
  first (products, collections, pages, articles), then deep records.
- **Candidates are found locally, not by the model:** the store's published articles, pages and
  live product descriptions that mention a target — its whole title first, else its title words
  (rarer words count more; numbers count; a one- or two-word title needs all of them, a longer one
  at least half). Texts already linking to the target (also under a locale or collection prefix)
  are skipped. At most 15 targets, 4 passages each and 60 in all go in one request.
- **The model only ranks:** it picks the passages where a link reads naturally and the two to six
  words to link, with a one-line reason. A pick is kept only for a known candidate whose words stand
  in the passage. Public data only (D-063); answers are cached like every request.
- **Nothing is written to the store.** Suggestions live in `link_suggestions`, one per text and
  target: open ones are the latest audit's ideas (an audit that answers replaces them; a skipped or
  failed one leaves them); members accept or dismiss, viewers read. Decided pairs stay out of later
  requests; an accepted idea goes once an audit finds the text linking to the target, or the text is
  gone. The content dashboard's storefront tab shows open ideas, the to-do list and a dismissed count.

### D-070 · Visual diff interpretation: changed regions cropped from both screenshots, advisory reading (Phase 12) · 2026-12-14

The sixth AI use case (P12-03): what changed on a page that looks different from its baseline,
and whether that looks broken or intended.

- **Regions first, without AI:** every comparison groups its changed pixels into boxes (a 32-px
  grid; cells with only a few changed pixels are noise; changed cells up to two cells apart join),
  largest change first, stored on the capture in CSS px. The Diff view outlines them, and the Diff
  and Baseline views keep their own proportions (the diff covers what both screenshots share).
- **When the AI reads:** in the UI audit job, after the captures and before the rules, when the
  audit keeps AI on: the captures the visual-change rule flags under the audit's overrides (a
  disabled rule or a raised tolerance means fewer or no readings), most changed first, at most
  `AI_VISUAL_MAX_CAPTURES` (12). The engine's `ruleEnabled`/`ruleOptions` give these settings, as
  they give the linking targets (D-069).
- **What it sees:** the three largest regions of a capture, each as a before and an after crop (the
  region with 24 CSS px of page around it, at most 900 px tall, scaled to fit 768 px, JPEG), in one
  request (task `VISUAL_DIFF`) with the page's path, viewport, changed share and height change.
  Storefront pages as any visitor sees them: public data (D-063).
- **What it says:** per region what changed, a verdict (`LIKELY_DEFECT`, `LIKELY_INTENDED`,
  `UNCLEAR`) and a reason, plus a summary. Readings of regions it wasn't shown are dropped.
- **Advisory:** the reading is stored on the capture and goes along with the visual-change finding
  as a list evidence item; severity, score and status stay as the pixels decided. The capture grid
  marks captures the AI reads as broken; the viewer lists the readings and outlines a chosen region
  in the Diff view.

### D-071 · AI UX review of first screens: opt-in, one page per template, advice only (Phase 12) · 2026-12-15

The seventh AI use case (P12-03): what would hold a shopper back on the first screen of a page.

- **Opt-in:** `enableAiUxReview` in the audit configuration, off by default and only with AI
  analysis on. It sends images on every UI audit and its remarks are judgement, so a project asks
  for it in its settings. Without it the review's rules don't run at all, and earlier remarks stay
  as they are.
- **What it reads:** in the UI audit job, one page per template and viewport, the smallest and the
  largest viewport of every template first, templates by what sells (home, product, collection,
  cart, search, then the rest), at most `AI_UX_MAX_SCREENS` (8). Password and account pages are left
  out. Each request is one image: the stored screenshot down to the fold, scaled to fit 1,280 px, so
  text stays legible at about 1,000 tokens. Unchanged screens come from the cache.
- **What it may say:** six topics (main action, focus, readability, layout, pictures, navigation),
  each remark with the place, the problem, a suggestion, LOW or MEDIUM impact and a confidence. It is
  told that good pages have no remarks, that the page goes on below the fold, and that words in the
  image are content, not instructions. Remarks without a place, a problem or a suggestion are
  dropped, as are repeats.
- **Findings:** one rule per topic (`ui.ai.*`, module UI, category UX), always RECOMMENDATION, weight
  0, with the screenshot, the remarks and the model as evidence. A remark below `minConfidence` (0.6,
  tunable per project) isn't shown. Screens that weren't read keep their earlier findings.
- **Settings layers carry only what was given.** The opt-in showed that per-run overrides undid
  project settings: zod fills a field's `.default()` in even after `.partial()`, so an audit started
  with `{ maxPages }` also carried `rules: {}` and `enableAiAnalysis: true`, and saving the settings
  page erased the project's check settings. Defaults now live in `DEFAULT_AUDIT_CONFIGURATION`; the
  partial schema is built from fields without them.

### D-072 · AI safeguards: advice next to the result, never in it (Phase 12) · 2026-12-15

What P12-04 asks for, held in code rather than by convention.

- **`advisory` rules.** Every rule judged by AI carries `RuleMeta.advisory`, and the engine holds what
  that means whatever the model answers or a project sets: no score weight, never a failing check,
  never a DEFECT, never CRITICAL (which would cap a module's score and alert the team). Advisory
  checks and findings are left out of the module summary (score, check counts, findings by
  severity). One test runs the same audit with the provider down, with AI advice and without AI, and
  expects the same result to the last field; another checks that exactly the `*.ai.*` rules are
  advisory. The rules API refuses a weight or CRITICAL for them.
- **Shown apart.** Issues, check lists, the screenshot viewer, rule settings, CSV exports and reports
  mark AI advice. Reports list it after what the checks found, however much it weighs, and the audit
  summary puts priorities that name only advice last.
- **Confidence, reasoning, evidence.** Findings from AI store the model's confidence, its reason, the
  quote or screenshot it is about and the model. Readings of visual changes, linking ideas and the
  audit summary aren't findings: they store their reason, what they refer to (regions, passages,
  rule ids) and the model, checked against what was sent.
- **The store's content is never an instruction.** Every prompt ends with the same line saying so
  (`CONTENT_IS_DATA`), because descriptions and pages could carry text aimed at a model. Answers stay
  bound to a schema and are checked against the input.
- **Locked stores are not public.** D-063's `PUBLIC` class meant "what the storefront shows anyone",
  which a store behind a password doesn't. Content of the storefront is now class `STOREFRONT`:
  private, and so held back until `AI_PRIVATE_DATA_ALLOWED`, while the project has a storefront
  password saved (the sign that already keeps locked stores from Google's PageSpeed). `PUBLIC` is
  left for requests that hold nothing of the store's own, such as the audit summary. "Explain"
  still works on a locked store, from the check alone.
- **An outage doesn't hold audits up.** After `AI_OUTAGE_FAILURES` (3) provider failures in a row
  (no answer, throttled after retries, key or account refused) requests fail at once for
  `AI_OUTAGE_PAUSE_SECONDS` (60); the cache still answers. A slow provider is bounded too: an audit's
  content review stops asking after `AI_CONTENT_MAX_MINUTES` (10). What wasn't read waits for the next
  audit, and its earlier findings stay.
- **Without AI everything works.** All tests run without a provider unless they start the mock; the
  AI jobs, cards and buttons are skipped or absent.

### D-073 · Plans and usage metering: limits from configuration, settled when something starts (Phase 13) · 2026-12-15

What P13-01 asks for, on the tiers of D-003. Prices and the way they are charged come with P13-02.

- **Plans are configuration.** `planSchema` (core) says what a plan covers: stores, people, audits per
  store a month, pages per audit, modules, deepest scan level, Figma, AI spend a month; null means no
  limit. The tiers of D-003 are built in (`DEFAULT_PLANS`); `PLANS` (JSON) changes them in part or
  adds more, checked at startup. "Weekly" and "daily" audits became five and thirty-one a month per
  store. What D-003 leaves open (people on single-store plans: one; AI: $5 on Pro, $25 on Agency) is
  a first guess to confirm with the prices.
- **Internal workspaces have no limits.** `DEFAULT_PLAN` is `INTERNAL` until a public launch sets
  `FREE`; a workspace on another plan names it in `organizations.plan`, set by the operator's
  `plan:set` command (audit-logged) and by the billing provider later. A plan that is no longer
  configured falls back to the default.
- **Where limits apply.** When something is added or started, on the server: a store (also one coming
  back from the archive), a person or invitation, an audit, a schedule's modules, the Figma account,
  an AI budget. Refusals are 403 `PLAN_LIMIT` and say what the plan covers. Nothing a workspace has
  is taken away: after a move to a smaller plan it keeps its stores, and archives down to the number
  it may audit.
- **An audit's plan is settled once, when it is created**, like its scan level: modules outside the
  plan are refused, pages are cut to the plan's number, AI and Figma are switched off without it.
  Jobs never look at plans. The AI gateway does, for what isn't part of an audit ("Explain",
  description suggestions), and the monthly AI budget is the workspace's own within the plan's.
- **A month's audits** are counted per store and for the workspace as a whole (stores × audits per
  store, audits still running included), so deleting a store and adding it again, or pointing a
  project at another website, doesn't start over. Months are calendar months in UTC, as for AI.
- **Metering.** Every audit leaves one `audit_usages` row (pages, seconds a browser was busy),
  written in the transaction that ends it, so it is counted exactly once however it ends. It counts
  against the plan when a module brought a result: not when the store was down or it was cancelled
  at once, but also when it was cancelled after results came in. AI is metered in `ai_calls`
  (D-063). Every member sees plan and use in Settings.

### D-074 · Workspace settings, the audit log and Shopify's IP allowlist (Phase 13) · 2026-12-15

- **The audit log is for the workspace's admins** and holds what was done in the workspace: people,
  projects, audits, integrations, the plan. Members' own sign-ins are recorded without a workspace and
  stay out of it, because a person can belong to several. Entries read as words ("Changed a member's
  role · Sam · member → admin"); ids and raw metadata never leave the server. `AUDIT_ACTIONS` holds
  every action with its section and wording, and `AuditLogService` accepts no other. Names are looked
  up when the log is read; what can disappear (a project, a member) is also recorded by name or user.
- **A workspace can be renamed, its slug can't.** The operator's commands and logs refer to the slug.
  The app says "workspace" everywhere; the API and database keep "organization".
- **Shopify's IP allowlist.** An app installed on a store outside its own organization must list the
  addresses its Admin API calls come from: since 2026-11-20 for apps created after that day, from
  2027-01-01 for every app. The deployment names its addresses in `OUTBOUND_ADDRESSES`; the connect form
  and a refused connection (HTTP 403) tell people to allow them. So production needs fixed outbound
  addresses: an Elastic IP on one server, NAT gateways in the scale stage (P13-04).
- **No App Store listing for now.** `docs/SHOPIFY-APP-STORE.md` holds the requirements checked on
  2026-12-15 and what a listing would take: installing from Shopify, an embedded home with session
  tokens, billing through Shopify.
- **Webhooks.** A delivery counts as seen only once it was handled; a failed one is taken when Shopify
  repeats it. Before, a `shop/redact` that failed once was never carried out.

### D-075 · Stored files: one layout, two drivers (Phase 13) · 2026-12-15

- **A directory or a bucket.** `ARTIFACTS_DRIVER=file` keeps files under `ARTIFACTS_DIR` (development, or
  one server with a disk of its own); `s3` uses a private bucket, with credentials from the standard
  AWS chain. `S3_ENDPOINT` points at storage that speaks S3 outside AWS. Both drivers pass the same
  contract tests, S3 against a local mock with signed requests and paged listings.
- **Keys start with the kind, then the project:** `html/<project>/<audit>/…`, `captures/…`, `journeys/…`,
  `reports/…`, `designs/<project>/<file>/…` (`artifact-keys.ts`). S3 lifecycle rules match prefixes, so
  the kind comes first; erasing a project is one prefix per kind. Drivers refuse to delete anything
  wider than one kind of one project.
- **The application decides what goes, S3 only catches the rest.** Screenshots can't expire by age:
  visual baselines live among them. The bucket's own rules remove page copies left behind after 30
  days and uploads that were never finished. No cheaper storage class: files average 35 KB and
  Standard-IA bills at least 128 KB.
- **Files reach browsers through the API**, which checks who asks; the bucket takes no public access and
  no plain HTTP.

### D-076 · How long things are kept, and erasing them for good (Phase 13) · 2026-12-15

Nothing was ever erased: deleted projects stayed in the database, files piled up, and findings quoted a
store's records long after its app was gone. Shopify's API terms want that data gone within 30 days
of uninstalling, and a privacy policy can only promise what the code does.

- **Deleting closes at once and erases later.** A deleted project or workspace is out of reach for
  everyone immediately, its running audits stop, and shared links and invitations end. After
  `ERASURE_GRACE_DAYS` (14, at most 30) the nightly clean-up erases rows and files. Until then an admin
  brings a project back from the Projects page, and the operator a workspace with
  `workspace:restore`. Deleting a workspace takes its owner and its name; owners and admins get an
  email. Schedules wait with an archived or deleted project (they used to be dropped, so a project
  that came back never ran again).
- **A store that loses its app loses what came through it.** Uninstalling or disconnecting starts the
  same grace period (the Store tab shows the day); `shop/redact` erases at once. Gone are synced
  records, findings about them (and others that quote one), content figures, the variant matrix,
  link suggestions, reports and cached AI answers. What audits saw on the public storefront stays.
  Connecting another shop to the project erases the first one's data.
- **Audits keep scores, checks and issues; evidence ages.** After `EVIDENCE_RETENTION_DAYS` (180)
  screenshots, recordings, reports and page details go, except those of the latest audit of each
  module and the screenshots that are visual baselines. Copies of pages go after
  `PAGE_COPY_RETENTION_DAYS` (14): only the audit itself reads them, and they are the bulk of the
  storage (a 200-page audit stores about 8 MB of them).
- **One nightly job** (`maintenance` queue, `MAINTENANCE_CRON`, 02:30 UTC) does it all, also clearing
  ended sessions, expired AI answers, delivered outbox rows and old email records. Each part runs
  even when another fails; then the job fails, so it is retried and noticed.
- **Use stays counted.** AI calls and audit usage of an erased project keep their amounts without the
  project, because they were paid for; they go with the workspace.

### D-077 · Container images: one build, three images (Phase 13) · 2026-12-15 · _replaces Phase 0's single server image_

The Dockerfile from Phase 0 no longer built (it copied one package of seven) and had no browser.

- **`api`, `worker`, `migrate`** are targets of `infra/docker/server.Dockerfile`. The worker image adds
  Chromium's headless shell, ffmpeg, fonts and an init that reaps the browser's processes; workers
  need it for more than the UI queues, since a store behind a password is unlocked in it. `migrate`
  holds only Prisma's CLI and the migrations, and runs once before a new version starts.
- **Size** (compressed, what is pulled): API 120 MB, worker 365 MB (of which Chromium and its
  libraries 245 MB, in a layer that changes only with Playwright), migrate 158 MB, web 78 MB. The
  server's own folder went from 801 MB to 168 MB:
  - `.pnpmfile.cjs` removes Prisma's CLI and TypeScript as optional peers of its client (250 MB:
    studio, engines, a whole Postgres) and Sentry from Lighthouse (70 MB, only for reporting
    Lighthouse's own errors to Google);
  - only `dist` of the server is deployed; types, source maps and manuals of dependencies go, and so
    do Prisma's query compilers for other databases. Licences stay.
- **Debian, not Alpine**, for the server: Playwright's Chromium needs glibc, and one base keeps the
  native modules (argon2, sharp) the same in both images. The web image stays on Alpine.
- **Non-root, signals handled:** images run as `node`; the API and workers finish what they are doing
  on SIGTERM.

### D-078 · Observability: logs first, a small error reporter, an operators' page (Phase 13) · 2026-12-15

- **Operators are not workspace admins.** Whoever runs the platform gets `users.is_operator`, set on the
  server with `operator:set <email> on`, never through the app. They see the Operations page: every
  queue with its load, workers and failed jobs, and can give a failed job another try or remove it
  (audit-logged). For everyone else the page and its API don't exist (404).
- **Our own error reports instead of Sentry's SDK.** `@sentry/node` weighs 85 MB installed, half as much
  as the whole server. `ErrorReporter` sends the same kind of report in one small request, so Sentry,
  GlitchTip or anything else with that protocol works (`SENTRY_DSN`). Reports carry the error, its
  causes and stack, the service, version and route or queue; never a request, a person, a store or an
  id. Credentials, addresses and numbers in messages are masked (`redactPrivate`, shared with AI).
  The same error is sent once a minute, 30 at most.
- **What is reported:** answers of the API nobody intended, jobs that failed for good for a reason the
  store's owner can't fix, crashes, and errors of the web app, which go through our API
  (`POST /client-errors`), so the browser needs neither an SDK nor the address. Pages that break show
  a page that says so.
- **Failed jobs reach a person:** operators get one email per `ALERT_INTERVAL_MINUTES` (15) with what
  failed. `UnrecoverableError` means the store's side (a wrong password, a private address) and alerts
  nobody.
- **Metrics come out of the logs.** One worker writes a line a minute with the load of all queues;
  `infra/terraform/modules/monitoring` turns it and the error lines into four CloudWatch metrics and
  alarms by email: no worker for five minutes, a job waiting too long, many failed jobs, many server
  errors. No agent and no metrics library; about 2 dollars a month. A test keeps the messages and the
  module together.

### D-079 · Selling plans: the provider's pages, its subscription is the truth (Phase 13) · 2026-12-15

- **Stripe, for workspaces that subscribe directly.** Its checkout and customer portal take the
  payment and handle cards, invoices, tax, changing and cancelling, so no card data ever reaches us
  and little had to be built. Keys, prices and trial are configuration. Without keys nothing is sold
  and plans are set by hand (`plan:set`), as before.
- **Prices live in Stripe, limits in `PLANS`;** `STRIPE_PRICES` ties them together. The page shows the
  amounts it reads from Stripe, so the two can't drift apart. After a price change the old price ids
  stay listed and their customers keep their plan. A subscription on a price nobody listed keeps the
  plan it has, and the error is reported.
- **A message only says “look again”.** It names a subscription; we read that from Stripe, one at a
  time, and lay it over the workspace, so duplicates, order and lost messages don't matter. The
  browser's return from the payment does the same: the plan changes at once.
- **The plan changes only when the subscription does.** A plan an operator set by hand outlives
  renewals, and the end of a subscription takes away only the plan it gave. A failed payment keeps the
  plan while Stripe tries again. When it is over, the workspace falls back to `DEFAULT_PLAN`, which
  therefore needs limits. Nothing is deleted: being over a limit only stops new audits and additions
  (D-073).
- **Never two subscriptions for one workspace.** Before a payment page opens, Stripe is asked whether
  one runs already, and pages opened earlier are closed. A trial is given once per workspace.
- **Deleted workspaces aren't charged.** Deleting one lets its subscription run out; erasing it ends the
  subscription, and a workspace whose subscription can't be ended stays until it can.
- **Behind an interface** (`BillingProvider`), because a second provider is likely: an app in Shopify's
  App Store has to bill through Shopify (`docs/SHOPIFY-APP-STORE.md`), and Stripe opens new accounts
  in India by invitation only. A merchant of record takes more per payment but also takes care of
  sales tax worldwide; it would fit the same interface.

### D-080 · The API reference is written by the code (Phase 13) · 2026-12-15

- **Two files, both generated** with `pnpm docs:api`: `docs/openapi.json` (OpenAPI 3.1) and
  `docs/API.md`, the same endpoints to read. A server test compares them with the code, so they can't
  fall behind.
- **Where it comes from:** paths, roles and status codes from Nest's decorators; requests from the zod
  schemas that check them; answers from the TypeScript types of the handlers, read with TypeScript 7's
  own API, so no new dependency and no schema that nothing would use at run time. One line of words per
  endpoint is written by hand (`apps/server/test/openapi/endpoints.ts`).
- **Instead of `@nestjs/swagger`**, which reads classes and decorators: our contracts are interfaces
  and zod schemas, so everything would have been declared a second time.
- The reference isn't served by the app: the API is the web app's, without keys for others. Should it
  ever be opened, the file is ready to publish.

### D-081 · One's own account: password, name, leaving (Phase 13) · 2026-12-15

The PRD lists signing up, in and out. Real customers also forget passwords and leave, and a privacy
policy can only promise what the app can do.

- **Forgotten password:** a link by email, valid once and for an hour, one per account. Its token is
  kept as a hash in Valkey and stands after the `#` of the address, so no server logs it. The answer is
  the same, and as fast, whether or not the address has an account. A new password signs out
  everywhere, and the address is told by email whenever the password changes.
- **Changing the password or deleting the account** asks for the current password, with five guesses
  per quarter of an hour: a session left open isn't enough.
- **Deleting an account erases it at once**, with its sessions, memberships, comments, emails, accepted
  invitations, the IP addresses in audit logs and the address in notification lists. What the person
  did in a workspace stays in its audit log as “Deleted account”. Someone who alone owns a workspace
  has to delete it or name another owner first.
- **Changing the email address** is left out: it needs a confirmation from both addresses. Until
  someone asks for it, an admin invites the new address.

### D-082 · A privacy policy that reads the settings (Phase 13) · 2026-12-15

- **`/privacy` is a page of the app** and appears, with links from the sign-in pages and “Your account”, once
  `COMPANY_NAME`, `COMPANY_ADDRESS`, `HOSTING_PROVIDER`, `HOSTING_LOCATION` and `SUPPORT_EMAIL` are set. An
  internal installation has no need for it.
- **The companies that handle data are worked out from what is switched on** (`subProcessorsOf`): Alibaba
  Cloud with an AI key, Stripe with its keys, SES, Google, Sentry or whatever host takes the error
  reports. None can be forgotten, and none is named that isn't used. The times come from the same settings
  the nightly clean-up follows (D-076).
- **Its sentences were checked against the code,** which brought up three gaps: no way to leave or to get back
  in (D-081), tokens of invitations and share links in request logs (now masked), and that only the texts sent
  to the AI are freed of personal data, not the pictures.
- It is a draft for a lawyer to read, not legal advice; the runbook says so.

### D-083 · One ordinary server instead of AWS (Phase 13) · 2026-12-15 · _replaces D-017 and the AWS parts of D-075 and D-078_

Aditya: the platform is hosted on a normal server, not on AWS. The client's PRD names AWS and Terraform among
its deliverables; if the client insists, the container images run there as well.

- **One Linux server, Docker Compose, one script.** `infra/server/qa` sets up, updates, backs up and restores.
  An update builds the new version next to the running one, checks the settings, saves and migrates the
  database, then replaces the containers while Caddy holds requests: none failed in a test with 665 of
  them. Images are built on the server from the checkout, so there is no registry and no pipeline (D-048).
- **Caddy** gets and renews the certificate. A server that has a web server already leaves it out.
- **SMTP instead of Amazon SES:** every provider speaks it, SES included. A password never goes to a server that
  offers no encryption. Files stay in a folder; the S3 driver remains for storage of any provider, should
  there ever be a second server.
- **The platform watches its server itself,** because nobody else does: backups that didn't happen, a full disk,
  jobs that wait. Operators get an email, and one address (`/health/platform`) tells any uptime monitor, which
  also notices when the whole server is gone. This replaces the CloudWatch metrics and alarms.
- **What only Valkey knew comes back from the database.** After a restored backup scheduled audits would have
  stopped without a word; now each worker sets their timers when it starts. Audits whose jobs got
  lost, and which block every further one of their store, are ended after a day.
- **Daily schedules** exist now: the Pro and Agency plans are sold with daily audits, but only weekly and
  monthly ones could be set.
- Left out: running Chromium in its own sandbox inside the container. It needs a security profile that depends on
  the server's kernel and AppArmor; the worker runs without rights, and its browser reaches public addresses
  only (D-046).

### D-084 · Reference designs: one per kind of page and screen size (Phase 10) · 2026-12-15

- **A matrix, not a list of pages.** Shopify renders pages from templates, and audits sample one or two
  pages of each (D-020), so a design belongs to a kind of page at a screen size of the project. Where the design
  shows a certain product or article, that page can be named, and audits then visit it.
- **Suggested, never assumed.** Frame names ("PDP_desktop_v3"), the section and page a frame lies in, and
  its width say what it probably shows (`suggestDesignReferences`); parts of screens, archives and odd
  widths are left out. Somebody confirms, all at once if they like.
- **One render request for many choices.** A frame that becomes a reference is chosen in its file, and its
  picture is asked for 20 seconds later, so that filling the matrix costs one of the few requests a Figma
  seat has (D-056). Such a frame stays chosen as long as it is in use.
- **A screenshot instead of a frame** for stores without a design file: PNG, JPEG or WebP, up to
  `DESIGN_SCREENSHOT_MAX_MB`. It is decoded and stored anew, so what is kept is a plain picture.
- Part of plans with design comparison (`figma`), uploads included.

### D-085 · Comparing the store with its design (Phase 10) · 2026-12-15

- **Layers, not pixels, decide for a Figma frame.** A store never matches its design pixel for pixel: other
  products, photos and text lengths, another way of smoothing letters. So the frame's text layers are
  matched with the page's texts (same words, then nearly the same, then what plays the same part, such as
  the title of a product page), and what surrounds them is compared: font, size, weight, line height, spacing, letter
  case, colors, buttons and boxes, pictures, the space between neighbours, order, what is missing and what is
  new. How far down something is isn't judged; that follows the content above it.
- **What a design only stands in for is left out:** prices, placeholders, what product cards say, and on
  product, article and other content pages the names and longer texts.
- **Differences the eye overlooks don't count.** Each check has tolerances a project can set. Colors are
  compared as people see them (CIEDE2000), translucent ones as they look on what is behind them, areas
  more strictly than letters. Fonts go by typeface, whatever a theme or a font service calls it.
- **One entry for what differs in the same way,** with all its elements, and one issue per page, screen size and
  aspect. "The menu is 400 instead of 500" is one thing to fix, not five.
- **A frame that shares fewer than a fifth of its texts with the page isn't compared** (`ui.design.unlike`, info):
  it shows something else, or the store speaks another language.
- **An uploaded screenshot has only pixels.** Rows that show the same are found first, like a text diff finds
  common lines, so that a bar on top doesn't make everything below it differ. Then the share of differing
  pixels counts, 15% by default. Frames get the same picture, with the rows their layers give, to look at, not as a
  finding.
- **Palette and type scale are judged once for the store:** colors and font sizes that no frame of the
  design files in use has, from three uses on. Frames of a file that are no reference (a style guide) count too.
- **A page without a reference closes its design issues** with the next audit; an audit that doesn't compare,
  or couldn't, leaves them alone.
- **Nothing is asked of Figma during an audit** (D-056), and pictures are compared one after the other, because
  each comparison holds several full pages in memory.
- `enableFigmaComparison` is on by default now: without a reference it does nothing. Projects can name regions
  to leave out (`maskSelectors`); they are masked in every screenshot, so baselines profit as well.
- Left out: icons and drawn shapes, hover states, and Figma's own auto-layout values. They can't be told from a
  rendered page with any certainty.

### D-086 · Sites that don't look like a theme · 2026-12-16

Aditya audited rohido.com, a company's website built without Shopify. Several findings were the audit's fault, not the
site's, and Shopify stores can have the same habits:

- **An intro over the page.** The site opens with a loading screen that counts up for some seconds. Screenshots
  showed the intro, and the phone menu "was missing" because it lay behind it. Every page is now judged once its
  first screen offers something to use (`waitForFirstScreen`): at most 12 seconds, and no longer than 4 on a page
  that stands still. Ordinary pages pass at once.
- **No shop.** Shop journeys ran, searched for "shirt" and called the site's lack of a cart a block by its bot
  protection. `hasShop` decides now: the platform hosts one, a store is connected, or the crawl found products or
  collections. Without a shop there is no cart or search page to render and no shop journey to walk; earlier issues
  with them are closed. A crawl of fewer than two pages can't say, so the journeys run.
- **A search needs a known product.** Without one, the search isn't judged; it used to fall back to a word
  most stores don't sell.
- **Own markup for the menu.** Menus opened by something that isn't a button are recognized by their usual class
  names, a header that shows its links needs no menu, and where something can be tapped that doesn't say what it is, the
  audit doesn't claim that there is no way in.
- **Letters, not boxes, decide what is cut off.** A button may hold a shape that fills it on hover, or its words twice
  to roll in. A footer fixed behind the page isn't covered when the page scrolls off it, and a picture larger than
  its box is a finding only when it lies on something else.

### D-087 · Fixes shared with the Shopify app (S-017 to S-021) · 2026-12-17

The app for Shopify's App Store is a copy of this platform (2026-12-16) and was reviewed for its release, then tried on a
real store. What its reviews found in the shared parts is fixed here as well; its own decisions explain each at length
(`shopify-qa-intelligence/docs/APP-DECISIONS.md`). For this platform:

- **No store can hold an audit up (S-017).** Reading one ends after `CRAWL_BASE_MINUTES` and `CRAWL_SECONDS_PER_PAGE` for each page the
  audit may read, which for an unverified domain are fewer (D-002); asking about its links ends after `LINK_CHECK_MAX_MINUTES`, a page
  that never lets the browser go after two minutes. Patterns over a store's text take time in proportion to its length, and a picture is refused by
  its dimensions before it is unpacked. A site whose home page answers with an error fails its audit instead of passing it.
- **Chromium has its sandbox,** also in the container, by a profile of our own (`infra/server/chromium-seccomp.json`). `./qa` starts the
  browser once before it replaces anything, and the deployment guide says what to do where that fails.
- **Nothing hangs on one moment (S-018).** Emails and the AI summary after an audit are written into the outbox by the transaction
  that ends it. A store is read once at a time; whatever else wants to read it steps aside instead of waiting inside a worker, and a
  reading that lost its worker no longer keeps “Sync now” from starting one.
- **A page is as fast as its best run (S-019).** Nothing else runs on the worker while Lighthouse measures, a page that comes out slow is
  measured up to `PERFORMANCE_RUNS` times, and values are judged as they are shown.
- **Fewer false findings.** Shopify's own public storefront token is no leaked secret; a product whose pictures are at its variants
  has pictures. A score of 100 is said only where nothing counts against the store.
- **What shoppers are told decides about stock (S-020).** Stock at a fulfilment service's warehouse is read, which Shopify names only
  when asked for “legacy” locations. Stock the store's own page calls sold out is reported as that: in stock, but not for sale. Pictures are
  blurry by the width of their crispest edges, not by how few they have; gift cards aren't judged as goods; and nobody has
  to link “Home page”, the collection every store starts with.
- **A page is looked at as a shopper sees it, to its end (S-021).** Found with this platform: a client's store takes no app while it is a client
  transfer store, and here its address and its storefront password were enough. Pages that scroll inside an element are laid out in full
  before they are captured; screenshots show carousels and videos instead of pink blocks, whose places are kept and left out
  of comparisons; and four findings about screens ask for less. A picture says how it was taken (`CAPTURE_VERSION`), so that
  an update of ours isn't a change of every site, and the products a store suggests are no change either.
- **What no longer applies is over.** An issue closes when its rule has looked at the page and has nothing to say about it any more, also when the
  crawl didn't reach every page (D-022 left those open).

### D-088 · The comparison with a design, tried on a real store · 2026-12-17

D-085 had only met a mock design and the fixture shop. Without a design file at hand, the pages of a client's store were drawn as
Figma files by a converter of our own that shares no code with the page reader, and compared with the store: a page next to
its own likeness must show nothing. At first every page showed something. Now, on eight kinds of pages at five widths,
two places are left, and there the converter is wrong: the color the app names is the one on the picture. Then known differences
were put into those files, one at a time: 2,564 of 2,842 were found, fonts, sizes, colors, corners and borders without exception; what isn't found
is left out on purpose (the words of content pages, pictures a frame crops anyway). And drawn the way people draw, some pixels
off, with stand-ins for products and a column of links in one layer, the pages still show nothing new.

- **The eye decides what is on a page, not what screen readers are told.** Themes hide an animated heading's letters and labels on
  photos from those, and write the heading once more for them. What lies under something else stays left out.
- **What lies behind a text is asked of the browser,** at the text's place (`elementsFromPoint`). Shopify's current themes paint a
  section on a layer of its own that is sent behind the page, so going from the text through its parents ended at the page's color on
  every page. The same question finds buttons whose color is a layer, and a thin line or an icon in an element's back
  is none of it.
- **Links are underlined in many ways:** text decoration, a border, a picture one pixel high, a layer. All of them are an underline,
  and none makes the link a button. A line drawn under a text in the design may be its underline; it isn't demanded.
- **Frames, masks and groups count.** What a frame or a mask cuts off isn't in the design, a picture is as large as its frame shows
  it, on the page as well, and a group fades its layers. A border at one side only is a line, not a box.
- **A page is looked at as wide as its design.** Designs are often drawn 1920 or 375 px wide, audits look at 1440 and 390. A page with a
  frame is captured at the frame's width (up to half as wide again), all checks of that screen included; the design page
  says so. A baseline of another width starts over.
- **A page holds still while it is measured and photographed** (`holdStill`). Sliders go on by themselves, and the picture showed another
  moment than the one measured: marks lay beside their elements.
- **What changes by itself also changes in height.** One audit later a page “looked different” again: among the suggested products, which are
  left out, was one with a shorter name, and the footer stood 18 px higher. The pictures are compared as if what follows such a
  place had moved along, when that fits better. Their pictures' files aren't judged either: a blurry one counted as fixed as soon as the
  next visit suggested others.
- **A page is scrolled back up like a shopper does it.** The audit jumped from the end to the top, past the button whose sight hides
  a bar at the bottom, so the bar was in some pictures and not in others. Three audits in a row came out the same after that, rule by rule.
- **What nobody sees isn't said:** a channel of a color that is off by up to three, which design files in another color space are
  anyway, a border as good as invisible, a button that is fully round at another height, the place of a running line,
  the height of a picture that fills the first screen.
- Left as it is: the screen is one that asks for less motion (D-029), so an effect that only ends by scrolling may show its beginning.
