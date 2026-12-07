'use client';

import type { ModuleResultsDto, UxResultDto } from '@qa/core';
import { ChevronDownIcon } from 'lucide-react';
import { useState } from 'react';
import { ExportButton } from '@/components/common/export-button';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useUxResults } from '@/lib/api/ux';
import { UxResultDetail, UxStatusBadge } from './ux-result-detail';
import { VariantMatrix } from './variant-matrix';

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
      </CardHeader>
    </Card>
  );
}

const ORDER = { FAILED: 0, ERRORED: 1, PASSED: 2, SKIPPED: 3 } as const;

function ResultRow({ testRunId, result }: { testRunId: string; result: UxResultDto }) {
  const [open, setOpen] = useState(result.status === 'FAILED');
  return (
    <li className="rounded-lg ring-1 ring-foreground/10">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm"
      >
        <UxStatusBadge status={result.status} />
        <span className="min-w-0 flex-1">
          <span className="font-medium">{result.name}</span>
          <span className="block truncate text-xs text-muted-foreground">{result.actual}</span>
        </span>
        <span className="hidden text-xs text-muted-foreground capitalize sm:inline">
          {result.viewport}
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {(result.durationMs / 1000).toFixed(1)} s
        </span>
        <ChevronDownIcon
          className={`size-4 shrink-0 transition ${open ? 'rotate-180' : ''}`}
          aria-hidden
        />
      </button>
      {open ? (
        <div className="border-t px-3 py-3">
          <UxResultDetail result={{ ...result, testRunId, resultId: result.id }} />
        </div>
      ) : null}
    </li>
  );
}

/** UX Basic dashboard (P5-06): every shopping-journey test with expected vs actual outcome. */
export function UxDashboard({ results }: { results: ModuleResultsDto }) {
  const tests = useUxResults(results.testRunId);
  const facts = results.facts.find((item) => item.kind === 'UX');
  return (
    <div className="space-y-6">
      {facts?.kind === 'UX' ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Tests" value={facts.tests} />
          <Stat label="Passed" value={facts.passed} />
          <Stat label="Failed" value={facts.failed} />
          <Stat label="Skipped / errored" value={`${facts.skipped} / ${facts.errored}`} />
        </div>
      ) : null}
      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-medium">Shopping journey tests</h2>
          <ExportButton path={`/test-runs/${results.testRunId}/ux-results/export`} />
        </div>
        <p className="text-sm text-muted-foreground">
          Each test checks the business outcome (cart contents, checkout redirect), not just that a
          click worked. No customer data is submitted and checkout stops before payment.
        </p>
        {tests.isPending ? (
          <LoadingRows rows={6} />
        ) : tests.isError ? (
          <ErrorState error={tests.error} onRetry={() => void tests.refetch()} />
        ) : (
          <ul className="space-y-2">
            {[...tests.data]
              .sort((a, b) => ORDER[a.status] - ORDER[b.status])
              .map((result) => (
                <ResultRow key={result.id} testRunId={results.testRunId} result={result} />
              ))}
          </ul>
        )}
      </section>
      {tests.data?.map((result) =>
        result.variantMatrix ? (
          <VariantMatrix key={`matrix-${result.id}`} matrix={result.variantMatrix} />
        ) : null,
      )}
    </div>
  );
}
