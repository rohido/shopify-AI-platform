# Delivery Plan — Shopify Store Quality & Intelligence Platform

> **Single source of truth for progress.** Every agent/developer reads the "Now" block first,
> works on the first unchecked item of the current phase, and updates this file (checkboxes +
> progress log) in the same change that completes the work. Never tick a box whose checks fail.
>
> Spec: [`../../requirements.md`](../../requirements.md) (PRD v1.0, 18 Nov 2026) ·
> Decisions: [`DECISIONS.md`](DECISIONS.md) · Rules: [`../CLAUDE.md`](../CLAUDE.md)

---

## Now

|                     |                                                                                                                                                      |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Current phase**   | Phase 9 — UX Advanced                                                                                                                                |
| **Status**          | 🟡 In progress — P9-01…P9-04 done (variant matrix, cart, collection and navigation journeys)                                                         |
| **Next action**     | P9-05 forms (safe): required-field and invalid-email validation, never a successful submission                                                       |
| **Last updated**    | 2026-12-09                                                                                                                                           |
| **Blocked on user** | Shopify Partner account + dev stores, benchmark store access, an AWS account (SES) and a free Google API key (PageSpeed/CrUX), for acceptance items. |

## Phase status

Legend: ⬜ not started · 🟡 in progress · ✅ done · ⏸ blocked

| #   | Phase                                                                                 | Track    | Status |
| --- | ------------------------------------------------------------------------------------- | -------- | ------ |
| 0   | Foundation (monorepo, auth, orgs, projects, runs pipeline, UI shell)                  | Platform | ✅     |
| 1   | Discovery — safe crawler, page inventory, password stores, domain verification        | Platform | ✅     |
| 2   | Issue engine + SEO Basic + Security Basic (passive)                                   | Basic    | ✅     |
| 3   | Shopify integration & store data sync                                                 | Platform | ✅     |
| 4   | Content & Store Data Basic (products, inventory, tax, collections, blogs, media)      | Basic    | ✅     |
| 5   | Browser engine + UI Basic + UX Basic                                                  | Basic    | ✅     |
| 6   | Reports, history, schedules, notifications                                            | Basic    | ✅     |
| 7   | SEO Advanced + Performance (structured data, Shopify SEO, CWV)                        | Advanced | ✅     |
| 8   | Content Advanced — storefront↔admin reconciliation, content graph, media intelligence | Advanced | ✅     |
| 9   | UX Advanced — full ecommerce journeys, accessibility                                  | Advanced | 🟡     |
| 10  | UI Advanced — Figma & design comparison                                               | Advanced | ⬜     |
| 11  | Security Advanced — authorized checks, secrets, third-party risk                      | Advanced | ⬜     |
| 12  | AI analysis layer (cost-capped)                                                       | Advanced | ⬜     |
| 13  | SaaS readiness & production deploy                                                    | Platform | ⬜     |

**Ordering principle (agreed with Aditya):** every module ships complete, but built
**basic → advanced**: Phases 2/4/5 deliver every _easy, deterministic_ check for all five modules
first; Phases 7–11 add the advanced capabilities module by module; AI comes after the deterministic
engines it explains. Every phase ends in a demoable, tested increment.

## Inputs needed from Aditya / client

| Needed by | Input                                                                             |
| --------- | --------------------------------------------------------------------------------- |
| Phase 3   | Shopify Partner (Dev Dashboard) account + 1–2 development stores with seeded data |
| Phase 3   | Access to 10–15 real benchmark stores (PRD §23.1), with written authorization     |
| Phase 10  | A Figma file of at least one benchmark store + personal access token              |
| Phase 12  | Alibaba Cloud Model Studio (international/Singapore) API key — DECISIONS D-026    |
| Phase 13  | AWS account, domain name, SES sending domain; pricing confirmation (D-003)        |

---

## Architecture at a glance

```
apps/web (Next.js 16) ──/api/v1 (same-origin rewrite)──► apps/server  API process   (src/main.ts)
                                                              │  PostgreSQL 18 (Prisma 7)
                                                              │  Valkey (BullMQ 6 queues, pub/sub)
                                                              ▼
                                                    apps/server  worker process (src/worker.ts)
                                                    WORKER_QUEUES selects which queues it consumes
                                                    (orchestrator, discovery, shopify-sync,
                                                     seo-audit, ui-audit, ux-audit, product-audit, ...)
packages/core     shared contracts: enums, zod schemas, queue payloads, normalized domain models
packages/crawler  (P1) safe fetch, URL normalization, robots/sitemaps, crawler, HTML extraction
packages/engine   (P2) rule framework, rule packs per module, fingerprinting, scoring — pure functions
packages/shopify  (P3) Shopify adapter: OAuth helpers, GraphQL client, bulk ops, mappers
packages/browser  (P5) Playwright engine: pool, SSRF guard, stabilization, probes, screenshots
```

Run execution (BullMQ flows give fan-out/fan-in + partial completion):

```
POST /projects/:id/test-runs ─► test_run(PENDING) + outbox row (same transaction)
outbox dispatcher ─► orchestrator `run.start`
  └─ Flow A  run.prepared ◄─ [discovery, shopify-sync]            (P1, P3)
       └─ Flow B  run.finalize ◄─ [seo, security, content…, ui, ux] (module jobs, parallel)
            └─ aggregate → fingerprint → scores → (AI, P12) → report (P6) → COMPLETED | PARTIAL | FAILED
progress events ─► Valkey pub/sub ─► API SSE ─► UI
```

---

## Phase 0 — Foundation

**Goal:** a running, tested, secure skeleton. A user can register, get an organization, create a
project, start an audit and watch it flow through the real queue pipeline to a final status live
in the UI. Everything later plugs into this without rework.

### Deliverables

