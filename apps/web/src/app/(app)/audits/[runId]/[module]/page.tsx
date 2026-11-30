'use client';

import type { AuditModule, SeoFacts } from '@qa/core';
import { ArrowLeftIcon } from 'lucide-react';
import Link from 'next/link';
import { notFound, useParams } from 'next/navigation';
import { ExportButton } from '@/components/common/export-button';
import { PageHeader } from '@/components/common/page-header';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { ModuleStateBadge, ScoreValue } from '@/components/issues/issue-badges';
import { ChecksByArea } from '@/components/results/checks-by-area';
import { ContentDashboard } from '@/components/results/content-dashboard';
import { SecurityFactsView } from '@/components/results/security-facts';
import { UiDashboard } from '@/components/results/ui-dashboard';
import { UxDashboard } from '@/components/results/ux-dashboard';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useModuleResults } from '@/lib/api/results';
import { MODULE_INFO } from '@/lib/modules';

/** Module dashboards that exist so far (route segment → module). */
const MODULES: Record<string, AuditModule> = {
  seo: 'SEO',
  security: 'SECURITY',
  content: 'CONTENT',
  ui: 'UI',
  ux: 'UX',
};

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

function SeoFactsView({ facts }: { facts: SeoFacts }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
      <Stat label="URLs fetched" value={facts.crawledUrls} />
      <Stat label="HTML pages" value={facts.htmlPages} />
      <Stat label="Indexable pages" value={facts.indexablePages} />
      <Stat label="Sitemap URLs" value={facts.sitemapUrls} />
      <Stat label="Crawl" value={facts.crawlComplete ? 'Complete' : 'Page cap reached'} />
    </div>
  );
}

export default function ModuleResultsPage() {
  const params = useParams<{ runId: string; module: string }>();
  const module = MODULES[params.module];
  if (!module) {
    notFound();
  }
  return <ModuleResults runId={params.runId} module={module} />;
}

function ModuleResults({ runId, module }: { runId: string; module: AuditModule }) {
  const results = useModuleResults(runId, module);
  if (results.isPending) {
    return <LoadingRows rows={6} />;
  }
  if (results.isError) {
    return <ErrorState error={results.error} onRetry={() => void results.refetch()} />;
  }
  const { card, executions, facts } = results.data;
  const seo = facts.find((item) => item.kind === 'SEO');
  const security = facts.find((item) => item.kind === 'SECURITY');
  const summary = card.summary;
  return (
    <>
      <PageHeader
        title={`${MODULE_INFO[module].label} results`}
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
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label="Module score"
          value={
            summary ? <ScoreValue score={summary.score} /> : <ModuleStateBadge state={card.state} />
          }
        />
        <Stat
          label="Checks failing"
          value={summary ? `${summary.failedChecks} / ${summary.totalChecks}` : '—'}
        />
        <Stat label="Critical findings" value={summary?.findingsBySeverity.CRITICAL ?? '—'} />
        <Stat label="High findings" value={summary?.findingsBySeverity.HIGH ?? '—'} />
      </div>
      {seo ? <SeoFactsView facts={seo} /> : null}
      {security ? <SecurityFactsView facts={security} /> : null}
      {executions.length > 0 ? (
        <div className="flex justify-end">
          <ExportButton
            path={`/test-runs/${runId}/results/${module}/export`}
            label="Export checks"
          />
        </div>
      ) : null}
      {executions.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {card.message ?? 'No checks ran for this module.'}
        </p>
      ) : module === 'CONTENT' ? (
        <ContentDashboard results={results.data} />
      ) : module === 'UI' ? (
        <UiDashboard results={results.data} />
      ) : module === 'UX' ? (
        <UxDashboard results={results.data} />
      ) : (
        <ChecksByArea runId={runId} checks={executions} />
      )}
    </>
  );
}
