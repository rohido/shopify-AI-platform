'use client';

import type { ModuleResultsDto, UiCaptureDto, UiFacts, VisualReview } from '@qa/core';
import { SparklesIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ExportButton } from '@/components/common/export-button';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { unreviewedReason } from '@/lib/ai';
import { captureImageUrl, useUiCaptures } from '@/lib/api/captures';
import { counted } from '@/lib/format';
import { useActiveOrg } from '@/lib/org-context';
import { pathOf } from '@/lib/pages';
import { CaptureViewer } from './capture-viewer';
import { ChecksByArea } from './checks-by-area';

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

const looksBroken = (review: VisualReview | null | undefined) =>
  review?.regions.some((region) => region.verdict === 'LIKELY_DEFECT') ?? false;

/** What the opt-in AI UX review read (P12-03, D-071); its remarks are ordinary UI findings. */
function UxReviewNote({
  runId,
  review,
  checks,
}: {
  runId: string;
  review: NonNullable<UiFacts['aiUxReview']>;
  checks: ModuleResultsDto['executions'];
}) {
  const remarks = checks.filter((check) => check.area === 'ai' && check.findings > 0);
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <SparklesIcon className="size-4" />
          AI design review
          <Badge variant="outline">advisory</Badge>
        </CardTitle>
        <CardDescription>
          Read {review.screens} first {review.screens === 1 ? 'screen' : 'screens'} (one page per
          template on each viewport):{' '}
          {review.withRemarks === 0 ? 'no remarks' : `remarks on ${review.withRemarks}`}. Remarks
          never change the score.
          {review.unreviewed.map(
            (entry) => ` ${entry.count} not read (${unreviewedReason(entry.reason)}).`,
          )}
        </CardDescription>
      </CardHeader>
      {remarks.length > 0 ? (
        <CardContent>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {remarks.map((check) => (
              <li key={check.ruleId}>
                <Link
                  href={`/issues?testRunId=${runId}&ruleId=${encodeURIComponent(check.ruleId)}&status=all`}
                  className="underline-offset-4 hover:underline"
                >
                  {check.title} ({check.findings})
                </Link>
              </li>
            ))}
          </ul>
        </CardContent>
      ) : null}
    </Card>
  );
}

function CaptureTile({
  testRunId,
  capture,
  onOpen,
}: {
  testRunId: string;
  capture: UiCaptureDto;
  onOpen: () => void;
}) {
  const { orgId } = useActiveOrg();
  const offDesign = capture.design?.differences ?? 0;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group space-y-1 rounded-lg p-1 text-left ring-1 ring-foreground/10 transition hover:ring-foreground/30 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
      aria-label={`${pathOf(capture.pageUrl)} at ${capture.viewport}: ${counted(capture.findings, 'finding')}${
        offDesign > 0 ? `, ${counted(offDesign, 'difference')} from the design` : ''
      }${looksBroken(capture.visual?.review) ? ', the AI reads the change as broken' : ''}`}
    >
      <div className="relative aspect-[3/4] overflow-hidden rounded-md bg-muted">
        {capture.hasScreenshot ? (
          // biome-ignore lint/performance/noImgElement: authenticated API image, not a static asset
          <img
            src={captureImageUrl(orgId, testRunId, capture.id, 'thumb')}
            alt=""
            width={360}
            height={480}
            loading="lazy"
            className="h-full w-full object-cover object-top"
          />
        ) : (
          <div className="flex h-full items-center justify-center p-2 text-center text-xs text-muted-foreground">
            {capture.error ?? 'No screenshot'}
          </div>
        )}
        {capture.findings > 0 ? (
          <span className="absolute top-1 right-1 rounded-full bg-red-600 px-1.5 text-xs font-medium text-white tabular-nums">
            {capture.findings}
          </span>
        ) : null}
        {offDesign > 0 ? (
          <span className="absolute top-1 left-1 rounded bg-violet-700 px-1 text-[10px] font-medium text-white tabular-nums">
            Design {offDesign}
          </span>
        ) : null}
        {looksBroken(capture.visual?.review) ? (
          <span className="absolute right-1 bottom-1 rounded bg-red-600 px-1 text-[10px] font-medium text-white">
            AI: looks broken
          </span>
        ) : null}
        {capture.visual && capture.visual.changedRatio > 0 ? (
          <span className="absolute bottom-1 left-1 rounded bg-amber-500 px-1 text-[10px] font-medium text-white tabular-nums">
            Δ {(capture.visual.changedRatio * 100).toFixed(1)}%
          </span>
        ) : capture.isBaseline ? (
          <span className="absolute bottom-1 left-1 rounded bg-foreground/70 px-1 text-[10px] font-medium text-background">
            Baseline
          </span>
        ) : null}
      </div>
      <div className="flex items-center justify-between gap-1 px-0.5 text-xs">
        <span className="font-medium capitalize">{capture.viewport}</span>
        <span className="text-muted-foreground tabular-nums">{capture.width}px</span>
      </div>
    </button>
  );
}

