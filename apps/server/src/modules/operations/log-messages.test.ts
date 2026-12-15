import { readFile } from 'node:fs/promises';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { LOG_JOB_FAILED, LOG_QUEUE_METRICS } from './log-messages.js';

const MODULE = new URL(
  '../../../../../infra/terraform/modules/monitoring/main.tf',
  import.meta.url,
);

describe('what monitoring reads from the logs', () => {
  it('is what the Terraform module looks for', async () => {
    const terraform = await readFile(MODULE, 'utf8');
    for (const message of [LOG_QUEUE_METRICS, LOG_JOB_FAILED]) {
      expect(terraform).toContain(`{ $.msg = \\"${message}\\" }`);
    }
    expect(terraform).toContain('$.metrics.oldestWaitSeconds');
  });

  it('is written as the keys it looks for', () => {
    const lines: string[] = [];
    const logger = pino({}, { write: (line: string) => lines.push(line) });
    logger.info({ metrics: { oldestWaitSeconds: 4 } }, LOG_QUEUE_METRICS);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({
      msg: LOG_QUEUE_METRICS,
      metrics: { oldestWaitSeconds: 4 },
    });
  });
});
