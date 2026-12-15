'use client';

import type { EvidenceItem } from '@qa/core';
import { ArrowRightIcon, ExternalLinkIcon } from 'lucide-react';
import { AnnotatedScreenshot } from '@/components/results/annotated-screenshot';
import { UxResultDetail, UxStatusBadge } from '@/components/results/ux-result-detail';
import { captureImageUrl } from '@/lib/api/captures';
import { useActiveOrg } from '@/lib/org-context';

function Label({ children }: { children: React.ReactNode }) {
  return <div className="text-xs font-medium text-muted-foreground">{children}</div>;
}

function More({ shown, total }: { shown: number; total?: number }) {
  return total && total > shown ? (
    <p className="text-xs text-muted-foreground">
      Showing {shown} of {total}
    </p>
  ) : null;
}

const isWebUrl = (value: string) => /^https?:\/\//i.test(value);

function ExternalLink({ url }: { url: string }) {
  return isWebUrl(url) ? (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="inline-flex max-w-full items-center gap-1 break-all underline-offset-4 hover:underline"
    >
      {url}
      <ExternalLinkIcon className="size-3 shrink-0" aria-hidden />
    </a>
  ) : (
    <span className="break-all">{url}</span>
  );
}

function ScreenshotEvidence({ item }: { item: Extract<EvidenceItem, { kind: 'screenshot' }> }) {
  const { orgId } = useActiveOrg();
  return (
    <div className="space-y-1">
      <Label>Screenshot · {item.label}</Label>
      <AnnotatedScreenshot
        src={captureImageUrl(orgId, item.testRunId, item.captureId, 'full')}
        width={item.width}
        height={item.height}
        boxes={item.boxes}
        alt={`Screenshot (${item.label})`}
        maxHeight={480}
      />
    </div>
  );
}

/** Full-page pictures next to each other; each opens in full. */
function Panes({
  title,
  panes,
}: {
  title: React.ReactNode;
  panes: readonly (readonly [label: string, src: string])[];
}) {
  return (
    <div className="space-y-1">
      <Label>{title}</Label>
      <div className="grid grid-cols-3 gap-2">
        {panes.map(([label, src]) => (
          <a
            key={label}
            href={src}
            target="_blank"
            rel="noopener noreferrer"
            className="space-y-0.5"
          >
            <div className="max-h-64 overflow-hidden rounded ring-1 ring-foreground/10">
              {/* biome-ignore lint/performance/noImgElement: authenticated API image */}
              <img src={src} alt={`${label} screenshot`} loading="lazy" className="w-full" />
            </div>
            <span className="text-xs text-muted-foreground">{label}</span>
          </a>
        ))}
      </div>
    </div>
  );
}

function VisualDiffEvidence({
  item,
}: {
  item: Extract<EvidenceItem, { kind: 'visual_diff' | 'design_diff' }>;
}) {
  const { orgId } = useActiveOrg();
  const url = (variant: Parameters<typeof captureImageUrl>[3]) =>
    captureImageUrl(orgId, item.testRunId, item.captureId, variant);
  const share = `${(item.changedRatio * 100).toFixed(2)}% of pixels`;
  return item.kind === 'visual_diff' ? (
    <Panes
      title={`Visual change · ${item.label} · ${share}`}
      panes={[
        ['Baseline', url('baseline')],
        ['Current', url('full')],
        ['Diff', url('diff')],
      ]}
    />
  ) : (
    <Panes
      title={`Page and design · ${item.label} · ${share} differ`}
      panes={[
        ['Design', url('design')],
        ['Page', url('full')],
        ['Difference', url('design-diff')],
      ]}
    />
  );
}

function Item({ item }: { item: EvidenceItem }) {
  switch (item.kind) {
    case 'text':
      return (
        <div>
          <Label>{item.label}</Label>
          <p className="text-sm break-words">
            {item.value || <em className="text-muted-foreground">(empty)</em>}
          </p>
        </div>
      );
    case 'url':
      return (
        <div>
          <Label>{item.label}</Label>
          <p className="text-sm">
            <ExternalLink url={item.url} />
          </p>
        </div>
      );
    case 'code':
      return (
        <div>
          <Label>{item.label}</Label>
          <pre className="mt-1 overflow-x-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap">
            {item.code}
          </pre>
        </div>
      );
    case 'list':
      return (
        <div className="space-y-1">
          <Label>{item.label}</Label>
          <ul className="space-y-0.5 text-sm">
            {item.items.map((entry) => (
              <li key={entry} className="break-all">
                {isWebUrl(entry) ? <ExternalLink url={entry} /> : entry}
              </li>
            ))}
          </ul>
          <More shown={item.items.length} total={item.total} />
        </div>
      );
    case 'redirects':
      return (
        <div className="space-y-1">
          <Label>{item.label}</Label>
          <ol className="space-y-1 text-sm">
            {item.hops.map((hop) => (
              <li
                key={`${hop.url}-${hop.status}`}
                className="flex flex-wrap items-center gap-1.5 break-all"
              >
                <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
                  {hop.status}
                </span>
                <span>{hop.url}</span>
                <ArrowRightIcon className="size-3 text-muted-foreground" aria-hidden />
                <span className="text-muted-foreground">{hop.location}</span>
              </li>
            ))}
          </ol>
        </div>
      );
    case 'screenshot':
      return <ScreenshotEvidence item={item} />;
    case 'visual_diff':
    case 'design_diff':
      return <VisualDiffEvidence item={item} />;
    case 'ux_test':
      return (
        <div className="space-y-1">
          <Label>
            Test · {item.label} · <UxStatusBadge status={item.status} />
          </Label>
          <UxResultDetail result={item} />
        </div>
      );
    case 'record':
      return (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label>
              {item.label} · <span className="font-normal">{item.source}</span>
            </Label>
            {item.adminUrl ? (
              <a
                href={item.adminUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium underline-offset-4 hover:underline"
              >
                Open in Shopify admin
                <ExternalLinkIcon className="size-3" aria-hidden />
              </a>
            ) : null}
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 rounded-md bg-muted/40 p-2 text-sm">
            {item.fields.map((field) => (
              <div key={field.name} className="contents">
                <dt className="text-muted-foreground">{field.name}</dt>
                <dd className="break-all">{field.value}</dd>
              </div>
            ))}
            <dt className="text-muted-foreground">ID</dt>
            <dd className="font-mono text-xs break-all">{item.externalId}</dd>
          </dl>
        </div>
      );
    case 'table':
      return (
        <div className="space-y-1">
          <Label>{item.label}</Label>
          <div className="overflow-x-auto rounded-md ring-1 ring-foreground/10">
            <table className="w-full text-left text-sm">
              <thead className="bg-muted/50 text-xs text-muted-foreground">
                <tr>
                  {item.columns.map((column) => (
                    <th key={column} scope="col" className="px-2 py-1.5 font-medium">
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y">
                {item.rows.map((row) => (
                  <tr key={row.join('|')}>
                    {row.map((cell, index) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: cells have no identity beyond position
                      <td key={index} className="px-2 py-1.5 break-all">
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <More shown={item.rows.length} total={item.total} />
        </div>
      );
  }
}

/** Renders any rule's evidence from the closed EvidenceItem set (no rule-specific UI code). */
export function EvidenceView({ items }: { items: readonly EvidenceItem[] }) {
  if (items.length === 0) {
    return <p className="text-sm text-muted-foreground">No extra evidence recorded.</p>;
  }
  return (
    <div className="space-y-3">
      {items.map((item, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: evidence order is fixed per occurrence
        <Item key={index} item={item} />
      ))}
    </div>
  );
}