- [x] P0-01 Monorepo: pnpm workspaces, Turborepo, TypeScript 7 strict ESM, Biome, Vitest, exact-pinned deps, `.nvmrc` (Node 26), `.env.example`, README
- [x] P0-02 `docker-compose.yml` for local infra: PostgreSQL 18 + Valkey 9 (non-default host ports 5433/6380)
- [x] P0-03 `packages/core`: enums (roles, modules, categories, severities, finding types, statuses), zod schemas for API contracts, queue names + job payload schemas, URL validation helpers, domain error codes
- [x] P0-04 Prisma 7 schema + first migration: organizations, users, organization_members, sessions, projects, test_runs, test_jobs, outbox_events, audit_logs (UUID PKs, snake_case, org/project indexes, soft delete on projects)
- [x] P0-05 Server foundation: zod-validated config, pino logging with secret redaction, Prisma service, Standard-Schema (zod) validation pipe, error mapping, health endpoints, graceful shutdown
- [x] P0-06 Auth: register / login / logout / me / refresh; argon2id; opaque session tokens (hashed in DB, httpOnly cookie, sliding expiry, rotation on refresh); Valkey rate limit on auth endpoints; CSRF hardening (SameSite + JSON-only mutations)
- [x] P0-07 Organizations & members: personal org on register, list/create/get, members list/add/update role/remove, RBAC guard (OWNER/ADMIN/MEMBER/VIEWER), org context via `x-organization-id`, audit log of sensitive actions
- [x] P0-08 Projects: CRUD with URL normalization + private-host rejection, per-project configuration defaults (crawl limits, viewports), soft delete, overview endpoint (stub metrics)
- [x] P0-09 Test runs: create (202 + outbox in one transaction), list, get, cancel, retry, progress via SSE; test_jobs tracking
- [x] P0-10 Worker runtime: queue selection via `WORKER_QUEUES`, concurrency config, graceful shutdown, outbox dispatcher (`FOR UPDATE SKIP LOCKED`), orchestrator with BullMQ flow (module jobs → finalize), module placeholder processor (marks SKIPPED until implemented), cooperative cancellation, progress publishing
- [x] P0-11 Web app: Next.js 16 + Tailwind 4 + shadcn/ui + TanStack Query; login/register; app shell with PRD nav (Dashboard, Projects, Audits, Issues, Reports, Integrations, Settings); org switcher; projects list/create/overview/settings; audits list + start audit dialog (module picker, crawl limits); live run detail; org members page; loading/empty/error states everywhere
- [x] P0-12 Tests: unit (core schemas, URL rules), integration against real Postgres/Valkey: auth flow, session rotation, RBAC matrix, **cross-tenant isolation (404 on other org's resources)**, run creation + outbox + worker end-to-end
- [x] ~~P0-13 CI: GitHub Actions — Biome, typecheck, tests with Postgres/Valkey services, build~~ — removed 2026-12-08 at Aditya's request (D-048): `pnpm check` runs locally before every commit
- [x] P0-14 Dockerfiles: server (api/worker targets) and web, multi-stage, non-root

### UI — what to check manually

1. `/register` → creates account + workspace, lands on Dashboard; `/login` wrong password shows generic error; 6th rapid attempt is rate limited.
2. Projects: create with `example.com` → stored as `https://example.com`, domain `example.com`; `http://localhost`, `10.0.0.1`, `ftp://x` rejected with field errors.
3. Start audit (pick modules, limits) → redirected to run page, status moves `PENDING → RUNNING → COMPLETED` live without refresh; each module shows `SKIPPED (not implemented yet)`.
4. Cancel a running audit → status `CANCELLED` within seconds.
5. Members: add a second user as VIEWER → that user sees projects but no "New project"/"Start audit" buttons; API returns 403 if forced.
6. Switch org → other org's project URL shows "Not found".
7. Every list has loading skeleton, empty state with call-to-action, and error state; layout usable at 390px width; dark mode readable.

### Done when

`docker compose up -d && pnpm install && pnpm db:migrate && pnpm dev` runs web+api+worker;
`pnpm check` (lint + typecheck + tests) and `pnpm build` are green locally and in CI; the manual UI
checks above pass.

---

## Phase 1 — Discovery: safe crawler & page inventory

**Goal:** given a project URL, safely discover and classify storefront pages and persist the page
inventory (pages, links, assets, HTML snapshots) that every module consumes.

### Deliverables

- [x] P1-01 `packages/crawler` safe fetch on undici: SSRF guard at **connect time** (resolved IP checked against private/loopback/link-local/CGNAT/metadata/IPv6-ULA/IPv4-mapped ranges → DNS-rebinding safe), manual redirects with per-hop validation and recorded chain (URL, status, location), timeouts, response size cap, retries with backoff + jitter, honest User-Agent
- [x] P1-02 URL normalization: lowercase host, strip fragments and tracking params (`utm_*`, `fbclid`, `gclid`, `_pos`, `_sid`, `_ss`), stable param order, trailing-slash policy, Shopify `?variant=` kept but tagged
- [x] P1-03 robots.txt (robots-parser) + sitemap discovery (robots `Sitemap:` lines, `/sitemap.xml`, sitemap-index recursion, Shopify per-type sitemaps)
- [x] P1-04 Crawler: BFS seeded from home + sitemaps, depth/page limits, per-host concurrency (default 3), crawl-delay, cancellation checkpoints, progress events, de-duplication by normalized URL
- [x] P1-05 HTML extraction (cheerio): title, meta description, robots meta + `X-Robots-Tag`, canonical(s), hreflang, `lang`, viewport, headings, links (anchor text, rel, nofollow, internal/external), images (src, srcset, sizes, alt, width/height, loading), scripts, stylesheets, iframes, JSON-LD blocks, Open Graph, word count of main text, Shopify signals
- [x] P1-06 Page classification: `ShopifyAnalytics.meta.page.pageType` + `resourceId` → URL patterns → `template-*` body class → `og:type`; types HOME, PRODUCT, COLLECTION, COLLECTION_LIST, BLOG, ARTICLE, PAGE, CART, SEARCH, ACCOUNT, POLICY, PASSWORD, OTHER
- [x] P1-07 Password-protected storefronts: encrypted storefront password in project settings, automatic `/password` login, `storefront_digest` cookie reused by crawler (and later browser), clear failure when password missing/wrong
- [x] P1-08 Domain verification: DNS TXT `qa-verify=<token>`; crawl policy by state — unverified: robots respected, max 50 pages, passive checks only; verified: configured limits (auto-verify via Shopify connection in P3)
- [x] P1-09 Artifact storage: one small interface + `fs` driver (HTML snapshots gzip-compressed). The `s3` driver moves to P13-09 (no consumer until production deploy)
- [x] P1-10 Persistence: pages, page_links, page_assets, page_snapshots, crawl stats on run; external link checker (HEAD → GET fallback, per-URL cache 24h in Valkey, low concurrency)
- [x] P1-11 Orchestrator: Flow A (`discovery` child → `run.prepared`) before module jobs
- [x] P1-12 Tests: local fixture storefront (`@qa/crawler/testing`), SSRF suite (IP literals incl. decimal/hex/IPv6-mapped, private-resolving names, DNS-rebinding mixed answers, redirect hops), crawler/robots/sitemap/password/link-checker tests, discovery + verification integration tests
- [x] P1-13 UI: Pages tab (filters + page detail drawer with redirect chain, head, headings, links, assets), live crawl counters + effective crawl cap on the
- [ ] ⏸ P1-14 Acceptance on a real Shopify development store: hand-labelled classification ≥95%, captured theme fixtures (Dawn + 2 custom), 200-page crawl < 3 min — blocked on dev store access (Inputs needed) run page, discovery failures shown with a settings link, storefront password and domain verification cards

### UI — what to check

- Project settings: storefront password field (write-only, shows "set"), domain verification card with TXT record + "Verify now".
- Run page: live crawl counters (discovered / crawled / failed), current URL, elapsed time.
- New **Pages** tab: table (URL, type, HTTP status, depth, indexable, response time), filters by type/status, search; page drawer shows meta, headings, inbound/outbound links, assets, redirect chain.

### Done when

A crawl of a development store classifies ≥95% of pages correctly against a hand-labelled list,
all SSRF tests pass, cancellation stops a crawl within 5 s, a 200-page crawl completes in < 3 min.

---

## Phase 2 — Issue engine + SEO Basic + Security Basic

**Goal:** the shared findings pipeline every module uses, plus the first two modules running
deterministic checks on crawl data.

### Deliverables

- [x] P2-01 `packages/engine` rule framework: `defineRule({ id, module, category, severity, findingType, scope, title, description, recommendation, weight, confidence, options (zod), evaluate })`; rules are **pure** (input: normalized data + options, output: `{ applicable, failed?, findings[], checked? }`); registry (`RULES_BY_MODULE`, `ruleCatalog()`); per-project overrides in `configuration.rules` (`enabled`, `severity`, `weight`, `options`; invalid options fall back to defaults). Settings UI → P6-08
- [x] P2-02 Fingerprint: SHA-256 of project + rule id (implies module + category) + entity key + discriminator — never the title
- [x] P2-03 Persistence: `issues` (unique per project + fingerprint, first/last seen run + timestamps, status, latest detail), `issue_occurrences` (per run: severity, detail, evidence JSON — the closed `EvidenceItem` set; large artifacts are referenced by storage key, so no separate `issue_evidence` table), `rule_executions` (per run: rule, applicable, failed, executed/not-applicable/errored), `module_summaries`
- [x] P2-04 Lifecycle: OPEN → IN_PROGRESS → FIXED → VERIFIED, IGNORED, REOPENED; auto-verify only when the rule ran cleanly **and** re-checked that entity (or the crawl was complete) — DECISIONS D-022; fixed issues found again → REOPENED; IGNORED stays ignored; idempotent per run; comments, assignment, history
- [x] P2-05 Scoring: per module `100 × Σ(w·passRatio) / Σw` over executed, applicable rules; `w = severityWeight × ruleWeight × confidence`; pass ratio is proportional (large catalogues don't dominate); critical finding caps module score at 50; failed-check counts always shown beside the score; overall = mean of scored modules (stored in `test_runs.summary.scores`)
- [x] P2-06 SEO Basic rule pack (table below; 36 rules). Internal canonical targets are crawled (D-024)
- [x] P2-07 Security Basic rule pack (table below; 16 rules), platform-aware (Shopify-hosted → header/cookie gaps INFO, D-023); TLS + HTTP probes through the SSRF guard; secret scan of stored HTML
- [x] P2-08 API: `GET /test-runs/:id/results`, `GET /test-runs/:id/results/:module` (checks + dashboard facts), `GET /issues` (filters: project, run, module, category, severity, finding type, status incl. ACTIVE/RESOLVED, rule, page URL, text; sort; pagination), `GET /issues/:id` (evidence, occurrences, comments, history), `PATCH /issues/:id` (status, assignee — members only), `POST /issues/bulk-status`, `POST /issues/:id/comments`; project overview + runs carry scores
- [x] P2-09 UI: run results overview (overall + 5 module cards, Not run ≠ 0), Issues page (global + project tab; URL-synced filters, sort, pagination, bulk status), issue drawer (evidence renderer, workflow, occurrences, comments, history), SEO dashboard (checks by area), Security dashboard (TLS/HTTP, header matrix, cookies, third parties), project scores
- [x] P2-10 Tests: every rule has positive, negative and edge cases (engine 92 tests incl. scoring property tests + fingerprint stability); lifecycle across 3 simulated runs, partial-crawl and errored-rule safety, idempotent re-record; fixture e2e (two identical runs → same issues, 0 new, same scores); issues API RBAC + cross-tenant 404

**SEO Basic** (HTML crawl data; length limits are guidelines → RECOMMENDATION):

| Rule id                                                                               | Check                                                               | Type                                          |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------- |
| `seo.title.missing` / `.empty` / `.duplicate` / `.length`                             | title present, unique across indexable pages, 30–60 chars guideline | DEFECT / DEFECT / WARNING / RECOMMENDATION    |
| `seo.meta_description.missing` / `.duplicate` / `.length`                             | present, unique, 70–160 chars guideline                             | WARNING / WARNING / RECOMMENDATION            |
| `seo.h1.missing` / `seo.h1.multiple`                                                  | exactly one H1 expected; multiple = review                          | WARNING / RECOMMENDATION                      |
| `seo.heading.empty` / `seo.heading.skipped_level`                                     | empty headings, H2→H4 jumps                                         | RECOMMENDATION                                |
| `seo.canonical.missing` / `.multiple` / `.non_200` / `.to_redirect` / `.cross_domain` | canonical sanity                                                    | WARNING / DEFECT / DEFECT / WARNING / WARNING |
| `seo.indexability.noindex_important`                                                  | product/collection/article pages with noindex                       | WARNING                                       |
| `seo.indexability.canonical_noindex_conflict`                                         | noindex + canonical elsewhere                                       | WARNING                                       |
| `seo.status.client_error` / `.server_error`                                           | internal pages 4xx / 5xx                                            | DEFECT                                        |
| `seo.status.unreachable`                                                              | internal URL fetch failed (timeout, DNS, TLS, private redirect)     | WARNING (confidence 0.7)                      |
| `seo.redirect.chain` / `.loop` / `.temporary`                                         | >1 hop, loops, 302/307 internally                                   | WARNING / DEFECT / RECOMMENDATION             |
| `seo.links.broken_internal` / `.broken_external`                                      | link targets ≥ 400 or unreachable                                   | DEFECT / WARNING                              |
| `seo.robots_txt.missing` / `.blocks_important`                                        | robots.txt reachable; not disallowing products/collections          | WARNING / DEFECT                              |
| `seo.sitemap.missing` / `.invalid_entries` / `.not_in_robots`                         | sitemap present; entries are 200, indexable, canonical              | WARNING / WARNING / RECOMMENDATION            |
| `seo.url.handle_quality`                                                              | uppercase, underscores, > 75 chars, non-ASCII, ID-like handles      | RECOMMENDATION                                |
| `seo.images.missing_alt`                                                              | content images without alt (decorative `alt=""` allowed)            | WARNING                                       |
| `seo.html.lang_missing` / `seo.html.viewport_missing`                                 | `<html lang>`, meta viewport                                        | WARNING                                       |
| `seo.social.open_graph_missing`                                                       | og:title/og:image/og:description                                    | RECOMMENDATION                                |

**Security Basic** (passive — exactly what any browser sees; allowed for unverified domains):

| Rule id                                                                                                          | Check                                                                                                                                                                                                                                  | Type                                      |
| ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `sec.transport.https_unavailable` / `.http_not_redirected`                                                       | HTTPS works; HTTP 301s to HTTPS                                                                                                                                                                                                        | DEFECT                                    |
| `sec.tls.certificate_invalid` / `.certificate_expiring`                                                          | chain valid, hostname match, expires > 14 days                                                                                                                                                                                         | DEFECT / WARNING                          |
| `sec.headers.hsts`                                                                                               | present with max-age ≥ 6 months                                                                                                                                                                                                        | WARNING (INFO if platform-managed)        |
| `sec.headers.csp` / `.x_content_type_options` / `.referrer_policy` / `.permissions_policy` / `.frame_protection` | applicable headers present                                                                                                                                                                                                             | RECOMMENDATION (INFO if platform-managed) |
| `sec.cookies.flags`                                                                                              | Secure / HttpOnly / SameSite on first-party cookies (values never stored)                                                                                                                                                              | RECOMMENDATION                            |
| `sec.content.mixed_active` / `.mixed_passive`                                                                    | http:// scripts/iframes vs images on https pages                                                                                                                                                                                       | DEFECT / WARNING                          |
| `sec.third_party.inventory`                                                                                      | external script domains with counts                                                                                                                                                                                                    | INFO                                      |
| `sec.third_party.insecure_script`                                                                                | third-party scripts over http                                                                                                                                                                                                          | DEFECT                                    |
| `sec.exposure.secret_pattern`                                                                                    | known secret formats in HTML/inline JS (Shopify `shpat_`/`shpss_`/`shpca_`/`shppa_`, AWS `AKIA…`, Stripe `sk_live_`, GitHub `ghp_`, Slack `xox…`); public-by-design tokens (storefront API token, Maps keys) → INFO; evidence redacted | DEFECT (Critical) / INFO                  |

### UI — what to check

- Run overview: overall score + 5 module cards (score, failed checks, critical/high counts); modules not run show "Not run", never 0.
- Issues page: filters combine; URL reflects filters (shareable); bulk status change; issue drawer shows evidence (HTML snippet, HTTP response, redirect chain), recommendation, occurrences timeline, comments.
- Second run on unchanged site → zero new issues, same fingerprints; fix one issue → shows as Fixed/Verified.
- SEO dashboard: checks grouped by area with pass/fail counts; duplicate-title clusters expandable.
- Security dashboard: header matrix, cookie table (names + flags only), third-party domain inventory.

### Done when

Rule fixtures 100% green; two identical runs produce identical issue sets (no duplicates);
scores stay stable (±0) across identical runs; a 200-page SEO+Security audit finishes in < 5 min.

---

## Phase 3 — Shopify integration & store data sync

**Goal:** connect a store with least-privilege read access and keep a normalized, timestamped
snapshot of catalogue and content data.

### Deliverables

- [x] P3-01 Verify current Shopify app distribution, scopes and API version via Shopify docs before coding; record in DECISIONS (D-027: API `2026-10`, expiring offline tokens + rotation, three connection modes, no new admin-created custom apps)
- [x] P3-02 Connection modes (D-027): OAuth authorization code grant (install URL, state + HMAC verification, `expiring=1` token exchange, refresh with rotation and a per-store lock; platform app or per-project app credentials), client credentials grant (24 h tokens), legacy admin-app token; scope validation; shop info (name, domains, currency, plan, timezone)
- [x] P3-03 Secret storage: AES-256-GCM envelope encryption (master key from env/KMS), never logged, never sent to the frontend; disconnect + revoke
- [x] P3-04 `packages/shopify` GraphQL Admin client: pinned API version, cost-aware throttling from `extensions.cost.throttleStatus`, retries with backoff, typed queries
- [x] P3-05 Bulk operations: `bulkOperationRunQuery` → poll → stream JSONL → upsert in batches (products, variants, media, inventory levels × locations, collections + rules + memberships, blogs, articles, pages, relevant metafields, publications)
- [x] P3-06 Normalized platform-independent models in `packages/core` (Product, Variant, InventoryLevel, Location, Collection, CollectionRule, Blog, Article, Page, MediaAsset, Metafield) + Shopify mappers
- [x] P3-07 Incremental sync: `updated_at` filters + webhooks (products, collections, inventory_levels, app/uninstalled) + mandatory compliance webhooks (customers/data_request, customers/redact, shop/redact)
- [x] P3-08 Sync runs with timestamps & counts; every audit records the data snapshot time it used
- [x] P3-09 Auto domain verification when shop primary domain matches project domain
- [x] P3-10 Tests: mapper fixtures from real API responses, throttling simulation, bulk JSONL parsing, webhook HMAC
- [ ] P3-11 ⏸ Acceptance on a real development store (needs the Partner account + dev store): full sync of ≥ 1,000 products and ≥ 2 locations, counts identical to Shopify admin, uninstall webhook revokes tokens, product `media` and the inventory export readable with our scopes only (D-027 validator note)

### UI — what to check

Integrations page: Connect via OAuth or paste token, requested scopes listed, connection status,
last sync time + counts, "Sync now", disconnect with confirmation. Store data browser: products
(with variant count), collections, blogs/articles, locations — counts identical to Shopify admin.

### Done when

Full sync of a store with ≥ 1,000 products and ≥ 2 locations completes without throttling errors;
counts match Shopify admin; uninstall webhook revokes and purges tokens.

---

## Phase 4 — Content & Store Data Basic

**Goal:** every deterministic catalogue/content check of PRD §6 on synced Admin data, with
per-store configurable rules and clear product-vs-variant reporting.

### Deliverables

- [x] P4-01 Rule configuration per project (enable/disable, severity, thresholds, required fields/metafields per product type), zod-validated, editable in UI
- [x] P4-02 Product rules: title missing/duplicate; description missing/short/duplicate (normalized hash); vendor/type/category missing or inconsistent (case/spacing variants); tag inconsistencies; price missing/zero/negative/invalid; compare-at ≤ price; variant price outliers within a product; SKU missing/duplicate (store-wide); barcode missing/duplicate/**invalid GTIN check digit**; duplicate option combinations / missing option values; no images / variant without image when siblings have one; SEO title/description missing (Shopify falls back to title → RECOMMENDATION); handle quality; active but not published to Online Store
- [x] P4-03 Inventory rules (variant × location): zero available (WARNING; INFO when `continue` policy or made-to-order tag), untracked (INFO), negative available (HIGH), stock only at non-fulfilling location, multi-location inconsistency (INFO), committed > on-hand anomalies; evidence shows location + quantity type used
- [x] P4-04 Tax configuration: taxable/non-taxable summary, mixed taxable flags within a product, overrides where readable; findings are configuration observations — **never compliance claims**
- [x] P4-05 Collection rules: empty; only-unavailable products; missing image/description/SEO; duplicate handles/titles; overlapping collections (membership Jaccard ≥ 0.9); unpublished; products in no collection (coverage rule configurable)
- [x] P4-06 Blog/article rules: missing/short body (configurable word count), duplicate titles, missing featured image/author/date/SEO fields, missing alt in body images, heading hierarchy in body HTML, body links to products/collections that don't exist or aren't published (matched by handle)
- [x] P4-07 Media basic: images without alt, oversized (> 4000 px) or undersized (< 800 px for product images) dimensions, inconsistent aspect ratios within a product gallery, file size via CDN HEAD (`content-length`)
- [x] P4-08 Summary endpoints with PRD §6.3A/6.4/6.6A/6.7A/6.9A metrics; CSV exports (products, variants, inventory, collections, articles, issues) streamed
- [x] P4-09 UI: Content dashboard tabs — Overview, Products, Inventory, Collections, Blogs, Media, Content quality (P12) — each with metric cards, filters, affected-entity table, evidence, recommendations, export, "Open in Shopify admin"
- [x] P4-10 Tests: seeded-defect fixture store (JSON) with an expected-findings manifest
- [ ] P4-11 ⏸ Acceptance on a real development store: summary metrics equal Shopify admin numbers (products/variants by status, inventory by location); variant-image check moved to P8 (D-028)

### UI — what to check

Product counts and variant counts are visibly separate; every product finding shows product ID,
variant title, SKU, source (Admin API) and an admin link; inventory table filterable by location;
changing a rule setting (e.g., min description words) changes findings on the next run.

### Done when

Seeded-defect store: 100% of seeded defects detected, 0 findings on the "clean" control products;
summary metrics equal Shopify admin numbers.

---

## Phase 5 — Browser engine + UI Basic + UX Basic

**Goal:** real-browser checks on **sampled templates**: responsive layout defects, image rendering,
visual regression against the previous run, and core shopping interactions verified by business
outcome (cart state), not by "the click didn't throw".

### Deliverables

- [x] P5-01 `packages/browser`: Chromium per worker, fresh context per page/test, request guard (allow-list project domain + Shopify CDN; block private IPs), stabilization (reduced motion + animation-killing CSS, `document.fonts.ready`, bounded network idle, scroll to trigger lazy load), auto-dismiss of cookie banners / newsletter popups (heuristics + configurable selectors), dynamic-region masks (carousels, timers, iframes + configurable)
- [x] P5-02 Template sampling (configurable N per page type; always home, a product, a collection, cart, search) and viewport matrix (1440×900, 768×1024, 390×844 defaults)
- [x] P5-03 Screenshots: full-page per page × viewport, stored as WebP, thumbnails
- [x] P5-04 UI Basic probes (in-page JS): horizontal scroll; elements beyond viewport (excluding off-canvas/hidden); overlapping interactive elements; clipped text; tap targets < 24×24 px on mobile (WCAG 2.2 minimum); body text < 12 px on mobile; broken images; distorted images (natural vs rendered ratio > 3% with `object-fit: fill`); upscaled/blurry images (rendered × DPR > natural × 1.1); images missing width/height (CLS risk); images overflowing containers
- [x] P5-05 Visual regression vs previous run baseline: pixelmatch with tolerance, masks, changed-area %, diff image; accept-as-baseline
- [x] P5-06 UX Basic tests with the PRD §4.7 result model: console errors & uncaught exceptions; failed resource requests; header/footer nav targets resolve; mobile menu opens and lists items; search for a term taken from a real product title returns results; PDP add-to-cart verified via `/cart.js` (item count + variant id); cart page renders line; empty-cart state; checkout button reaches the checkout domain then **stops**
- [x] P5-07 Safety: no form submissions with data, payment endpoints blocked, carts cleared after tests, isolated contexts, per-domain concurrency limits
- [x] P5-08 Tests: fixture pages with known layout defects; UX tests against a local mock Shopify storefront (cart.js simulation)
- [x] P5-09 Web app E2E smoke suite (Playwright, reusing the browser engine setup): register → project → audit → live completion, role-based UI hiding, mobile 390 px, dark mode (Phase 0 UI was verified with an ad-hoc Playwright script, not yet a committed suite)
- [ ] P5-10 ⏸ Acceptance on benchmark stores (needs store access): off-canvas menus raise no overflow false positives, add-to-cart pass/fail from cart state, 15 sampled pages × 3 viewports < 6 min on one worker (local fixture: 10 × 3 in 13 s)

### UI — what to check

UI dashboard: screenshot gallery per page × viewport with issue boxes drawn over the screenshot;
diff viewer (baseline / current / diff, slider) with "Accept as baseline". UX dashboard: test list
(pass/fail, expected vs actual, duration), evidence screenshots, failure reason.

### Done when

On benchmark stores: off-canvas menus don't produce overflow false positives; add-to-cart pass/fail
is decided from cart state; 15 sampled pages × 3 viewports finish in < 6 min on one worker.

---

## Phase 6 — Reports, history, schedules, notifications

**Goal:** agency-ready deliverables and recurring value.

### Deliverables

- [x] P6-01 Historical comparison: new / fixed / reopened / unchanged issues, score deltas, product & collection count changes, inventory changes between sync snapshots
- [x] P6-02 Executive report (store overview, audit date, scores, critical/high findings, top recommendations ranked by impact, comparison with previous audit) + five module reports
- [x] P6-03 PDF export via the browser engine printing a server-rendered report page (no extra PDF library)
- [x] P6-04 CSV exports for every table (streamed)
- [x] P6-05 Scheduled audits (weekly/monthly per project, BullMQ job schedulers) + email notifications (AWS SES) on completion and on new critical issues
- [x] P6-06 Read-only share links (signed, expiring, revocable)
- [x] P6-07 Email invitations to organizations (token-based)
- [x] P6-08 Rule settings per project: catalogue of every rule (from `ruleCatalog()`), enable/disable, severity, thresholds (rule option schemas), with write-time validation of `configuration.rules` against each rule's schema
- [ ] P6-09 ⏸ Acceptance with Amazon SES (needs the AWS account + verified sending domain, Phase 13 inputs): a scheduled audit emails its summary and an invitation arrives through SES (verified locally with the file mail driver and a fake SES client)

### UI — what to check

Reports page (generate, download PDF/CSV, share link with expiry), comparison view (pick two
runs), schedule + notification settings, invitation accept flow.

### Done when

PDF of a 200-page audit renders correctly (no clipped tables) in < 60 s; comparison numbers match
fixtures; scheduled audit runs unattended and emails the summary.

---

## Phase 7 — SEO Advanced + Performance

- [x] P7-01 Structured data: JSON-LD + microdata parsing; Product (name, image, offers.price/priceCurrency/availability, sku/gtin, brand, aggregateRating/review consistency), Organization, BreadcrumbList (positions + URLs valid), Article; **cross-check with Admin data** (schema price = variant price, availability = inventory state)
- [x] P7-02 Shopify SEO: collection-scoped product URLs canonicalize to `/products/handle`; internal links to collection-scoped URLs (recommendation); `?variant=` canonicals; paginated collections (`?page=n` self-canonical, indexable); `/collections/all` and tag-filter URL exposure; `/search` noindex; `*.myshopify.com` → primary domain redirect; hreflang/market subfolders reciprocal and valid
- [x] P7-03 Duplicate & near-duplicate content (SimHash on main text), thin content per template
- [x] P7-04 Performance: PageSpeed Insights API (free; lab + CrUX field data incl. INP) per sampled template; local Lighthouse 13 fallback for password-protected stores → P7-06; CWV thresholds (LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1); opportunities (images, render-blocking, third-party cost)
- [x] P7-05 Historical SEO comparison (indexability changes, new 404s, title/canonical changes)
- [x] P7-06 Local Lighthouse fallback (password-protected stores, no API key): Chrome reaches the network only through a per-run egress proxy that dials pre-verified public IPs (DNS-pinned, ports 80/443, connection/byte caps); lab metrics only
- [ ] P7-07 ⏸ Acceptance with a real PageSpeed/CrUX key (needs Aditya’s free Google API key): live performance audit of a real store; verified so far against a mock Google API with Lighthouse 13 / CrUX shaped responses
- UI: structured-data validator per template, CWV cards (field vs lab), opportunities list, duplicate-content clusters.

## Phase 8 — Content Advanced

- [x] P8-01 **Storefront ↔ Admin reconciliation** (key differentiator): map pages to entities via `resourceId`/handle; published product 404/redirect; draft/archived product publicly reachable; archived product still linked; PDP price (JSON-LD / `/products/<handle>.js`) ≠ Admin price; availability shown ≠ inventory state/policy; collection grid count ≠ Admin membership; menus linking to empty/unpublished collections
- [x] P8-02 Smart-collection evaluator on the 2026-07+ `Collection.sources` model (typed conditions, manual selections, exclusions, sub-collections; legacy `ruleSet` deprecated — D-027) → expected vs actual membership with confidence
- [x] P8-03 Content graph: directed graph (home, pages, collections, products, blogs, articles, nav items) from crawl + Admin; orphans (published but no inbound internal links), click depth > 3 for products/collections, links to archived/unpublished/empty, articles without commercial links, collections unreachable from navigation
- [x] P8-04 Media intelligence: bounded download of sampled images → sharp metadata, blur score (Laplacian variance), perceptual-hash duplicates, displayed-vs-natural size from P5 data; Shopify-aware recommendations (CDN already negotiates WebP/AVIF → focus on dimensions/`width` param)
- [x] P8-05 Duplicate/similar products, measurement-unit inconsistencies (cm/in, ml/oz, kg/lb)
- [x] P8-06 Manual-collection expectations (PRD §6.6): merchant-defined membership rules per collection (e.g. “Shirts” must hold every product of type Shirt), checked like automated conditions
- UI: internal-linking tab (orphans, click-depth histogram, hub pages, graph explorer), reconciliation table (Admin vs storefront with diff highlighting), duplicate-image clusters, blurry-image gallery.

## Phase 9 — UX Advanced

- [x] P9-01 Variant matrix (bounded): price text, `?variant=` URL, availability/add-to-cart state, variant image and sold-out disabling all match Admin truth
- [x] P9-02 Cart journeys: quantity +/−, remove, subtotal arithmetic (currency-aware parsing), cart drawer, free-shipping progress math, invalid discount code error message, persistence after reload
- [x] P9-03 Collection journeys: Search & Discovery filters return matching products, price sort correctness, pagination / infinite scroll
- [x] P9-04 Navigation: mega menus, mobile menu reachability of every item, breadcrumbs, sticky header not covering anchors
- [ ] P9-05 Forms (safe): required-field and invalid-email validation via empty/invalid submissions only; never a successful submission
- [ ] P9-06 Accessibility essentials via axe-core (critical/serious violations as UX findings)
- [ ] P9-07 Video evidence kept only for failed journeys
- UI: journey timeline (step screenshots), failure video player, variant matrix table.

## Phase 10 — UI Advanced: Figma & design comparison

- [ ] P10-01 Figma connection (personal access token now, OAuth for SaaS), files → pages → frames, frame export, node styles (fills, text styles, effects, radii)
- [ ] P10-02 Template-level mapping (page type × viewport) auto-suggested from frame names and widths; manual screenshot upload alternative
- [ ] P10-03 Comparison: aligned screenshot diff with masks; DOM-aware text-layer ↔ DOM node matching → computed style comparison (font family/size/weight/line-height, color, case) with tolerances; design-token checks (off-palette colors, off-scale font sizes); missing/extra elements
- UI: Figma connect, frame picker, mapping matrix, overlay/side-by-side/onion-skin viewer, property table (expected vs actual).

## Phase 11 — Security Advanced (authorized only)

- [ ] P11-01 Scan levels PASSIVE (default) / STANDARD (verified) / AUTHORIZED_ACTIVE (verified + explicit per-run consent, audit-logged)
- [ ] P11-02 First-party JS bundle + public source-map scanning with per-type verification, entropy checks, redacted storage (prefix + hash only)
- [ ] P11-03 Sensitive-file exposure probes (small fixed list, size-capped; relevant mainly for headless/custom hosting)
- [ ] P11-04 Third-party risk: domain categorization, blocklists, script weight, **new third-party domains since last audit** (skimming early warning)
- [ ] P11-05 Authorized active checks (non-destructive): inert-marker reflected XSS probes, open-redirect probes on return-URL params, clickjacking on login pages, CORS misconfiguration on custom endpoints, gentle rate-limit observation
- UI: scan-level selector + consent modal, findings by category, third-party inventory with first-seen dates, redacted secret evidence.

## Phase 12 — AI analysis layer (cost-capped)

- [ ] P12-01 AI client for Model Studio's OpenAI-compatible API (DECISIONS D-026): one adapter, model per task from config (default `qwen3.7-flash` for every task; vision via image input on the same model); each request kept under 32K tokens (lowest price tier); structured outputs (JSON Schema) validated by zod; other OpenAI-compatible providers reachable by config only
- [ ] P12-02 Cost controls: stable instructions first (provider implicit cache), content-hash result cache (unchanged content never re-analyzed), per-audit and per-org monthly budgets with metering, redaction of secrets/PII before sending, data-residency guard (non-public Admin data only after Alibaba Cloud's data-processing terms are confirmed)
- [ ] P12-05 Model eval harness: labelled set (~100 product descriptions + 20 articles with known issues), precision/recall + cost per audit for `qwen3.7-flash` vs `qwen3.8-flash`; the default stays 3.7 unless it misses the quality bar
- [ ] P12-03 Use cases: issue grouping + plain-language explanations, executive summary, content quality (grammar, thin/incomplete content, terminology/unit consistency) on changed content only, internal-linking suggestions (local candidate generation → AI ranking + rationale), description improvement suggestions, visual diff interpretation on cropped regions, optional UX review of sampled screenshots
- [ ] P12-04 Safeguards: AI never overrides deterministic results, never creates DEFECTs without evidence, stores confidence + reasoning + evidence refs; platform fully functional with AI disabled
- UI: AI summary card, "Explain" on issues, content-quality tab, linking suggestions (accept/dismiss), AI usage & budget settings.

## Phase 13 — SaaS readiness & production deploy

- [ ] P13-01 Usage metering (audits, pages, browser minutes, AI tokens, stores) + config-driven plan limits
- [ ] P13-02 Billing (Stripe for direct agency subscriptions; Shopify Billing API only if listed on the App Store)
- [ ] P13-03 Shopify App Store readiness checklist (if pursued), audit-log viewer, org settings
- [ ] P13-04 Terraform: Starter stage (single ARM EC2 + Docker Compose + S3 + backups) and Scale stage (ECS Fargate incl. Fargate Spot for browser workers, RDS PostgreSQL, ElastiCache Valkey, ALB + WAF, CloudFront, KMS, Secrets Manager, private subnets)
- [ ] P13-05 Observability: CloudWatch logs/metrics, Sentry, admin-only queue dashboard, alerts on failed jobs
- [ ] P13-06 OpenAPI docs generated from zod schemas, deployment runbook, user + admin documentation; privacy policy with the sub-processor list (Alibaba Cloud Model Studio for AI — DECISIONS D-026)
- [ ] P13-07 Slim the server runtime image (772 MB today): pnpm resolves `@prisma/client`'s optional peer `prisma` to the CLI, pulling ~250 MB of dev-only packages (Prisma Studio/React, Effect, PGlite, TS native) into `deploy --prod`. Smaller images = faster Fargate starts and less NAT/ECR transfer cost
- [ ] P13-08 First CI run on GitHub once a remote exists (workflow verified locally: `biome ci` + `turbo run typecheck test build` with CI env vars and no `.env`)
- [ ] P13-09 S3 artifact storage driver (same `ArtifactStorage` interface as the fs driver) + S3 lifecycle rules for snapshots/screenshots
- UI: plan & usage page, billing, audit log viewer, admin queue dashboard (team invites shipped in P6-07).

---

## Progress log

Newest first. One line per meaningful step: date · phase/item · what changed · verification.

- 2026-12-09 · **P9-04** · Navigation journeys. At phone width every menu item must be reachable: the menu is worked through depth first — every submenu toggle a shopper can tap (shown, not covered), then back out of drill-down submenus (Horizon's icon “Back to main menu”, Dawn's expanded title button; never a link or a close button), with the theme's staggered animations awaited. What must be reached is the admin's main menu synced in the same audit (when the page shows at least half of it), else the desktop menu hidden at phone width, else the menu's own links. On desktop each header submenu (dropdown, disclosure button, hover list) must show its links on hover or click — a panel only hidden by `visibility` or opacity doesn't count; a sticky header must not cover where in-page links land; breadcrumbs on a product (else collection) page must lead to the pages they name. Four UX rules (reach HIGH; submenus and breadcrumbs MEDIUM; sticky header LOW warning), a menu loader on the server, and in the fixture a dropdown and a Horizon-style hover menu, a phone accordion and two drill-down submenus with icon back buttons, jump targets under a sticky header and breadcrumbs, each with a fault. Found on the real store and fixed: the journey opened Horizon's “Region and language” panel and couldn't back out (its back button is an icon with only an `aria-label`) — on a store with nested menus that hides the other submenus and reports their items unreachable; toggles covered by an open submenu were clicked in vain; a closed hover panel hidden with `visibility: hidden` counted as open. D-050. Verified: browser suite 75 (journey, a fault run catching each defect; removing the back step, the cover check or the panel visibility check each fails it), engine 258, server UX/UI/menu-loader integration tests (28 results), Rohido Media's store: the admin's main menu (3 items) reached, the sticky header leaves its skip-link target visible, submenus and breadcrumbs not applicable (flat menu; Horizon has no breadcrumbs), the whole UX run 23 passed + 5 not applicable; `pnpm check` green.
- 2026-12-08 · **P9-03** · Collection journeys in one session on the biggest sampled collection (sizes from the platform's `products.json`): a storefront filter the product data can confirm (availability, type, vendor, option or tag; narrowing ones first) is chosen like a shopper and every product shown is checked against its product JSON; “Price, low to high” is chosen from the theme's sort control and the order checked by each product's lowest variant price (what Shopify sorts by — a Rohido card shows its first variant at ₹24.95 while its cheapest costs ₹9.95); pagination, “Load more” or infinite scroll must bring new products, none repeated, when the collection is bigger than its first page. The grid, not the address, says when a choice took effect; a control that doesn't respond is applied through the page address (what it sends) and the result says so. Three UX rules (filter, pagination HIGH; sort MEDIUM); fixture collection with filters, sort, 3-per-page pagination and a fault for each. Found and fixed on the real store: a UX job hung for 40 minutes — the egress proxy closed an idle upstream but left the browser's side of the tunnel open, so Chromium's next request waited forever (both sides close now; requests from the page give up after 15 s with one retry for cart reads; a journey session stops after 4 minutes); add to cart polls `/cart.js` like the quantity step; a locator for an element marked on a page that navigated away waited 20 s. D-049, D-046 note. Verified: browser suite 70 (journeys and a fault run catching each defect, judge unit tests, idle-tunnel proxy test failing without its fix), engine UX rules, server UX/UI integration tests (24 results), Rohido Media's store: filter (“In stock”, 10 shown, all match) and price sort (12 in order) passed, pagination not applicable (13 products on one page), the whole UX run 21 passed + 3 not applicable; UX dashboard at 1280 px and 390 px without overflow; `pnpm check` green.
- 2026-12-08 · **No CI/CD** · The code is on GitHub (`rohido/shopify-AI-platform`). Its first push started the GitHub Actions workflow from P0-13, which Aditya doesn't want for this project: the workflow is removed (D-048). `pnpm check` on the developer's machine stays the gate before every commit. The Dockerfiles stay for the production deploy (Phase 13).
- 2026-12-07 · **P9-02** · Cart journeys: after add to cart, one session walks the cart page step by step — it lists the item, keeps it when opened again, follows +1/−1 in the cart and on the page, shows the cart's total in each state (currency-aware, money parsing shared with the variant matrix), keeps free-shipping progress consistent (threshold stated or derived; policy lines ignored), explains a made-up discount code (only through the cart's own field, applied with its button; Enter only in a form of its own) and removes the line. Each step is its own test with its own screenshot (`inSessionSteps`); a separate test opens the drawer from the header's cart control. Store quantity caps are not applicable; debounced theme changes are awaited by polling `/cart.js`. Seven new UX rules (quantity, total, remove, persistence HIGH; free shipping, drawer MEDIUM; invalid code LOW). Browser UX code split into `ux-session`, `cart-state`, `cart-page`, `cart` and `money` modules. Fixture: a real cart page (+/−, remove, totals, free-shipping bar, discount form in an animated accordion with its message beside the form) and a header cart drawer, each with a fault. Fixed on the way: UX results keep their run order (`position`); results stored within one millisecond could swap. D-047. Verified: browser suite 61 (journey on the fixture, two fault runs catching each defect, judge unit tests), engine UX rules, server UX integration test (21 results), Rohido Media's store (Horizon): page line, persistence, quantity 1 → 2 → 1, total in 3 states, invalid code (“Discount code cannot be applied to your cart”), remove and drawer passed; free shipping not applicable (none on the store); step screenshots checked; UX dashboard at 1280 px and 390 px without overflow; `pnpm check` green.
- 2026-12-07 · **Chrome networking (D-046)** · Browser checks use Chromium's own network stack through a per-session egress proxy (as local Lighthouse does) instead of the Node fetcher, so a real store sees one consistent browser; the route guard only refuses, serves shared copies or continues. Every store request now comes from Chromium: the Node fetcher's cart POSTs were exactly what Shopify's bot protection refused (429 “Verifying your connection…”), so journeys send `fetch` POSTs natively and form submissions from a helper page of the same context, with the redirect read from Chromium's network log (the checkout redirect is still stopped and logged); carts are emptied from the page. The storefront password is unlocked in the browser (the form, hidden in a closed dialog, is filled in the page) with the HTTP unlock as fallback, which no longer reads a 429 as “not protected” (`StorefrontUnavailableError`, retried in discovery); a password page is reported as locked, without retries. Found on the real store and fixed: journeys may POST to the Storefront API (refusing it made Shopify's account component log “menu not found” on every page), `/.well-known/shopify/fec/` is telemetry, links that redirect to the platform's sign-in lead off the store instead of counting as broken, quiet-network waits see requests already under way (the store answers `add.js` after ~3 s), and shared copies are served with repeated HTTP/2 headers joined by commas (newline-joined values left every second viewport hanging). Verified: browser suite 53 (unlock with right/wrong password and a hidden form, locked page, off-store link, slow cart, repeated headers — each regression test fails without its fix), crawler 99, server UI/UX/discovery/local-Lighthouse integration tests (the worker's browser sends the password form), Rohido Media's store: UX 13 passed + 1 not applicable (add to cart 0 → 1, checkout stopped at `/checkouts/cn/…`, no console errors, links resolve), UI 33/33 captures in 3 viewports, earlier capture failures auto-verified; `pnpm check` green. Open: its visual baselines come from this morning's blocked/locked renders and need accepting once.
- 2026-12-07 · **No analytics pollution** · Browser sessions refuse the platform’s analytics (monorail beacons, `/api/collect`, `/api/event/collect`, web-pixel sandboxes, Sign in with Shop, checkout preloads): audits no longer show up as visits and events in the merchant’s analytics, and a real page load sends ~5 instead of ~22 dynamic requests to the store. D-045. Verified: browser suite 46 (telemetry pattern, a page’s beacon never reaches the fixture), real-store page load re-measured; `pnpm check` green. Open: Shopify’s bot management still challenges the browser checks after ~7 page loads per audit (requests leave through Node with a declared bot user agent; the Chrome-native Lighthouse runs weren’t challenged) — decision pending.
- 2026-12-07 · **P9-01** · Variant matrix: the UX audit picks each variant of up to 3 products (sampled product pages first, then live products with the most variants, with admin truth when the store is synced) like a shopper — radios/swatches, dropdowns or the theme’s variant dropdown — and checks the price shown (currency-aware), the `?variant=` link, add to cart vs stock and the variant’s own photo, plus one `?variant=` deep link per product. Reference: the platform’s product JSON in the same session (a real store showed admin ₹699.95 vs storefront $8.00 under Shopify Markets); admin values alongside. Four UX rules (price HIGH, stock HIGH, links MEDIUM, photo MEDIUM); the matrix is stored with the `variant.matrix` result (new JSON column) and shown as a table on the UX dashboard (usable at 390 px). The demo shop gained a picker product with seedable faults; link checks are paced through the host gate. D-044. Verified: browser suite 44 (helpers, buttons and dropdown pickers, each fault reported with its own message, blocked runs), engine UX rules, loader test (sampled first, admin truth, unsynced fallback), server UX integration test (14 results, matrix via the API), live demo-shop audit with screenshots (desktop, 390 px), real store: its Horizon picker markup (radios in `variant-picker`, `product-price`, form `id`) was inspected but not yet exercised — the browser checks were throttled after the crawl and reported as blocked; `pnpm check` green.
- 2026-12-07 · **Real-store hardening** · First audits of Rohido Media’s demo store (Shopify Horizon theme, password protected, connected through a Dev Dashboard app with client credentials) found platform bugs no fixture showed, all fixed: the dev-only plain-HTTP flag reached real shops (token request redirected → 502; now only for mapped mock shops, and a redirect is reported as such); API 2026-10 names the Online Store catalog “Channel Catalog <id> for Online Store” and leaves collections’ catalog unnamed, so every product and collection looked unpublished (16 false “hidden but reachable” issues; the adapter now names the channel and the sync names unnamed publications by id); hidden-record issues never verified once a record turned live (checked keys now cover every record the storefront served); the crawler followed the customer-account sign-in off the store and the sampler rendered it (sign-in paths skipped, off-site pages not sampled); browser checks flooded the store (routing disables Chromium’s cache) until Shopify answered 429 + a bot challenge, whose page was then judged as the store’s UI/UX — now a shared per-host gate (4 requests in flight, 2 s between page loads, pause on 429), a shared CDN asset cache, a page cache for one URL’s viewports, and blocked/challenge pages are reported as blocked (INFO) instead of defects; our own refused requests no longer count as console errors. The mock store now answers like API 2026-10. D-043. Verified: browser suite 37 (gate, asset/page caches, rate-limited capture and UX runs), shopify 23, crawler 98, engine 254, server integration tests, four real-store audits (the last: 16 false issues verified, collections named, browser blocks reported as blocked), `pnpm check` green. Remaining limit: the store still throttles browser checks after ~10 page loads per audit; the audit says so.
- 2026-12-07 · **P8-06** · Collection membership expectations: one rule whose per-project settings hold the merchant’s expectations — a collection handle (path or URL accepted), exactly / every / only matching products, all or any of 1–20 conditions in the admin’s terms (tag, title, type, vendor, status, variant title, price, compare-at, inventory) — checked with the P8-02 evaluator on active products; missing and unexpected products as one MEDIUM warning per collection, unknown handles reported with the closest one. Settings are validated on save with the shared `@qa/core` schema (field paths in the message). The rule catalogue now carries each tunable’s editor, read from the options schema (fixes structured JSON options such as required metafields, which the page edited as one value per line); expectations get a form on the rules page (handle suggestions from synced collections, relations that follow the field, inline validation, usable at 390 px). Duplicate titles in collection evidence carry the handle. Phase 8 complete. D-042. Verified: 10 engine tests (engine suite 254) (exact/include/only, one variant for all conditions, any, compare-at set, unknown handle with suggestion, handle forms, shared titles, settings validation, editors per option), server integration test (invalid relation → 400 with the path, Featured: 3 expected products missing and 4 members not expected, On Sale clean, “featurd” → did you mean “featured”), live demo on the rules page (two expectations with a compare-at “is set” condition, inline error for an empty value, saved and re-opened, audit findings with evidence, 390 px without overflow, JSON settings save), `pnpm check` green.
- 2026-12-07 · **P8-05** · Similar products, title naming and measurement units: products split into several (same vendor, type and name, differing only by a dash/bracket suffix or a size; not when their descriptions are about different things), near-duplicates (same title words in another order, punctuation, plural or “Copy of …”, with nearly the same description; numbered templated products stay apart), title terms written several ways (“T-Shirt” / “Tshirt” / “T Shirt”), titles that break their type’s capitalisation, wrong metric ↔ imperial conversions (fractions, dimensions and ranges value by value, pack counts and prepositions ignored), unit systems inconsistent within a product type, and mixed systems within a product (opt-in). Unit parser in the engine; SimHash moved to `@qa/core`; `linkedGroups` shared with the media duplicates. The mock store seeds a wrong conversion (product 2) and an ALL CAPS title (product 11). D-041. Verified: 13 unit-parser tests (spellings, fractions, prepositions, dimensions, ranges, pack counts, rounding), 20 rule tests (positive, negative and edge cases per rule, opt-in default), engine suite 244, server content-audit integration test (exactly the seeded findings including the two new ones), `pnpm check` green.
- 2026-12-02 · **P8-04** · Media intelligence: the media audit downloads up to 120 sampled images as 512-px CDN copies (main product images first; platform CDN only, guarded fetcher, size cap) and measures them with sharp — Laplacian-variance sharpness, contrast, 64-bit difference hash, 4×4 colour thumbnail. Rules: blurry images relative to the store’s median (confidence 0.6), the same picture on different products (colour variants told apart by colour), pictures repeated within a gallery; UI rule for files at least twice the slot’s pixels with no smaller alternative (Shopify-aware advice: `image_url` width + srcset; the CDN already serves WebP/AVIF). Fixed a P5 bug: srcset images report density-corrected `naturalWidth`, so the probe now reads each file’s real pixels (the upscaled check misread responsive images); the demo shop serves srcset images. Media card shows analysed/blurry/shared counts. D-040. Verified: 4 image-signal tests (blur, re-encode, colour variants, flat/small), 5 engine tests (sampling order, relative blur, duplicates across products and in a gallery, oversized delivery incl. responsive images), server integration test (local image CDN: exactly the blurred product and the shared picture flagged, 13 images analysed), UI/UX audit tests unchanged, live demo-shop UI audit (24 captures, 0 image findings on clean srcset pages), `pnpm check` green.
- 2026-12-02 · **P8-03** · Internal link graph in the `content-linking` job: crawled pages as nodes (redirects as aliases), internal links as edges, breadth-first from the home page; a record’s click depth also counts links to any of its URLs. Rules: live records no page links to (complete crawls only; unlisted products skipped; one finding per kind), products/collections more than 3 clicks away or with no path from home (option), live collections with products in no menu; plus a blog rule for articles (≥ 150 words) linking to no product or collection. Links to hidden/empty records were already covered by P8-01. Dashboard: “Storefront & linking” tab with an orphans column and an internal-linking card (click-depth table, hub pages, collections in no menu); no graph explorer (tables instead, D-039). Fixed a pre-existing layout bug on the way: wide tables scrolled the whole page sideways at laptop widths. Verified: 4 graph engine tests (orphans, deep/unreachable with the click option, menu coverage, facts) + article rule test, reconciliation integration test (exactly 10 products, 1 page and 2 articles unlinked, On Sale in no menu, click depths), content manifest (+1 menu-coverage finding), live demo (390/1024/1280/1440 px without page overflow, no console errors), `pnpm check` green.
- 2026-12-02 · **P8-02** · Automated collections evaluated from their 2026-07 sources: the sync reads each collection’s sources (typed inclusion conditions, manual selections, exclusions, sub-collections; paginated, cost-adaptive, validated against 2026-10) and types collections from them. The evaluator follows the platform’s definition (one variant must satisfy a source’s conditions; all/any per source and per condition; exclusions; sub-collections) for product tag/title/type/vendor/status and variant title/price/compare-at/inventory; other condition types make a collection “not checkable”. Two rules: a condition value no product has (with a “did you mean” from existing values) and members that differ from the conditions (confidence 0.7). Collections card counts checked/not checkable collections. Manual-collection expectations → P8-06. D-038. Verified: 6 engine tests (text semantics, one variant for all conditions, selections/sub-collections/exclusions, unmodelled sources, typo suggestions, mismatch), mapper test (variant targets, unknown condition and source types, partial selections, collection exclusions), sync test, server integration test (mock store with a dropped member and a “sales” tag no product has: exactly those two findings, `did you mean “sale”`, types derived from sources), live demo Collections card, `pnpm check` green.
- 2026-12-02 · **P8-01** · Storefront ↔ store admin reconciliation as Content’s `content-linking` job (this audit’s crawl against this audit’s sync): pages matched to records by the `resourceId` they print, failed pages by URL handle (collection-scoped and market paths included); live = what an anonymous shopper gets (active/unlisted + Online Store, published pages/articles). Six rules that need both sides: live record that fails or lands elsewhere, hidden record still served, pages linking to hidden records (menu targets reported once), collection page listing no product while the admin has purchasable members (site-wide navigation links ignored), menu items pointing to hidden/deleted/empty records, menu URLs that failed. Navigation menus now sync from the Admin API (`menus`, validated with Shopify’s schema validator; missing scope → warning). Content dashboard “Storefront” tab: records table (live/hidden in admin vs crawled, failing, still open, still linked) and menu tiles. JSON-LD price/stock stays in P7-01; `/products/<handle>.js` deliberately not used (D-037). Verified: 7 engine tests (every rule positive/negative/edge, site-wide links, facts), Shopify sync tests (nested menus, missing scope), server integration test (storefront + mock store: exactly the 7 seeded disagreements, none on the controls), content test manifest (+2 menu findings without a crawl), live demo (mock store + storefront: Storefront tab, evidence with admin link, 390 px), `pnpm check` green.
- 2026-12-02 · **Phase 7 complete** (P7-07 acceptance waits for a Google API key) · Next: Phase 8 · D-031…D-036.
- 2026-12-02 · **P7-06** · Local Lighthouse fallback: when PageSpeed Insights can’t measure a store (no `PAGESPEED_API_KEY`, or a storefront password), the performance job runs Lighthouse 13.6 on the worker with PSI’s settings (performance only, mobile, simulated throttling) on the same sampled templates — lab only, labelled as such (`source: LOCAL`, local lab readings at confidence 0.8, dashboard explains why there is no real-user data). Lighthouse drives Chromium itself, so each run gets a loopback **egress proxy** as Chromium’s only way out (`--proxy-server` incl. loopback, `--host-resolver-rules` NOTFOUND, WebRTC proxied TCP only): every connection gets the crawler’s guard — public DNS answer dialled as resolved, public IP literals, ports 80/443, 1,500 connections / 150 MB / 2 min per run; HTTPS as opaque CONNECT tunnels, plain HTTP one hop at a time. Third parties load (their cost is the point; UI audits keep their store-only allow-list). The storefront password is unlocked as in discovery and the cookie set host-only. One run at a time per worker. `LOCAL_LIGHTHOUSE=false` turns it off. D-036. Verified: 13 proxy tests (CONNECT + plain HTTP; loopback, link-local, IPv6 and v4-mapped literals, private and mixed DNS answers, other ports, hosts not allowed, connection and byte caps), real-Chromium test (a page trying 127.0.0.1, localhost and a name resolving to 10.x reached nothing; unlock cookie used, no password page), server integration test (password-protected fixture store, no key: all four templates measured by Lighthouse 13, never the password page), live demo-shop audit (16 s, dashboard labels, 390 px table scrolls inside the card), one run on a real HTTPS store home page through the proxy (13 s, 561 requests across 25 hosts in 44 tunnels, 9.5 MB, nothing blocked), `pnpm check` green.
- 2026-12-02 · **P7-05** · Historical SEO comparison: the compare page gains an “SEO changes” card built from the two audits’ page snapshots (pure engine diff, computed on request, nothing stored): pages that started failing or recovered, lost or gained indexability (in words: HTTP n, redirects to /x, noindex, canonical points to /x), changed title, meta description or canonical (only when both audits got the page served, whitespace ignored), new pages, and pages gone from the crawl — the latter only when both crawls covered the whole site. Snapshots now record the HTTP status; older audits say so instead of guessing. Regressions open, other groups collapsed, 50 URLs per group with full counts. D-035. Verified: 3 engine tests (indexability wording, full diff, capped crawls and unknown statuses), server integration test (mutable storefront audited twice: exactly the expected 404, noindex/canonical/404 indexability losses, title and canonical change, new and missing page), live drive on a local changing storefront (all nine groups, 390 px without overflow, keyboard toggling, dark mode), `pnpm check` green.
- 2026-12-01 · **P7-04** · Performance as a second SEO job: one page per key template (home, product, collection, article; shallowest crawled) measured with PageSpeed Insights (mobile Lighthouse run on Google’s servers — no request to the store leaves our network) and the Chrome UX Report API (real users, 75th percentile, per URL and for the origin). Rules: LCP, INP (real users only), CLS, TBT (lab), TTFB — real-user data first, the lab run otherwise, Google’s good/poor thresholds (needs improvement → MEDIUM warning, poor → HIGH defect) — plus Lighthouse opportunities/insights worth ≥ 300 ms or ≥ 100 KiB and a store-wide real-user Core Web Vitals assessment. SEO dashboard performance card (real-user tiles, per-template table coloured by rating). Needs a free Google API key (`PAGESPEED_API_KEY`): keyless calls share a quota that answered HTTP 429 on the first try; without a key the job is skipped with instructions, likewise for password-protected stores (Lighthouse fallback → P7-06). Verified: response parsers against the documented Lighthouse 13 / CrUX shapes, 6 engine tests, server integration test against a mock Google API (exact findings; real-user LCP beats the lab value; a Lighthouse load error is not judged), `pnpm check` green.
- 2026-12-01 · **P7-03** · The crawler fingerprints each page’s main text block by block (exact hash, 64-bit SimHash of 3-word shingles, word count; text never stored). The engine removes theme boilerplate (blocks on ≥ 50% of a template’s pages, ≥ 4 pages, or of the site, ≥ 6 pages), then flags identical own text (duplicate clusters), nearly identical own text (same template, complete linkage, ≤ 12 of 64 bits ≈ 80% similar: measured short product copy with a name swapped lands at 5–10 bits, unrelated copy at 24+), and thin pages per template (own words below 50 product / 150 article; pages and collections off by default; configurable). SEO dashboard “Own text” card (median own words and thin pages per template, cluster counts). Verified: crawler fingerprint tests, 6 engine tests, server integration test (theme sections removed; exactly one duplicate pair, one near-duplicate pair and one thin product), `pnpm check` green.
- 2026-12-01 · **First real-store trial** (Aditya’s request; passive SEO + Security + UI on two live Shopify stores, unverified so capped at 50 pages, robots.txt honoured; UX journeys and store data not run) · Both audits completed (2.5 and 6.7 min). Security found only Shopify-managed headers (INFO), structured data raised nothing on real theme markup. Fixed what the trial exposed: (1) `.visually-hidden` screen-reader text was reported as clipped — the probe now ignores ≤ 1 px elements; (2) links inside collapsed accordions were reported as covered — controls and text must now be on screen (`checkVisibility`, not cut off by overflow-clipping ancestors; fixed layers exempt), reproduced in the demo shop fixture (fails on the old probe); (3) robots.txt-blocked URLs used the 50-page budget (one store got 16 real pages) — they no longer count (rerun: 36 pages); (4) a rerun showed near-duplicates chaining similar collection pages and products into one cluster — now compared within a template with complete linkage; the page-template thin check (contact, brand and tool pages) is off by default and the noindex-vs-canonical conflict ignores search/cart/account pages. Rerun scores: UI 84→93 and 83→91 with clipped-text findings 15→0 and 10→0, covered controls 9→1 (a floating chat button over footer links, kept). The 14 brand links answer HTTP 404 to the crawler on both runs. Open: 14 “broken” brand links (`/collections/vendors?q=…` → 404) on one store could not be re-checked by hand (the store answered 429 to manual requests).
- 2026-11-30 · **P7-02** · Shopify SEO: collection-scoped product URLs must canonicalize to `/products/<handle>` (market subfolders kept), internal links to collection-scoped URLs (recommendation), `?variant=` canonicals, paginated listings self-canonical and indexable, indexable tag/filter/sort URLs (warning), `/collections/all` indexable (recommendation), internal search indexable, and the `*.myshopify.com` domain probed (connected stores only, one guarded request) for a permanent redirect to the store. hreflang: language/script/region codes validated against the runtime ICU data (reserved codes such as UK/EU rejected), self reference, return links, alternates that fail/redirect/noindex/canonicalize elsewhere, missing x-default. API prefix and the myshopify.com domain now defined once in `@qa/core`. Verified: 12 engine tests (every rule positive/negative/edge), server integration test (seeded storefront + connected mock store: exactly the 11 expected issues, none on the controls), live SEO audit of the demo shop, `pnpm check` green.
- 2026-11-30 · **P7-01** · Structured data: the crawler normalizes JSON-LD (arrays, `@graph`, WebPage `mainEntity`/`breadcrumb`) and microdata into one typed model (Product/ProductGroup with per-variant offers, AggregateOffer ranges, ratings, reviews; BreadcrumbList; Article/BlogPosting; Organization/OnlineStore), values kept as written and stored on the page snapshot. 11 SEO rules on indexable pages: invalid JSON-LD, product page without Product markup, required (name, image, offers price/currency) vs recommended (availability, brand, SKU/GTIN, description) properties, malformed offers (price format, ISO 4217, schema.org availability, inverted ranges), inconsistent ratings, invalid breadcrumbs (positions, missing/off-site/broken URLs), missing Organization, incomplete Article — plus the **cross-check with the store admin** from the catalogue this audit synced: price per variant (`?variant=` id from the adapter, then SKU, then the only variant; unmatched offers and price ranges against the variant prices; other currencies skipped) and only definite availability contradictions. SEO dashboard structured-data card (coverage by type and a per-template validator table); page drawer shows the parsed markup. Demo shop prints Shopify-style Product JSON-LD with seeded defects. Verified: crawler extraction tests (ProductGroup, @graph, microdata, broken JSON), 12 engine tests (every rule positive/negative/edge), server integration test (exact 5 findings on a seeded storefront + mock Shopify, 0 on the microdata control and an unknown product; fixing the price verifies the issue), `pnpm check` green.
- 2026-11-30 · **Rule: no hardcoded URLs** (Aditya) · CLAUDE.md rule added; demo shop fixture builds every URL from its configured origin and one route table, schema.org is a named constant, off-site redirect target comes from the caller; demo servers (store fixture, mock Shopify, demo shop) read host/port from a package `.env` (`.env.example` documents it) and fail fast without it.
- 2026-11-30 · **Audit verification** (asked by Aditya: are findings genuine?) · No stub/fake result paths in production code (the only placeholder is the honest "later phase" skip for the Phase 8 `content-linking` job). Spot checks against raw sources matched: SEO/Security findings vs fixture HTML/headers (canonical targets 404, redirect chain 301→302, missing alt 1 of 2, no viewport, no HTTPS locally); Content 35/35 planted defects found, 0 false positives; UI findings only on the seeded defect page. Live mutation round trip on the demo shop: broken cart + mobile menu + theme change → CRITICAL add-to-cart and HIGH mobile-menu failures and 24 visual-change issues; repaired → 9/9 UX passing and all 26 issues VERIFIED.
- 2026-11-30 · **Phase 6 complete** (P6-09 SES acceptance waits for the AWS account) · Next: Phase 7 · D-030.
- 2026-11-30 · **P6-05, P6-07** · Scheduled audits: weekly/monthly at a UTC hour per project, mirrored into BullMQ job schedulers (survive restarts, fire unattended), runs created like a member's with `trigger = SCHEDULE` (shown in audit lists and pages), overlapping slots skipped with a note, schedules of archived/deleted projects remove themselves. Email: file (dev) and SES v2 drivers, every attempt logged in `email_messages`, escaped templates with text parts; per-project notifications (completion summary with scores and new/fixed counts, alert on new critical issues; up to 20 recipients) queued once per finished audit and retry-safe. Invitations: 256-bit single-use token (hash stored), 7-day expiry, bound to the invited email, re-invite replaces, revocable, public preview with generic 404; invite page with sign-in/sign-up round trip (`next` carried between auth pages). UI: schedule + notification cards on project Settings, Invite member dialog + pending invitations on org Settings. Verified: integration tests (scheduler sync save/change/pause/remove, firing creates a run, skip while running, deleted project cleans up, real SEO audit → completion email on disk, critical alert only for new issues, retry sends nothing twice, invitation lifecycle incl. wrong account 403 / expired 410 / reuse 404, RBAC, cross-tenant), unit tests (templates, SES transport, mail log, cron), web E2E 5/5 against the live stack (schedule + notifications UI, invite → sign up from the link → join), `pnpm check` green.
- 2026-11-30 · **P6-02, P6-03, P6-06** · One server-side report renderer (self-contained, script-free, fully escaped HTML) for the executive report (scores, severity counts, comparison with the previous audit, critical/high findings, top recommendations ranked by Σ severity weight × confidence, module summaries) and five module reports (key metrics, issue groups with up to 25 affected records each, checks); PDFs printed by Chromium in the worker (JavaScript off, every request refused, page numbers) and stored as artifacts; in-app preview (sandboxed iframe, CSP `default-src 'none'`, same-origin framing only); read-only share links (256-bit token, hash stored, expiry 1–90 days, revocable, view count, generic 404, `noindex`, no framing). Reports center page (generate/download PDFs, create/revoke links, live preview). Verified: report HTML unit tests (escaping), integration test — PDF of a 200-page/600-issue audit well under 60 s, share link lifecycle, RBAC/tenancy; `pnpm check` green.
- 2026-11-30 · **P6-01, P6-04, P6-08** · Comparison of any two audits of a project (score deltas, issues new / fixed / reopened / unchanged across intermediate audits via occurrences + status history, severity counts, store snapshot changes from content facts) with a Compare page; streamed CSV exports for pages, audits, module checks, UI captures and UX tests (issues and store data already existed) and export buttons on every table; P6-08 was delivered as P4-01. Verified: history integration test (three audits, pairwise and skip-one comparisons), exports, `pnpm check` green.
- 2026-11-30 · **Phase 5 complete** (P5-10 benchmark-store acceptance pending) · Next: Phase 6 · D-029. P5-09: web E2E smoke suite (`pnpm --filter @qa/web e2e`) against the live stack — register → project → audit with live completion, viewer can't start audits, 390 px without overflow on dashboard/project/audit/issues, dark mode — 3/3 passed. Performance on the local fixture: UI audit 10 pages × 3 viewports in 13 s, UX journey (9 tests) in 13 s on one worker.
- 2026-11-30 · **P5-06…P5-08** · UX Basic: nine journey tests with the PRD §4.7 result model (console errors, failed requests, header/footer links resolve, mobile menu opens, search finds a real product, add to cart verified via `/cart.js` count + variant, cart page lists the line, checkout reached then stopped, empty-cart state); `ux_test_results` table + screenshots; one UX rule per test (add-to-cart/checkout CRITICAL; errored runs INFO, skipped not applicable); UX dashboard with expected vs actual and evidence. Safety: POSTs only to cart endpoints, checkout/payment hosts blocked, carts cleared through the guarded fetcher, isolated contexts, one test at a time. **Security fix:** redirects are now followed inside the request guard hop by hop (Chromium followed fulfilled 3xx responses itself, bypassing the allow-list/SSRF checks). Verified: browser tests (journey passes; faults where clicks succeed but outcomes fail are caught), server integration test (9/9 pass; faults → CRITICAL add-to-cart + HIGH mobile-menu issues), `pnpm check` green.
- 2026-11-30 · **P5-05** · Visual regression: first capture of a page × viewport becomes its baseline (`visual_baselines`); later captures are compared WebP-to-WebP with pixelmatch (masks + AA tolerance), the changed share and a diff image are stored, `ui.visual.changed` flags changes over a configurable tolerance (default 1%); members accept a capture as the new baseline (audit-logged) and the next audit verifies the issue. UI: Current/Baseline/Diff toggle and Δ badges in the gallery, visual-diff evidence in the issue drawer. Verified: integration test (baseline → identical = 0% → theme change flagged with diff → accept → VERIFIED only for the accepted page); live demo boxes aligned (CSS-px sizing fix, live scroll offsets).
- 2026-11-30 · **P5-01…P5-04** · `packages/browser`: Playwright 1.65 headless shell, fresh context per page, every request served through the SSRF-guarded fetcher (allow-list: store hosts + Shopify asset CDN; websockets/service workers blocked), stabilization (no animations, fonts ready, lazy-load scroll, quiet network), popup dismissal, dynamic-region masks, in-page layout probe, WebP screenshots + thumbnails, pixelmatch diff helper, styled fixture shop with seeded layout defects and a `/cart.js` cart. Engine: template sampling + 12 UI rules (sideways scroll, cut-off content, covered controls, clipped text, mobile tap targets/text size, broken/distorted/upscaled/undimensioned/overflowing images, render failures). Server: `ui-audit` job (3 parallel contexts, storefront-password cookies), `ui_captures` table, tenant-scoped screenshot API. UI: Pages × viewports gallery with annotated screenshot viewer; screenshot evidence in the issue drawer. Verified: `pnpm check` green (browser 4 real-Chromium tests; server UI audit integration test: seeded defects only on the defect page, clean templates 0 findings).
- 2026-11-30 · **Phase 4 complete** (P4-11 real-store acceptance waits for a dev store) · Next: Phase 5 · D-028. Engine: 63 Content & Store Data rules (products incl. GTIN check digit, pricing, SKU/barcode, options, images, SEO, handles, channels, required metafields per product type; tax observations; inventory per variant × location with quantity names kept apart; collections incl. membership overlap; blogs incl. heading outline and links to missing/hidden products/collections; media incl. dimensions, aspect ratios, CDN file size) with facts for PRD §6.3A–§6.9A. Server: five content sub-module jobs, job-aware issue recorder with aggregated module score, CONTENT runs without a crawl (PARTIAL), rule settings API (validated options, RBAC), streamed CSV exports (store data + issues, CSV-injection safe). UI: Content dashboard (Overview, Products, Inventory, Collections, Blogs, Media, Content quality) with metrics, scoped issue lists, evidence with Shopify admin links and exports; project Rules page. Mock store became the seeded-defect store with an expected-findings manifest. Verified: `pnpm check` green, integration tests (35/35 seeded findings, 0 on controls, rule setting changes the next audit, exports), live demo audit, Playwright drive (all tabs, drawer, exports, settings save/restore, 390 px no overflow, dark mode).
- 2026-11-30 · **Phase 3 complete** (P3-11 real-store acceptance waits for a dev store) · Next: Phase 4 · P3-01 docs re-check → D-027 (API `2026-10`, expiring offline tokens + rotation, no new admin-created custom apps, custom vs public distribution, collections `sources` model). `packages/shopify` (OAuth/HMAC/refresh/client-credentials, cost-aware GraphQL client, grouped bulk exports streamed through the guarded fetcher's new `stream()`, zod-validated mappers to platform-independent core models, webhook subscriptions, mock Shopify for tests/demo); server store module (three connection modes, encrypted tokens, per-store refresh lock, store tables per PRD §11.5–11.7, sync handler as audit stage + standalone, per-project sync serialization, timestamp pruning, HMAC-verified webhooks incl. compliance topics, auto domain verification, data browser API); UI (Store tab: connect/status/sync/disconnect/data browser; Integrations page). Shopify GraphQL validated with Shopify's schema validator. Verified: `pnpm check` green (Biome 310 files; tests core 35 + engine 92 + crawler 88 + shopify 16 + server 82), `pnpm build` OK, 1,000-product mock store synced in 9.5 s, Playwright drive (connect by token → live sync → product/collection/location browser → domain auto-verified → audit with store-sync stage; 390 px no overflow). Found and fixed during the drive: lost success toast after unmount, mobile tab overflow, and a real data race between overlapping syncs (now serialized). Final review hardened incremental sync: webhook syncs batch per 30 s window (a delivery during a running sync is no longer swallowed), a 5-minute cursor overlap absorbs clock skew, and inventory filters its levels (quantity-only changes were invisible to the item filter).
- 2026-11-30 · **Phase 2 complete** · Next: Phase 5 (Phase 3 waits for a Shopify dev store) · `packages/engine` (pure rules with zod options, runner with per-rule isolation + project overrides, fingerprints, proportional scoring, 36 SEO + 16 Security rules, secret scanner, dashboard facts), server rule-engine worker (crawl-input loader, TLS/HTTP probes, secret scan, issue recorder with proof-based verification, rule executions + module summaries, run scores), crawler now fetches internal canonical targets (`CANONICAL` discovery source), results + issues APIs, UI (run health, module dashboards, Issues page + drawer, project scores). Verified: `pnpm check` green (Biome 270 files; tests core 32 + engine 92 + crawler 86 + server 66), `pnpm build` OK, engine benchmark 2,000 pages / 100k links in 106 ms, Playwright drive against the demo store (audit → scores 70/76/64 → SEO + Security dashboards → issue drawer comment + status → bulk status → URL filters → second run 0 new issues + identical scores; 390 px no overflow; dark mode; no console errors besides the expected 401 probe).
- 2026-11-26 · **Phase 1 complete** (P1-14 real-store acceptance waits for a dev store) · P1-12/13 · Phase 1 UI (Pages tab + detail drawer, crawl counters, password + verification cards), dev-only `CRAWLER_HOST_OVERRIDES` + `pnpm --filter @qa/crawler fixture` demo store (rejected in production). Verified: `pnpm check` green (Biome 214 files; tests core 32 + crawler 85 + server 56), `pnpm build` 4/4, Playwright drive of the real UI against the demo store (audit → 14 pages crawled → Pages tab, 4xx filter, redirect-chain drawer, settings cards, 390 px no overflow, no console errors besides the expected 401 probe).
- 2026-11-26 · P1-01…P1-11 · `packages/crawler` (SSRF-safe undici fetch with connect-time IP checks + per-hop redirect evidence, URL normalization, robots/sitemaps incl. gzipped, cheerio extraction, Shopify-aware classification, password unlock, polite BFS crawler with sitemap-only orphan discovery, cached link checker) + server discovery stage (Flow A before modules, page/link/asset/snapshot persistence, fs artifact storage, encrypted storefront password, DNS TXT domain verification, unverified crawl cap 50, Pages API). Verified: crawler 85 tests, server 51 tests (discovery, password store, verification, tenancy), Biome + typecheck clean. AI decision D-008 recorded (pluggable providers; Haiku 5.5 Batch for bulk).
- 2026-11-26 · **Phase 0 complete** · Next action: Phase 1 (P1-01).
- 2026-11-26 · P0-01, P0-11, P0-13, P0-14 · Web app (Next 16 + shadcn/ui on Base UI + TanStack Query): auth pages, app shell with PRD nav + org switcher, dashboard, projects (list/create/overview/audits/settings/delete), org-wide audits, live audit detail over SSE (EventSource uses `?organizationId=` — OrgGuard accepts it as a fallback since EventSource can't send headers), members management, honest "coming in Phase N" pages. CI workflow, server + web Dockerfiles (non-root, multi-stage), README. Verified: `pnpm check` green (Biome 174 files, typecheck, 32 + 43 tests), `next build` OK, Playwright drive of the real UI (register → validation → project → audit → COMPLETED → settings, dark mode, 390 px with no horizontal overflow, no console errors except the expected 401 session probe), SSE streams live through the Next proxy (+2.05 s event not buffered), both Docker images boot and pass health checks, CI steps simulated locally without `.env`.
- 2026-11-26 · P0-02…P0-10, P0-12 · Backend foundation done: core contracts, Prisma schema + init migration, NestJS API (auth/sessions, orgs/RBAC, projects, test runs + SSE), worker (outbox dispatcher, BullMQ flow orchestrator, placeholder module jobs). Verified: Biome clean, typecheck clean, core 32 tests + server 43 integration tests green, curl smoke test register→project→run→COMPLETED. Note: Prisma blocks `migrate reset` for AI agents — tests use `migrate deploy` + TRUNCATE on the `*_test` DB instead.
- 2026-11-26 · Planning · PRD analysed; open questions resolved (DECISIONS D-001…D-007); stack verified against npm (TS 7.0.2 + Next 16.4.6 build tested, TS 7 decorator metadata tested); plan written; Phase 0 started.
