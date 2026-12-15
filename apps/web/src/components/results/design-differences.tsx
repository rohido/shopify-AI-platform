'use client';

import { type DesignAspect, type DesignComparison, nameDifference } from '@qa/core';
import { ArrowRightIcon, LayoutTemplateIcon } from 'lucide-react';

const ASPECTS: Record<DesignAspect, string> = {
  MISSING: 'Missing or worded differently',
  TYPOGRAPHY: 'Text styles',
  COLORS: 'Colors',
  BOXES: 'Buttons and boxes',
  PLACEMENT: 'Placement and order',
  PICTURES: 'Pictures',
  ADDITIONAL: 'Not in the design',
  SCREENSHOT: 'The picture as a whole',
};
const COLOR = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;

function Value({ children }: { children: string }) {
  return (
    <span className="inline-flex items-center gap-1 break-words">
      {COLOR.test(children) ? (
        <span
          aria-hidden
          className="size-3 shrink-0 rounded-sm ring-1 ring-foreground/30"
          style={{ backgroundColor: children }}
        />
      ) : null}
      {children}
    </span>
  );
}

/**
 * Where a page differs from its reference design (P10-03): one entry per way of differing, with
 * the design's value and the page's. Selecting one marks its elements on the screenshots.
 */
export function DesignDifferences({
  comparison,
  selected,
  onSelect,
}: {
  comparison: DesignComparison;
  selected: number | null;
  onSelect: (index: number | null) => void;
}) {
  const { reference, texts, alike, problem, picture } = comparison;
  const differences = comparison.differences.map((difference, index) => ({ difference, index }));
  const aspects = [...new Set(comparison.differences.map(({ aspect }) => aspect))];
  return (
    <section className="space-y-2 rounded-md bg-muted/40 p-2 ring-1 ring-foreground/10">
      <h3 className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
        <LayoutTemplateIcon className="size-3.5" />
        Compared with “{reference.name}”
      </h3>
      {problem ? (
        <p className="text-sm text-muted-foreground">Couldn’t be compared: {problem}.</p>
      ) : alike ? (
        <p className="text-xs text-muted-foreground">
          {texts ? `${texts.found} of ${texts.of} texts of the design are on the page. ` : null}
          {picture ? `${Math.round(picture.changedRatio * 1000) / 10}% of the pixels differ` : null}
          {picture && picture.comparedRatio < 0.99
            ? `, where both have something to compare (${Math.round(picture.comparedRatio * 100)}% of the page)`
            : null}
          {picture ? '.' : null}
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          Only {texts?.found ?? 0} of {texts?.of ?? 0} texts of the design are on this page. Does
          the frame show another page, language or version? Choose the right one on the Design tab.
        </p>
      )}
      {alike && !problem && differences.length === 0 ? (
        <p className="text-sm">Built as designed: nothing differs beyond the tolerances.</p>
      ) : null}
      {aspects.map((aspect) => (
        <div key={aspect} className="space-y-1">
          <h4 className="text-xs font-medium text-muted-foreground">{ASPECTS[aspect]}</h4>
          <ul className="space-y-1">
            {differences
              .filter(({ difference }) => difference.aspect === aspect)
              .map(({ difference, index }) => (
                <li key={index}>
                  <button
                    type="button"
                    aria-pressed={selected === index}
                    onClick={() => onSelect(selected === index ? null : index)}
                    className={`w-full space-y-1 rounded-md p-2 text-left text-sm ring-1 transition ${
                      selected === index
                        ? 'bg-background ring-foreground/30'
                        : 'ring-foreground/10 hover:bg-background/60'
                    }`}
                  >
                    {difference.elements.length > 0 ? (
                      <span className="block font-medium break-words">
                        {nameDifference(difference)}
                      </span>
                    ) : null}
                    {difference.changes.map(({ property, design, page }) => (
                      <span
                        key={property}
                        className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs"
                      >
                        <span className="text-muted-foreground">{property}</span>
                        <Value>{design}</Value>
                        <ArrowRightIcon
                          className="size-3 shrink-0 text-muted-foreground"
                          aria-label="on the page:"
                        />
                        <Value>{page}</Value>
                      </span>
                    ))}
                  </button>
                </li>
              ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
