import type {
  BlogFacts,
  CollectionFacts,
  ContentAiFacts,
  InventoryFacts,
  MediaFacts,
  ModuleFacts,
  ModuleJobDto,
  ProductFacts,
  StorefrontFacts,
} from '@qa/core';
import { ScoreValue } from '@/components/issues/issue-badges';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { jobLabel } from '@/lib/modules';

function Metric({ label, value, warn }: { label: string; value: number | string; warn?: boolean }) {
  return (
    <div className="rounded-lg bg-muted/40 px-3 py-2">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div
        className={`text-lg font-semibold tabular-nums ${warn ? 'text-amber-600 dark:text-amber-400' : ''}`}
      >
        {value}
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <CardContent className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {children}
      </CardContent>
    </Card>
  );
}

const flag = (value: number) => ({ value, warn: value > 0 });

function Products({ facts }: { facts: ProductFacts }) {
  return (
    <Section title="Product catalogue">
      <Metric label="Products" value={facts.totalProducts} />
      <Metric label="Variants" value={facts.totalVariants} />
      <Metric label="Active" value={facts.byStatus.ACTIVE} />
      <Metric label="Draft" value={facts.byStatus.DRAFT} />
      <Metric label="Archived" value={facts.byStatus.ARCHIVED} />
      <Metric label="On Online Store" value={facts.publishedOnlineStore} />
      <Metric label="Multi-variant products" value={facts.withMultipleVariants} />
      <Metric label="Missing images" {...flag(facts.missingImages)} />
      <Metric label="Missing descriptions" {...flag(facts.missingDescriptions)} />
      <Metric label="Zero-priced" {...flag(facts.zeroPriceProducts)} />
      <Metric label="Missing SKUs" {...flag(facts.missingSkuProducts)} />
      <Metric label="Duplicate SKUs" {...flag(facts.duplicateSkuProducts)} />
      <Metric label="SEO not customised" value={facts.missingSeo} />
      <Metric label="Incomplete" {...flag(facts.incomplete)} />
      <Metric label="Taxable variants" value={facts.tax.taxableVariants} />
      <Metric label="Non-taxable variants" value={facts.tax.nonTaxableVariants} />
      <Metric label="Mixed tax products" {...flag(facts.tax.mixedProducts)} />
    </Section>
  );
}

