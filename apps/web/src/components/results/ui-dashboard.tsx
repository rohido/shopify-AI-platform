'use client';

import type {
  ModuleResultsDto,
  UiCaptureDto,
  UiFacts,
  VisualReview,
  VisualVerdict,
} from '@qa/core';
import { AlertTriangleIcon, SparklesIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { ExportButton } from '@/components/common/export-button';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { AdviceBadge, SeverityBadge } from '@/components/issues/issue-badges';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { unreviewedReason } from '@/lib/ai';
import {
  captureImageUrl,
  useAcceptBaseline,
  useUiCapture,
  useUiCaptures,
} from '@/lib/api/captures';
import { errorMessage } from '@/lib/forms';
import { useActiveOrg } from '@/lib/org-context';
import { pathOf } from '@/lib/pages';
import { AnnotatedScreenshot } from './annotated-screenshot';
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

const VERDICT: Record<
  VisualVerdict,
  { label: string; variant: 'destructive' | 'secondary' | 'outline' }
> = {
  LIKELY_DEFECT: { label: 'Looks broken', variant: 'destructive' },
  LIKELY_INTENDED: { label: 'Looks intended', variant: 'secondary' },
  UNCLEAR: { label: 'Unclear', variant: 'outline' },
};

const looksBroken = (review: VisualReview | null | undefined) =>
  review?.regions.some((region) => region.verdict === 'LIKELY_DEFECT') ?? false;

/**
 * The AI's reading of a visual change (P12-03, D-070): what changed in each region it saw and
 * whether that looks broken or intended. Advisory: the pixel comparison decides the finding.
 */
function VisualReading({
  review,
  selected,
  onSelect,
}: {
  review: VisualReview;
  selected: number | null;
  onSelect: (index: number | null) => void;
}) {
  return (
    <section className="space-y-2 rounded-md bg-muted/40 p-2 ring-1 ring-foreground/10">
      <h3 className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
        <SparklesIcon className="size-3.5" />
        AI reading of the change
        <Badge variant="outline">advisory</Badge>
      </h3>
      <p className="text-sm">{review.summary}</p>
      <ol className="space-y-1.5">
        {review.regions.map((region, index) => (
          <li key={`${region.x}-${region.y}`}>
            <button
              type="button"
              aria-pressed={selected === index}
              onClick={() => onSelect(selected === index ? null : index)}
              className={`w-full rounded-md p-2 text-left text-sm ring-1 transition ${
                selected === index
                  ? 'bg-background ring-foreground/30'
                  : 'ring-foreground/10 hover:bg-background/60'
              }`}
            >
              <span className="flex flex-wrap items-center gap-1.5">
                <span className="font-medium tabular-nums">Region {index + 1}</span>
                <Badge variant={VERDICT[region.verdict].variant}>
                  {VERDICT[region.verdict].label}
                </Badge>
              </span>
              <span className="mt-1 block">{region.change}</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">{region.reason}</span>
            </button>
          </li>
        ))}
      </ol>
      <p className="text-xs text-muted-foreground">
        Read by {review.model}. Regions are outlined in the Diff view.
      </p>
    </section>
  );
}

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

const count = (value: number, one: string) => `${value} ${value === 1 ? one : `${one}s`}`;

/** What the checks found on a screenshot, and what the AI suggested besides (P12-04). */
function findingsHeading(findings: readonly { advisory: boolean }[]): string {
  const advice = findings.filter((finding) => finding.advisory).length;
  const found = findings.length - advice;
  const heading = found === 0 ? 'No UI findings on this page' : count(found, 'finding');
  return advice === 0 ? heading : `${heading} · ${count(advice, 'AI suggestion')}`;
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
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group space-y-1 rounded-lg p-1 text-left ring-1 ring-foreground/10 transition hover:ring-foreground/30 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
      aria-label={`${pathOf(capture.pageUrl)} at ${capture.viewport}: ${count(capture.findings, 'finding')}${
        looksBroken(capture.visual?.review) ? ', the AI reads the change as broken' : ''
      }`}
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

const VIEW_MODES = [
  ['full', 'Current'],
  ['baseline', 'Baseline'],
  ['diff', 'Diff'],
] as const;

function CaptureViewer({
  testRunId,
  projectId,
  captureId,
  onClose,
}: {
  testRunId: string;
  projectId: string;
  captureId: string | null;
  onClose: () => void;
}) {
  const { orgId, can } = useActiveOrg();
  const detail = useUiCapture(testRunId, captureId);
  const accept = useAcceptBaseline(testRunId);
  const [selected, setSelected] = useState<number | null>(null);
  const [region, setRegion] = useState<number | null>(null);
  const [mode, setMode] = useState<'full' | 'baseline' | 'diff'>('full');
  const findings = detail.data?.findings ?? [];
  const boxes = findings.flatMap((finding, index) =>
    finding.boxes.map((box) => ({ ...box, finding: index })),
  );
  const capture = detail.data?.capture;
  const review = capture?.visual?.review ?? null;
  // The baseline keeps its own size; the diff covers what both screenshots share.
  const baselineSize = capture?.visual?.baselineSize ?? null;
  const shown =
    mode === 'full' || !capture?.imageWidth || !capture.imageHeight || !baselineSize
      ? { width: capture?.imageWidth ?? 0, height: capture?.imageHeight ?? 0 }
      : mode === 'baseline'
        ? baselineSize
        : {
            width: Math.min(capture.imageWidth, baselineSize.width),
            height: Math.min(capture.imageHeight, baselineSize.height),
          };
  const regionBoxes = (review?.regions ?? []).map((entry, index) => ({
    x: entry.x,
    y: entry.y,
    width: entry.width,
    height: entry.height,
    label: `Region ${index + 1}: ${entry.change}`,
  }));
  return (
    <Sheet open={captureId !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full overflow-y-auto data-[side=right]:sm:max-w-5xl">
        <SheetHeader>
          <SheetTitle className="pr-6">
            {capture ? `${pathOf(capture.pageUrl)} · ${capture.viewport}` : 'Screenshot'}
          </SheetTitle>
          <SheetDescription>
            {capture
              ? `${capture.width}×${capture.height} viewport · page ${capture.fullHeight ?? '?'}px tall${
                  capture.fullHeight &&
                  capture.imageHeight &&
                  capture.fullHeight > capture.imageHeight
                    ? ` (screenshot cut at ${capture.imageHeight}px)`
                    : ''
                }`
              : null}
          </SheetDescription>
        </SheetHeader>
        <div className="grid gap-4 px-4 pb-6 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div>
            {detail.isPending ? (
              <LoadingRows rows={6} />
            ) : detail.isError ? (
              <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
            ) : capture?.hasScreenshot && capture.imageWidth && capture.imageHeight ? (
              <div className="space-y-2">
                {capture.visual ? (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <fieldset
                      className="inline-flex rounded-md ring-1 ring-foreground/15"
                      aria-label="Screenshot view"
                    >
                      {VIEW_MODES.filter(
                        ([value]) => value !== 'diff' || capture.visual?.hasDiff,
                      ).map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={mode === value}
                          onClick={() => setMode(value)}
                          className={`px-3 py-1.5 first:rounded-l-md last:rounded-r-md ${mode === value ? 'bg-foreground text-background' : 'hover:bg-muted'}`}
                        >
                          {label}
                        </button>
                      ))}
                    </fieldset>
                    <span className="text-muted-foreground">
                      {(capture.visual.changedRatio * 100).toFixed(2)}% of pixels changed vs
                      baseline
                    </span>
                    {can('MEMBER') && capture.visual.changedRatio > 0 && !capture.isBaseline ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={accept.isPending}
                        onClick={async () => {
                          try {
                            await accept.mutateAsync(capture.id);
                            toast.success(
                              'Accepted as the new baseline — the next audit compares against it',
                            );
                          } catch (error) {
                            toast.error(errorMessage(error));
                          }
                        }}
                      >
                        Accept as baseline
                      </Button>
                    ) : null}
                  </div>
                ) : capture.isBaseline ? (
                  <p className="text-sm text-muted-foreground">
                    This screenshot is the baseline for this page and viewport.
                  </p>
                ) : null}
                <AnnotatedScreenshot
                  key={mode}
                  src={captureImageUrl(orgId, testRunId, capture.id, mode)}
                  width={shown.width}
                  height={shown.height}
                  boxes={mode === 'full' ? boxes : mode === 'diff' ? regionBoxes : []}
                  highlight={
                    mode === 'diff'
                      ? region
                      : selected === null
                        ? null
                        : boxes.findIndex((box) => box.finding === selected)
                  }
                  alt={`Screenshot of ${pathOf(capture.pageUrl)} at ${capture.viewport}`}
                  maxHeight={1200}
                />
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                {capture?.error ?? 'No screenshot was stored.'}
              </p>
            )}
          </div>
          <div className="space-y-2">
            {review ? (
              <VisualReading
                review={review}
                selected={region}
                onSelect={(index) => {
                  setRegion(index);
                  if (index !== null && capture?.visual?.hasDiff) {
                    setMode('diff');
                  }
                }}
              />
            ) : null}
            <h3 className="text-sm font-medium">{findingsHeading(findings)}</h3>
            <ul className="space-y-2">
              {findings.map((finding, index) => (
                <li key={finding.issueId}>
                  <button
                    type="button"
                    onClick={() => setSelected(selected === index ? null : index)}
                    className={`w-full rounded-md p-2 text-left text-sm ring-1 transition ${
                      selected === index
                        ? 'bg-muted ring-foreground/30'
                        : 'ring-foreground/10 hover:bg-muted/50'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <SeverityBadge severity={finding.severity} />
                      <span className="font-medium">{finding.title.split(' — ')[0]}</span>
                      {finding.advisory ? <AdviceBadge /> : null}
                    </div>
                    {finding.detail ? (
                      <p className="mt-1 text-xs text-muted-foreground">{finding.detail}</p>
                    ) : null}
                  </button>
                  <Link
                    href={`/projects/${projectId}/issues?issue=${finding.issueId}`}
                    className="mt-1 inline-block px-2 text-xs underline-offset-4 hover:underline"
                  >
                    Open issue
                  </Link>
                </li>
              ))}
            </ul>
            {capture && (capture.consoleErrors > 0 || capture.failedRequests > 0) ? (
              <p className="flex items-start gap-1.5 rounded-md bg-muted/50 p-2 text-xs text-muted-foreground">
                <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
                {capture.consoleErrors} console errors · {capture.failedRequests} failed requests
                while loading
              </p>
            ) : null}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/**
 * UI Basic dashboard (P5): every sampled page rendered at each viewport, findings counted on the
 * thumbnails; a capture opens full size with the affected elements outlined.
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
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Pages rendered" value={facts.pages} />
          <Stat label="Viewports" value={facts.viewports.join(' · ')} />
          <Stat label="Screenshots" value={facts.captures} />
          <Stat label="Failed to render" value={facts.failedCaptures} />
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
