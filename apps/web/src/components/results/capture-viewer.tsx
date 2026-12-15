'use client';

import type { UiCaptureDetailDto, UiCaptureDto, VisualReview, VisualVerdict } from '@qa/core';
import { AlertTriangleIcon, SparklesIcon } from 'lucide-react';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { ChoiceBar } from '@/components/common/choice-bar';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { AdviceBadge, SeverityBadge } from '@/components/issues/issue-badges';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { captureImageUrl, useAcceptBaseline, useUiCapture } from '@/lib/api/captures';
import { counted } from '@/lib/format';
import { errorMessage } from '@/lib/forms';
import { useActiveOrg } from '@/lib/org-context';
import { pathOf } from '@/lib/pages';
import {
  AnnotatedScreenshot,
  type Screenshot,
  type ScreenshotBox,
  ScreenshotOverlay,
  ScreenshotPair,
} from './annotated-screenshot';
import { DesignDifferences } from './design-differences';

const VERDICT: Record<
  VisualVerdict,
  { label: string; variant: 'destructive' | 'secondary' | 'outline' }
> = {
  LIKELY_DEFECT: { label: 'Looks broken', variant: 'destructive' },
  LIKELY_INTENDED: { label: 'Looks intended', variant: 'secondary' },
  UNCLEAR: { label: 'Unclear', variant: 'outline' },
};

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
        Read by {review.model}. Regions are outlined on the difference to the baseline.
      </p>
    </section>
  );
}

/** What a screenshot is shown next to, and how. */
type Against = 'page' | 'baseline' | 'design';
type View = 'pair' | 'overlay' | 'difference';

const VIEWS = [
  ['pair', 'Side by side'],
  ['overlay', 'Overlay'],
  ['difference', 'Difference'],
] as const satisfies readonly (readonly [View, string])[];
/** The pictures fit the screen and stay in sight while the lists next to them scroll. */
const MAX_HEIGHT = 'calc(100dvh - 8rem)';

/** What this capture can be compared with. */
const choicesOf = ({ visual, design }: UiCaptureDto): (readonly [Against, string])[] => [
  ['page', 'Page'],
  ...(visual ? [['baseline', 'Baseline'] as const] : []),
  ...(design && !design.problem ? [['design', 'Design'] as const] : []),
];

/** Elements of the design's differences, where the page or the design has them. */
const designBoxes = (
  design: NonNullable<UiCaptureDetailDto['design']>,
  side: 'box' | 'designBox',
): ScreenshotBox[] =>
  design.differences.flatMap(({ elements, changes }, group) =>
    elements.flatMap((element) => {
      const box = element[side];
      const label = `${element.label} ${changes.map(({ property }) => property).join(', ')}`;
      return box ? [{ ...box, label, group }] : [];
    }),
  );