function Inventory({ facts }: { facts: InventoryFacts }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Inventory</CardTitle>
        <CardDescription>
          Available, on hand, committed and incoming are kept apart.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          <Metric label="Inventory items" value={facts.inventoryItems} />
          <Metric label="Tracked variants" value={facts.trackedVariants} />
          <Metric label="Untracked variants" value={facts.untrackedVariants} />
          <Metric label="In stock" value={facts.positiveStockVariants} />
          <Metric label="Out of stock" {...flag(facts.zeroAvailableVariants)} />
          <Metric label="Negative stock" {...flag(facts.negativeAvailableVariants)} />
        </div>
        <div className="overflow-x-auto rounded-md ring-1 ring-foreground/10">
          <table className="w-full text-left text-sm">
            <thead className="bg-muted/50 text-xs text-muted-foreground">
              <tr>
                {['Location', 'Online orders', 'Available', 'On hand', 'Committed', 'Incoming'].map(
                  (column) => (
                    <th key={column} scope="col" className="px-2 py-1.5 font-medium">
                      {column}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody className="divide-y tabular-nums">
              {facts.byLocation.map((location) => (
                <tr key={location.externalId}>
                  <td className="px-2 py-1.5">
                    {location.name}
                    {location.isActive ? '' : ' (inactive)'}
                  </td>
                  <td className="px-2 py-1.5">{location.fulfillsOnlineOrders ? 'Yes' : 'No'}</td>
                  <td className="px-2 py-1.5">{location.available}</td>
                  <td className="px-2 py-1.5">{location.onHand}</td>
                  <td className="px-2 py-1.5">{location.committed}</td>
                  <td className="px-2 py-1.5">{location.incoming}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

function Collections({ facts }: { facts: CollectionFacts }) {
  return (
    <Section title="Collections">
      <Metric label="Collections" value={facts.total} />
      <Metric label="Manual" value={facts.manual} />
      <Metric label="Automated" value={facts.automated} />
      <Metric label="Published" value={facts.published} />
      <Metric label="Unpublished" value={facts.unpublished} />
      <Metric label="Empty" {...flag(facts.empty)} />
      <Metric label="With unavailable products" value={facts.withUnavailableProducts} />
      <Metric label="Missing image" {...flag(facts.missingImage)} />
      <Metric label="Missing description" {...flag(facts.missingDescription)} />
      <Metric label="SEO not customised" value={facts.missingSeo} />
      <Metric label="Products in no collection" value={facts.productsInNoCollection} />
      <Metric label="Automated, members checked" value={facts.membershipChecked} />
      <Metric label="Automated, not checkable" value={facts.membershipNotChecked} />
    </Section>
  );
}

function Blogs({ facts }: { facts: BlogFacts }) {
  return (
    <Section title="Blogs & articles">
      <Metric label="Blogs" value={facts.blogs} />
      <Metric label="Articles" value={facts.articles} />
      <Metric label="Published" value={facts.published} />
      <Metric label="Drafts" value={facts.drafts} />
      <Metric label="Scheduled" value={facts.scheduled} />
      <Metric label="Without featured image" {...flag(facts.withoutImage)} />
      <Metric label="Without excerpt" value={facts.withoutExcerpt} />
      <Metric label="SEO not customised" value={facts.missingSeo} />
      <Metric label="Broken store links" {...flag(facts.withBrokenStoreLinks)} />
      <Metric label="No internal links" value={facts.withoutInternalLinks} />
    </Section>
  );
}

function Media({ facts }: { facts: MediaFacts }) {
  return (
    <Section title="Images & media">
      <Metric label="Images" value={facts.totalImages} />
      <Metric label="Product images" value={facts.productImages} />
      <Metric label="Collection images" value={facts.collectionImages} />
      <Metric label="Article images" value={facts.articleImages} />
      <Metric label="Without alt text" {...flag(facts.withoutAlt)} />
      <Metric label="Too small" {...flag(facts.undersized)} />
      <Metric label="Unusually large" value={facts.oversizedDimensions} />
      <Metric label="Mixed shapes (products)" value={facts.inconsistentAspectProducts} />
      <Metric label="Failed media" {...flag(facts.failed)} />
      <Metric label="Files measured" value={facts.probedFiles} />
      <Metric label="Heavy files" value={facts.oversizedFiles} />
      <Metric label="Images analysed" value={facts.analysedImages} />
      <Metric label="Look blurry" {...flag(facts.blurryImages)} />
      <Metric label="Same picture, other products" {...flag(facts.duplicatePictures)} />
    </Section>
  );
}

const UNREVIEWED_REASONS: Record<string, string> = {
  BUDGET: 'AI budget used up',
  LIMIT: 'over the request limit',
  PRIVATE_DATA: 'unpublished, kept private',
  TOO_LARGE: 'too long',
  FAILED: 'AI provider failed',
};

/** What the AI content review read (P12-03): its findings are advisory and don't move the score. */
function AiReview({ facts }: { facts: ContentAiFacts }) {
  return (
    <Section title="AI content review">
      <Metric label="Texts reviewed" value={facts.reviewed} />
      <Metric label="Unchanged since last review" value={facts.fromCache} />
      <Metric label="Texts with issues" {...flag(facts.withIssues)} />
      <Metric label="Issues found" value={facts.issues} />
      {facts.unreviewed.map((entry) => (
        <Metric
          key={entry.reason}
          label={`Not reviewed: ${UNREVIEWED_REASONS[entry.reason] ?? entry.reason.toLowerCase()}`}
          value={entry.count}
        />
      ))}
      {facts.models.length > 0 ? <Metric label="Model" value={facts.models.join(', ')} /> : null}
    </Section>
  );
}

/** Sub-module scores of a multi-job module (CONTENT). */
export function ModuleJobs({ jobs }: { jobs: ModuleJobDto[] }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
      {jobs.map((job) => (
        <Card key={job.jobType} size="sm">
          <CardHeader>
            <CardDescription>{jobLabel(job.jobType)}</CardDescription>
            <CardTitle className="text-xl">
              {job.status === 'COMPLETED' ? (
                <ScoreValue score={job.score} />
              ) : (
                <span className="text-sm font-normal text-muted-foreground">
                  {job.message ?? job.status.toLowerCase()}
                </span>
              )}
            </CardTitle>
          </CardHeader>
        </Card>
      ))}
    </div>
  );
}

/** Store-data metrics of a run (PRD §6.3A–§6.9A), one section per sub-module that ran. */
const RECORD_LABEL: Record<StorefrontFacts['records'][number]['kind'], string> = {
  PRODUCT: 'Products',
  COLLECTION: 'Collections',
  PAGE: 'Pages',
  ARTICLE: 'Articles',
};

function Cell({ value, warn = false }: { value: number; warn?: boolean }) {
  return (
    <td
      className={`px-2 py-1.5 text-right ${warn && value > 0 ? 'font-medium text-amber-600 dark:text-amber-400' : ''}`}
    >
      {value}
    </td>
  );
}

/** Admin records against this audit's crawl, and the navigation menus (P8-01). */
function Storefront({ facts }: { facts: StorefrontFacts }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Storefront vs store admin</CardTitle>
        <CardDescription>
          What the store admin says is live or hidden, against what this audit’s crawl got. Only
          crawled URLs are judged
          {facts.crawlComplete
            ? '.'
            : ' — the crawl stopped early, so some records weren’t reached.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {/* Eight columns don't fit a phone: the table scrolls inside the card. */}
        <div className="overflow-x-auto rounded-md ring-1 ring-foreground/10">
          <table className="w-full min-w-[46rem] text-sm">
            <thead className="bg-muted/50 text-xs text-muted-foreground">
              <tr>
                {[
                  'Records',
                  'Live in admin',
                  'Hidden in admin',
                  'Live, crawled',
                  'Live, don’t open',
                  'Hidden, still open',
                  'Hidden, still linked',
                  'Live, no links to it',
                ].map((column, index) => (
                  <th
                    key={column}
                    scope="col"
                    className={`px-2 py-1.5 font-medium ${index === 0 ? 'text-left' : 'text-right'}`}
                  >
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y tabular-nums">
              {facts.records.map((row) => (
                <tr key={row.kind}>
                  <th scope="row" className="px-2 py-1.5 text-left font-normal">
                    {RECORD_LABEL[row.kind]}
                  </th>
                  <Cell value={row.live} />
                  <Cell value={row.hidden} />
                  <Cell value={row.liveCrawled} />
                  <Cell value={row.liveFailing} warn />
                  <Cell value={row.hiddenOpened} warn />
                  <Cell value={row.hiddenLinked} warn />
                  {facts.crawlComplete ? (
                    <Cell value={row.orphans} warn />
                  ) : (
                    <td className="px-2 py-1.5 text-right text-muted-foreground">—</td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {facts.menus.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Navigation menus couldn’t be read, so menu links weren’t checked (the store connection
            needs the online store navigation permission).
          </p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {facts.menus.map((menu) => (
              <Metric
                key={menu.handle}
                label={`${menu.title} · ${menu.items} item${menu.items === 1 ? '' : 's'}`}
                value={`${menu.problems} problem${menu.problems === 1 ? '' : 's'}`}
                warn={menu.problems > 0}
              />
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

const DEPTH_COLUMNS = ['1 click', '2', '3', '4', '5+', 'No path'];

/** The internal link graph (P8-03): click depth, hub pages and navigation coverage. */
function InternalLinking({ facts }: { facts: StorefrontFacts }) {
  const linking = facts.linking;
  if (!linking) {
    return null;
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Internal linking</CardTitle>
        <CardDescription>
          Clicks from the home page to each live product and collection, following the links of this
          audit’s crawl.
          {facts.crawlComplete
            ? ''
            : ' The crawl stopped early: depths are what it reached, and pages nothing links to aren’t judged.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="overflow-x-auto rounded-md ring-1 ring-foreground/10">
          <table className="w-full min-w-[32rem] text-sm">
            <thead className="bg-muted/50 text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-2 py-1.5 text-left font-medium">
                  Live records
                </th>
                {DEPTH_COLUMNS.map((column) => (
                  <th key={column} scope="col" className="px-2 py-1.5 text-right font-medium">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y tabular-nums">
              {linking.clickDepth.map((row) => (
                <tr key={row.kind}>
                  <th scope="row" className="px-2 py-1.5 text-left font-normal">
                    {RECORD_LABEL[row.kind]}
                  </th>
                  {row.counts.map((count, index) => (
                    <Cell key={DEPTH_COLUMNS[index]} value={count} warn={index >= 3} />
                  ))}
                  <Cell value={row.unreachable} warn />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="grid gap-3 lg:grid-cols-3">
          {/* Grid items grow to their content unless allowed to shrink (min-w-0). */}
          <div className="min-w-0 overflow-x-auto rounded-md ring-1 ring-foreground/10 lg:col-span-2">
            <table className="w-full text-sm">
              <caption className="px-2 pt-2 text-left text-xs text-muted-foreground">
                Hub pages: the pages linking to the most other store pages
              </caption>
              <thead className="text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-2 py-1.5 text-left font-medium">
                    Page
                  </th>
                  <th scope="col" className="px-2 py-1.5 text-right font-medium">
                    Links out
                  </th>
                  <th scope="col" className="px-2 py-1.5 text-right font-medium">
                    Linked from
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y tabular-nums">
                {linking.hubs.map((hub) => (
                  <tr key={hub.url}>
                    <td className="max-w-64 truncate px-2 py-1.5">{new URL(hub.url).pathname}</td>
                    <Cell value={hub.outbound} />
                    <Cell value={hub.inbound} />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Metric
            label="Collections with products in no menu"
            value={linking.notInNavigation ?? '—'}
            warn={(linking.notInNavigation ?? 0) > 0}
          />
        </div>
      </CardContent>
    </Card>
  );
}

export function ContentFactsView({ facts }: { facts: ModuleFacts[] }) {
  return (
    <div className="space-y-4">
      {facts.map((item) => {
        switch (item.kind) {
          case 'CONTENT_PRODUCTS':
            return <Products key={item.kind} facts={item} />;
          case 'CONTENT_INVENTORY':
            return <Inventory key={item.kind} facts={item} />;
          case 'CONTENT_COLLECTIONS':
            return <Collections key={item.kind} facts={item} />;
          case 'CONTENT_BLOGS':
            return <Blogs key={item.kind} facts={item} />;
          case 'CONTENT_MEDIA':
            return <Media key={item.kind} facts={item} />;
          case 'CONTENT_AI':
            return <AiReview key={item.kind} facts={item} />;
          case 'STOREFRONT':
            return (
              <div key={item.kind} className="space-y-4">
                <Storefront facts={item} />
                <InternalLinking facts={item} />
              </div>
            );
          default:
            return null;
        }
      })}
    </div>
  );
}
