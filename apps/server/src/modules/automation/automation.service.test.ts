import { describe, expect, it } from 'vitest';
import { cronOf } from './automation.service.js';

describe('cronOf', () => {
  it('runs weekly on a weekday or monthly on a day, on the hour (UTC)', () => {
    expect(cronOf({ frequency: 'WEEKLY', dayOfWeek: 0, dayOfMonth: null, hourUtc: 23 })).toBe(
      '0 23 * * 0',
    );
    expect(cronOf({ frequency: 'MONTHLY', dayOfWeek: null, dayOfMonth: 28, hourUtc: 0 })).toBe(
      '0 0 28 * *',
    );
  });
});
