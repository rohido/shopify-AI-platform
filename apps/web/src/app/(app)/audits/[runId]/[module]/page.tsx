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
import { PerformanceFactsView } from '@/components/results/performance-facts';
import { SecurityFactsView } from '@/components/results/security-facts';
import { UiDashboard } from '@/components/results/ui-dashboard';
import { UxDashboard } from '@/components/results/ux-dashboard';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useModuleResults } from '@/lib/api/results';
import { MODULE_INFO } from '@/lib/modules';
import { PAGE_TYPE_LABELS } from '@/lib/pages';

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
    <>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Stat label="URLs fetched" value={facts.crawledUrls} />
        <Stat label="HTML pages" value={facts.htmlPages} />
        <Stat label="Indexable pages" value={facts.indexablePages} />
        <Stat label="Sitemap URLs" value={facts.sitemapUrls} />
        <Stat label="Crawl" value={facts.crawlComplete ? 'Complete' : 'Page cap reached'} />
      </div>
      {facts.structuredData ? <StructuredDataFacts facts={facts.structuredData} /> : null}
      {facts.content ? <ContentFacts facts={facts.content} /> : null}
    </>
  );
}

function ContentFacts({ facts }: { facts: NonNullable<SeoFacts['content']> }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Own text</CardTitle>
        <CardDescription>
          Words each indexable page has of its own, after removing text the theme repeats on most
          pages of the template.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Stat label="Duplicate-text clusters" value={facts.duplicateClusters} />
          <Stat label="Near-duplicate clusters" value={facts.nearDuplicateClusters} />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th className="py-1.5 text-left font-normal">Template</th>
                <th className="py-1.5 text-right font-normal">Pages</th>
                <th className="py-1.5 text-right font-normal">Median own words</th>
                <th className="py-1.5 text-right font-normal">Thin</th>
              </tr>
            </thead>
            <tbody>
              {facts.templates.map((template) => (
                <tr key={template.pageType} className="border-t">
                  <td className="py-1.5">
                    {PAGE_TYPE_LABELS[template.pageType as keyof typeof PAGE_TYPE_LABELS] ??
                      template.pageType}
                  </td>
                  <td className="py-1.5 text-right tabular-nums">{template.pages}</td>
                  <td className="py-1.5 text-right tabular-nums">{template.medianOwnWords}</td>
                  <td className="py-1.5 text-right tabular-nums">{template.thin}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

function StructuredDataFacts({ facts }: { facts: NonNullable<SeoFacts['structuredData']> }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Structured data</CardTitle>
        <CardDescription>
          schema.org markup (JSON-LD and microdata) on indexable pages.{' '}
          {facts.storeCrossCheck
            ? 'Product prices and stock were cross-checked with the store admin.'
            : 'Connect the store to cross-check product prices and stock with the admin.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-3">
          <Stat
            label="Product pages with Product markup"
            value={`${facts.productPagesWithSchema} / ${facts.productPages}`}
          />
          <Stat label="Pages with structured data" value={facts.pagesWithData} />
          <Stat label="Invalid JSON-LD blocks" value={facts.invalidBlocks} />
        </div>
        {facts.types.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {facts.types.map((entry) => (
              <Badge key={entry.type} variant="outline">
                {entry.type} · {entry.pages} page{entry.pages === 1 ? '' : 's'}
              </Badge>
            ))}
          </div>
        ) : null}
        {facts.templates.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-xs text-muted-foreground">
                <tr>
                  <th className="py-1.5 text-left font-normal">Template</th>
                  <th className="py-1.5 text-right font-normal">Pages</th>
                  <th className="py-1.5 text-right font-normal">With markup</th>
                  <th className="py-1.5 pl-4 text-left font-normal">Types found</th>
                </tr>
              </thead>
              <tbody>
                {facts.templates.map((template) => (
                  <tr key={template.pageType} className="border-t">
                    <td className="py-1.5">
                      {PAGE_TYPE_LABELS[template.pageType as keyof typeof PAGE_TYPE_LABELS] ??
                        template.pageType}
                    </td>
                    <td className="py-1.5 text-right tabular-nums">{template.pages}</td>
                    <td className="py-1.5 text-right tabular-nums">
                      {template.withData}
                      {template.withData < template.pages ? (
                        <span className="text-muted-foreground"> of {template.pages}</span>
                      ) : null}
                    </td>
                    <td className="py-1.5 pl-4 text-muted-foreground">
                      {template.types.join(', ') || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </CardContent>
    </Card>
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
  const performance = facts.find((item) => item.kind === 'PERFORMANCE');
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
      {performance ? <PerformanceFactsView facts={performance} /> : null}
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
