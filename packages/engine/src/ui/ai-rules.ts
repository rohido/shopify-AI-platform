import type { UxReviewTopic } from '@qa/core';
import { z } from 'zod';
import { pathOf } from '../rules/helpers.js';
import { defineRule, type Finding, type Rule } from '../types.js';
import { captureKey, screenshotEvidence } from './rules.js';
import type { UiAuditInput } from './types.js';

/**
 * The AI UX review's remarks as findings (P12-03, D-071), one rule per topic. Matters of taste and
 * judgement: they are advice (`RuleMeta.advisory`), always recommendations, MEDIUM at most.
 */

interface TopicRule {
  id: string;
  topic: UxReviewTopic;
  title: string;
  description: string;
  recommendation: string;
}

function topicRule({ topic, ...meta }: TopicRule): Rule<UiAuditInput> {
  return defineRule<UiAuditInput, { minConfidence: number }>({
    module: 'UI',
    category: 'UX',
    scope: 'PAGE',
    severity: 'LOW',
    findingType: 'RECOMMENDATION',
    advisory: true,
    confidence: 0.7,
    ...meta,
    options: z.object({ minConfidence: z.number().min(0).max(1).default(0.6) }),
    evaluate(input, { minConfidence }) {
      if (!input.uxReviews) {
        // Not asked for in this audit: nothing to vouch for.
        return { applicable: 0, findings: [], partial: true };
      }
      const captures = new Map(input.captures.map((capture) => [capture.id, capture]));
      const checked: string[] = [];
      const findings: Finding[] = [];
      for (const review of input.uxReviews.reviews) {
        const capture = captures.get(review.captureId);
        if (!capture) {
          continue;
        }
        checked.push(captureKey(capture));
        const remarks = review.remarks.filter(
          (remark) => remark.topic === topic && remark.confidence >= minConfidence,
        );
        const first = remarks[0];
        if (!first) {
          continue;
        }
        findings.push({
          entityKey: captureKey(capture),
          pageUrl: capture.pageUrl,
          title: `${meta.title} — ${pathOf(capture.pageUrl)} (${capture.viewport.name})`,
          detail: first.problem,
          severity: remarks.some((remark) => remark.impact === 'MEDIUM') ? 'MEDIUM' : 'LOW',
          confidence: Math.max(...remarks.map((remark) => remark.confidence)),
          evidence: [
            ...screenshotEvidence(capture, []),
            {
              kind: 'table',
              label: 'Seen by the AI review (first screen)',
              columns: ['Where', 'Problem', 'Suggestion'],
              rows: remarks.map((remark) => [remark.where, remark.problem, remark.suggestion]),
            },
            {
              kind: 'text',
              label: 'Reviewed by',
              value: `${review.model} (AI)${review.cached ? ', screen unchanged since its last review' : ''}`,
            },
          ],
        });
      }
      return {
        applicable: checked.length,
        findings,
        checked,
        partial: input.uxReviews.unreviewed.length > 0,
      };
    },
  });
}

export const aiCallToAction = topicRule({
  id: 'ui.ai.call_to_action',
  topic: 'CALL_TO_ACTION',
  title: 'Main action is easy to miss',
  description:
    'Shoppers act on what stands out. When the main button blends in or competes with others, fewer of them take the next step.',
  recommendation: 'Give each screen one clearly dominant action, and quieten the others around it.',
});

export const aiHierarchy = topicRule({
  id: 'ui.ai.hierarchy',
  topic: 'HIERARCHY',
  title: 'First screen has no clear focus',
  description:
    'A shopper decides in seconds whether a page is what they came for. Without a clear focus they have to work it out themselves.',
  recommendation: 'Lead with one message or product, and size the rest by how much it matters.',
});

export const aiReadability = topicRule({
  id: 'ui.ai.readability',
  topic: 'READABILITY',
  title: 'Text is hard to read',
  description:
    'Text that blends into its background or lies over a busy picture gets skipped, and what it says is lost.',
  recommendation:
    'Raise the contrast, or put a plain background behind text that lies on pictures.',
});

export const aiLayout = topicRule({
  id: 'ui.ai.layout',
  topic: 'LAYOUT',
  title: 'Layout looks cramped or uneven',
  description:
    'Uneven spacing and elements out of line make a store look unfinished, which costs trust.',
  recommendation: 'Line the elements up on one grid and use the same spacing between them.',
});

export const aiImagery = topicRule({
  id: 'ui.ai.imagery',
  topic: 'IMAGERY',
  title: 'Pictures don’t show well',
  description:
    'Pictures sell the product: stretched, badly cut or missing ones leave shoppers unsure what they would get.',
  recommendation: 'Use pictures made for the space they fill, cropped around what matters.',
});

export const aiNavigation = topicRule({
  id: 'ui.ai.navigation',
  topic: 'NAVIGATION',
  title: 'Menu, search or cart is hard to find',
  description:
    'Shoppers who land on the wrong page look for the menu, the search or the cart. If none is in sight, they leave.',
  recommendation: 'Keep the menu, search and cart visible at the top of every page.',
});
