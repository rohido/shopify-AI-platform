import { describe, expect, it } from 'vitest';
import { cronOf } from './schedule-timer.js';

describe('cronOf', () => {
  it('runs every day, weekly on a weekday or monthly on a day, on the hour (UTC)', () => {
    const none = { dayOfWeek: null, dayOfMonth: null };
    expect(cronOf({ ...none, frequency: 'DAILY', hourUtc: 6 })).toBe('0 6 * * *');
    expect(cronOf({ ...none, frequency: 'WEEKLY', dayOfWeek: 0, hourUtc: 23 })).toBe('0 23 * * 0');
    expect(cronOf({ ...none, frequency: 'MONTHLY', dayOfMonth: 28, hourUtc: 0 })).toBe(
      '0 0 28 * *',
    );
  });
});
