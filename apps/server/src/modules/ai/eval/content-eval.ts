import { AiError, type AiUsage } from '@qa/ai';
import { CONTENT_ISSUE_TYPES, contentQualityRequest, verifiedContentIssues } from '@qa/engine';
import { inParallel } from '../../../common/concurrency/in-parallel.js';
import type { AiPrice } from '../../../common/config/app-config.js';
import type { AiService } from '../ai.service.js';
import { costMicroUsd, microUsdToUsd } from '../ai-costs.js';
import type { LabelledItem } from './content-set.js';
import {
  type ItemOutcome,
  meetsBar,
  type QualityBar,
  type QualityScore,
  scoreOutcomes,
} from './scoring.js';

export interface EvalOptions {
  models: readonly string[];
  prices: Readonly<Record<string, AiPrice>>;
  bar: QualityBar;
  audit: { products: number; articles: number };
  concurrency: number;
}

export interface ModelReport {
  model: string;
  score: QualityScore;
  usage: AiUsage;
  costMicroUsd: number;
  /** Average cost of one request, by kind; null without items of the kind. */
  perItemMicroUsd: { product: number | null; article: number | null };
  projectedAuditUsd: number;
  meetsBar: boolean;
}

const average = (values: readonly number[]) =>
  values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;

/**
 * Runs the content-quality task over the labelled set on each model (PLAN P12-05, D-064): the
 * same request the audits send, the same check that drops unquoted claims, then precision, recall
 * and false alarms against the labels, and what an audit would cost.
 */
export async function runContentEval(
  ai: AiService,
  items: readonly LabelledItem[],
  options: EvalOptions,
): Promise<ModelReport[]> {
  const reports: ModelReport[] = [];
  for (const model of options.models) {
    const price = options.prices[model];
    if (!price) {
      throw new Error(`No price for ${model} (AI_PRICES)`);
    }
    const outcomes: ItemOutcome[] = new Array(items.length);
    const costs = { product: [] as number[], article: [] as number[] };
    const usage: AiUsage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };
    const count = (used: AiUsage | null, kind: 'PRODUCT' | 'ARTICLE') => {
      if (!used) {
        return;
      }
      usage.inputTokens += used.inputTokens;
      usage.cachedInputTokens += used.cachedInputTokens;
      usage.outputTokens += used.outputTokens;
      costs[kind === 'PRODUCT' ? 'product' : 'article'].push(costMicroUsd(used, price));
    };
    await inParallel(items, options.concurrency, async (item, index) => {
      try {
        const result = await ai.completeOn(model, contentQualityRequest(item.subject));
        count(result.usage, item.subject.kind);
        const issues = verifiedContentIssues(item.subject, result.data);
        outcomes[index] = { item, reported: [...new Set(issues.map((issue) => issue.type))] };
      } catch (error) {
        if (!(error instanceof AiError)) {
          throw error;
        }
        count(error.usage, item.subject.kind);
        outcomes[index] = { item, reported: null };
      }
    });
    const score = scoreOutcomes(outcomes);
    const perProduct = average(costs.product);
    const perArticle = average(costs.article);
    reports.push({
      model,
      score,
      usage,
      costMicroUsd: [...costs.product, ...costs.article].reduce((sum, cost) => sum + cost, 0),
      perItemMicroUsd: { product: perProduct, article: perArticle },
      projectedAuditUsd: microUsdToUsd(
        (perProduct ?? 0) * options.audit.products + (perArticle ?? 0) * options.audit.articles,
      ),
      meetsBar: meetsBar(score, options.bar),
    });
  }
  return reports;
}

const percent = (value: number | null) => (value === null ? '—' : `${(value * 100).toFixed(1)}%`);
const usd = (value: number) => `$${value.toFixed(value < 0.01 ? 6 : 4)}`;

/** The report as Markdown: a summary per model, then each issue type. */
export function formatEvalReport(
  reports: readonly ModelReport[],
  options: Pick<EvalOptions, 'bar' | 'audit'>,
): string {
  const { bar, audit } = options;
  const lines = [
    '# Content-quality eval',
    '',
    `Bar: precision ≥ ${percent(bar.precision)}, recall ≥ ${percent(bar.recall)}, clean texts flagged ≤ ${percent(bar.cleanFalseAlarms)}, failed requests ≤ ${percent(bar.failures)}. Audit cost projected for ${audit.products} products and ${audit.articles} articles.`,
    '',
    '| Model | Precision | Recall | F1 | Clean flagged | Failed | Tokens in / out | Cost of run | Per audit | Bar |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...reports.map(
      (report) =>
        `| ${report.model} | ${percent(report.score.precision)} | ${percent(report.score.recall)} | ${percent(report.score.f1)} | ${percent(report.score.cleanFalseAlarms)} | ${report.score.failed}/${report.score.items} | ${report.usage.inputTokens} / ${report.usage.outputTokens} | ${usd(microUsdToUsd(report.costMicroUsd))} | ${usd(report.projectedAuditUsd)} | ${report.meetsBar ? 'meets' : 'misses'} |`,
    ),
  ];
  for (const report of reports) {
    lines.push(
      '',
      `## ${report.model}`,
      '',
      '| Issue type | Found | Missed | False alarms | Precision | Recall |',
      '| --- | --- | --- | --- | --- | --- |',
      ...CONTENT_ISSUE_TYPES.map((type) => {
        const score = report.score.perType[type];
        return `| ${type} | ${score.truePositives} | ${score.falseNegatives} | ${score.falsePositives} | ${percent(score.precision)} | ${percent(score.recall)} |`;
      }),
    );
  }
  return lines.join('\n');
}
