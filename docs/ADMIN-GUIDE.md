# Administrator guide

Two kinds of administrators: those of a **workspace** (its admins and owners, in the app) and the
**operators** who run the platform for everyone (on the server). Installing and updating it is in the
[deployment runbook](DEPLOYMENT.md), using it in the [user guide](USER-GUIDE.md).

## Running a workspace

### People

**Settings → Members** shows who has access. Invite someone by email: the link works for seven days and only
for that address. Everyone has one role per workspace; each role can do what the ones before it can:

| Role   | Can                                                                                                                                                                     |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Viewer | See everything, download and export                                                                                                                                     |
| Member | Add projects, run audits, work on issues, change project settings, checks, schedules and notifications, make reports and share links, read store data and designs again |
| Admin  | Invite people and change roles, connect Shopify stores and Figma, delete and restore projects, rename the workspace, see the audit log, set the AI budget               |
| Owner  | Make others owners, buy and change the plan, delete the workspace                                                                                                       |

A workspace always has an owner: the last one can't be removed or leave.

### Connecting a Shopify store

Everything that isn't visible on the storefront (stock, unpublished products, collection rules) comes from the
store's admin. The connection only reads. Open the project's **Store** tab and choose how:

- **Approval in Shopify** is the usual way for a client's store. In Shopify's Dev Dashboard, create an app for this client
  and distribute it to their store (custom distribution). Enter its client ID and secret; the
  merchant approves in Shopify, and changes in the store reach the platform by themselves.
- **Client ID and secret** is for an app that belongs to the same Shopify organization as the store. One app serves
  all stores of that organization: install it on each and enter the same ID and secret. In the app's Dev
  Dashboard, turn on Settings → Access requests → Enable bulk queries first.
- **Access token** is only for stores that still have an old custom app made in the Shopify admin.

Give the app these permissions and no others: `read_products`, `read_inventory`, `read_locations`,
`read_content`, `read_online_store_navigation`, `read_publications`.

**Add the platform's addresses to the app's IP allowlist.** The connect form shows them (Dev Dashboard → the app →
Settings → IP allowlist). Shopify requires it for apps on another organization's store, from 1 January
2027 for every such app. A connection that worked and then fails with “403” is usually this.

When the app is removed in Shopify, or you disconnect the store, what came through it is erased after the
grace period (two weeks unless the operator set something else).

### Connecting Figma

**Design** tab of any project → Figma: paste a personal access token (Figma → Settings → Security). One
token serves the whole workspace. Figma lets tokens last 90 days at most; when it runs out, only new
reads stop. Use the account of someone with a full or dev seat: Figma allows other seats about 20 reads
a month.

### AI

**Settings → Plan & usage** shows what AI cost this month. Set a monthly budget there; when it is used
up, audits go on without AI. A project can leave AI out in its settings.

### Plan and payment

**Settings → Plan & usage** shows what the plan covers and what is used. Where plans are sold, owners choose,
change and cancel theirs there; the payment provider's page has invoices and the payment method. When a
subscription ends, nothing is deleted: audits and additions stop at the limits of the free plan.

### What happened, and undoing it

**Settings → Audit log** lists who did what, filtered by person, area and time, and exports as CSV. A
deleted project comes back from the bottom of the **Projects** page until it is erased. A deleted
workspace can only be brought back by the operator, until the same deadline.

## Running the platform

Commands run on the server, in the folder `infra/server`:

| To                                      | Command                                     |
| --------------------------------------- | ------------------------------------------- |
| Make someone an operator, or stop it    | `./qa run set-operator <email> on` or `off` |
| Put a workspace on a plan by hand       | `./qa run set-plan <slug> PRO`              |
| List deleted workspaces, bring one back | `./qa run restore-workspace [slug]`         |

The slug of a workspace is shown to its members under Settings → Workspace.

### The Operations page

Operators see **Operations** in the menu: every queue with how much waits and runs, the workers taking from
it, and its failed jobs with the error. Give a job another try once its cause is fixed, or remove it.

- **No worker takes jobs from a queue:** start one, or add the queue to a worker's `WORKER_QUEUES`.
- **Jobs wait long:** audits of one store wait for each other, and stores are visited slowly on
  purpose. If different stores wait, add a worker.
- **Emails about failed jobs** come at most every 15 minutes. What only a store's owner can fix (a wrong
  password, a store that is closed) doesn't count as failed.
- **Emails about the server** come once a day while the problem lasts: the disk is almost full, the last
  backup is more than a day old, jobs wait too long. The [runbook](DEPLOYMENT.md#watching-it) says what else to
  set up.

### Requests about personal data

- **“Delete my account”:** people do it themselves under Your account. If they can't sign in, the link
  for a forgotten password gets them in.
- **“What do you have about me?”:** name, email address and workspaces are under Your account and
  Settings; a workspace's audit log exports what they did there.
- **A store's data:** disconnecting it, or deleting its project, erases it after the grace period.
  Shopify's own request (`shop/redact`) is carried out by itself.

The published [privacy policy](#the-privacy-policy) promises an answer within a month.

### The privacy policy

The app publishes one at `/privacy` once the company's name, address, support address and hosting are
set (see the [runbook](DEPLOYMENT.md#settings)). It lists the companies that handle data from what is switched
on, and the times from the settings, so it changes with them. **Have it read by a lawyer before you go public,**
and have a data processing agreement ready: the policy offers one.
