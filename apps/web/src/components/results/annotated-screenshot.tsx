'use client';

import { type CSSProperties, useEffect, useRef, useState } from 'react';

export interface ScreenshotBox {
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
  /** Boxes that belong together are highlighted together; by default each stands alone. */
  group?: number;
}

/** A picture of a page, sized in the CSS pixels its boxes are measured in. */
export interface Screenshot {
  src: string;
  width: number;
  height: number;
  boxes: ScreenshotBox[];
  alt: string;
}

const pct = (value: number, total: number) => `${(value / total) * 100}%`;
const groupOf = (box: ScreenshotBox, index: number) => box.group ?? index;

/** Where a picture has nothing to show: rows of a page its design doesn't cover. */
const BLANK: CSSProperties = {
  backgroundImage:
    'repeating-linear-gradient(45deg, transparent 0 8px, color-mix(in oklab, currentColor 8%, transparent) 8px 9px)',
};

/** One picture with its boxes, which scale with it; it fills the width it is given. */
function Picture({
  shot: { src, width, height, boxes, alt },
  highlight,
  opacity,
}: {
  shot: Screenshot;
  highlight: number | null;
  /** Laid over another picture, which shows through and where this one is blank. */
  opacity?: number;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <p className="p-2 text-sm text-muted-foreground">This picture is no longer available.</p>
    );
  }
  return (
    <div
      className="relative w-full"
      style={{
        ...(opacity === undefined ? BLANK : { opacity }),
        aspectRatio: `${width} / ${height}`,
      }}
    >
      {/* biome-ignore lint/performance/noImgElement: authenticated API image, not a static asset */}
      <img
        src={src}
        alt={alt}
        width={width}
        height={height}
        loading="lazy"
        className="absolute inset-0 h-full w-full"
        onError={() => setFailed(true)}
      />
      {boxes.map((box, index) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: boxes have no identity beyond position
          key={index}
          title={box.label}
          className={`absolute rounded-sm border-2 ${
            highlight === null || highlight === groupOf(box, index)
              ? 'border-red-500 bg-red-500/15'
              : 'border-red-500/30'
          }`}
          style={{
            left: pct(box.x, width),
            top: pct(box.y, height),
            width: pct(Math.max(box.width, 4), width),
            height: pct(Math.max(box.height, 4), height),
          }}
        />
      ))}
    </div>
  );
}

/** Scrolls its pictures, and brings the highlighted box of the first that has one into view. */
function Scroller({
  shots,
  highlight,
  maxHeight,
  children,
}: {
  shots: Screenshot[];
  highlight: number | null;
  maxHeight: number | string;
  children: React.ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const target = shots.flatMap(({ boxes, height }) => {
    const box =
      highlight === null
        ? undefined
        : boxes.find((each, index) => groupOf(each, index) === highlight);
    return box ? [box.y / height] : [];
  })[0];
  useEffect(() => {
    const element = scroller.current;
    if (element && target !== undefined) {
      element.scrollTo({
        top: Math.max(0, target * element.scrollHeight - element.clientHeight / 3),
        behavior: 'smooth',
      });
    }
  }, [target]);
  return (
    <div
      ref={scroller}
      className="overflow-y-auto rounded-md ring-1 ring-foreground/10"
      style={{ maxHeight }}
    >
      {children}
    </div>
  );
}

/** A full-page screenshot with outlined elements. */
export function AnnotatedScreenshot({
  highlight = null,
  maxHeight = 720,
  ...shot
}: Screenshot & {
  /** A group of boxes to emphasise (others are dimmed). */
  highlight?: number | null;
  maxHeight?: number | string;
}) {
  return (
    <Scroller shots={[shot]} highlight={highlight} maxHeight={maxHeight}>
      <Picture shot={shot} highlight={highlight} />
    </Scroller>
  );
}

/** A page and what it is compared with, next to each other, scrolled together. */
export function ScreenshotPair({
  page,
  other,
  highlight = null,
  maxHeight = 720,
}: {
  page: Screenshot;
  other: Screenshot;
  highlight?: number | null;
  maxHeight?: number | string;
}) {
  return (
    <Scroller shots={[page, other]} highlight={highlight} maxHeight={maxHeight}>
      <div className="grid grid-cols-2 items-start gap-2">
        {[
          { name: 'Page', shot: page },
          { name: other.alt, shot: other },
        ].map(({ name, shot }) => (
          <figure key={name}>
            {/* Stays in sight: far down a page, the two can look alike. */}
            <figcaption className="sticky top-0 z-10 bg-background/90 px-2 py-1 text-xs font-medium backdrop-blur-sm">
              {name}
            </figcaption>
            <Picture shot={shot} highlight={highlight} />
          </figure>
        ))}
      </div>
    </Scroller>
  );
}

/** What a page is compared with, laid over it, as see-through as wanted. */
export function ScreenshotOverlay({
  page,
  other,
  highlight = null,
  maxHeight = 720,
}: {
  page: Screenshot;
  other: Screenshot;
  highlight?: number | null;
  maxHeight?: number | string;
}) {
  const [share, setShare] = useState(50);
  return (
    <div className="space-y-2">
      <label className="flex items-center gap-2 text-sm text-muted-foreground">
        Page
        <input
          type="range"
          min={0}
          max={100}
          value={share}
          onChange={(event) => setShare(Number(event.target.value))}
          aria-label={`How much of “${other.alt}” shows over the page`}
          className="w-full max-w-60 accent-foreground"
        />
        {other.alt}
      </label>
      <Scroller shots={[page]} highlight={highlight} maxHeight={maxHeight}>
        <div className="relative">
          <Picture shot={page} highlight={highlight} />
          <div className="pointer-events-none absolute inset-x-0 top-0">
            <Picture shot={{ ...other, boxes: [] }} highlight={null} opacity={share / 100} />
          </div>
        </div>
      </Scroller>
    </div>
  );
}
