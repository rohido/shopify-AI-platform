'use client';

import type { IssueCategory, ModuleFacts, ModuleResultsDto, StoreExportKind } from '@qa/core';
import { DownloadIcon, SparklesIcon } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { IssuesView } from '@/components/issues/issues-view';
import { Button } from '@/components/ui/button';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { downloadUrl } from '@/lib/api/exports';
import { useActiveOrg } from '@/lib/org-context';
import { ChecksByArea } from './checks-by-area';
import { ContentFactsView, ModuleJobs } from './content-facts';
import { LinkSuggestionsCard } from './link-suggestions-card';

interface AreaTab {
  value: string;
  label: string;
  category: IssueCategory;
  facts: ModuleFacts['kind'];
  /** Rule-id areas (`content.<area>.*`) whose findings the tab counts. */
  areas: string[];
  exports: { kind: StoreExportKind; label: string }[];
}

const AREA_TABS: AreaTab[] = [
  {
    value: 'storefront',
    label: 'Storefront & linking',
    category: 'CONTENT',
    facts: 'STOREFRONT',
    areas: ['storefront', 'navigation', 'linking'],
    exports: [],
  },
  {
    value: 'products',
    label: 'Products',
    category: 'PRODUCT_DATA',
    facts: 'CONTENT_PRODUCTS',
    areas: ['product', 'tax'],
    exports: [
      { kind: 'products', label: 'Products' },
      { kind: 'variants', label: 'Variants' },
    ],
  },
  {
    value: 'inventory',
    label: 'Inventory',
    category: 'INVENTORY',
    facts: 'CONTENT_INVENTORY',
    areas: ['inventory'],
    exports: [{ kind: 'inventory', label: 'Inventory' }],
  },
  {
    value: 'collections',
    label: 'Collections',
    category: 'COLLECTION',
    facts: 'CONTENT_COLLECTIONS',
    areas: ['collection'],
    exports: [{ kind: 'collections', label: 'Collections' }],
  },
  {
    value: 'blogs',
    label: 'Blogs',
    category: 'BLOG',
    facts: 'CONTENT_BLOGS',
    areas: ['article'],
    exports: [{ kind: 'articles', label: 'Articles' }],
  },
  {
    value: 'media',
    label: 'Media',
    category: 'MEDIA',
    facts: 'CONTENT_MEDIA',
    areas: ['media'],
    exports: [],
  },
];
const TAB_VALUES = new Set(['overview', 'quality', ...AREA_TABS.map((tab) => tab.value)]);

function StoreExports({ projectId, items }: { projectId: string; items: AreaTab['exports'] }) {
  const { orgId } = useActiveOrg();
  if (items.length === 0) {
    return null;
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-muted-foreground">Store data (latest sync):</span>
      {items.map((item) => (
        <Button
          key={item.kind}
          variant="outline"
          size="sm"
          nativeButton={false}
          render={
            <a
              href={downloadUrl(`/projects/${projectId}/store/export/${item.kind}`, orgId)}
              download
            />
          }
        >
          <DownloadIcon data-icon="inline-start" />
          {item.label} CSV
        </Button>
      ))}
    </div>
  );
}

/**
 * Content & Store Data dashboard of one audit (P4-09): an overview of the sub-modules, then one
 * tab per area with its metrics, the affected records (issues with evidence and admin links) and
 * CSV exports. The selected tab lives in the URL.
 */
export function ContentDashboard({ results }: { results: ModuleResultsDto }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const requested = params.get('tab') ?? 'overview';
  const tab = TAB_VALUES.has(requested) ? requested : 'overview';
  const aiJob = results.jobs.find((job) => job.jobType === 'ai-content');
  const findingsIn = (areas: string[]) =>
    results.executions
      .filter((execution) => areas.includes(execution.area))
      .reduce((sum, execution) => sum + execution.findings, 0);

  const selectTab = (value: string) => {
    const next = new URLSearchParams(params);
    next.set('tab', value);
    for (const key of ['page', 'issue', 'q']) {
      next.delete(key);
    }
    router.replace(`${pathname}?${next}`, { scroll: false });
  };

  return (
    <Tabs value={tab} onValueChange={(value) => selectTab(String(value))}>
      <TabsList
        variant="line"
        className="w-full justify-start overflow-x-auto [scrollbar-width:none]"
      >
        <TabsTrigger value="overview">Overview</TabsTrigger>
        {AREA_TABS.map((area) => (
          <TabsTrigger key={area.value} value={area.value}>
            {area.label} · {findingsIn(area.areas)}
          </TabsTrigger>
        ))}
        <TabsTrigger value="quality">Content quality · {findingsIn(['ai'])}</TabsTrigger>
      </TabsList>

      <TabsContent value="overview" className="space-y-4 pt-4">
        {tab === 'overview' ? (
          <>
            <ModuleJobs jobs={results.jobs} />
            <ContentFactsView facts={results.facts} />
            <ChecksByArea runId={results.testRunId} checks={results.executions} />
          </>
        ) : null}
      </TabsContent>

      {AREA_TABS.map((area) => (
        <TabsContent key={area.value} value={area.value} className="space-y-4 pt-4">
          {/* Only the visible tab mounts its issue list: the lists share URL filters. */}
          {tab === area.value ? (
            <>
              <ContentFactsView
                facts={results.facts.filter((facts) => facts.kind === area.facts)}
              />
              <StoreExports projectId={results.projectId} items={area.exports} />
              {area.value === 'storefront' ? (
                <LinkSuggestionsCard projectId={results.projectId} />
              ) : null}
              <IssuesView
                projectId={results.projectId}
                scope={{ testRunId: results.testRunId, module: 'CONTENT', category: area.category }}
              />
            </>
          ) : null}
        </TabsContent>
      ))}

      <TabsContent value="quality" className="space-y-4 pt-4">
        {/* Only the visible tab mounts its issue list: the lists share URL filters. */}
        {tab === 'quality' ? (
          <>
            {results.facts.some((facts) => facts.kind === 'CONTENT_AI') ? (
              <ContentFactsView
                facts={results.facts.filter((facts) => facts.kind === 'CONTENT_AI')}
              />
            ) : (
              <Empty className="border border-dashed">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <SparklesIcon />
                  </EmptyMedia>
                  <EmptyTitle>No AI review in this audit</EmptyTitle>
                  <EmptyDescription>
                    {aiJob?.message ??
                      'The AI review reads product descriptions and articles for grammar, placeholders, contradictions, mixed-up units and missing details. It runs when the platform has an AI provider.'}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
            <IssuesView
              projectId={results.projectId}
              scope={{
                testRunId: results.testRunId,
                module: 'CONTENT',
                category: 'CONTENT_QUALITY',
              }}
            />
          </>
        ) : null}
      </TabsContent>
    </Tabs>
  );
}
