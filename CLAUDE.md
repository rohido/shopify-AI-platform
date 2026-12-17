# Website QA Intelligence — engineering rules

Shopify-first store quality & intelligence platform (PRD: `../requirements.md`).

## Start here (every session)

1. Read `docs/PLAN.md` → "Now" block and the current phase. Work on the **first unchecked item**.
2. Check `docs/DECISIONS.md` before changing architecture, stack or product behaviour.
3. When an item is done **and verified** (`pnpm check` green, manual UI check if it has UI):
   tick it in `docs/PLAN.md`, add a progress-log line, update the "Now" block, and update the
   project progress memory. Never tick a box whose checks fail; write down what's left instead.

## Commands

```bash
docker compose up -d          # Postgres 18 (localhost:5433) + Valkey 9 (localhost:6380)
pnpm install
pnpm db:migrate               # prisma migrate dev (apps/server)
pnpm dev                      # web :3000, api :4000, worker
pnpm check                    # biome + typecheck + tests — must be green before ticking anything
pnpm build
```

## Repo map

```
apps/web        Next.js 16 dashboard (App Router, Tailwind 4, shadcn/ui, TanStack Query)
apps/server     NestJS 12 — src/main.ts = API, src/worker.ts = BullMQ workers (same code, two processes)
  src/common/   config, logging, prisma, errors, guards, decorators, queue, storage
  src/modules/  one folder per feature: controller + service + processor + tests
  prisma/       schema.prisma + migrations (generated client in src/generated, git-ignored)
packages/core   shared contracts: enums, zod schemas, queue payloads, normalized domain models
packages/*      pure engines added per phase: crawler (P1), engine (P2), shopify (P3), browser (P5),
                figma (P10), ai (P12)
infra/          docker/ (images), server/ (one Linux server: Compose, Caddy, backups, `qa` script)
docs/           PLAN.md (status), DECISIONS.md (why), guides, API reference (generated)
```

## Non-negotiable rules

**Quality**

- TypeScript strict, ESM. No `any` (use `unknown` + narrowing), no `@ts-ignore`, no non-null `!` outside tests.
- Small, single-purpose functions and files. Names say what things are. Comments explain _why_, not _what_.
- Every boundary validated with zod: HTTP input, env, queue payloads, external API responses, AI output.
- Errors are typed and mapped to HTTP responses centrally; never swallow an error; log with context.
- Tests with every change: unit tests for logic (every audit rule: positive, negative, edge case),
  integration tests against real Postgres/Valkey for API endpoints. No internet in tests — use local fixture servers.
- Delete dead code. No TODO without a matching PLAN.md item.
- No hardcoded URLs, hosts or ports — anywhere, tests and fixtures included. Deployment-dependent
  values (web/API origins, ports, mail/storage endpoints, demo and fixture hosts) come from the
  zod-validated config/env or from the caller (a fixture's options, a test's config); URLs are
  built from that base plus route constants. Fixed identifiers of standards (schema.org
  vocabulary, XML namespaces) are named constants defined once. Aditya asked for this on 2026-11-30.
- Logic is dynamic, not tuned to one store: limits, pacing and timeouts come from config (with a
  documented default) or are derived at run time from the store's data and answers; nothing is
  written for a single store or theme. Asked for on 2026-12-11.

**Modularity**

- Apps are thin; domain logic lives in modules/packages. Audit rules are pure functions
  (normalized data + config in → findings out) with no I/O.
- Platform-specific code (Shopify) lives only in adapters (`packages/shopify`); engines use the
  normalized models from `packages/core`, so WooCommerce/Magento can be added without touching engines.
- A Nest module uses another module only through its exported service — never its internals.
- `apps/web` never imports server code; shared types come from `@qa/core`.

**Security (built in from day one)**

- Tenant isolation: every query on tenant data filters by `organizationId` (and `projectId`).
  Every new resource endpoint gets a cross-tenant test (other org → 404).
- All outbound HTTP to user-supplied URLs goes through the SSRF-safe fetch / browser guard. No ad-hoc `fetch` to user URLs.
- Secrets: encrypted at rest, never logged (pino redaction), never sent to the frontend, redacted in evidence.
- Least privilege everywhere: read-only Shopify scopes, RBAC on every mutation, no destructive tests.

