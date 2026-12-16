# Shopify App Store readiness

What listing the platform on the Shopify App Store would take, checked against Shopify's own
requirements on 2026-12-16 ([app requirements][requirements], [self-review list][self-review],
[security review][security-review], [security deadlines][deadlines], [distribution][distribution],
[app pricing][pricing]). Check them again before submitting: Shopify changes them several times a year.

**When to list.** Without a listing every client store needs an app of its own, made by hand: Shopify's
automation accounts can't create or install apps ([service accounts][service-accounts]). That is fine for
a handful of client stores (D-005, D-027) and too much for merchants who sign up by themselves. Only a
listed app installs on any store with one click.

## One code, two ways in

|                     | Our website                                                        | The app in Shopify's App Store                   |
| ------------------- | ------------------------------------------------------------------ | ------------------------------------------------ |
| For                 | Agencies and any website, Shopify or not                           | Shopify merchants                                |
| Connecting a store  | An app per client store (custom distribution), approved in Shopify | “Install” in Shopify, nothing to create or paste |
| Signing in          | Our accounts                                                       | Shopify's ID token, inside the Shopify admin     |
| Paying              | To us (Stripe, invoice)                                            | Through Shopify only                             |
| Audits, rules, data | The same                                                           | The same                                         |

A workspace that pays us directly can't connect its stores through the listed app: every charge of a
listed app has to go through Shopify unless Shopify agrees otherwise (1.2.1). Its stores keep their own
apps.

An app made inside the store's own Shopify organization serves all stores of that organization: install
it on each and use the same client ID and secret.

## Needed now, listed or not

These apply to the apps we already connect client stores with.

| Duty                                                                                                                                                                                                                                                                                                                     | Status                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **IP allowlist.** An app installed on a store outside its own organization must list the addresses its API calls come from. Since 2026-11-20 for apps created after that day; from **2027-01-01 for every app**, those already installed too. A listed app without one has been closed to new installs since 2026-11-20. | 🟡 Set `OUTBOUND_ADDRESSES`: the connect form then tells people what to allow, and so does a refused connection. Production needs a fixed outbound address (P13-04). Each app's list is set by hand in its Dev Dashboard. |
| **Expiring access tokens** for every app created since 2026-12-01.                                                                                                                                                                                                                                                       | ✅ Both app modes use them and renew them (D-027). Only legacy admin-made apps have tokens that don't expire.                                                                                                             |
| **Delete a store's data within 30 days of uninstalling** (Shopify API terms).                                                                                                                                                                                                                                            | ✅ Tokens go at once, everything that came through the app 14 days later (`ERASURE_GRACE_DAYS`, 30 at most), on `shop/redact` immediately (D-076). Findings about the public storefront stay with the project.            |
| **Read-only, least access.** Ask only for the scopes the app uses.                                                                                                                                                                                                                                                       | ✅ Six read scopes (products, inventory, locations, content, navigation, publications). No customer or order data, so no protected-data review.                                                                           |
| **GraphQL only.** New apps can't use the REST Admin API.                                                                                                                                                                                                                                                                 | ✅ API `2026-10`; the only other calls are Shopify's OAuth endpoints.                                                                                                                                                     |

## If we list: what's missing

Build in this order; each step works on its own.

| #   | Requirement                                                                              | Today                                                                                       | To build                                                                                                                                                                                                                                                                                                                                             |
| --- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Installing starts on Shopify; the app never asks for a shop domain (2.3.1–2.3.4)         | The connect form asks for the shop domain, then runs OAuth                                  | Shopify installs the app by itself; when it is first opened, its ID token is exchanged for an access token and the shop gets a workspace and a project, the first sync and the first audit. Background jobs get tokens with a signed key ([app-only tokens][app-only]), so there is no refresh token to lose. The form stays for directly sold plans |
| 2   | Works inside the Shopify admin, with App Bridge and session tokens (1.1.1, 2.2.2, 2.2.3) | A standalone app with its own sign-in; every page refuses framing (`X-Frame-Options: DENY`) | An embedded home with the store's score, open issues and “Start audit”, signed in by Shopify's session token; `frame-ancestors` for that shop's admin only                                                                                                                                                                                           |
| 3   | Every charge goes through Shopify, with plan changes in the app (1.2.1–1.2.3)            | Plans and limits exist (D-073); Stripe for direct sales (P13-02)                            | Shopify App Pricing as a second billing provider that assigns the same plans (`PlansService.assign`). What a store pays for is read from the Partner API (`activeSubscription`), never from the Admin API or a webhook: those already show a plan that only starts with the next period                                                              |
| 4   | Compliance webhooks set in the app's configuration                                       | The endpoint verifies and answers all three topics, with 401 for a bad signature            | `shopify.app.toml` (below), released with Shopify CLI                                                                                                                                                                                                                                                                                                |
| 5   | Links that carry a token expire within 7 days and aren't indexed (security review)       | Shared reports: 256-bit tokens, `noindex`, `no-referrer`, 14 days by default, up to 90      | A limit of 7 days for workspaces that came from the App Store                                                                                                                                                                                                                                                                                        |
| 6   | TLS, and no open ports but the app's                                                     | Cookies are `Secure` in production; no production yet                                       | P13-04; scan the public address before submitting                                                                                                                                                                                                                                                                                                    |

