# API reference

<!-- Written by `pnpm docs:api` from the code; edits here are lost. -->

The API of the web app, under `/api/v1`. Requests and answers are JSON unless an endpoint says
otherwise; times are ISO 8601 in UTC, ids are UUIDs.

**Signing in.** `POST /auth/login` sets a session cookie (`HttpOnly`, `SameSite=Lax`): send it with every
request. There are no API keys. A request that changes something and carries an `Origin` header is
refused unless the origin is the web app's.

**Workspaces and roles.** Most endpoints work in one workspace. It is part of the path or goes into the
`x-organization-id` header; `?organizationId=` does the same where a browser can't send headers (images,
event streams). “Who” names the least role that may call an endpoint: Viewer, Member, Admin, Owner, each
including the ones before. A workspace you aren't in answers 403 `NOT_A_MEMBER`; somebody else's
project or audit is simply not found (404).

**Lists** take `page` and `pageSize` and answer `{ items, total, page, pageSize }`.

**Errors** have a status and `{ statusCode, errorCode, message, details? }`. `message` can be shown to
people, `errorCode` is for code, `details` names the fields that were wrong. 403 `PLAN_LIMIT` means the
workspace's plan doesn't cover it.

Fields of requests and answers are in [`openapi.json`](openapi.json) (OpenAPI 3.1): open it in any
OpenAPI viewer, or import it into an API client.

