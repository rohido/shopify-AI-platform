# Deployment runbook

For whoever installs and updates the platform. Everything runs on one ordinary Linux server, in containers; the script
`infra/server/qa` does the work.

## What you need

- **A server** with Linux, 8 GB of memory, 2 or more processor cores and 60 GB of disk. 4 GB work with 4 GB of swap and
  one audit at a time. (Measured: the platform uses about 1.3 GB during an audit, building a new version
  2.4 GB for a few minutes.)
- **Docker** with the Compose plugin, from [docs.docker.com/engine/install](https://docs.docker.com/engine/install/),
  and `git`.
- **A name**, such as `qa.example.com`, whose A record points to the server. Leave out an AAAA record: the containers speak
  IPv4 only, and visitors over IPv6 would all look like one.
- **A mail account** that may send by SMTP, from any provider.
- Ports 80 and 443 free and open. Other websites on the same server? See
  [behind your own web server](#behind-your-own-web-server).

## First installation

```bash
git clone <this repository> /opt/qa && cd /opt/qa/infra/server
./qa setup                 # writes .env with fresh keys
nano .env                  # DOMAIN, SMTP_URL, MAIL_FROM, SUPPORT_EMAIL, OUTBOUND_ADDRESSES
./qa update                # builds and starts everything, takes a few minutes
```

It ends with “The platform: All is well.” Then:

1. **Keep a copy of `.env` somewhere else.** Without `ENCRYPTION_KEY` every connected store has to be connected again.
2. Open `https://<DOMAIN>`, create your account and make yourself an operator:
   `./qa run set-operator you@example.com on`. Operators see the Operations page and get an email when something needs a
   hand.
3. Ask for a new password on the sign-in page: the email that arrives proves that sending works.
4. Audit a store of your own with the UI module on, so that the browser is used, and open its PDF report.
5. Set up the [watch from outside](#watching-it) and the [copy of the backups](#backups).

## Behind your own web server

If nginx, Apache or a panel already answers on ports 80 and 443, leave `COMPOSE_PROFILES` empty in `.env`. The platform
then only listens inside the server, on ports 3000 (web) and 4000 (API); `WEB_PORT` and `API_PORT` change them. Your web server needs a
certificate for the name and two rules: `/api/` goes to the API without buffering, everything else to the web app.
[`infra/server/nginx.conf.example`](../infra/server/nginx.conf.example) is a complete example.

## The browser's sandbox

The worker opens pages of strangers in Chromium. Should a page ever break the browser, Chromium's own sandbox keeps it
away from the rest of the worker and its keys. A container gets that only when told:
`infra/server/chromium-seccomp.json` is Docker's default profile with three system calls more.

`./qa update` and `./qa restart` start the browser once before they replace anything. If one says “This system doesn't let Chromium build
its sandbox”:

1. Set `WORKER_APPARMOR=unconfined` in `.env` and try again. On some systems (Debian 13) Docker's AppArmor profile
   forbids it; the sandbox is worth more than that profile, and the worker has no rights in its container anyway.
2. `sysctl user.max_user_namespaces` must not be 0.
3. `BROWSER_SANDBOX=false` goes without. Only for a server on which nothing but your own stores is audited.

With a new major version of Docker, compare the profile with
[Docker's own](https://github.com/moby/profiles/blob/main/seccomp/default.json).

## Settings

All in `infra/server/.env`. After a change run `./qa restart`: it checks the settings first and replaces nothing while one is wrong.

| Setting                                                                   | What it is for                                                                                              |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `DOMAIN`                                                                  | The address people use                                                                                      |
| `SMTP_URL`, `MAIL_FROM`                                                   | Sending emails. `smtps://user:password@host:465`, or `smtp://…:587`; the password never travels unencrypted |
| `SUPPORT_EMAIL`                                                           | Who people write to                                                                                         |
| `OUTBOUND_ADDRESSES`                                                      | The server's public IP address. Shopify asks for it on the IP allowlist of every app                        |
| `DEFAULT_PLAN`                                                            | `INTERNAL` has no limits, for your own team; `FREE` when anybody can sign up                                |
| `WORKER_CONCURRENCY`, `WORKER_MEMORY`                                     | Stores audited at the same time, and the memory for it: 2 and `4g` with 8 GB, 1 and `2g` with 4 GB          |
| `BACKUP_RETENTION_DAYS`, `BACKUP_FOLDER`                                  | How long and where the nightly backups are kept                                                             |
| `COMPANY_NAME`, `COMPANY_ADDRESS`, `HOSTING_PROVIDER`, `HOSTING_LOCATION` | Publish the privacy policy at `/privacy`                                                                    |
| `ALERT_DISK_FREE_PERCENT`, `ALERT_QUEUE_WAIT_MINUTES`                     | When operators are told: less than 10 % of the disk left, a job waiting for an hour                         |

Switched on by a key of their own: AI (`AI_API_KEY`), payments (`STRIPE_*`), Google's speed data (`PAGESPEED_API_KEY`), error
reports (`SENTRY_DSN`), approval through one Shopify app for all stores (`SHOPIFY_CLIENT_ID`,
`SHOPIFY_CLIENT_SECRET`). The [README](../README.md) says how to get each, and
[`apps/server/.env.example`](../apps/server/.env.example) lists every other setting; all of them work here.

## Updating

```bash
cd /opt/qa && git pull && infra/server/qa update
```

It builds the new version while the old one runs, saves the database, brings it to the new version and replaces the containers.
Visitors notice nothing but a request that takes a second or two; an audit that was cut off starts again by itself.

**Going back:** `git checkout <the version before>` and `./qa update` again. The database keeps its new form, which the version
before usually copes with. If it doesn't, restore the backup the update made (`qa-before-….dump`).

Update Docker and Linux like on any server, and restart it now and then: everything starts by itself.

## Watching it

- **From inside:** operators get an email, at most once a day for each, when the disk is almost full, when there was no backup for a
  day, when jobs wait too long, and within a quarter of an hour when jobs failed. The Operations page shows
  the same.
- **From outside,** because a server that is down can't send emails: let any uptime monitor look at
  `https://<DOMAIN>/api/v1/health/platform` every few minutes. It answers 200 when all is well, otherwise 503 with the
  reasons in words.
- `./qa status` says the same on the server, `./qa logs worker` (or `api`, `web`, `caddy`) shows what a part is doing.
- `SENTRY_DSN` collects unexpected errors with their place in the code.

Logs hold no names, email or network addresses. Docker overwrites them once they reach 100 MB per container.

## Backups

Every night at 01:30 UTC (`BACKUP_TIME`) the database is saved to `infra/server/backups`, and kept for
`BACKUP_RETENTION_DAYS`; the privacy policy names that number. `./qa backup` makes one right away.

**Copy that folder to another machine every night,** for example with `rsync` started from there, or use your provider's snapshots. A backup on the same
disk is gone with the disk.

```bash
./qa restore qa-2026-12-15.dump     # asks first; a broken dump leaves the database as it is
```

After restoring, scheduled audits go on by themselves. An audit that was running when the backup was made stands still: stop it on
its page, or wait for the nightly clean-up.

Screenshots and reports are not in the dump: losing them loses no results. To keep them as well, or to **move to
another server**:

```bash
# on the old server
./qa backup move
docker run --rm -v qa_files:/data:ro -v "$PWD/backups:/out" postgres:18-alpine tar -czf /out/files.tar.gz -C /data .
# on the new one: clone the repository, copy .env and backups/ into infra/server, then
./qa update
docker run --rm -v qa_files:/data -v "$PWD/backups:/out:ro" postgres:18-alpine tar -xzf /out/files.tar.gz -C /data
./qa restore qa-move.dump
```

Then change the A record, `OUTBOUND_ADDRESSES`, and the address on the allowlist of each store's Shopify app.

## Secrets

| Secret                        | To replace it                                                                                                                                      |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mail, Stripe, AI, Google keys | Make a new one, set it, `./qa restart`, then withdraw the old one                                                                                  |
| `POSTGRES_PASSWORD`           | `docker compose exec postgres psql -U qa -c "ALTER USER qa PASSWORD 'new'"`, set it, `./qa restart`                                                |
| `ENCRYPTION_KEY`              | Stored connections can't be read with another key. After a leak: set a new one (`openssl rand -base64 32`) and connect every store and Figma again |
| Someone's sign-in             | A new password signs out every device                                                                                                              |

## When one server isn't enough

First more memory and a higher `WORKER_CONCURRENCY`: audits are what takes time. After that, a second server can run workers
only: it needs the code, the same settings, a way to the database and Valkey, and storage both can reach
(`ARTIFACTS_DRIVER=s3` with any storage that speaks S3). That is not prepared here.

## Before the public can sign up

- [ ] `DEFAULT_PLAN=FREE`; prices in Stripe's live mode, the webhook endpoint added, one real purchase made and refunded
- [ ] The sender's domain has SPF, DKIM and DMARC, so that emails don't end up as spam
- [ ] `OUTBOUND_ADDRESSES` is on the IP allowlist of every client's Shopify app
- [ ] The uptime monitor has sent a test alarm
- [ ] Backups are copied to another machine, and one was restored
- [ ] Only ports 22, 80 and 443 are open, and SSH takes keys only
- [ ] `/privacy` was read by a lawyer; terms of service and a data processing agreement are ready
- [ ] With AI: Alibaba Cloud's data processing terms accepted before `AI_PRIVATE_DATA_ALLOWED=true`