Already in order: no checkout, payment, refund, theme or storefront changes anywhere in the product
(group 1.1 and section 5 don't apply); every query is scoped to the workspace, with cross-tenant
tests; tokens and store passwords are encrypted; webhooks are verified and handled once, and a failed
delivery is taken again when Shopify repeats it.

### App configuration

```toml
name = "<app name, the same as in the listing>"
client_id = "<from the Dev Dashboard>"
application_url = "<PUBLIC_URL>/"
embedded = true

[access_scopes]
scopes = "read_products,read_inventory,read_locations,read_content,read_online_store_navigation,read_publications"

[auth]
redirect_urls = ["<PUBLIC_URL>/api/v1/integrations/shopify/callback"]

[webhooks]
api_version = "2026-10"

[[webhooks.subscriptions]]
compliance_topics = ["customers/data_request", "customers/redact", "shop/redact"]
uri = "<PUBLIC_URL>/api/v1/webhooks/shopify"
```

`embedded` stays `false` until step 2 is done. An app used only for client stores can take the same
file today; its compliance webhooks then arrive as well.

## Listing and submission

- **Registering** costs 19 USD once per Partner account. Shopify keeps nothing of the first 1,000,000 USD an
  account earns (since 2025) and 15% above it, plus a 2.9% processing fee on every charge
  ([revenue share][revenue]).
- **Public or custom is chosen once per app** and can't be changed, and the Partner account that owns the app
  gets the money. So settle first whose account it is.
- **A listing can stay out of search** (limited visibility): merchants then install from its link. The review is
  the same. One new app at a time can be in review; Shopify states no duration.

For whoever owns the listing (Aditya or the client), not code:

- [ ] A name of our own, led by our brand, without “Shopify” in it; the same name in the Dev
      Dashboard. “QA Intelligence” is a working title: check that it's free.
- [ ] Icon, feature image and unique screenshots of the real interface: no prices, reviews,
      statistics or Shopify logos in them.
- [ ] A plain description without superlatives, with every price and trial in the pricing section.
- [ ] “Online Store” as a required sales channel, English as the only language.
- [ ] Privacy policy and support contact (P13-06), and an emergency developer contact in the Partner
      account.
- [ ] A screencast in English, from installing to the first report.
- [ ] A test account with every feature that keeps working after publication, and steps for the
      reviewer. Our sign-in has no second factor, so nothing has to be switched off.
- [ ] A development store with sample data for the review; never a client's store.

[requirements]: https://shopify.dev/docs/apps/launch/shopify-app-store/app-store-requirements
[self-review]: https://shopify.dev/docs/apps/launch/app-store-review/app-store-ai-self-review-requirements
[security-review]: https://shopify.dev/docs/apps/build/security/app-store-requirements
[deadlines]: https://shopify.dev/docs/apps/build/security#upcoming-security-deadlines
[distribution]: https://shopify.dev/docs/apps/launch/distribution
[pricing]: https://shopify.dev/docs/apps/launch/billing/shopify-app-pricing
[service-accounts]: https://shopify.dev/docs/apps/build/cli-for-apps/service-accounts#limitations
[app-only]: https://shopify.dev/docs/apps/build/authentication-authorization/application-only-access-tokens
[revenue]: https://shopify.dev/docs/apps/launch/distribution/revenue-share