function Pictures({
  testRunId,
  detail,
  against,
  view,
  finding,
  region,
  difference,
}: {
  testRunId: string;
  detail: UiCaptureDetailDto;
  against: Against;
  view: View;
  finding: number | null;
  region: number | null;
  difference: number | null;
}) {
  const { orgId } = useActiveOrg();
  const { capture, design } = detail;
  const url = (variant: Parameters<typeof captureImageUrl>[3]) =>
    captureImageUrl(orgId, testRunId, capture.id, variant);
  const name = `${pathOf(capture.pageUrl)} at ${capture.viewport}`;
  const size = { width: capture.imageWidth ?? 0, height: capture.imageHeight ?? 0 };
  const page: Screenshot = {
    ...size,
    src: url('full'),
    alt: `Screenshot of ${name}`,
    boxes: detail.findings.flatMap(({ boxes }, group) => boxes.map((box) => ({ ...box, group }))),
  };
  const before = capture.visual?.baselineSize;
  if (against === 'baseline' && capture.visual && before) {
    const regions = (capture.visual.review?.regions ?? []).map((each, index) => ({
      ...each,
      label: `Region ${index + 1}: ${each.change}`,
    }));
    if (view === 'difference') {
      return (
        <AnnotatedScreenshot
          src={url('diff')}
          // The comparison covers what both screenshots share.
          width={Math.min(size.width, before.width)}
          height={Math.min(size.height, before.height)}
          boxes={regions}
          highlight={region}
          alt={`Changes of ${name}`}
          maxHeight={MAX_HEIGHT}
        />
      );
    }
    const Compared = view === 'pair' ? ScreenshotPair : ScreenshotOverlay;
    return (
      <Compared
        page={{ ...page, boxes: regions }}
        other={{ ...before, src: url('baseline'), boxes: [], alt: 'Baseline' }}
        highlight={region}
        maxHeight={MAX_HEIGHT}
      />
    );
  }
  if (against === 'design' && design?.picture) {
    const marked = { ...page, boxes: designBoxes(design, 'box') };
    if (view === 'difference') {
      return (
        <AnnotatedScreenshot
          {...marked}
          src={url('design-diff')}
          highlight={difference}
          alt={`Differences between ${name} and its design`}
          maxHeight={MAX_HEIGHT}
        />
      );
    }
    const Compared = view === 'pair' ? ScreenshotPair : ScreenshotOverlay;
    const { width, height } = design.picture;
    return (
      <Compared
        page={marked}
        other={{
          width,
          height,
          src: url('design'),
          boxes: designBoxes(design, 'designBox'),
          alt: 'Design',
        }}
        highlight={difference}
        maxHeight={MAX_HEIGHT}
      />
    );
  }
  return against === 'design' && design ? (
    // The design's picture hasn't arrived, or its files are gone: its layers still tell.
    <AnnotatedScreenshot
      {...page}
      boxes={designBoxes(design, 'box')}
      highlight={difference}
      maxHeight={MAX_HEIGHT}
    />
  ) : (
    <AnnotatedScreenshot {...page} highlight={finding} maxHeight={MAX_HEIGHT} />
  );
}

/** Accepting a changed look makes it what later audits compare with. */
function AcceptBaseline({ testRunId, capture }: { testRunId: string; capture: UiCaptureDto }) {
  const accept = useAcceptBaseline(testRunId);
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={accept.isPending}
      onClick={async () => {
        try {
          await accept.mutateAsync(capture.id);
          toast.success('Accepted as the new baseline — the next audit compares against it');
        } catch (error) {
          toast.error(errorMessage(error));
        }
      }}
    >
      Accept as baseline
    </Button>
  );
}

/** What the checks found on a screenshot, and what the AI suggested besides (P12-04). */
function findingsHeading(findings: readonly { advisory: boolean }[]): string {
  const advice = findings.filter((finding) => finding.advisory).length;
  const found = findings.length - advice;
  const heading = found === 0 ? 'No UI findings on this page' : counted(found, 'finding');
  return advice === 0 ? heading : `${heading} · ${counted(advice, 'AI suggestion')}`;
}

