import type { SeoChange, SeoChangesDto } from '@qa/core';
import { ChevronRightIcon, ExternalLinkIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { pathOf } from '@/lib/pages';
import { cn } from '@/lib/utils';

type Tone = 'bad' | 'good' | 'neutral';

const TONE_STYLE: Record<Tone, string> = {
  bad: 'text-red-700 dark:text-red-400',
  good: 'text-emerald-700 dark:text-emerald-400',
  neutral: '',
};

type ChangeKey =
  | 'newErrors'
  | 'lostIndexability'
  | 'recovered'
  | 'gainedIndexability'
  | 'titleChanges'
  | 'descriptionChanges'
  | 'canonicalChanges';

/** Regressions first and expanded; improvements and edits follow, collapsed. */
const CHANGE_GROUPS: readonly { key: ChangeKey; label: string; tone: Tone }[] = [
  { key: 'newErrors', label: 'Started failing', tone: 'bad' },
  { key: 'lostIndexability', label: 'No longer indexable', tone: 'bad' },
  { key: 'recovered', label: 'Recovered', tone: 'good' },
  { key: 'gainedIndexability', label: 'Now indexable', tone: 'good' },
  { key: 'titleChanges', label: 'Title changed', tone: 'neutral' },
  { key: 'descriptionChanges', label: 'Meta description changed', tone: 'neutral' },
  { key: 'canonicalChanges', label: 'Canonical changed', tone: 'neutral' },
];

function PageLink({ url }: { url: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="inline-flex max-w-full items-center gap-1 font-medium break-all underline-offset-4 hover:underline"
    >
      {pathOf(url)}
      <ExternalLinkIcon className="size-3 shrink-0" aria-hidden />
    </a>
  );
}

/** Canonicals on the page's own host read better as paths; other hosts stay in full. */
function shown(key: ChangeKey, value: string | null, pageUrl: string): string {
  if (value === null) {
    return 'none';
  }
  if (key !== 'canonicalChanges') {
    return value;
  }
  try {
    return new URL(value).host === new URL(pageUrl).host ? pathOf(value) : value;
  } catch {
    return value;
  }
}

function Group({
  label,
  tone,
  total,
  open,
  children,
}: {
  label: string;
  tone: Tone;
  total: number;
  open: boolean;
  children: ReactNode;
}) {
  return (
    <details open={open} className="group rounded-lg border">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon
          className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
          aria-hidden
        />
        <span className={cn('min-w-0 flex-1', TONE_STYLE[tone])}>{label}</span>
        <span className="tabular-nums text-muted-foreground">{total}</span>
      </summary>
      <div className="border-t px-3 py-2">{children}</div>
    </details>
  );
}

function More({ total, shownCount }: { total: number; shownCount: number }) {
  return total > shownCount ? (
    <p className="mt-2 text-xs text-muted-foreground">+{total - shownCount} more not shown</p>
  ) : null;
}

function ChangeList({ changeKey, items }: { changeKey: ChangeKey; items: SeoChange[] }) {
  return (
    <ul className="space-y-2 text-sm">
      {items.map((change) => (
        <li key={change.url} className="min-w-0">
          <PageLink url={change.url} />
          <dl className="mt-0.5 grid grid-cols-[auto_1fr] gap-x-2 text-xs">
            <dt className="text-muted-foreground">Was</dt>
            <dd className="min-w-0 break-words">{shown(changeKey, change.before, change.url)}</dd>
            <dt className="text-muted-foreground">Now</dt>
            <dd className="min-w-0 break-words">{shown(changeKey, change.after, change.url)}</dd>
          </dl>
        </li>
      ))}
    </ul>
  );
}

function UrlList({ urls }: { urls: string[] }) {
  return (
    <ul className="space-y-1 text-sm">
      {urls.map((url) => (
        <li key={url} className="min-w-0">
          <PageLink url={url} />
        </li>
      ))}
    </ul>
  );
}

/** Page-level SEO changes between two audits' crawls (P7-05). */
export function SeoChangesCard({ seo }: { seo: SeoChangesDto }) {
  const groups = CHANGE_GROUPS.filter(({ key }) => seo.totals[key] > 0);
  const nothingChanged =
    groups.length === 0 && seo.totals.newPages === 0 && seo.totals.missingPages === 0;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">SEO changes</CardTitle>
        <CardDescription>
          Page by page, from each audit’s crawl · {seo.pages.before} pages before, {seo.pages.after}{' '}
          now
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {nothingChanged ? (
          <p className="text-sm text-muted-foreground">
            No page-level SEO changes between these audits.
          </p>
        ) : null}
        {groups.map(({ key, label, tone }) => (
          <Group key={key} label={label} tone={tone} total={seo.totals[key]} open={tone === 'bad'}>
            <ChangeList changeKey={key} items={seo[key]} />
            <More total={seo.totals[key]} shownCount={seo[key].length} />
          </Group>
        ))}
        {seo.totals.newPages > 0 ? (
          <Group label="New in the crawl" tone="neutral" total={seo.totals.newPages} open={false}>
            <UrlList urls={seo.newPages} />
            <More total={seo.totals.newPages} shownCount={seo.newPages.length} />
          </Group>
        ) : null}
        {seo.totals.missingPages > 0 ? (
          <Group
            label="Gone from the crawl"
            tone="neutral"
            total={seo.totals.missingPages}
            open={false}
          >
            <p className="mb-2 text-xs text-muted-foreground">
              Reached by the older crawl but not the newer one: removed, or no longer linked.
            </p>
            <UrlList urls={seo.missingPages} />
            <More total={seo.totals.missingPages} shownCount={seo.missingPages.length} />
          </Group>
        ) : null}
        {seo.statusesKnown ? null : (
          <p className="text-xs text-muted-foreground">
            One of these audits was recorded before page statuses were stored, so failing pages,
            indexability and page edits are not compared.
          </p>
        )}
        {seo.missingPagesJudged ? null : (
          <p className="text-xs text-muted-foreground">
            Pages missing from the newer crawl are not listed: one of the crawls did not cover the
            whole site.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
