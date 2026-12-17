import {
  type CwvMetric,
  cwvRating,
  type FieldMetrics,
  formatMetric,
  type PerformanceFacts,
  type PerformancePage,
} from '@qa/core';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PAGE_TYPE_LABELS } from '@/lib/pages';
import { cn } from '@/lib/utils';

const RATING_STYLE = {
  GOOD: 'text-emerald-700 dark:text-emerald-400',
  NEEDS_IMPROVEMENT: 'text-amber-700 dark:text-amber-400',
  POOR: 'text-red-700 dark:text-red-400',
} as const;

/** A metric value coloured by Google's good / needs-improvement / poor ranges. */
function Metric({ metric, value }: { metric: CwvMetric; value: number | null | undefined }) {
  if (value === null || value === undefined) {
    return <span className="text-muted-foreground">—</span>;
  }
  return (
    <span
      className={cn(
        'font-medium whitespace-nowrap tabular-nums',
        RATING_STYLE[cwvRating(metric, value)],
      )}
    >
      {formatMetric(metric, value)}
    </span>
  );
}

function OriginTiles({ origin }: { origin: FieldMetrics }) {
  const tiles: [string, CwvMetric, number | null][] = [
    ['LCP', 'lcp', origin.lcpMs],
    ['INP', 'inp', origin.inpMs],
    ['CLS', 'cls', origin.cls],
  ];
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {tiles.map(([label, metric, value]) => (
        <div key={label} className="rounded-lg border p-3">
          <div className="text-xs text-muted-foreground">{label} · real users</div>
          <div className="text-2xl">
            <Metric metric={metric} value={value} />
          </div>
        </div>
      ))}
    </div>
  );
}

function PageRow({ page }: { page: PerformancePage }) {
  const label = PAGE_TYPE_LABELS[page.pageType as keyof typeof PAGE_TYPE_LABELS] ?? page.pageType;
  if (page.error) {
    return (
      <tr className="border-t">
        <td className="py-1.5">{label}</td>
        <td className="py-1.5 text-muted-foreground" colSpan={6}>
          Not measured: {page.error}
        </td>
      </tr>
    );
  }
  return (
    <tr className="border-t">
      <td className="py-1.5">
        <div>{label}</div>
        <div className="max-w-56 truncate text-xs text-muted-foreground">
          {new URL(page.url).pathname}
        </div>
      </td>
      <td className="py-1.5 text-right tabular-nums">{page.lab?.score ?? '—'}</td>
      <td className="py-1.5 text-right">
        <Metric metric="lcp" value={page.field?.lcpMs ?? page.lab?.lcpMs} />
      </td>
      <td className="py-1.5 text-right">
        <Metric metric="inp" value={page.field?.inpMs} />
      </td>
      <td className="py-1.5 text-right">
        <Metric metric="cls" value={page.field?.cls ?? page.lab?.cls} />
      </td>
      <td className="py-1.5 text-right">
        <Metric metric="tbt" value={page.lab?.tbtMs} />
      </td>
      <td className="py-1.5 text-right text-xs text-muted-foreground">
        {page.field ? 'real users' : page.runs > 1 ? `lab, best of ${page.runs}` : 'lab'}
      </td>
    </tr>
  );
}

/** Core Web Vitals per measured template and for the whole store (P7-04, local runs P7-06). */
export function PerformanceFactsView({ facts }: { facts: PerformanceFacts }) {
  const local = facts.source === 'LOCAL';
  return (
    <Card>
      <CardHeader>
        <CardTitle>Performance ({facts.strategy.toLowerCase()})</CardTitle>
        <CardDescription>
          {local
            ? 'Measured by Lighthouse on our own server, as on a mid-range phone. Google’s PageSpeed Insights runs on other machines, so its values can differ.'
            : 'Lab runs by Google’s PageSpeed Insights, as on a mid-range phone; values of real users (75th percentile, last 28 days) come from the Chrome UX Report when Chrome has enough visits.'}{' '}
          A page that comes out slow is measured again, and its best result counts. Green is good,
          amber needs improvement, red is poor.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {facts.origin ? (
          <OriginTiles origin={facts.origin} />
        ) : (
          <p className="text-sm text-muted-foreground">
            {facts.fieldDataQueried
              ? 'No values of real users for the whole store yet: Chrome needs enough visits.'
              : 'No values of real users: the Chrome UX Report has them for public stores with enough visits, and needs a Google API key on our server.'}
          </p>
        )}
        {/* Seven columns don't fit a phone: the table scrolls inside the card instead of squeezing. */}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[34rem] text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th className="py-1.5 text-left font-normal">Template</th>
                <th className="py-1.5 text-right font-normal">Score</th>
                <th className="py-1.5 text-right font-normal">LCP</th>
                <th className="py-1.5 text-right font-normal">INP</th>
                <th className="py-1.5 text-right font-normal">CLS</th>
                <th className="py-1.5 text-right font-normal">TBT</th>
                <th className="py-1.5 text-right font-normal">Source</th>
              </tr>
            </thead>
            <tbody>
              {facts.pages.map((page) => (
                <PageRow key={page.url} page={page} />
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