**Error codes:** `VALIDATION_FAILED`, `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `RATE_LIMITED`, `INTERNAL_ERROR`, `EMAIL_TAKEN`, `INVALID_CREDENTIALS`, `ORGANIZATION_REQUIRED`, `NOT_A_MEMBER`, `USER_NOT_FOUND`, `ALREADY_MEMBER`, `LAST_OWNER`, `PROJECT_EXISTS`, `VERIFICATION_FAILED`, `RUN_ALREADY_ACTIVE`, `RUN_NOT_CANCELLABLE`, `RUN_NOT_RETRYABLE`, `SHOPIFY_APP_NOT_CONFIGURED`, `STORE_CONNECTION_FAILED`, `STORE_NOT_CONNECTED`, `FIGMA_NOT_CONNECTED`, `AI_UNAVAILABLE`, `PLAN_LIMIT`.

## Signing in

Accounts and sessions.

| Endpoint | What it does | Who |
| --- | --- | --- |
| `POST /auth/register` | Create an account with a workspace of its own, and sign in | Anyone |
| `POST /auth/login` | Sign in | Anyone |
| `GET /auth/me` | The person signed in, their workspaces, and how long things are kept | Signed in |
| `POST /auth/refresh` | Replace the session’s token by a new one | Signed in |
| `POST /auth/logout` | Sign out; also clears the cookie of a session that has ended | Anyone |
| `PATCH /auth/me` | Change your name | Signed in |
| `POST /auth/password` | Change your password; other devices are signed out | Signed in |
| `POST /auth/password/forgot` | Send a link to choose a new password, if the address has an account | Anyone |
| `POST /auth/password/reset` | Choose a new password with the token of that link | Anyone |
| `DELETE /auth/me` | Delete your account at once | Signed in |

## Workspaces

A workspace holds projects and the people who work on them.

| Endpoint | What it does | Who |
| --- | --- | --- |
| `GET /organizations` | Workspaces of the person signed in | Signed in |
| `POST /organizations` | Create a workspace and become its owner | Signed in |
| `GET /organizations/{organizationId}` | A workspace | Viewer |
| `PATCH /organizations/{organizationId}` | Rename a workspace | Admin |
| `GET /organizations/{organizationId}/members` | People in a workspace | Viewer |
| `POST /organizations/{organizationId}/members` | Add someone who has an account | Admin |
| `PATCH /organizations/{organizationId}/members/{memberId}` | Change someone’s role | Admin |
| `DELETE /organizations/{organizationId}/members/{memberId}` | Remove someone from the workspace | Admin |
| `DELETE /organizations/{organizationId}` | Delete a workspace: closed at once, erased after the grace period | Owner |
| `GET /organizations/{organizationId}/invitations` | Invitations that are still open | Admin |
| `POST /organizations/{organizationId}/invitations` | Invite someone by email | Admin |
| `DELETE /organizations/{organizationId}/invitations/{invitationId}` | Withdraw an invitation | Admin |
| `GET /invitations/{token}` | What an invitation is for, by the token in its link | Anyone |
| `POST /invitations/{token}/accept` | Join the workspace as the person signed in | Signed in |
| `GET /organizations/{organizationId}/audit-log` | What happened in the workspace, newest first | Admin |
| `GET /organizations/{organizationId}/audit-log/people` | People to filter the audit log by | Admin |
| `GET /organizations/{organizationId}/audit-log/export` | Audit log entries that match the filters | Admin |

## Plan and billing

What the workspace may use, and its subscription where plans are sold.

| Endpoint | What it does | Who |
| --- | --- | --- |
| `GET /organizations/{organizationId}/plan` | The plan, what it covers, and this month’s use in all and per store | Viewer |
| `GET /organizations/{organizationId}/billing` | The subscription and the plans on offer | Viewer |
| `POST /organizations/{organizationId}/billing/checkout` | Open the payment page for a plan | Owner |
| `POST /organizations/{organizationId}/billing/checkout/result` | Apply a finished payment, without waiting for the provider’s message | Owner |
| `POST /organizations/{organizationId}/billing/change-plan` | Open the payment provider’s page to change the plan | Owner |
| `POST /organizations/{organizationId}/billing/manage` | Open the payment provider’s page for invoices, payment method and cancelling | Owner |

## Projects

A project is one store: its address, settings and everything found about it.

| Endpoint | What it does | Who |
| --- | --- | --- |
| `GET /projects` | Projects of the workspace | Viewer |
| `POST /projects` | Add a store | Member |
| `GET /projects/{projectId}` | A project and its settings | Viewer |
| `GET /projects/{projectId}/overview` | Scores, open issues and the latest audits of a project | Viewer |
| `PATCH /projects/{projectId}` | Change a project’s name, address or settings, or archive it | Member |
| `DELETE /projects/{projectId}` | Delete a project: closed at once, erased after the grace period | Admin |
| `GET /projects/{projectId}/verification` | How to prove the domain is yours, and whether it has been proven | Viewer |
| `POST /projects/{projectId}/verification/check` | Look for the proof now | Member |
| `GET /deleted-projects` | Deleted projects that can still be brought back | Admin |
| `POST /deleted-projects/{projectId}/restore` | Bring a deleted project back | Admin |

## Audits

An audit runs the chosen modules against a store, in the background.

| Endpoint | What it does | Who |
| --- | --- | --- |
| `POST /projects/{projectId}/test-runs` | Start an audit | Member |
| `GET /test-runs` | Audits of every project, newest first | Viewer |
| `GET /projects/{projectId}/test-runs` | Audits of a project, newest first | Viewer |
| `GET /projects/{projectId}/test-runs/export` | A project’s audits with their scores | Viewer |
| `GET /test-runs/{testRunId}` | An audit: its state, jobs and settings | Viewer |
| `GET /test-runs/{testRunId}/progress` | Progress as server-sent events (`progress`, `heartbeat`) until the audit has ended | Viewer |
| `POST /test-runs/{testRunId}/cancel` | Stop an audit | Member |
| `POST /test-runs/{testRunId}/retry` | Start the same audit again | Member |

## Results

What an audit found, by module.

| Endpoint | What it does | Who |
| --- | --- | --- |
| `GET /test-runs/{runId}/results` | Scores and a summary of each module | Viewer |
| `GET /test-runs/{runId}/results/comparison` | What changed since the previous audit, or since the one given | Viewer |
| `GET /test-runs/{runId}/results/{module}` | A module’s checks and what they found | Viewer |
| `GET /test-runs/{runId}/results/{module}/export` | A module’s checks | Viewer |
| `GET /projects/{projectId}/pages` | Pages the crawl found | Viewer |
| `GET /projects/{projectId}/pages/export` | All pages with what was read from them | Viewer |
| `GET /projects/{projectId}/pages/{pageId}` | A page: its history, metadata, links and issues | Viewer |
| `GET /test-runs/{testRunId}/ui-captures` | Pages rendered at each screen size | Viewer |
| `GET /test-runs/{testRunId}/ui-captures/export` | What the UI checks measured | Viewer |
| `GET /test-runs/{testRunId}/ui-captures/{captureId}` | A rendered page: findings with their place, and what changed | Viewer |
| `GET /test-runs/{testRunId}/ui-captures/{captureId}/image/{variant}` | Its screenshot, the baseline’s, or the two compared | Viewer |
| `POST /test-runs/{testRunId}/ui-captures/{captureId}/accept-baseline` | Take this screenshot as the one to compare with from now on | Member |
| `GET /test-runs/{testRunId}/ux-results` | Shopping journeys and how each step went | Viewer |
| `GET /test-runs/{testRunId}/ux-results/export` | Journeys and their outcome | Viewer |
| `GET /test-runs/{testRunId}/ux-results/{resultId}/image` | The screen at the end of a journey | Viewer |
| `GET /test-runs/{testRunId}/ux-results/{resultId}/video` | The recording of a failed journey | Viewer |

## Issues

A problem found by an audit, followed from audit to audit until it is gone.

| Endpoint | What it does | Who |
| --- | --- | --- |
| `GET /issues` | Issues of the workspace or a project, filtered and sorted | Viewer |
| `GET /issues/export` | Issues that match the filters | Viewer |
| `GET /issues/{issueId}` | An issue with its evidence, history and comments | Viewer |
| `PATCH /issues/{issueId}` | Change status, severity or who looks after it | Member |
| `POST /issues/bulk-status` | Change the status of several issues | Member |
| `POST /issues/{issueId}/comments` | Comment on an issue | Member |
| `POST /issues/{issueId}/explain` | Explain an issue in plain words (AI) | Member |

## Store data

Products, stock, collections and articles, read from the store’s admin.

| Endpoint | What it does | Who |
| --- | --- | --- |
| `GET /projects/{projectId}/store` | The connection and what was read through it | Viewer |
| `POST /projects/{projectId}/store/oauth` | Connect through the platform’s Shopify app: where to send the browser | Admin |
| `POST /projects/{projectId}/store/client-credentials` | Connect with the keys of the store’s own app | Admin |
| `POST /projects/{projectId}/store/token` | Connect with an Admin API token | Admin |
| `DELETE /projects/{projectId}/store` | Disconnect, and erase what came through the connection | Admin |
| `POST /projects/{projectId}/store/sync` | Read the store’s data again | Member |
| `GET /projects/{projectId}/store/sync-runs` | The latest times it was read | Viewer |
| `GET /projects/{projectId}/store/products` | Products with their variants | Viewer |
| `GET /projects/{projectId}/store/collections` | Collections | Viewer |
| `GET /projects/{projectId}/store/articles` | Blog articles | Viewer |
| `GET /projects/{projectId}/store/pages` | Pages written in the store’s admin | Viewer |
| `GET /projects/{projectId}/store/locations` | Places that hold stock | Viewer |
| `GET /projects/{projectId}/store/export/{kind}` | One kind of the store’s data | Viewer |
| `POST /projects/{projectId}/products/description-suggestion` | Suggest a better product description (AI) | Member |
| `GET /projects/{projectId}/link-suggestions` | Links between pages that would help (AI) | Viewer |
| `PATCH /projects/{projectId}/link-suggestions/{suggestionId}` | Accept or dismiss a suggested link | Member |

## Design files

Figma files the store is compared with.

| Endpoint | What it does | Who |
| --- | --- | --- |
| `GET /organizations/{organizationId}/figma` | The workspace’s connection to Figma, if there is one | Viewer |
| `PUT /organizations/{organizationId}/figma` | Connect with a personal access token | Admin |
| `DELETE /organizations/{organizationId}/figma` | Disconnect | Admin |
| `GET /projects/{projectId}/design` | A project’s design files and the frames chosen from them | Viewer |
| `POST /projects/{projectId}/design/files` | Add a file by its address | Admin |
| `POST /projects/{projectId}/design/files/{fileId}/sync` | Read a file again | Member |
| `PUT /projects/{projectId}/design/files/{fileId}/frames` | Choose the frames to compare | Member |
| `DELETE /projects/{projectId}/design/files/{fileId}` | Remove a file and its pictures | Admin |
| `GET /projects/{projectId}/design/frames/{frameId}/image/{variant}` | A frame as a picture | Viewer |
| `PUT /projects/{projectId}/design/references/{pageType}/{viewport}` | Compare a kind of page, at a screen size, with a frame | Member |
| `PUT /projects/{projectId}/design/references/{pageType}/{viewport}/screenshot` | Compare it with a screenshot instead: the picture is the body | Member |
| `POST /projects/{projectId}/design/references/suggestions` | Take every frame suggested by its name and width | Member |
| `PUT /projects/{projectId}/design/pages/{pageType}` | Choose the page of a kind that is compared, or leave it to the audit | Member |
| `DELETE /projects/{projectId}/design/references/{pageType}/{viewport}` | Stop comparing it | Member |
| `GET /projects/{projectId}/design/references/{referenceId}/image/{variant}` | A reference as a picture | Viewer |

## Checks and automation

Which checks run and how strict they are, when audits run, and who hears about it.

| Endpoint | What it does | Who |
| --- | --- | --- |
| `GET /rules` | Every check the platform knows | Viewer |
| `GET /projects/{projectId}/rules` | The checks with a project’s settings | Viewer |
| `PUT /projects/{projectId}/rules/{ruleId}` | Set a check for a project: on or off, severity, limits | Member |
| `DELETE /projects/{projectId}/rules/{ruleId}` | Back to the check’s defaults | Member |
| `GET /projects/{projectId}/schedule` | When a project is audited by itself | Viewer |
| `PUT /projects/{projectId}/schedule` | Audit a project every day, week or month | Member |
| `DELETE /projects/{projectId}/schedule` | Stop auditing by itself | Member |
| `GET /projects/{projectId}/notifications` | Who gets emails about a project, and about what | Viewer |
| `PUT /projects/{projectId}/notifications` | Change who gets them | Member |

## Reports

Audits as PDF, or as a page for people without an account.

| Endpoint | What it does | Who |
| --- | --- | --- |
| `POST /test-runs/{testRunId}/reports` | Make a PDF of an audit, in the background | Member |
| `GET /test-runs/{testRunId}/reports` | An audit’s reports | Viewer |
| `GET /reports/{reportId}/download` | Download a report | Viewer |
| `GET /test-runs/{testRunId}/report/preview` | The report as a page | Viewer |
| `POST /test-runs/{testRunId}/share-links` | Make a link that shows the report without an account | Member |
| `GET /test-runs/{testRunId}/share-links` | An audit’s links | Viewer |
| `DELETE /share-links/{shareLinkId}` | Make a link stop working | Member |
| `GET /share/{token}` | The report behind a link | Anyone |

## AI

What AI costs the workspace, and how much it may.

| Endpoint | What it does | Who |
| --- | --- | --- |
| `GET /organizations/{organizationId}/ai/usage` | This month’s AI use, by task | Viewer |
| `PUT /organizations/{organizationId}/ai/budget` | Set the monthly budget, or go back to the default | Admin |

## Platform

For whoever runs the platform, and for services that call it.

| Endpoint | What it does | Who |
| --- | --- | --- |
| `GET /health/live` | The process runs | Anyone |
| `GET /health/ready` | Database and queue can be reached; 503 otherwise | Anyone |
| `GET /health/platform` | The platform as a whole, for an uptime monitor; 503 with the reasons otherwise | Anyone |
| `GET /operations/queues` | Every queue with its load, workers and failed jobs | Operator |
| `GET /operations/queues/{queue}/failed` | A queue’s failed jobs | Operator |
| `POST /operations/queues/{queue}/failed/{jobId}/retry` | Give a failed job another try | Operator |
| `DELETE /operations/queues/{queue}/failed/{jobId}` | Remove a failed job | Operator |
| `GET /operations/problems` | What keeps the platform from doing its work, in words | Operator |
| `POST /client-errors` | Errors of the web app, sent by itself | Signed in |
| `GET /privacy` | What the privacy policy says about this deployment; 404 without one | Anyone |
| `GET /integrations/shopify/callback` | Where Shopify sends the browser after an app was approved | Anyone |
| `POST /webhooks/shopify` | Messages from Shopify, signed by it | Anyone |
| `POST /webhooks/stripe` | Messages from Stripe, signed by it | Anyone |
