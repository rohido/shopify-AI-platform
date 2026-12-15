import { describe, expect, it } from 'vitest';
import { decideScanLevel, type ScanLevelRequest } from './security-scan-level.js';

const base: ScanLevelRequest = {
  requested: undefined,
  inherited: 'PASSIVE',
  covered: 'AUTHORIZED_ACTIVE',
  verified: true,
  canAuthorize: true,
  consent: false,
  trigger: 'MANUAL',
};

describe('security scan level of an audit (D-057)', () => {
  it('runs an asked-for level when the domain and the person allow it', () => {
    expect(decideScanLevel({ ...base, requested: 'PASSIVE', verified: false })).toEqual({
      level: 'PASSIVE',
    });
    expect(decideScanLevel({ ...base, requested: 'STANDARD' })).toEqual({ level: 'STANDARD' });
    expect(decideScanLevel({ ...base, requested: 'AUTHORIZED_ACTIVE', consent: true })).toEqual({
      level: 'AUTHORIZED_ACTIVE',
    });
  });

  it('refuses an asked-for level the domain or the person doesn’t allow, saying why', () => {
    expect(decideScanLevel({ ...base, requested: 'STANDARD', verified: false })).toEqual({
      refused: expect.stringContaining('Verify the domain'),
    });
    expect(
      decideScanLevel({ ...base, requested: 'AUTHORIZED_ACTIVE', consent: true, verified: false }),
    ).toEqual({ refused: expect.stringContaining('Verify the domain') });
    expect(decideScanLevel({ ...base, requested: 'AUTHORIZED_ACTIVE' })).toEqual({
      refused: expect.stringContaining('authorized to test'),
    });
    expect(
      decideScanLevel({
        ...base,
        requested: 'AUTHORIZED_ACTIVE',
        consent: true,
        canAuthorize: false,
      }),
    ).toEqual({ refused: expect.stringContaining('Only workspace admins') });
    expect(
      decideScanLevel({
        ...base,
        requested: 'AUTHORIZED_ACTIVE',
        consent: true,
        trigger: 'SCHEDULE',
      }),
    ).toEqual({ refused: expect.stringContaining('can’t be scheduled') });
  });

  it('lowers an inherited level to what the domain allows without consent', () => {
    expect(decideScanLevel({ ...base, inherited: 'STANDARD' })).toEqual({ level: 'STANDARD' });
    expect(decideScanLevel({ ...base, inherited: 'STANDARD', verified: false })).toEqual({
      level: 'PASSIVE',
    });
    // Consent given for nothing in particular doesn't lift an inherited level.
    expect(decideScanLevel({ ...base, inherited: 'AUTHORIZED_ACTIVE', consent: true })).toEqual({
      level: 'STANDARD',
    });
    expect(
      decideScanLevel({
        ...base,
        inherited: 'AUTHORIZED_ACTIVE',
        verified: false,
        trigger: 'SCHEDULE',
      }),
    ).toEqual({ level: 'PASSIVE' });
  });

  it('lowers an inherited level to what the plan covers', () => {
    const inherited = { ...base, requested: undefined, inherited: 'STANDARD' as const };
    expect(decideScanLevel({ ...inherited, verified: true })).toEqual({ level: 'STANDARD' });
    expect(decideScanLevel({ ...inherited, verified: true, covered: 'PASSIVE' })).toEqual({
      level: 'PASSIVE',
    });
  });
});
