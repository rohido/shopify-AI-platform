'use client';

import type { PageDetailDto } from '@qa/core';
import { ExternalLinkIcon } from 'lucide-react';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { Badge } from '@/components/ui/badge';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { usePage } from '@/lib/api/pages';
import { PAGE_TYPE_LABELS, pathOf, statusTone } from '@/lib/pages';
import { cn } from '@/lib/utils';
import { StructuredDataSection } from './structured-data-section';

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</h3>
      {children}
    </section>
  );
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[8rem_1fr] gap-2 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">
        {value ?? <span className="text-muted-foreground">—</span>}
      </dd>
    </div>
  );
}

function Detail({ page }: { page: PageDetailDto }) {
  const meta = page.snapshot?.metadata;
  const brokenLinks = page.outboundLinks.filter(
    (link) => link.httpStatus !== null && link.httpStatus >= 400,
  );
  const imagesWithoutAlt = page.assets.filter(
    (asset) => asset.assetType === 'IMAGE' && asset.altText === null,
  );
  return (
    <div className="space-y-6 px-4 pb-8">
      <Section title="Overview">
        <dl className="space-y-1.5">
          <Fact
            label="Status"
            value={
              <Badge className={statusTone(page.httpStatus)}>
                {page.httpStatus ?? 'No response'}
              </Badge>
            }
          />
          <Fact label="Type" value={PAGE_TYPE_LABELS[page.pageType]} />
          <Fact label="Indexable" value={page.isIndexable ? 'Yes' : 'No'} />
          <Fact
            label="Found via"
            value={`${page.discoveredVia.toLowerCase()}${page.inSitemap ? ' · in sitemap' : ''}`}
          />
          <Fact label="Depth" value={page.depth} />
          <Fact
            label="Response time"
            value={page.responseTimeMs !== null ? `${page.responseTimeMs} ms` : null}
          />
          <Fact label="Canonical" value={page.canonicalUrl ? pathOf(page.canonicalUrl) : null} />
          {page.error ? (
            <Fact label="Error" value={<span className="text-destructive">{page.error}</span>} />
          ) : null}
        </dl>
      </Section>

      {meta && meta.redirects.length > 0 ? (
        <Section
          title={`Redirect chain${meta.redirectError ? ` (${meta.redirectError.toLowerCase().replace('_', ' ')})` : ''}`}
        >
          <ol className="space-y-1 text-sm">
            {meta.redirects.map((hop) => (
              <li key={`${hop.url}-${hop.status}`} className="flex gap-2">
                <Badge variant="outline">{hop.status}</Badge>
                <span className="truncate">
                  {pathOf(hop.url)} → {pathOf(hop.location)}
                </span>
              </li>
            ))}
          </ol>
        </Section>
      ) : null}

      {meta ? (
        <Section title="Head">
          <dl className="space-y-1.5">
            <Fact label="Title" value={meta.title} />
            <Fact label="Meta description" value={meta.metaDescription} />
            <Fact label="Robots" value={meta.metaRobots ?? meta.headers['x-robots-tag'] ?? null} />
            <Fact label="Language" value={meta.htmlLang} />
            {meta.structuredData ? null : (
              // Snapshots from before P7-01 only carry this JSON-LD summary.
              <Fact
                label="Structured data"
                value={
                  meta.jsonLd.length > 0
                    ? meta.jsonLd
                        .map((b) => (b.valid ? (b.type ?? 'unknown') : 'invalid JSON'))
                        .join(', ')
                    : null
                }
              />
            )}
            <Fact label="Words" value={meta.wordCount} />
          </dl>
        </Section>
      ) : null}

      {meta?.structuredData ? (
        <Section title="Structured data">
          <StructuredDataSection data={meta.structuredData} />
        </Section>
      ) : null}

      {meta && meta.headings.length > 0 ? (
        <Section title="Headings">
          <ul className="space-y-1 text-sm">
            {meta.headings.slice(0, 30).map((heading, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: headings can repeat; order is stable
              <li key={index} style={{ paddingLeft: `${(heading.level - 1) * 12}px` }}>
                <span className="mr-2 text-xs text-muted-foreground">H{heading.level}</span>
                {heading.text || <span className="text-destructive">(empty)</span>}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <Section title={`Links (${page.outboundLinks.length} out · ${page.inboundLinkCount} in)`}>
        {brokenLinks.length > 0 ? (
          <p className="text-sm text-destructive">{brokenLinks.length} broken link(s)</p>
        ) : null}
        <ul className="max-h-64 space-y-1 overflow-y-auto text-sm">
          {page.outboundLinks.slice(0, 200).map((link, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the same URL can be linked twice
            <li key={index} className="flex items-center gap-2">
              <Badge className={cn('shrink-0', statusTone(link.httpStatus))}>
                {link.httpStatus ?? (link.checkError ? 'err' : '–')}
              </Badge>
              <span className="truncate" title={link.destinationUrl}>
                {link.isInternal ? pathOf(link.destinationUrl) : link.destinationUrl}
              </span>
              {link.nofollow ? <Badge variant="outline">nofollow</Badge> : null}
            </li>
          ))}
        </ul>
      </Section>

      <Section title={`Assets (${page.assets.length})`}>
        <p className="text-sm text-muted-foreground">
          {page.assets.filter((a) => a.assetType === 'IMAGE').length} images (
          {imagesWithoutAlt.length} without alt) ·{' '}
          {page.assets.filter((a) => a.assetType === 'SCRIPT').length} scripts ·{' '}
          {page.assets.filter((a) => a.assetType === 'STYLESHEET').length} stylesheets
        </p>
      </Section>
    </div>
  );
}

export function PageDetailSheet({
  projectId,
  pageId,
  onClose,
}: {
  projectId: string;
  pageId: string | null;
  onClose: () => void;
}) {
  const page = usePage(projectId, pageId);
  return (
    <Sheet open={pageId !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        <SheetHeader>
          <SheetTitle className="truncate pr-6">
            {page.data ? pathOf(page.data.url) : 'Page'}
          </SheetTitle>
          <SheetDescription className="truncate">
            {page.data ? (
              <a
                href={page.data.finalUrl ?? page.data.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 underline-offset-4 hover:underline"
              >
                {page.data.title ?? 'Open page'} <ExternalLinkIcon className="size-3" />
              </a>
            ) : null}
          </SheetDescription>
        </SheetHeader>
        {page.isPending ? (
          <div className="px-4">
            <LoadingRows rows={5} />
          </div>
        ) : page.isError ? (
          <div className="px-4">
            <ErrorState error={page.error} onRetry={() => void page.refetch()} />
          </div>
        ) : (
          <Detail page={page.data} />
        )}
      </SheetContent>
    </Sheet>
  );
}
