import { describe, expect, it } from 'vitest';
import { AUDIT_MODULES } from './enums.js';
import { DEFAULT_PLANS, planIdSchema, planSchema } from './plans.js';

describe('plans (D-003, D-073)', () => {
  it('ships valid plans under valid ids', () => {
    expect(Object.keys(DEFAULT_PLANS)).toEqual(['INTERNAL', 'FREE', 'STARTER', 'PRO', 'AGENCY']);
    for (const [id, plan] of Object.entries(DEFAULT_PLANS)) {
      expect(planIdSchema.safeParse(id).success, id).toBe(true);
      expect(planSchema.parse(plan), id).toEqual(plan);
    }
  });

  it('puts no limit on internal workspaces', () => {
    expect(DEFAULT_PLANS.INTERNAL).toMatchObject({
      stores: null,
      members: null,
      auditsPerStore: null,
      pagesPerAudit: null,
      aiBudgetUsd: null,
      modules: [...AUDIT_MODULES],
    });
  });

  it('refuses a plan with a misspelled, missing or impossible limit', () => {
    const { stores: _, ...missing } = DEFAULT_PLANS.FREE ?? {};
    expect(planSchema.safeParse(missing).success).toBe(false);
    const free = DEFAULT_PLANS.FREE;
    expect(planSchema.safeParse({ ...free, storess: 2 }).success).toBe(false);
    expect(planSchema.safeParse({ ...free, stores: -1 }).success).toBe(false);
    expect(planSchema.safeParse({ ...free, modules: [] }).success).toBe(false);
    expect(planIdSchema.safeParse('pro plan').success).toBe(false);
  });
});
