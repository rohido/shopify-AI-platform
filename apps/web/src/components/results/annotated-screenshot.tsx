'use client';

import { useEffect, useRef, useState } from 'react';

export interface ScreenshotBox {
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
}

/**
 * A full-page screenshot with outlined elements. Boxes are in the screenshot's CSS-pixel space and
 * scale with the rendered image, so they stay aligned at any width.
 */
export function AnnotatedScreenshot({
  src,
  width,
  height,
  boxes,
  highlight,
  alt,
  maxHeight = 720,
}: {
  src: string;
  width: number;
  height: number;
  boxes: ScreenshotBox[];
  /** Index of a box to emphasise (others are dimmed). */
  highlight?: number | null;
  alt: string;
  maxHeight?: number;
}) {
  const [failed, setFailed] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const target = highlight === null || highlight === undefined ? null : boxes[highlight];
  // Bring the selected element into view inside the (scrollable) screenshot.
  useEffect(() => {
    const element = scroller.current;
    if (element && target) {
      element.scrollTo({
        top: Math.max(0, (target.y / height) * element.scrollHeight - element.clientHeight / 3),
        behavior: 'smooth',
      });
    }
  }, [target, height]);
  if (failed) {
    return <p className="text-sm text-muted-foreground">The screenshot is no longer available.</p>;
  }
  const pct = (value: number, total: number) => `${(value / total) * 100}%`;
  return (
    <div
      ref={scroller}
      className="overflow-y-auto rounded-md ring-1 ring-foreground/10"
      style={{ maxHeight }}
    >
      <div className="relative w-full" style={{ aspectRatio: `${width} / ${height}` }}>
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
              highlight === null || highlight === undefined || highlight === index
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
    </div>
  );
}
