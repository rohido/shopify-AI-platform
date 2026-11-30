import type { UxFacts } from '@qa/core';
import type { UxAuditInput } from './types.js';

export function uxFacts(input: UxAuditInput, durationMs: number): UxFacts {
  const count = (status: string) =>
    input.results.filter((result) => result.status === status).length;
  return {
    kind: 'UX',
    tests: input.results.length,
    passed: count('PASSED'),
    failed: count('FAILED'),
    skipped: count('SKIPPED'),
    errored: count('ERRORED'),
    durationMs: Math.round(durationMs),
  };
}
