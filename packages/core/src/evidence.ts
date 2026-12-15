/**
 * Evidence attached to every finding (PRD §24.4). A small closed set of shapes so the UI can render
 * any rule's evidence without rule-specific code. Large artifacts are referenced by storage key.
 */
export type EvidenceItem =
  | { kind: 'text'; label: string; value: string }
  | { kind: 'url'; label: string; url: string }
  | { kind: 'code'; label: string; code: string }
  | { kind: 'list'; label: string; items: string[]; total?: number }
  | {
      kind: 'redirects';
      label: string;
      hops: { url: string; status: number; location: string }[];
    }
  | { kind: 'table'; label: string; columns: string[]; rows: string[][]; total?: number }
  | {
      /** A synced store record (product, variant, collection…) the finding is about. */
      kind: 'record';
      label: string;
      /** Where the data came from, e.g. "Shopify Admin API". */
      source: string;
      /** The platform's identifier of the record (e.g. a Shopify GID). */
      externalId: string;
      /** Deep link into the platform admin, when one exists. */
      adminUrl: string | null;
      fields: { name: string; value: string }[];
    }
  | {
      /** A full-page browser screenshot with the affected elements outlined. */
      kind: 'screenshot';
      label: string;
      testRunId: string;
      captureId: string;
      /** Screenshot size in CSS px (boxes use the same coordinates). */
      width: number;
      height: number;
      boxes: { x: number; y: number; width: number; height: number; label: string }[];
    }
  | {
      /** Visual regression: the current screenshot against the accepted baseline (P5-05). */
      kind: 'visual_diff';
      label: string;
      testRunId: string;
      captureId: string;
      baselineTestRunId: string;
      baselineCaptureId: string;
      /** Changed share of pixels, 0–1. */
      changedRatio: number;
    }
  | {
      /** The page next to its reference design, whose rows lie where the page shows them (P10-03). */
      kind: 'design_diff';
      /** The design and the screen: “Home – Desktop · desktop 1440×900”. */
      label: string;
      testRunId: string;
      captureId: string;
      /** Share of the compared pixels that differ, 0–1. */
      changedRatio: number;
    }
  | {
      /** A UX test with the PRD §4.7 result model: expected vs actual business outcome. */
      kind: 'ux_test';
      label: string;
      testRunId: string;
      resultId: string;
      status: 'PASSED' | 'FAILED' | 'SKIPPED' | 'ERRORED';
      preconditions: string;
      pageUrl: string | null;
      target: string | null;
      action: string;
      expected: string;
      actual: string;
      failureReason: string | null;
      durationMs: number;
      hasScreenshot: boolean;
      /** A recording of the failed journey (P9-07); absent on evidence from before it. */
      hasVideo?: boolean;
      details: string[];
    };

/** Lists are capped so evidence stays small; `total` keeps the true count. */
export const MAX_EVIDENCE_ITEMS = 50;

export function evidenceList(label: string, items: readonly string[]): EvidenceItem {
  return {
    kind: 'list',
    label,
    items: items.slice(0, MAX_EVIDENCE_ITEMS),
    ...(items.length > MAX_EVIDENCE_ITEMS ? { total: items.length } : {}),
  };
}
