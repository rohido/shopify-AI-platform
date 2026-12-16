import { describe, expect, it } from 'vitest';
import { scoreBand } from './scores.js';

describe('scoreBand', () => {
  it('turns amber below 90 and red below 50', () => {
    expect([100, 90, 89, 50, 49, 0].map(scoreBand)).toEqual([
      'GOOD',
      'GOOD',
      'FAIR',
      'FAIR',
      'POOR',
      'POOR',
    ]);
  });
});
