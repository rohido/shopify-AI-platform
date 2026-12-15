# Shopify App Store readiness

What listing the platform on the Shopify App Store would take, checked against Shopify's own
requirements on 2026-12-15 ([app requirements][requirements], [self-review list][self-review],
[security review][security-review], [security deadlines][deadlines]). Check them again before
submitting: Shopify changes them several times a year.

**Recommendation: don't list yet.** Nothing in the agency phase needs a listing (D-005, D-027): each
client store connects through an app of its own. A listing needs a second way into the product (inside
the Shopify admin) and a second way to pay (through Shopify). Decide once direct sales show that
merchants look for it there.

## Needed now, listed or not

These apply to the apps we already connect client stores with.

| Duty                                                                                                                                                                                                                                          | Status                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **IP allowlist.** An app installed on a store outside its own organization must list the addresses its API calls come from. Since 2026-11-20 for apps created after that day; from **2027-01-01 for every app**, those already installed too. | 🟡 Set `OUTBOUND_ADDRESSES`: the connect form then tells people what to allow, and so does a refused connection. Production needs a fixed outbound address (P13-04). Each app's list is set by hand in its Dev Dashboard. |
| **Expiring access tokens** for every app created since 2026-12-01.                                                                                                                                                                            | ✅ Both app modes use them and renew them (D-027). Only legacy admin-made apps have tokens that don't expire.                                                                                                             |
| **Delete a store's data within 30 days of uninstalling** (Shopify API terms).                                                                                                                                                                 | ✅ Tokens go at once, everything that came through the app 14 days later (`ERASURE_GRACE_DAYS`, 30 at most), on `shop/redact` immediately (D-076). Findings about the public storefront stay with the project.            |
| **Read-only, least access.** Ask only for the scopes the app uses.                                                                                                                                                                            | ✅ Six read scopes (products, inventory, locations, content, navigation, publications). No customer or order data, so no protected-data review.                                                                           |
| **GraphQL only.** New apps can't use the REST Admin API.                                                                                                                                                                                      | ✅ API `2026-10`; the only other calls are Shopify's OAuth endpoints.                                                                                                                                                     |

## If we list: what's missing

Build in this order; each step works on its own.

| #   | Requirement                                                                              | Today                                                                                       | To build                                                                                                                                                                          |
| --- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Installing starts on Shopify; the app never asks for a shop domain (2.3.1–2.3.4)         | The connect form asks for the shop domain, then runs OAuth                                  | An app URL that takes Shopify's install request, verifies it, and links the shop to a workspace: a new one, or one the person signs in to. The form stays for directly sold plans |
| 2   | Works inside the Shopify admin, with App Bridge and session tokens (1.1.1, 2.2.2, 2.2.3) | A standalone app with its own sign-in; every page refuses framing (`X-Frame-Options: DENY`) | An embedded home with the store's score, open issues and “Start audit”, signed in by Shopify's session token; `frame-ancestors` for that shop's admin only                        |
| 3   | Every charge goes through Shopify, with plan changes in the app (1.2.1–1.2.3)            | Plans and limits exist (D-073); Stripe for direct sales (P13-02)                            | Shopify App Pricing as a second billing provider that assigns the same plans (`PlansService.assign`)                                                                              |
| 4   | Compliance webhooks set in the app's configuration                                       | The endpoint verifies and answers all three topics, with 401 for a bad signature            | `shopify.app.toml` (below), released with Shopify CLI                                                                                                                             |
| 5   | Links that carry a token expire within 7 days and aren't indexed (security review)       | Shared reports: 256-bit tokens, `noindex`, `no-referrer`, 14 days by default, up to 90      | A limit of 7 days for workspaces that came from the App Store                                                                                                                     |
| 6   | TLS, and no open ports but the app's                                                     | Cookies are `Secure` in production; no production yet                                       | P13-04; scan the public address before submitting                                                                                                                                 |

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
