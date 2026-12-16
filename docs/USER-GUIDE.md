# User guide

For people who audit stores with the platform: agency staff and store owners. Inviting people, connecting
stores and paying are in the [administrator guide](ADMIN-GUIDE.md).

## The idea

You add a store as a **project** and run an **audit**. The audit visits the store like a careful
visitor, checks it in up to five areas, and lists what it found with proof: the page, the element, a
screenshot, the store's own data. What it found becomes **issues**, which the next audits follow until
they are gone.

An audit never buys anything, never submits a form a store could accept, and never changes the store.

## Your first audit

1. **Projects → New project:** name and address of the store. For Shopify either address works, the shop's own
   domain or the `myshopify.com` one.
2. Is the store still behind a password? Enter it under the project's **Settings → Storefront password**.
3. **Start audit:** choose the modules and how many pages to visit at most. The page shows the progress
   live; you can leave it, the audit goes on.
4. When it has finished, its page shows a score per module. Open a module for its checks, or
   **Issues** for the list of things to fix.

A website without a shop can be audited as well. Everything that needs products or a cart is left out then.

Two things make audits better, and are worth doing once per store:

- **Prove that the domain is yours** (Settings → Domain verification): add the DNS record it shows, or
  connect the Shopify store. Until then an audit visits at most 50 pages and the security module looks only
  at what any browser sees.
- **Let the audit through Shopify's bot protection** (Settings → Crawler access): in the Shopify admin,
  Online Store → Preferences → Crawler access, create a signature for the domain and paste its values. Without it
  Shopify may stop an audit halfway.

## The modules

| Module               | What it looks at                                                                                                                                                                                                |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SEO                  | Titles, descriptions, headings, canonical addresses, sitemap, redirects, broken links, structured data, and how fast pages load                                                                                 |
| Security             | HTTPS, security headers, cookies, secrets in page code, third-party scripts and whether new ones appeared                                                                                                       |
| Content & store data | Products, stock, prices, collections, articles, pictures, menus and internal links. Most of it needs the [store connection](ADMIN-GUIDE.md#connecting-a-shopify-store)                                          |
| UI                   | Pages on phone, tablet and desktop: overflowing content, broken pictures, tap targets, contrast, what changed since the accepted screenshots, and what differs from the [design](#the-store-next-to-its-design) |
| UX                   | Shopping as a customer would: menu, search, choosing a variant, the cart, up to the start of the checkout                                                                                                       |

### Scores

A module's score is the share of its checks that passed, where more serious checks count more. One critical
finding keeps it at 50 or below. The overall score is the average of the modules that ran. A check that
couldn't be judged counts neither way.

### Findings

| Type           | Meaning                                                      |
| -------------- | ------------------------------------------------------------ |
| Defect         | Wrong, and it costs customers, rankings or safety            |
| Warning        | Probably wrong: look at it                                   |
| Recommendation | Works, but could be better                                   |
| Info           | Good to know; often something Shopify decides, not the theme |

Severity (critical to info) says how much it matters; confidence how sure the check is. Findings marked
**AI advice** are suggestions by AI. They never change a score and never count as a failed check.

## Working through issues

**Issues** lists everything open, the most serious first. Filter by module, severity, type or status, search, and
export the list as CSV. An issue shows what was found, where, how to fix it, and its history.

- Set it to **In progress** while someone works on it, and give it to a colleague.
- Set it to **Fixed** when it is done. The next audit checks: gone means **Verified**, still there means
  **Reopened**.
- **Ignored** is for what you accept. It stays ignored in later audits.
- An issue is closed by itself only when an audit really looked at that page or product again.

Is a check too strict for this store, or beside the point? Change its severity or limits, or switch it
off, under the project's **Rules**. There you can also say what a collection should contain, and
audits report what doesn't belong.

## Pages, screenshots, journeys

- **Pages** lists every page found, with its title and status. Open one for what was read from it: head,
  headings, structured data, links and files.
- In the **UI** module, every page is shown at every screen size. The first screenshot becomes the one to
  compare with. If a later change is intended, **Accept as baseline**.
- In the **UX** module, each journey shows its steps with the last screen, and a recording when it
  failed. “Couldn't be judged” means the store didn't answer, for example because its bot protection
  stepped in; it counts neither way.

## The store next to its design

UI audits can say where the store differs from what was designed. Choose the designs on the project's
**Design** tab, one per kind of page and screen size:

1. Have an admin [connect Figma](ADMIN-GUIDE.md#connecting-figma) and add the design file by its link. The platform
   suggests which frame shows which page; take the suggestions or choose yourself. Without a design file, upload
   screenshots instead.
2. If the design shows a certain product or article, name that page under **Compared page**.
3. Run an audit with the UI module. Screenshots that differ are marked **Design** with the number of differences.

Open a screenshot to see them: fonts, colors, buttons, placement, pictures, what is missing and what is
extra, each with the design's value and the page's. **Side by side**, **Overlay** and **Difference** show the design
next to the page or over it. Choose a difference to see where it is.

- Prices, sample products and longer texts aren't compared: there the design only stands in for the store's
  content. Nor does it matter how far down something is.
- How exact the store has to be is set per check under **Rules**, for example how many pixels a font size may
  be off. Checks you don't care about can be switched off there.
- An uploaded screenshot is compared by its pixels as a whole, which says less than a Figma frame does.
- Parts whose look changes by itself, like a review widget, can be left out: **Settings → Regions left out
  of screenshot comparisons**.
- “Page has little in common with its reference design” usually means that the wrong frame was chosen.

## Over time

- **Compare** on an audit shows what is new, fixed and unchanged since the one before.
- **Settings → Scheduled audits** runs an audit daily, weekly or monthly, at an hour you choose.
- **Settings → Email notifications** tells you, or anyone else, when an audit has finished or found
  something critical for the first time.

## Reports

**Reports** shows an audit the way a client sees it: a summary, or one module in full. Download it as a PDF or make a
**share link**: whoever has the link can read the report without an account, until it expires or you
withdraw it. A link is shown only once, so copy it right away.

## AI

If the platform has an AI provider and your plan includes it, an audit also gets a short summary, a review of texts, a
reading of visual changes and ideas for internal links, and **Explain** on an issue puts it in plain
words. Everything works without it, too; switch it off in the project's settings.

## Your account

Click your name at the bottom left for **Your account**: change your name or password, or delete your account. If
you forgot your password, the sign-in page sends you a link to choose a new one.

## Questions that come up

**The audit is “Partially completed”.** One part couldn't finish; its job says why. Everything else is
complete and counts.

**The store's bot protection stopped the audit.** The platform waits and goes on by itself. If it keeps
happening, set up [crawler access](#your-first-audit).

**Content was skipped.** The store isn't connected, or the connection stopped working: see the project's
**Store** tab.

**An old audit has no screenshots.** They are kept for half a year; scores, checks and issues stay.

**An audit can't be started.** One is running already, or this month's audits of your plan are used up: Settings → Plan
& usage shows both.
