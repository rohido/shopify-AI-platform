'use client';

import {
  DESIGNED_PAGE_TYPES,
  type DesignedPageType,
  type DesignReferenceDto,
  type NamedViewport,
  type ProjectDesignDto,
  screenOfDesign,
} from '@qa/core';
import { ImageIcon, LayoutTemplateIcon, SparklesIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import {
  type DesignReferenceChange,
  referenceImageUrl,
  useChangeDesignReference,
} from '@/lib/api/design';
import { usePages } from '@/lib/api/pages';
import { errorMessage } from '@/lib/forms';
import { useActiveOrg } from '@/lib/org-context';
import { PAGE_TYPE_LABELS } from '@/lib/pages';
import { ChooseDesignDialog } from './choose-design-dialog';

/** Shown from the start; the others appear when asked for, or once they have a design. */
const FIRST_TYPES: readonly DesignedPageType[] = ['HOME', 'COLLECTION', 'PRODUCT', 'CART'];
/** Known pages offered to choose the compared one from. */
const OFFERED_PAGES = 50;

function useApply(projectId: string) {
  const change = useChangeDesignReference(projectId);
  return {
    pending: change.isPending,
    apply: (input: DesignReferenceChange, done: string) =>
      change.mutate(input, {
        onSuccess: () => toast.success(done),
        onError: (error) => toast.error(errorMessage(error)),
      }),
  };
}

/** What one kind of page looks like at one screen size, or the way to say it. */
function Place({
  projectId,
  pageType,
  viewport,
  design,
  editable,
}: {
  projectId: string;
  pageType: DesignedPageType;
  viewport: NamedViewport;
  design: ProjectDesignDto;
  editable: boolean;
}) {
  const { orgId } = useActiveOrg();
  const { apply, pending } = useApply(projectId);
  const here = (each: { pageType: string; viewport: string }) =>
    each.pageType === pageType && each.viewport === viewport.name;
  const reference: DesignReferenceDto | undefined = design.references.find(here);
  const suggestion = design.suggestions.find(here);
  const suggested = design.files
    .flatMap((file) => file.frames)
    .find(({ id }) => id === suggestion?.frameId);
  const place = { pageType, viewport: viewport.name };
  const choose = (label: string) => (
    <ChooseDesignDialog
      projectId={projectId}
      pageType={pageType}
      viewport={viewport}
      files={design.files}
      trigger={
        <Button size="xs" variant="outline" aria-label={`${label}: ${place.viewport}`}>
          {label}
        </Button>
      }
    />
  );

  return (
    <div className="flex min-w-0 gap-3 rounded-lg border p-2">
      <div className="flex h-20 w-14 shrink-0 items-center justify-center overflow-hidden rounded border bg-muted text-muted-foreground">
        {reference?.hasImage ? (
          // biome-ignore lint/performance/noImgElement: authenticated API image, not a static asset
          <img
            src={referenceImageUrl(orgId, projectId, reference.id, 'thumb')}
            alt=""
            loading="lazy"
            className="size-full object-cover object-top"
          />
        ) : (
          <ImageIcon className="size-4" />
        )}
      </div>
      <div className="grid min-w-0 flex-1 content-between gap-1 text-sm">
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">
            {viewport.name} · {viewport.width} px
          </p>
          {reference ? (
            <>
              <p className="truncate font-medium" title={reference.name}>
                {reference.name}
              </p>
              <p className="text-xs text-muted-foreground">
                {reference.source.kind === 'FRAME' ? 'Frame' : 'Screenshot'} · {reference.width} ×{' '}
                {reference.height}
                {reference.hasImage ? '' : ' · picture on its way'}
              </p>
              {reference.source.kind === 'FRAME' &&
              screenOfDesign(viewport, reference).width !== viewport.width ? (
                <p className="text-xs text-muted-foreground">
                  Audits look at this page {Math.round(reference.width)} px wide too
                </p>
              ) : null}
            </>
          ) : suggested ? (
            <p className="truncate" title={suggested.name}>
              {suggested.name}?
            </p>
          ) : (
            <p className="text-muted-foreground">No design</p>
          )}
        </div>
        {editable ? (
          <div className="flex flex-wrap gap-1">
            {reference ? (
              <>
                {choose('Change')}
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={pending}
                  aria-label={`Remove: ${place.viewport}`}
                  onClick={() => apply({ kind: 'REMOVE', ...place }, 'Design removed')}
                >
                  Remove
                </Button>
              </>
            ) : (
              <>
                {suggested ? (
                  <Button
                    size="xs"
                    disabled={pending}
                    onClick={() =>
                      apply(
                        { kind: 'FRAME', ...place, frameId: suggested.id },
                        `${suggested.name} chosen`,
                      )
                    }
                  >
                    Yes, use it
                  </Button>
                ) : null}
                {choose(suggested ? 'Another' : 'Choose')}
              </>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Which page of its kind is compared: the first an audit visits, or one the design really shows. */
function ComparedPage({
  projectId,
  pageType,
  pageUrl,
}: {
  projectId: string;
  pageType: DesignedPageType;
  pageUrl: string | null;
}) {
  const id = useId();
  const { apply, pending } = useApply(projectId);
  const [value, setValue] = useState(pageUrl ?? '');
  const pages = usePages(projectId, { type: pageType, page: 1, pageSize: OFFERED_PAGES });
  const label = PAGE_TYPE_LABELS[pageType].toLowerCase();

  return (
    <form
      className="flex flex-wrap items-center gap-2 text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        const next = value.trim() || null;
        apply(
          { kind: 'PAGE', pageType, pageUrl: next },
          next ? 'This page is compared from now on' : 'Back to the first page of this kind',
        );
      }}
    >
      <label htmlFor={id} className="text-muted-foreground">
        Compared page
      </label>
      <Input
        id={id}
        list={`${id}-pages`}
        inputMode="url"
        className="h-8 min-w-56 flex-1"
        placeholder={`The first ${label} page an audit visits`}
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
      <datalist id={`${id}-pages`}>
        {pages.data?.items.map((page) => (
          <option key={page.id} value={page.url}>
            {page.title ?? ''}
          </option>
        ))}
      </datalist>
      <Button
        type="submit"
        size="sm"
        variant="outline"
        disabled={pending || value.trim() === (pageUrl ?? '')}
      >
        Save
      </Button>
    </form>
  );
}

/** Design per kind of page and screen size (P10-02): audits compare the store with it. */
export function DesignReferencesCard({
  projectId,
  design,
  editable,
}: {
  projectId: string;
  design: ProjectDesignDto;
  editable: boolean;
}) {
  const { references, suggestions, viewports } = design;
  const { apply, pending } = useApply(projectId);
  const [all, setAll] = useState(false);
  const inUse = new Set([...references, ...suggestions].map(({ pageType }) => pageType));
  const types = DESIGNED_PAGE_TYPES.filter(
    (type) => all || FIRST_TYPES.includes(type) || inUse.has(type),
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <LayoutTemplateIcon className="size-4" />
          What the store is compared with
        </CardTitle>
        <CardDescription>
          One design per kind of page and screen size. UI audits then show where the store differs
          from it.
        </CardDescription>
        {editable && suggestions.length > 0 ? (
          <CardAction>
            <Button
              size="sm"
              disabled={pending}
              onClick={() =>
                apply(
                  { kind: 'SUGGESTIONS' },
                  `${suggestions.length} ${suggestions.length === 1 ? 'design' : 'designs'} chosen`,
                )
              }
            >
              {pending ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <SparklesIcon data-icon="inline-start" />
              )}
              Use{' '}
              {suggestions.length === 1
                ? 'the suggestion'
                : `all ${suggestions.length} suggestions`}
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-6">
        {types.map((pageType) => {
          const own = references.filter((reference) => reference.pageType === pageType);
          const [first] = own;
          return (
            <section key={pageType} className="space-y-2">
              <h3 className="font-medium">{PAGE_TYPE_LABELS[pageType]}</h3>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {viewports.map((viewport) => (
                  <Place
                    key={viewport.name}
                    projectId={projectId}
                    pageType={pageType}
                    viewport={viewport}
                    design={design}
                    editable={editable}
                  />
                ))}
              </div>
              {/* Home and cart exist once; there is nothing to choose. */}
              {first && editable && pageType !== 'HOME' && pageType !== 'CART' ? (
                <ComparedPage
                  key={first.pageUrl}
                  projectId={projectId}
                  pageType={pageType}
                  pageUrl={first.pageUrl}
                />
              ) : first?.pageUrl ? (
                <p className="text-sm break-all text-muted-foreground">
                  Compared page: {first.pageUrl}
                </p>
              ) : null}
            </section>
          );
        })}
        {types.length < DESIGNED_PAGE_TYPES.length && editable ? (
          <Button variant="ghost" size="sm" onClick={() => setAll(true)}>
            Show more kinds of pages
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}
