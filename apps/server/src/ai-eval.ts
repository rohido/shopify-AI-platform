import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { loadAppConfig } from './common/config/app-config.js';
import { crawlerNetworkOptions } from './common/crawler/crawler-network.module.js';
import { AiService } from './modules/ai/ai.service.js';
import { formatEvalReport, runContentEval } from './modules/ai/eval/content-eval.js';
import { contentQualitySet } from './modules/ai/eval/content-set.js';
import { DEFAULT_QUALITY_BAR } from './modules/ai/eval/scoring.js';

/**
 * The content-quality model eval (PLAN P12-05, D-064), against the configured AI provider:
 *   pnpm --filter @qa/server build && pnpm --filter @qa/server ai:eval -- [--models a,b] [--limit n]
 *     [--products 500] [--articles 50] [--concurrency 4] [--out report.json]
 * Every priced model (AI_PRICES) runs unless --models names some. Costs real money: about 120
 * small requests per model.
 */
const { values } = parseArgs({
  options: {
    models: { type: 'string' },
    limit: { type: 'string' },
    products: { type: 'string', default: '500' },
    articles: { type: 'string', default: '50' },
    concurrency: { type: 'string', default: '4' },
    out: { type: 'string' },
  },
});

const say = (text: string) => process.stdout.write(`${text}\n`);

const positive = (raw: string, name: string) => {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`--${name} must be a whole number`);
  }
  return value;
};

const config = loadAppConfig();
if (config.ai.apiKey === null) {
  process.stderr.write(
    'AI_API_KEY is not set: the eval needs an AI provider (README, "AI analysis").\n',
  );
  process.exit(1);
}
const models = values.models
  ? values.models.split(',').map((model) => model.trim())
  : Object.keys(config.ai.prices);
const set = contentQualitySet();
const items = values.limit ? set.slice(0, positive(values.limit, 'limit')) : set;
const options = {
  models,
  prices: config.ai.prices,
  bar: DEFAULT_QUALITY_BAR,
  audit: {
    products: positive(values.products, 'products'),
    articles: positive(values.articles, 'articles'),
  },
  concurrency: Math.max(1, positive(values.concurrency, 'concurrency')),
};
const ai = new AiService(config, crawlerNetworkOptions(config));
try {
  say(`Running ${items.length} items on ${models.join(', ')}…`);
  const reports = await runContentEval(ai, items, options);
  say(formatEvalReport(reports, options));
  if (values.out) {
    await writeFile(
      values.out,
      JSON.stringify(
        { ranAt: new Date().toISOString(), items: items.length, ...options, reports },
        null,
        2,
      ),
    );
    say(`\nWrote ${values.out}`);
  }
} finally {
  await ai.onModuleDestroy();
}