**No over-engineering**

- Modular monolith: no microservices, no CQRS/event sourcing, no generic repository layer over Prisma.
- Add an abstraction only at the second real use, except those recorded in DECISIONS (storage driver,
  AI provider, platform adapter).
- New dependency only when it clearly beats a few lines of our own code; prefer the platform (Node, Web APIs).
- Create a package only when it has a real consumer in the current phase.

**Latest stable stack**

- Use the versions in DECISIONS D-010; pin exact versions (`save-exact`). Upgrade deliberately, one
  dependency group at a time, with `pnpm check` green.

**Cost (deliver at the lowest running cost)**

- Prefer HTTP crawling over a browser; browser work only on sampled templates.
- Free data sources first (PageSpeed Insights, open-source axe/pixelmatch/sharp/lighthouse).
- AI is optional, cached and budget-capped, on the cheapest model that passes the eval (DECISIONS D-026); deterministic checks first.
- Store screenshots as WebP and let them age (D-076); avoid paid SaaS when open source is good.
- The platform runs on one ordinary Linux server, not on AWS (Aditya, 2026-12-15; D-083): no Terraform,
  nothing that only one cloud has. Open protocols (SMTP, S3) are fine.

**Product correctness (PRD intent)**

- Not every blank field is an error: zero stock, untracked inventory, missing compare-at price,
  multiple H1s, missing tax rate are warnings/recommendations or configurable — never blanket defects.
- Every finding carries evidence (source data, URL, element, screenshot, response, timestamp),
  a finding type (DEFECT / WARNING / RECOMMENDATION / INFO), severity, confidence and a recommendation.
- Partial completion: one failing module never hides results from the others.

**UI**

- shadcn/ui + Tailwind; accessible (labels, keyboard, contrast); dark mode.
- Every data view has loading, empty and error states; tables have filters, sorting and pagination.
- Usable at 390 px width.

## Conventions

- Files kebab-case; classes PascalCase; functions/vars camelCase; constants UPPER_SNAKE.
- DB: tables snake_case plural (`@@map`), columns snake_case (`@map`), UUID primary keys, external IDs in separate columns.
- Rule ids: `module.area.check` (e.g. `seo.title.missing`). Queue names from `@qa/core` only.
- API base path `/api/v1`; org context header `x-organization-id`.

## Gotchas (learned the hard way)

- Chromium's only network path is an egress proxy (D-046): every `openSession`/`capturePage` needs
  the storefront session's `proxyUrl`, tests start one with `startEgressProxy` and connect
  overrides for their fixture hosts. The route guard only refuses, serves cached copies or
  continues. Every store request comes from Chromium: Shopify's bot protection refuses Node's
  fingerprint (cart POSTs got 429). In UX sessions form submissions go through `submitFromPage`
  (helper page, redirect read from CDP), because Chromium would follow a checkout redirect itself.
  A page can't evaluate anything while its own navigation waits in a route handler. Never add
  proxy-bypass entries, drop the `--host-resolver-rules` NOTFOUND rule or use
  `context.request`/`route.fetch` (Node-side requests).
