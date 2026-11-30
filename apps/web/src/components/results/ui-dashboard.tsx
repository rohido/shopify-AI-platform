'use client';

import type { ModuleResultsDto, UiCaptureDto } from '@qa/core';
import { AlertTriangleIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { SeverityBadge } from '@/components/issues/issue-badges';
import { Badge } from '@/components/ui/badge';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { captureImageUrl, useUiCapture, useUiCaptures } from '@/lib/api/captures';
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
      aria-label={`${pathOf(capture.pageUrl)} at ${capture.viewport}: ${capture.findings} findings`}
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
      </div>
      <div className="flex items-center justify-between gap-1 px-0.5 text-xs">
        <span className="font-medium capitalize">{capture.viewport}</span>
        <span className="text-muted-foreground tabular-nums">{capture.width}px</span>
      </div>
    </button>
  );
}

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
  const { orgId } = useActiveOrg();
  const detail = useUiCapture(testRunId, captureId);
  const [selected, setSelected] = useState<number | null>(null);
  const findings = detail.data?.findings ?? [];
  const boxes = findings.flatMap((finding, index) =>
    finding.boxes.map((box) => ({ ...box, finding: index })),
  );
  const capture = detail.data?.capture;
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
              <AnnotatedScreenshot
                src={captureImageUrl(orgId, testRunId, capture.id, 'full')}
                width={capture.imageWidth}
                height={capture.imageHeight}
                boxes={boxes}
                highlight={
                  selected === null ? null : boxes.findIndex((box) => box.finding === selected)
                }
                alt={`Screenshot of ${pathOf(capture.pageUrl)} at ${capture.viewport}`}
                maxHeight={1200}
              />
            ) : (
              <p className="text-sm text-muted-foreground">
                {capture?.error ?? 'No screenshot was stored.'}
              </p>
            )}
          </div>
          <div className="space-y-2">
            <h3 className="text-sm font-medium">
              {findings.length === 0
                ? 'No UI findings on this page'
                : `${findings.length} findings`}
            </h3>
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
                    <div className="flex items-center gap-1.5">
                      <SeverityBadge severity={finding.severity} />
                      <span className="font-medium">{finding.title.split(' — ')[0]}</span>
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
      <section className="space-y-3">
        <h2 className="text-base font-medium">Pages × viewports</h2>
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
