import { describe, expect, it } from 'vitest';
import { emptyLog, type Refusal, refusedSince } from '../src/session.js';

const refusal = (n: number): Refusal => ({ url: `https://shop.test/${n}`, reason: 'TELEMETRY' });

describe('session log', () => {
  it('finds what was refused since a mark, also after the log made room', () => {
    const log = emptyLog();
    const add = (entry: Refusal) => {
      log.refusals += 1;
      log.blockedRequests.push(entry);
      if (log.blockedRequests.length > 3) {
        log.blockedRequests.shift();
      }
    };
    for (let n = 0; n < 10; n += 1) {
      add(refusal(n));
    }
    const mark = log.refusals;
    expect(refusedSince(log, mark)).toEqual([]);
    const checkout: Refusal = { url: 'https://shop.test/checkouts/cn/x', reason: 'FORBIDDEN' };
    add(checkout);
    // A long journey's earlier refusals no longer fit, the one that matters is still there.
    expect(refusedSince(log, mark)).toEqual([checkout]);
    add(refusal(11));
    expect(refusedSince(log, mark)).toEqual([checkout, refusal(11)]);
    // More since the mark than the log holds: the latest ones.
    expect(refusedSince(log, 0)).toHaveLength(3);
  });
});