- Real stores refuse unknown bots (D-043, D-054): every browser check gets the worker's
  `BrowserPool.gate` and `assetCache` (a `documentCache` only for read-only rendering, never for
  journeys) and navigates with `gotoUnblocked`. The first refusal closes the store for every
  session; whoever runs the check waits with `gate.open` and starts it again (`pastBlocks` for
  journeys, so a session body must reset any state it keeps outside itself; the next session
  carries the stopped one's cookies and empties the cart it left). Never retry on the
  spot, run the bot check or add its host. Fixtures: `challenge`/`rateLimit` faults,
  `challengeFrom(path, ms)` for a check that comes halfway and lifts, `password` for a locked
  store.
- Never `route.fulfill` with headers straight from `response.headers()`: over HTTP/2 Chromium
  joins repeated headers with newlines, Chromium refuses such a fulfill and Playwright swallows
  the error, so the request hangs until the page times out. Use `fulfillableHeaders` (session.ts).
  HTTP/1.1 fixtures never show this.
- Playwright routes only a redirect's first request; Chromium follows the rest itself, and the
  hop after a `route.fulfill`ed redirect carries none of the headers a `route.continue` would have
  added. Headers every store request needs (crawler access, P9-09) go on the context
  (`SessionOptions.storeHeaders` → `extraHTTPHeaders`) and the guard strips them for other hosts.
  `page.setExtraHTTPHeaders` inside a route handler hangs that page's navigation.
- Figma counts file, node and image requests (tier 1) per seat and plan: a View/Collab seat or a
  free-plan file gets about 20 a month (D-056). Only `FigmaSyncHandler` calls tier-1 endpoints, and
  only when the file's version changed or a chosen frame lacks a current render; audits never call
  Figma. Never retry a Figma request (the client has retries off): record the failure instead.
  Tests assert tier-1 counts on the mock (`calls()`).
- Design comparison (D-085): `factsOf` says what on the page stands for what in the frame, the functions in
  `design/differences.ts` say what differs, with a rule's options as tolerances. The same functions make
  the findings and the comparison stored with the capture (`designDifferences`), so a new aspect goes into
  `ASPECTS` in `ui/design-rules.ts` and both have it. To see what it says about a real page, compare the
  fixture shop with its own mock design (`shopFileLink` of `@qa/figma/testing`), whose deviations are
  listed in `fixture-shop-design.ts`; a change of that shop's look needs a look at `design-comparison.test.ts`.
- The page reader of that comparison (`appearance.ts`, D-088) goes by what the eye sees: what lies under a text comes from
  `elementsFromPoint`, never from the text's parents, and `aria-hidden` says nothing about it. Both sides cut pictures by
  the same rule (`cropped` in `page-tools.ts`, `croppedSide` in `figma/src/normalize.ts`): change both or none.
- A capture is held still before it is measured (`holdStill`): from there on the page has no timers and no animation
  frames. A probe that runs later and waits with `setTimeout` waits for ever; use `AbortSignal.timeout`, or wait in Node.
- A page is judged once its first screen can be used (`waitForFirstScreen`, D-086): `stabilize` and the journeys'
  `open` wait for it. A journey that navigates by itself does the same, or it sees a loading screen.
- Journeys through a shop run only where there is one (`hasShop`, `plan.shop`). A new one goes into `SHOP_STEPS`
  (`ux.ts`), so that sites without a shop skip it as `absent`, which closes earlier issues with it.
- Lock a row with `FOR NO KEY UPDATE`, never `FOR UPDATE`: that one also stops every insert that names the row by a
  foreign key. Starting an audit (locks the store, names the workspace) and booking AI costs (the other way round)
  waited for each other, and whoever came second got an error.
- What runs inside a page goes through `inPage(page, probe, args)` with the helpers of `pageTools`: only the source
  of both functions gets there, so neither may use an import or anything from around it.
- Security checks that send anything a visitor's browser wouldn't (bundles, source maps, file
  and login-page probes) run only when `scanLevelAllows(configuration.securityScanLevel, <level>)`.
  The level is settled once, when the audit is created (`decideScanLevel`, D-057); handlers never
  raise or re-decide it. No security check sends test inputs to a site — form submissions, crafted
  parameters or Origin headers (D-061).
- AI requests go only through `AiGatewayService.run` (D-062, D-063): it keeps data that isn't public
  home (`dataClass`: `STOREFRONT` for anything taken from the store's pages or published texts, which
  is private while the project has a storefront password; `PUBLIC` only for requests that hold
  nothing of the store's own), masks credentials and personal data, answers unchanged content from
  the cache and holds the workspace's and audit's budgets before anything is sent; it never throws
  for AI trouble, it returns a skip or failure reason, and pauses while the provider is down. Underneath, `AiService` picks the task's model,
  checks answers with zod and refuses requests estimated above `AI_MAX_INPUT_TOKENS`. Cached answers
  are keyed by provider address, model and content, so a mock's answers never reach a real run.
  Rules judged by AI (`*.ai.*`) set `advisory: true` and nothing else about it (D-072): the engine
  keeps them out of scores, check counts and module summaries, and `isAdvisoryRule(id)` tells the
  rest of the code to label them. A new AI prompt ends with `CONTENT_IS_DATA`.
  The audit summary (D-066) runs on its own `ai-summary` queue after `run.finalize`: a worker for
  a UI check needs it in `WORKER_QUEUES`, or the summary stays pending. Model Studio's `qwen3.7-flash` thinks by default and then refuses structured output:
  keep `enable_thinking: false` in `AI_EXTRA_BODY`. Tests never reach a real provider —
  `testConfig()` unsets `AI_API_KEY`; tests that need AI start the `@qa/ai/testing` mock. The mock
  answers queued replies in arrival order, whatever the request: when an audit makes several kinds
  of AI requests (content review, linking, summary), queue a handler that answers by
  `response_format.json_schema.name` and gives the rest `exampleOf` their schema.
- A new or changed endpoint needs its line in `apps/server/test/openapi/endpoints.ts` and a run of
  `pnpm docs:api` (D-080): `docs/API.md` and `docs/openapi.json` are generated, never edited, and the
  server test fails until they match the code.
- What a workspace's plan covers (D-073) is checked where something is added or started, through
  `PlansService`/`UsageService`; for an audit it is settled once in `TestRunsService.create`
  (`withinPlan`), and jobs never look at plans. A new limit goes into `planSchema` and every built-in
  plan. Whatever ends an audit does it in one transaction with `UsageService.recordAudit`, behind a
  status guard, or the audit is metered twice or not at all.
- A new service that gets to see data goes into `subProcessorsOf` (`modules/privacy`), and a change of
  what is kept, or for how long, into the text of `apps/web/src/app/privacy/page.tsx` with its date
  (D-082): the published privacy policy promises both.
- The payment provider's subscription is the truth (D-079): a webhook message or the return from a
  payment page only names it; `BillingService.refresh` reads it and lays it over the workspace. Never
  act on a message's payload, and keep everything that is Stripe's in `stripe-billing.ts`. Tests and UI
  checks run against `test/helpers/mock-stripe.ts` (its payment page has a Pay button);
  `testConfig()` unsets the keys.
- An action worth recording goes into `AUDIT_ACTIONS` (section, wording) and, when it carries details,
  into `audit-log-details.ts`: the audit log shows only what those two say, never raw metadata
  (D-074). Record by name or user id what may be gone when someone reads the log.
- Shopify's token endpoint answers from anywhere, but Admin API calls need this machine's address on
  the app's IP allowlist once it enforces one: a bare HTTP 403 on every call is that, not a scope
  (missing scopes come back as GraphQL errors). `OUTBOUND_ADDRESSES` is what people are told to allow.
- zod fills a field's `.default()` in even after `.partial()`. Project settings and per-run overrides
  are layers, so they parse with `partialAuditConfigurationSchema`, built from fields without
  defaults. A new audit setting goes into `auditConfigurationFields` and
  `DEFAULT_AUDIT_CONFIGURATION`, with a `.default()` only in `auditConfigurationSchema` (runs stored
  before it existed). Never put a default on a schema whose output is merged over other settings.
- Keys of stored files come from `common/storage/artifact-keys.ts` only: kind, then project, then audit
  (D-075). Ageing and erasure go by those prefixes, so a key built elsewhere is never
  cleaned up.
- Throw bullmq's `UnrecoverableError` only for what the store or its owner has to fix: such failures
  alert nobody (D-078). Everything else that fails for good goes to the error service and into the
  operators' email. What can go wrong quietly on the server itself is looked at every minute by
  `PlatformWatchService` (D-083): its problems are sentences people read, in emails and the health check.
- Valkey can be lost (a restored backup, another server): whatever lives only there has to come back from
  the database when a worker starts, like the timers of scheduled audits (`ScheduleHandler`) and the nightly
  job. An audit whose jobs are gone is ended by the nightly clean-up after a day.
- An empty environment variable counts as unset (`loadAppConfig`), because `.env` files have lines left empty.
- `infra/server/qa` and `backup.sh`: run `shellcheck` on them (Docker image `koalaman/shellcheck`) and the whole
  stack once after a change, with `DOMAIN=localhost` (Caddy makes its own certificate). `set -e` doesn't hold
  inside a function whose result is tested: chain with `&&`.
- Error reports never carry a request, an id or a name: pass `ErrorReporter.capture` tags with the
  route's pattern or the queue, nothing else.
- Deleting only marks; `ErasureService` erases after the grace period (D-076). A new table gets a
  cascading relation to its project or workspace, or is added there: `retention.test.ts` looks
  through every table with a `project_id` or `organization_id`. New data taken from the store's app
  goes into `eraseStoreRecords`, and whatever an audit stores as evidence into
  `EvidenceRetentionService`. Never erase a capture without checking `visual_baselines`.
- Decisions named S-… were made in the Shopify app (`../shopify-qa-intelligence/docs/APP-DECISIONS.md`) and came
  here with the engines' fixes; D-087 says what they mean for this platform.
- Whatever a store answers may be made to hurt (S-017). A pattern over its text gets bounded repeats
  (`[^>]{0,500}`) and no neighbours that match the same characters: add it to `hostile-text.test.ts` of its package. Whatever waits
  for a store has a limit for each answer and one for all of them (`timeLimitMs`); an answer cut off by ours is
  no finding. A picture goes through `pixelCount` before anything decodes it.
- Every Chromium starts in `packages/browser/src/launch.ts`, with its sandbox. In a container that needs
  `infra/server/chromium-seccomp.json`; “No usable sandbox” means that profile is missing, not that the sandbox should go.
- Some sites keep the page in an element as tall as the window and scroll that (S-021): whatever scrolls a page asks
  `scroller()` of the page tools, never `window`. A capture lays such a page out in full first (`stabilize` with `unrolled`);
  journeys use it as it is.
- Screenshots show the page as shoppers see it. What changes by itself is kept as boxes next to it (`layout.masks`) and left
  out of every comparison. Whatever makes the picture of an unchanged page look different, or end elsewhere, raises
  `CAPTURE_VERSION`: baselines of another version are replaced, or every store's pages have “changed” after an update.
- “In stock” and “for sale” are two things (S-020). Shopify names the places of fulfilment services only when
  asked for “legacy” locations, and a store sells stock only where it ships: its page (`shownOffers`, from the
  structured data) goes before anything worked out from locations. A location the data doesn't mention counts as open.
- A picture is blurry when its crispest edges are wide (`edgeWidth`), never because it has few of them. After a change,
  measure real product photos and blurred copies of them, not only drawn scenes.
- Storefront cookies come from `session.storefrontCookies()` (unlocked in the browser on first
  call, D-046). Call it only in modules that open the store.
- Local Lighthouse (P7-06) runs its own Chromium behind its own per-run egress proxy, with the
  same isolation flags as `launchBrowser`. `LOCAL_LIGHTHOUSE` is off in `testConfig()`; a test that
  needs real runs turns it on (each run costs seconds of Chromium).
- A speed measurement has the worker's machine to itself (S-019): a session holds a turn of
  `BrowserPool.gate.turns` from `openSession` to `close`, other heavy work goes through `turns.share`. Never ask for
  a turn while holding one (a session inside a session, or inside `share`): a measurement waiting in between
  would make both wait for ever.
- `page.evaluate` and the like have no timeout: a page that keeps its thread busy never answers them. Whatever works
  in a session has one limit for all of it (`within`, the journeys' `withDeadline`), and closing the session is what
  ends such a call. Fixture: the `frozen` fault.
- UX tests judge outcomes (`/cart.js`, checkout redirect), not clicks; only cart endpoints may get
  POSTs (`isForbiddenUx`), plus contact/newsletter submissions the platform is sure to refuse
  (`isSafeFormSubmission`: empty or “@”-less email). Never widen that to anything a store could
  accept: no real submission, subscription or email may ever leave an audit (PRD §4.5).
- What stops audits of real stores is Cloudflare's bot check (429 + `cf-mitigated: challenge`, no
  Retry-After), and what brings it up is changing the cart a few times in a row, not page loads
  or speed. Any new cart POST in a journey goes through `beforeCartWrite` and belongs in the one
  cart visit (`cart.ts`), which runs last. To see what happened, trace the requests of one run
  before guessing.
- A verdict on the theme needs an answer from the store: the cart visit passes every FAILED outcome by
  `watchCartWrites` (`cart.ts`), which turns it into ERRORED (“couldn't be judged”) once a change to
  the cart went unanswered. A new journey that changes something does the same.
- `session.log.blockedRequests` keeps only the latest 200 refusals (one Shopify page refuses ~15
  analytics calls). To see what a step caused, take `log.refusals` before it and read
  `refusedSince(log, mark)` after; never keep indices into the array.
- Locators re-resolve on every call: after an action that navigates, a locator for an element
  marked on the old page (`data-qa-*`) waits the session's 20 s default in `isChecked()`,
  `evaluate()` and friends. Give such follow-up calls a short timeout. A locator whose selector
  skips marked elements (`:not([data-qa-…])`) points at the _next_ element once you mark the
  current one: take an `elementHandle()` before marking and act on that.
- The fixture shop's pages serve both the UI and the UX suites: an element added for a journey
  can add UI findings (a lone small link is a tap-target defect). Run the server `ui-audit` test
  after fixture changes.
- One egress proxy shared by a whole test suite keeps counting toward its lifetime caps
  (`maxConnections`, `maxBytes`): once they run out, later tests see refused requests and report
  SKIPPED or blocked. Suite-wide proxies get large caps.
- Browser screenshots are stored at device resolution (2× on mobile) but every box and stored
  size is in CSS px. Measure element boxes with the _current_ scroll offset (the probe scrolls).
- shadcn `SheetContent` widths need the side variant (`data-[side=right]:sm:max-w-xl`); a plain
  `sm:max-w-*` loses to the base `data-[side=right]:sm:max-w-sm`.
- Chromium for tests/dev: `pnpm --filter @qa/browser install-browser` (headless shell and the
  ffmpeg that records failure videos, once). Without ffmpeg journeys run unrecorded.
- A module can span several jobs (CONTENT has five). `RuleAuditService.execute` needs the job's own
  rule pack: the recorder replaces only those executions and rebuilds the module summary from all
  jobs. Never write `module_summaries` from a single job's score.
- `IssuesView` reads its filters from the URL: mount at most one per page (render tab content only
  for the active tab) and pass fixed filters through its `scope` prop.
- React Query skips the callbacks passed to `mutate()` when the component unmounts first (e.g. a
  connect form replaced by the connected view). Use `await mutateAsync()` for success toasts there.
- Base UI tabs keep inactive panels mounted: target `getByRole('tabpanel', { name })` in UI tests.
- Store syncs of one project are serialized by a Valkey lock (`qa:store-sync:<projectId>`); never
  run a sync outside `StoreSyncHandler`, or overlapping full syncs corrupt the snapshot.
- Biome formats Markdown in `docs/` (tables must stay aligned): run `pnpm format` after editing docs.
- `SHOPIFY_INSECURE_HTTP` (dev/test) only switches shops mapped by the network host overrides to
  plain HTTP; real shops always use HTTPS, even from a dev machine.
- Shopify GraphQL documents must pass Shopify's schema validator (shopify plugin, API `2026-10`) before
  they land in `packages/shopify/src/queries.ts`; run it with `OPT_OUT_INSTRUMENTATION=true`.
- Prisma 7 `migrate dev` does not regenerate the client: run `pnpm --filter @qa/server db:generate`
  after a migration or new columns look missing to TypeScript.
- Rules should return `checked` (entity keys they evaluated). Without it a fixed issue only
  auto-verifies after a complete crawl (DECISIONS D-022) — page-capped stores would keep it open.
  A rule whose input isn't gathered every run (scripts at a lower scan level) returns
  `partial: true` when it's missing, or a complete crawl closes its issues unseen (D-058).
- The API's Origin guard only accepts `WEB_ORIGIN`. Serving the web app on another port
  (`PORT=3100 pnpm --filter @qa/web dev` when 3000 is taken) needs the API started with a matching
  `WEB_ORIGIN` (and `E2E_BASE_URL` for the E2E suites), or every mutation fails.
- A running `next dev` reloads `next.config.ts` on every save: change it in one write. A
  half-applied multi-step edit crashes the dev server.
- After big `node_modules` changes (`pnpm add`), a long-running `next dev` can keep stale
  `@qa/core` modules: SSR 500s with an export `undefined` in core while the client renders fine.
  Restart `next dev` before suspecting the code.
- `next.config.ts` imports `API_PREFIX` from `@qa/core`'s build, and Next re-reads it only when the
  config file changes: rebuild `@qa/core` first, or restart `next dev` after rebuilding — otherwise
  the prefix is `undefined` and every `/api/v1` call 404s.
- Prisma refuses destructive commands (`migrate reset`) when run by an AI agent. Never set its
  consent variable yourself; tests use `migrate deploy` + TRUNCATE on the `*_test` database instead.
- Server test runs share `qa_test` and Valkey db 15 and truncate them between cases, so two runs
  at once (e.g. parallel agent sessions) fail at random: lost runs, 401s, `ENOTFOUND` fixture
  hosts. Take turns, or give one run its own `TEST_DATABASE_URL` (name must contain `test`) and
  `TEST_REDIS_URL` db index.
- NestJS DI needs emitted decorator metadata: `tsc` builds the server and Vitest uses oxc with
  `decorator.emitDecoratorMetadata`. Don't run the server through tsx/esbuild. Injected classes must
  be value imports (Biome `useImportType` is off in `apps/server` for this reason).
- shadcn here is the Base UI flavour: use `render={<Link />}` (not `asChild`) and add
  `nativeButton={false}` when a `Button` renders a non-button element.
- `EventSource` can't send headers, so SSE endpoints also accept `?organizationId=`.
- Turborepo runs in strict env mode: declare new env vars in `turbo.json` or tasks won't see them.
- `.pnpmfile.cjs` strips dependencies of dependencies that production would carry for nothing (D-077):
  Prisma's CLI as a peer of its client, Sentry inside Lighthouse. Dockerfiles copy it before
  `pnpm install`, because the lockfile records its checksum. After adding a dependency, look at what
  it brings: `docker build --target api` and `du` in `/app/node_modules/.pnpm`.
- A new workspace package needs nothing in the Dockerfiles (manifests are copied by pattern), but one
  that production needs must be a dependency, not a dev dependency: `deploy --prod` drops the rest.
- Don't run `pnpm deploy` in the working copy (Docker does it in its own): pnpm remembers “production”
  and the next `pnpm exec` wants to throw the dev dependencies away. `pnpm install` sets it right.
- pnpm 11 blocks dependency install scripts; allow-list them under `allowBuilds` in
  `pnpm-workspace.yaml`.
- `pnpm --filter <pkg> add …` can leave other packages' links broken (engine's `vitest` went
  missing after adding `axe-core` to the browser package): run `pnpm install` at the root after it.
- The worker root module doesn't get the API's global modules for free: a worker handler that
  reuses an API service (e.g. `TestRunsService` → `AuditLogService`) needs that global module
  (`AuditLogsModule`, `MailModule`) imported in `WorkerModule` too.
- `OrgGuard` answers 403 `NOT_A_MEMBER` for someone else's organization in the path/header; a
  foreign resource id inside your own organization is 404. Cross-tenant tests expect exactly that.
- Queue jobs that send email must stay retry-safe: record what went out on the job
  (`job.updateData`) before the next step can fail, or a retry repeats it.
- Development email lands in `apps/server/.data/mail` (file driver); tests point `MAIL_DIR` at a
  temp dir and read messages back via `email_messages.providerMessageId`.
- Link-styled buttons (`Button render={<Link/>} nativeButton={false}`) expose `role=button`, not
  `link`: locate them by text in E2E tests.
- `apps/web/src/components/ui/*` is vendored shadcn code: regenerate rather than hand-edit; a few
  lint rules are relaxed only for that folder.

## Git

- Commit locally at the end of every phase (and at verified milestones), only with `pnpm check` green —
  Aditya asked for this on 2026-11-30. Never push or open PRs unless he asks.
- No CI/CD: no GitHub Actions or other pipelines (Aditya, 2026-12-08). `pnpm check` on the
  developer's machine before every commit is the only gate. Don't add workflows back.
- **Never** add `Co-Authored-By` or any AI attribution to commits or PRs.
