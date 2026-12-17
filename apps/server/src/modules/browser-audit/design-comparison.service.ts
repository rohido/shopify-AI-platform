import { Inject, Injectable, Logger } from '@nestjs/common';
import { type CaptureResult, compareWithReference } from '@qa/browser';
import {
  type AuditConfiguration,
  type DesignComparison,
  type NamedViewport,
  screenOfDesign,
} from '@qa/core';
import {
  type DesignFacts,
  type DesignTokens,
  designDifferences,
  factsOf,
  type SampledPage,
  screenshotDifferences,
  type UiCapture,
  type UiDesign,
} from '@qa/engine';
import { toJsonValue } from '../../common/prisma/json.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { captureKey } from '../../common/storage/artifact-keys.js';
import { ARTIFACT_STORAGE, type ArtifactStorage } from '../../common/storage/artifact-storage.js';
import { AuditDesignsService, type AuditReference } from '../figma/audit-designs.service.js';
import { pageKeyOf } from './page-key.js';

interface DesignAudit {
  testRunId: string;
  projectId: string;
  origin: string;
  configuration: AuditConfiguration;
}

/** The project's designs during one UI audit. */
export interface DesignSession {
  /** The audit's pages, and those a design was chosen for by name. */
  sample: SampledPage[];
  tokens: DesignTokens | null;
  /** Frames are compared by how the page looks; an uploaded screenshot needs only its picture. */
  readsAppearance: boolean;
  /** The screen to look at a page on: as wide as its frame, where it has one. */
  screenOf(page: SampledPage, viewport: NamedViewport): NamedViewport;
  /** The capture next to its reference design; null when its page has none at this screen size. */
  compare(capture: UiCapture, result: CaptureResult): Promise<UiDesign | null>;
}

const placeOf = (pageUrl: string, viewport: string) => `${pageKeyOf(pageUrl)} @${viewport}`;

/**
 * Compares captures with the project's reference designs (P10-03, D-085): a frame's layers with the
 * page's texts, boxes and pictures, and its picture, laid over the page, with the screenshot. What
 * goes wrong here is said on the comparison and never stops the audit.
 */
@Injectable()
export class DesignComparisonService {
  private readonly logger = new Logger(DesignComparisonService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly designs: AuditDesignsService,
    @Inject(ARTIFACT_STORAGE) private readonly storage: ArtifactStorage,
  ) {}

  /** Null when the audit doesn't compare the store with designs. */
  async open(audit: DesignAudit, sample: readonly SampledPage[]): Promise<DesignSession | null> {
    if (!audit.configuration.enableFigmaComparison) {
      return null;
    }
    const [references, tokens] = await Promise.all([
      this.designs.references(audit.projectId),
      this.designs.tokens(audit.projectId),
    ]);
    const pages = withNamedPages(sample, references, audit.origin);
    const places = new Map(
      references.flatMap((reference) => {
        const page = comparedPage(pages, reference, audit.origin);
        return page ? [[placeOf(page, reference.viewport), reference] as const] : [];
      }),
    );
    // One after the other: each holds full-page pictures in memory.
    let turn: Promise<unknown> = Promise.resolve();
    return {
      sample: pages,
      tokens,
      readsAppearance: references.some(({ frame }) => frame !== null),
      screenOf: (page, viewport) => {
        const frame = places.get(placeOf(page.url, viewport.name))?.frame;
        return frame ? screenOfDesign(viewport, frame) : viewport;
      },
      compare: (capture, result) => {
        const reference = places.get(placeOf(capture.pageUrl, capture.viewport.name));
        if (!reference || !result.layout) {
          return Promise.resolve(null);
        }
        const compared = turn
          .then(() => this.compare(audit, reference, capture, result))
          .catch((error: unknown) => {
            this.logger.warn(
              { testRunId: audit.testRunId, err: error },
              'Design comparison failed',
            );
            return this.keep(audit, capture, {
              comparison: couldNotCompare(reference, 'The comparison failed'),
              facts: null,
            });
          });
        turn = compared.catch(() => undefined);
        return compared;
      },
    };
  }

