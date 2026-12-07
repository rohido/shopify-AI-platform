import { describe, expect, it } from 'vitest';
import { HostGate, retryAfterMs } from '../src/index.js';

const HOST = 'shop.test';
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('host gate', () => {
  it('keeps at most the allowed number of requests per host in flight', async () => {
    const gate = new HostGate(2);
    let active = 0;
    let peak = 0;
    const task = () =>
      gate.run(HOST, async () => {
        active += 1;
        peak = Math.max(peak, active);
        await sleep(20);
        active -= 1;
      });
    // Another host isn't held back by this one.
    let otherRan = false;
    await Promise.all([
      ...Array.from({ length: 6 }, task),
      gate.run('other.test', async () => {
        otherRan = true;
      }),
    ]);
    expect(peak).toBe(2);
    expect(otherRan).toBe(true);
  });

  it('holds the whole host back after a 429', async () => {
    const gate = new HostGate(4);
    gate.pause(HOST, 120);
    expect(gate.pausedFor(HOST)).toBeGreaterThan(0);
    const started = Date.now();
    await gate.run(HOST, async () => undefined);
    expect(Date.now() - started).toBeGreaterThanOrEqual(100);
    expect(gate.pausedFor(HOST)).toBe(0);
    // The host still counts as throttling us for a while after the pause.
    expect(gate.throttledRecently(HOST)).toBe(true);
    expect(gate.throttledRecently(HOST, 0)).toBe(false);
    expect(gate.throttledRecently('other.test')).toBe(false);
  });

  it('spaces out page loads to one host', async () => {
    const gate = new HostGate(4, 80);
    const started = Date.now();
    await Promise.all([gate.navigation(HOST), gate.navigation(HOST), gate.navigation(HOST)]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
    // Other hosts have their own schedule.
    const other = Date.now();
    await gate.navigation('other.test');
    expect(Date.now() - other).toBeLessThan(50);
  });

  it('reads Retry-After as seconds or a date, within bounds', () => {
    const now = Date.parse('2026-12-07T10:00:00Z');
    expect(retryAfterMs('5', now)).toBe(5_000);
    expect(retryAfterMs(new Date(now + 20_000).toUTCString(), now)).toBe(20_000);
    expect(retryAfterMs(undefined, now)).toBe(10_000);
    expect(retryAfterMs('soon', now)).toBe(10_000);
    expect(retryAfterMs('0', now)).toBe(1_000);
    expect(retryAfterMs('600', now)).toBe(60_000);
  });
});