function Viewer({
  testRunId,
  projectId,
  detail,
}: {
  testRunId: string;
  projectId: string;
  detail: UiCaptureDetailDto;
}) {
  const { can } = useActiveOrg();
  const { capture, design, findings } = detail;
  const [against, setAgainst] = useState<Against>('page');
  const [view, setView] = useState<View>('pair');
  const [finding, setFinding] = useState<number | null>(null);
  const [region, setRegion] = useState<number | null>(null);
  const [difference, setDifference] = useState<number | null>(null);
  const pictures = useRef<HTMLDivElement>(null);
  /** On a phone the pictures are above the lists: what was chosen should be seen. */
  const showPictures = () =>
    pictures.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  const { visual } = capture;
  const choices = choicesOf(capture);
  const views = VIEWS.filter(
    ([each]) => each !== 'difference' || against !== 'baseline' || visual?.hasDiff,
  );
  const hasPictures =
    against === 'baseline' || (against === 'design' && capture.design?.hasPicture);
  const changed = visual?.changedRatio ?? 0;
  return (
    <div className="grid gap-4 px-4 pb-6 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div ref={pictures} className="scroll-mt-4 lg:sticky lg:top-4 lg:self-start">
        {capture.hasScreenshot && capture.imageWidth && capture.imageHeight ? (
          <div className="space-y-2">
            {choices.length > 1 ? (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <ChoiceBar
                  label="Compare with"
                  options={choices}
                  value={against}
                  onChange={setAgainst}
                />
                {hasPictures ? (
                  <ChoiceBar label="Show as" options={views} value={view} onChange={setView} />
                ) : null}
                {against !== 'design' && visual ? (
                  <span className="text-muted-foreground">
                    {(changed * 100).toFixed(2)}% of pixels changed vs baseline
                  </span>
                ) : null}
                {can('MEMBER') && against !== 'design' && changed > 0 && !capture.isBaseline ? (
                  <AcceptBaseline testRunId={testRunId} capture={capture} />
                ) : null}
              </div>
            ) : null}
            {!visual && capture.isBaseline && against === 'page' ? (
              <p className="text-sm text-muted-foreground">
                This screenshot is the baseline for this page and viewport.
              </p>
            ) : null}
            <Pictures
              key={`${against} ${view}`}
              testRunId={testRunId}
              detail={detail}
              against={against}
              view={view}
              finding={finding}
              region={region}
              difference={difference}
            />
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {capture.error ?? 'No screenshot was stored.'}
          </p>
        )}
      </div>
      <div className="space-y-2">
        {design ? (
          <DesignDifferences
            comparison={design}
            selected={difference}
            onSelect={(index) => {
              setDifference(index);
              if (index !== null) {
                setAgainst('design');
                showPictures();
              }
            }}
          />
        ) : null}
        {visual?.review ? (
          <VisualReading
            review={visual.review}
            selected={region}
            onSelect={(index) => {
              setRegion(index);
              if (index !== null && visual.hasDiff) {
                setAgainst('baseline');
                setView('difference');
                showPictures();
              }
            }}
          />
        ) : null}
        <h3 className="text-sm font-medium">{findingsHeading(findings)}</h3>
        <ul className="space-y-2">
          {findings.map((each, index) => (
            <li key={each.issueId}>
              <button
                type="button"
                aria-pressed={finding === index}
                onClick={() => {
                  setFinding(finding === index ? null : index);
                  setAgainst('page');
                  if (finding !== index) {
                    showPictures();
                  }
                }}
                className={`w-full rounded-md p-2 text-left text-sm ring-1 transition ${
                  finding === index
                    ? 'bg-muted ring-foreground/30'
                    : 'ring-foreground/10 hover:bg-muted/50'
                }`}
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <SeverityBadge severity={each.severity} />
                  <span className="font-medium">{each.title.split(' — ')[0]}</span>
                  {each.advisory ? <AdviceBadge /> : null}
                </div>
                {each.detail ? (
                  <p className="mt-1 text-xs text-muted-foreground">{each.detail}</p>
                ) : null}
              </button>
              <Link
                href={`/projects/${projectId}/issues?issue=${each.issueId}`}
                className="mt-1 inline-block px-2 text-xs underline-offset-4 hover:underline"
              >
                Open issue
              </Link>
            </li>
          ))}
        </ul>
        {capture.consoleErrors > 0 || capture.failedRequests > 0 ? (
          <p className="flex items-start gap-1.5 rounded-md bg-muted/50 p-2 text-xs text-muted-foreground">
            <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
            {capture.consoleErrors} console errors · {capture.failedRequests} failed requests while
            loading
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** One page at one screen size: its screenshot with the findings, its baseline and its design. */
export function CaptureViewer({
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
  const detail = useUiCapture(testRunId, captureId);
  const capture = detail.data?.capture;
  const isCut =
    capture?.fullHeight && capture.imageHeight && capture.fullHeight > capture.imageHeight;
  return (
    <Sheet open={captureId !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-[min(90rem,94vw)]">
        <SheetHeader>
          <SheetTitle className="pr-6">
            {capture ? `${pathOf(capture.pageUrl)} · ${capture.viewport}` : 'Screenshot'}
          </SheetTitle>
          <SheetDescription>
            {capture
              ? `${capture.width}×${capture.height} viewport · page ${capture.fullHeight ?? '?'}px tall${
                  isCut ? ` (screenshot cut at ${capture.imageHeight}px)` : ''
                }`
              : null}
          </SheetDescription>
        </SheetHeader>
        {detail.isPending ? (
          <div className="px-4">
            <LoadingRows rows={6} />
          </div>
        ) : detail.isError ? (
          <div className="px-4">
            <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
          </div>
        ) : (
          <Viewer
            key={detail.data.capture.id}
            testRunId={testRunId}
            projectId={projectId}
            detail={detail.data}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}