  private async compare(
    audit: DesignAudit,
    reference: AuditReference,
    capture: UiCapture,
    result: CaptureResult,
  ): Promise<UiDesign> {
    const refuse = (problem: string) =>
      this.keep(audit, capture, { comparison: couldNotCompare(reference, problem), facts: null });
    if (result.status !== null && result.status >= 400) {
      return refuse(`The page answered with an error (${result.status})`);
    }
    const { viewport } = capture;
    const facts =
      reference.frame && result.appearance
        ? factsOf({
            frame: reference.frame,
            pageType: reference.pageType,
            appearance: result.appearance,
            screen: viewport,
            pageHeight: result.fullHeight ?? viewport.height,
          })
        : null;
    // A frame without any text is a picture somebody put there.
    const layers = facts && facts.design.texts.length > 0 ? facts : null;
    const picture = await this.layOver(audit, reference, capture, result, layers);
    if (!picture && !layers) {
      return refuse('The design’s picture isn’t there yet');
    }
    const { rules } = audit.configuration;
    return this.keep(
      audit,
      capture,
      {
        comparison: {
          ...describe(reference),
          reference: { ...describe(reference).reference, kind: layers ? 'FRAME' : 'SCREENSHOT' },
          problem: null,
          texts: layers?.texts ?? null,
          alike: layers?.alike ?? true,
          differences: layers
            ? designDifferences(layers, rules)
            : screenshotDifferences(picture?.changedRatio ?? 0, rules),
          picture,
        },
        facts: layers,
      },
      picture !== null,
    );
  }

  /** Lays the design's picture over the page and stores both what that shows and what differs. */
  private async layOver(
    audit: DesignAudit,
    reference: AuditReference,
    capture: UiCapture,
    { screenshot }: CaptureResult,
    layers: DesignFacts | null,
  ): Promise<DesignComparison['picture']> {
    const image = reference.imageKey ? await this.storage.get(reference.imageKey) : null;
    if (!image || !screenshot) {
      return null;
    }
    const { aligned, diff, ...picture } = await compareWithReference(
      screenshot,
      layers?.alike ? { image, bands: layers.matching.alignment.bands } : { image },
      capture.viewport.width,
      capture.layout?.masks,
    );
    await Promise.all([
      this.storage.put(captureKey(audit, capture.id, 'design'), aligned, 'image/webp'),
      this.storage.put(captureKey(audit, capture.id, 'design-diff'), diff, 'image/webp'),
    ]);
    return picture;
  }

  private async keep(
    audit: DesignAudit,
    capture: UiCapture,
    design: UiDesign,
    hasPictures = false,
  ): Promise<UiDesign> {
    await this.prisma.uiCapture.update({
      where: { id: capture.id },
      data: {
        design: toJsonValue(design.comparison),
        designKey: hasPictures ? captureKey(audit, capture.id, 'design') : null,
        designDiffKey: hasPictures ? captureKey(audit, capture.id, 'design-diff') : null,
      },
    });
    return design;
  }
}

const describe = ({ frame, name, pageType, width, height }: AuditReference) => ({
  reference: {
    kind: frame ? ('FRAME' as const) : ('SCREENSHOT' as const),
    name,
    pageType,
    width,
    height,
  },
});

const couldNotCompare = (reference: AuditReference, problem: string): DesignComparison => ({
  ...describe(reference),
  problem,
  texts: null,
  alike: false,
  differences: [],
  picture: null,
});

/** The page a design was chosen for, at the store's present address. */
const namedPage = (pageUrl: string, origin: string) => new URL(pageKeyOf(pageUrl), origin).href;

function withNamedPages(
  sample: readonly SampledPage[],
  references: readonly AuditReference[],
  origin: string,
): SampledPage[] {
  const pages = [...sample];
  for (const { pageType, pageUrl } of references) {
    if (pageUrl && !pages.some(({ url }) => pageKeyOf(url) === pageKeyOf(pageUrl))) {
      pages.push({ url: namedPage(pageUrl, origin), pageType, source: 'DESIGN' });
    }
  }
  return pages;
}

/** The named page of a kind, or the first one the audit visits. */
const comparedPage = (
  pages: readonly SampledPage[],
  { pageType, pageUrl }: AuditReference,
  origin: string,
): string | undefined =>
  pageUrl ? namedPage(pageUrl, origin) : pages.find((page) => page.pageType === pageType)?.url;