/**
 * UI dashboard: every sampled page rendered at each viewport, findings counted on the thumbnails; a
 * capture opens full size with the affected elements outlined, next to its baseline and design.
 */
export function UiDashboard({ results }: { results: ModuleResultsDto }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const captures = useUiCaptures(results.testRunId);
  const openId = params.get('capture');
  const setOpen = (id: string | null) => {
    const next = new URLSearchParams(params);
    if (id) {
      next.set('capture', id);
    } else {
      next.delete('capture');
    }
    router.replace(`${pathname}?${next}`, { scroll: false });
  };
  const facts = results.facts.find((item) => item.kind === 'UI');
  const byPage = new Map<string, UiCaptureDto[]>();
  for (const capture of captures.data ?? []) {
    byPage.set(capture.pageUrl, [...(byPage.get(capture.pageUrl) ?? []), capture]);
  }

  return (
    <div className="space-y-6">
      {facts?.kind === 'UI' ? (
        <div
          className={`grid gap-3 sm:grid-cols-2 ${facts.design ? 'lg:grid-cols-5' : 'lg:grid-cols-4'}`}
        >
          <Stat label="Pages rendered" value={facts.pages} />
          <Stat label="Viewports" value={facts.viewports.join(' · ')} />
          <Stat label="Screenshots" value={facts.captures} />
          <Stat label="Failed to render" value={facts.failedCaptures} />
          {facts.design ? (
            <Stat
              label="Compared with the design"
              value={`${counted(facts.design.compared, 'screen')}, ${
                facts.design.differing === 0 ? 'none differs' : `${facts.design.differing} differ`
              }`}
            />
          ) : null}
        </div>
      ) : null}
      {facts?.kind === 'UI' && facts.aiUxReview ? (
        <UxReviewNote
          runId={results.testRunId}
          review={facts.aiUxReview}
          checks={results.executions}
        />
      ) : null}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-medium">Pages × viewports</h2>
          <ExportButton path={`/test-runs/${results.testRunId}/ui-captures/export`} />
        </div>
        {captures.isPending ? (
          <LoadingRows rows={4} />
        ) : captures.isError ? (
          <ErrorState error={captures.error} onRetry={() => void captures.refetch()} />
        ) : byPage.size === 0 ? (
          <p className="text-sm text-muted-foreground">No pages were rendered in this audit.</p>
        ) : (
          <div className="space-y-4">
            {[...byPage].map(([pageUrl, items]) => (
              <div key={pageUrl} className="space-y-2">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium break-all">{pathOf(pageUrl)}</span>
                  <Badge variant="outline">
                    {items[0]?.pageType.toLowerCase().replace('_', ' ')}
                  </Badge>
                </div>
                <div className="grid max-w-xl grid-cols-3 gap-2">
                  {items.map((capture) => (
                    <CaptureTile
                      key={capture.id}
                      testRunId={results.testRunId}
                      capture={capture}
                      onOpen={() => setOpen(capture.id)}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
      <ChecksByArea runId={results.testRunId} checks={results.executions} />
      <CaptureViewer
        testRunId={results.testRunId}
        projectId={results.projectId}
        captureId={openId}
        onClose={() => setOpen(null)}
      />
    </div>
  );
}
