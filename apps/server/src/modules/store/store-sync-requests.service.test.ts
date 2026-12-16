import { describe, expect, it } from 'vitest';
import { changesSlot } from './store-sync-requests.service.js';

describe('changesSlot', () => {
  const start = Date.parse('2026-11-30T10:00:00.000Z'); // a window boundary

  it('collapses deliveries of one window into one job that runs when the window closes', () => {
    const first = changesSlot('p1', start + 1_000);
    const second = changesSlot('p1', start + 29_999);
    expect(second.jobId).toBe(first.jobId);
    expect(first.delay).toBe(29_000);
    expect(second.delay).toBe(1);
  });

  it('gives a delivery during a running sync the next window instead of the running job id', () => {
    expect(changesSlot('p1', start + 30_000).jobId).not.toBe(
      changesSlot('p1', start + 29_999).jobId,
    );
    expect(changesSlot('p1', start + 30_000).delay).toBe(30_000);
  });

  it('keeps projects apart', () => {
    expect(changesSlot('p1', start).jobId).not.toBe(changesSlot('p2', start).jobId);
  });
});
