# Deployment runbook

For whoever installs and updates the platform.

## What runs

| Part       | What it is                                          | How many                                                     |
| ---------- | --------------------------------------------------- | ------------------------------------------------------------ |
| web        | The app's pages (Next.js), port 3000                | One or more                                                  |
| API        | `/api/v1`, port 4000                                | One or more                                                  |
| worker     | Runs the audits, with a browser in it               | At least one; `WORKER_QUEUES` splits work among several      |
| migrate    | Brings the database to the version, then ends       | Once per release, before the others                          |
| PostgreSQL | Version 18                                          | One, with backups                                            |
| Valkey     | Version 9: queues, locks, sessions of the crawler   | One, keeping its data on disk, `maxmemory-policy noeviction` |
| Files      | A folder shared by API and workers, or an S3 bucket | S3 as soon as there is more than one server                  |

People reach one address: `/api/*` goes to the API, everything else to the web app. Only workers visit stores.

## Settings

Everything comes from environment variables; `apps/server/.env.example` explains each. API and workers get **the same
ones**. Both refuse to start when one is missing or wrong, and say which.

Needed in production:

| Setting                                                                                            | What to set                                                                                                              |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `NODE_ENV`                                                                                         | `production` (the images set it)                                                                                         |
| `WEB_ORIGIN`                                                                                       | The address people use, `https://…`                                                                                      |
| `API_PORT`, `TRUST_PROXY`                                                                          | `4000`; `true` behind a load balancer or reverse proxy                                                                   |
| `DATABASE_URL`, `REDIS_URL`                                                                        | PostgreSQL and Valkey                                                                                                    |
| `ENCRYPTION_KEY`                                                                                   | `openssl rand -base64 32`, once. Keep a copy outside the server: without it every stored connection has to be made again |
| `MAIL_DRIVER=ses`, `MAIL_FROM`, `SES_REGION`                                                       | A sender on a domain verified in SES                                                                                     |
| `ARTIFACTS_DRIVER=s3`, `S3_BUCKET`, `S3_REGION`                                                    | Or `ARTIFACTS_DIR` on a disk that is backed up                                                                           |
| `OUTBOUND_ADDRESSES`                                                                               | The fixed addresses the platform's requests leave from                                                                   |
| `SUPPORT_EMAIL`, `DEPLOYMENT_NAME`, `RELEASE`                                                      | Who people write to; the names on logs and error reports                                                                 |
| `DEFAULT_PLAN`                                                                                     | `FREE` when anybody can sign up; `INTERNAL` (no limits) for your own team                                                |
| `COMPANY_NAME`, `COMPANY_ADDRESS`, `HOSTING_PROVIDER`, `HOSTING_LOCATION`, `BACKUP_RETENTION_DAYS` | For the privacy policy at `/privacy`                                                                                     |

Switched on by a key of their own: AI (`AI_API_KEY`), payments (`STRIPE_*`), Google's speed data
(`PAGESPEED_API_KEY`), error reports (`SENTRY_DSN`), approval through one Shopify app for all stores
(`SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET`). The [README](../README.md) says how to get each.

The web image takes one, when it is built: `API_URL`, where it finds the API.

## First installation

1. Create the database, Valkey and the bucket, and the DNS entry with its certificate.
2. Build the images (see the README) and push them to your registry.
3. Run `migrate`. It ends with “No pending migrations” or the list of what it applied.
4. Start the API, the workers and the web app. One worker must take `maintenance` (it is part of `*`, the default): the
   nightly clean-up and the emails about failed jobs run there.
5. Check `https://<your address>/api/v1/health/ready`: `{"status":"ok"}` means database and Valkey can be
   reached.
6. Sign up in the app and make yourself an operator: `node dist/set-operator.js you@example.com on` in an API
   or worker container.
7. On the **Operations** page every queue should show a worker.
8. Audit a store of your own, with the UI module on, so that the browser is used, and open its PDF report.

## Updating

1. Back up the database.
2. Build and push the images under the new version's name; set `RELEASE` to it.
3. Run `migrate` with the new image.
4. Replace API and workers, then the web app. They finish what they are doing first: allow the API 30 seconds and
   workers two minutes. A job cut off anyway starts again by itself.
5. Check `health/ready`, the Operations page and one audit.

**Going back:** start the previous images again. The database stays as it is; migrations only go forward, so one that
removes something belongs in a release of its own, after the version that stopped using it.

## Watching it

Logs are JSON lines on standard output, without names or network addresses; keep them 30 days, as the
privacy policy says. Worth an alarm:

| What                                       | What to do                                                                  |
| ------------------------------------------ | --------------------------------------------------------------------------- |
| No `Queue metrics` line for five minutes   | No worker runs: look at its last log lines, start it again                  |
| A job waits longer than half an hour       | Operations page: add a worker if many stores wait                           |
| Many failed jobs                           | Operations page: the error says whose side it is; fix, then try again       |
| Many errors of the API                     | `SENTRY_DSN` collects them with their place in the code; often the database |
| Database above 80 % of disk or connections | Enlarge it; `DATABASE_POOL_MAX` is per process                              |

## Backups

Database: daily, kept as long as `BACKUP_RETENTION_DAYS` says (the privacy policy names that number). The bucket
needs none: losing it loses screenshots and reports, not results. Valkey holds only work in progress; after
losing it, cancel audits that stand still and start them again. **Try a restore before you need one:** put a backup into an empty
database, point a test installation at it, sign in.

## Secrets

| Secret                          | To replace it                                                                                                     |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Database and Valkey passwords   | Change there, then the settings, restart API and workers                                                          |
| Stripe, AI, Google, Sentry keys | Make a new one, set it, restart, then withdraw the old one                                                        |
| `ENCRYPTION_KEY`                | Stored tokens can't be read with another key. After a leak: set a new one and connect every store and Figma again |
| Someone's session               | Changing their password signs out every device                                                                    |

## Before the public can sign up

- [ ] `DEFAULT_PLAN=FREE`, prices in Stripe's live mode, webhook endpoint added, one real purchase made and refunded
- [ ] SES out of its sandbox, sender domain with SPF, DKIM and DMARC; a password link arrives
- [ ] `OUTBOUND_ADDRESSES` set, and on the IP allowlist of every client's Shopify app
- [ ] A test alarm arrives
- [ ] Backups run, and one was restored
- [ ] `/privacy` read by a lawyer; terms of service and data processing agreement ready
- [ ] With AI: Alibaba Cloud's data processing terms accepted before `AI_PRIVATE_DATA_ALLOWED=true`
