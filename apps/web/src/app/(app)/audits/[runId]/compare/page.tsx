'use client';

import type { RunComparisonDto } from '@qa/core';
import { SEVERITIES } from '@qa/core';
import { ArrowDownIcon, ArrowLeftIcon, ArrowUpIcon, MinusIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { PageHeader } from '@/components/common/page-header';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { ScoreValue, SeverityBadge } from '@/components/issues/issue-badges';
import { SeoChangesCard } from '@/components/results/seo-changes';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useComparison } from '@/lib/api/results';
import { useTestRun, useTestRuns } from '@/lib/api/test-runs';
import { formatDateTime } from '@/lib/format';
import { MODULE_INFO } from '@/lib/modules';

function Delta({ value, inverse = false }: { value: number | null; inverse?: boolean }) {
  if (value === null || value === 0) {
    return (
      <span className="inline-flex items-center gap-0.5 text-muted-foreground">
        <MinusIcon className="size-3.5" aria-hidden />
        {value === 0 ? '0' : '—'}
      </span>
    );
  }
  const better = inverse ? value < 0 : value > 0;
  const Icon = value > 0 ? ArrowUpIcon : ArrowDownIcon;
  return (
    <span
      className={`inline-flex items-center gap-0.5 font-medium tabular-nums ${better ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}
    >
      <Icon className="size-3.5" aria-hidden />
      {value > 0 ? `+${value}` : value}
    </span>
  );
}

const diff = (current: number | null, previous: number | null) =>
  current !== null && previous !== null ? current - previous : null;

function IssueList({
  title,
  items,
  empty,
}: {
  title: string;
  items: RunComparisonDto['newIssues'];
  empty: string;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{empty}</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {items.map((issue) => (
              <li key={issue.id} className="flex items-start gap-2">
                <SeverityBadge severity={issue.severity} />
                <span className="min-w-0">
                  <Link
                    href={`/issues?issue=${issue.id}`}
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    {issue.title}
                  </Link>
                  <span className="block text-xs text-muted-foreground">
                    {MODULE_INFO[issue.module].label}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function Comparison({ data }: { data: RunComparisonDto }) {
  const counts = [
    ['New', data.issues.new, 'Found for the first time', true],
    ['Fixed', data.issues.fixed, 'Verified fixed by an audit', false],
    ['Reopened', data.issues.reopened, 'Came back after a fix', true],
    ['Unchanged', data.issues.unchanged, 'Still open in both', null],
  ] as const;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card size="sm">
          <CardHeader>
            <CardDescription>Overall score</CardDescription>
            <CardTitle className="flex items-baseline gap-2 text-2xl">
              <ScoreValue score={data.current.overallScore} />
              <span className="text-sm font-normal">
                <Delta
                  value={diff(data.current.overallScore, data.previous?.overallScore ?? null)}
                />
              </span>
            </CardTitle>
          </CardHeader>
        </Card>
        {counts.slice(0, 3).map(([label, value, hint]) => (
          <Card key={label} size="sm">
            <CardHeader>
              <CardDescription>{label} issues</CardDescription>
              <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
              <p className="text-xs text-muted-foreground">{hint}</p>
            </CardHeader>
          </Card>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Module scores</CardTitle>
          </CardHeader>
          <CardContent>
            <table className="w-full text-sm">
              <thead className="text-xs text-muted-foreground">
                <tr>
                  <th className="py-1 text-left font-medium">Module</th>
                  <th className="py-1 text-right font-medium">Before</th>
                  <th className="py-1 text-right font-medium">Now</th>
                  <th className="py-1 text-right font-medium">Change</th>
                </tr>
              </thead>
              <tbody className="divide-y tabular-nums">
                {data.scores.map((row) => (
                  <tr key={row.module}>
                    <td className="py-1.5">{MODULE_INFO[row.module].label}</td>
                    <td className="py-1.5 text-right">{row.previous ?? '—'}</td>
                    <td className="py-1.5 text-right">{row.current ?? '—'}</td>
                    <td className="py-1.5 text-right">
                      <Delta value={row.delta} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Open issues by severity</CardTitle>
            <CardDescription>{data.issues.unchanged} unchanged between the audits</CardDescription>
          </CardHeader>
          <CardContent>
            <table className="w-full text-sm">
              <thead className="text-xs text-muted-foreground">
                <tr>
                  <th className="py-1 text-left font-medium">Severity</th>
                  <th className="py-1 text-right font-medium">Before</th>
                  <th className="py-1 text-right font-medium">Now</th>
                  <th className="py-1 text-right font-medium">Change</th>
                </tr>
              </thead>
              <tbody className="divide-y tabular-nums">
                {SEVERITIES.filter((severity) => severity !== 'INFO').map((severity) => {
                  const now = data.issues.bySeverity.current[severity];
                  const before = data.issues.bySeverity.previous?.[severity] ?? null;
                  return (
                    <tr key={severity}>
                      <td className="py-1.5">
                        <SeverityBadge severity={severity} />
                      </td>
                      <td className="py-1.5 text-right">{before ?? '—'}</td>
                      <td className="py-1.5 text-right">{now}</td>
                      <td className="py-1.5 text-right">
                        <Delta value={diff(now, before)} inverse />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </CardContent>
        </Card>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <IssueList title="New issues" items={data.newIssues} empty="No new issues." />
        <IssueList
          title="Fixed issues"
          items={data.fixedIssues}
          empty="No issues were verified fixed."
        />
      </div>
      {data.seo ? <SeoChangesCard seo={data.seo} /> : null}
      {data.store ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Store data changes</CardTitle>
            <CardDescription>From each audit’s store sync</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
            {(
              [
                ['Products', data.store.products],
                ['Variants', data.store.variants],
                ['Collections', data.store.collections],
                ['Articles', data.store.articles],
                ...data.store.inventory.map((row) => [`Available · ${row.location}`, row] as const),
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="rounded-lg bg-muted/40 px-3 py-2">
                <div className="text-xs text-muted-foreground">{label}</div>
                <div className="flex items-baseline gap-2 tabular-nums">
                  <span className="text-lg font-semibold">{value.current ?? '—'}</span>
                  <span className="text-xs text-muted-foreground">was {value.previous ?? '—'}</span>
                  <Delta value={diff(value.current, value.previous)} />
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}

/** Compare an audit with the previous one or any other audit of the project (P6-01). */
export default function CompareAuditsPage() {
  const { runId } = useParams<{ runId: string }>();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const against = params.get('against');
  const run = useTestRun(runId);
  const runs = useTestRuns({
    ...(run.data ? { projectId: run.data.projectId } : {}),
    page: 1,
    pageSize: 50,
  });
  const comparison = useComparison(runId, against);
  const options = (runs.data?.items ?? [])
    .filter(
      (item) => item.id !== runId && (item.status === 'COMPLETED' || item.status === 'PARTIAL'),
    )
    .map((item) => ({ value: item.id, label: formatDateTime(item.createdAt) }));
  const selected = against ?? comparison.data?.previous?.id ?? '';

  return (
    <>
      <PageHeader
        title="Compare audits"
        description={
          <Link
            href={`/audits/${runId}`}
            className="inline-flex items-center gap-1 underline-offset-4 hover:underline"
          >
            <ArrowLeftIcon className="size-3.5" />
            Back to audit
          </Link>
        }
      />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">
          {run.data
            ? `Audit of ${formatDateTime(run.data.createdAt)} compared with`
            : 'Compared with'}
        </span>
        <Select
          items={options}
          value={selected}
          onValueChange={(value) =>
            value && router.replace(`${pathname}?against=${value}`, { scroll: false })
          }
        >
          <SelectTrigger className="w-full sm:w-64" aria-label="Audit to compare with">
            <SelectValue placeholder="Pick an audit" />
          </SelectTrigger>
          <SelectContent>
            {options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {comparison.isPending ? (
        <LoadingRows rows={6} />
      ) : comparison.isError ? (
        <ErrorState error={comparison.error} onRetry={() => void comparison.refetch()} />
      ) : comparison.data.previous === null ? (
        <p className="text-sm text-muted-foreground">
          This is the project’s first finished audit — there is nothing to compare with yet.
        </p>
      ) : (
        <Comparison data={comparison.data} />
      )}
    </>
  );
}
