'use client';

import { uxImageUrl, uxVideoUrl } from '@/lib/api/ux';
import { useActiveOrg } from '@/lib/org-context';

export const UX_STATUS_TONE: Record<string, string> = {
  PASSED: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
  FAILED: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
  SKIPPED: 'bg-muted text-muted-foreground',
  ERRORED: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
};

export function UxStatusBadge({ status }: { status: string }) {
  return (
    <span
      className={`inline-block rounded px-1.5 py-0.5 text-xs font-medium ${UX_STATUS_TONE[status] ?? ''}`}
    >
      {status.toLowerCase()}
    </span>
  );
}

interface UxDetail {
  testRunId: string;
  resultId: string;
  preconditions: string;
  pageUrl: string | null;
  target: string | null;
  action: string;
  expected: string;
  actual: string;
  failureReason: string | null;
  durationMs: number;
  hasScreenshot: boolean;
  /** Absent on evidence recorded before P9-07. */
  hasVideo?: boolean;
  details: string[];
}

/** PRD §4.7 result model: what was done, what should have happened, what did. */
export function UxResultDetail({ result }: { result: UxDetail }) {
  const { orgId } = useActiveOrg();
  const rows: [string, string | null][] = [
    ['Preconditions', result.preconditions],
    ['Page', result.pageUrl],
    ['Target', result.target],
    ['Action', result.action],
    ['Expected', result.expected],
    ['Actual', result.actual],
    ['Failure reason', result.failureReason],
    ['Duration', `${(result.durationMs / 1000).toFixed(1)} s`],
  ];
  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_280px]">
      <div className="space-y-2">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          {rows
            .filter(([, value]) => value)
            .map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd
                  className={`break-words ${label === 'Actual' || label === 'Failure reason' ? 'font-medium' : ''}`}
                >
                  {value}
                </dd>
              </div>
            ))}
        </dl>
        {result.details.length > 0 ? (
          <ul className="max-h-48 space-y-0.5 overflow-y-auto rounded-md bg-muted/50 p-2 font-mono text-xs">
            {result.details.map((line) => (
              <li key={line} className="break-all">
                {line}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {result.hasScreenshot || result.hasVideo ? (
        <div className="space-y-3">
          {result.hasScreenshot ? (
            <a
              href={uxImageUrl(orgId, result.testRunId, result.resultId)}
              target="_blank"
              rel="noopener noreferrer"
            >
              {/* biome-ignore lint/performance/noImgElement: authenticated API image */}
              <img
                src={uxImageUrl(orgId, result.testRunId, result.resultId)}
                alt="Screenshot at the end of the test"
                loading="lazy"
                className="w-full rounded-md ring-1 ring-foreground/10"
              />
            </a>
          ) : null}
          {result.hasVideo ? (
            <figure className="space-y-1">
              {/* A silent screen recording: there is nothing to caption. */}
              {/* biome-ignore lint/a11y/useMediaCaption: no audio track */}
              <video
                src={uxVideoUrl(orgId, result.testRunId, result.resultId)}
                controls
                preload="metadata"
                className="w-full rounded-md ring-1 ring-foreground/10"
              />
              <figcaption className="text-xs text-muted-foreground">
                Recording of the journey up to the failure
              </figcaption>
            </figure>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
