import type { PrivacyDto } from '@qa/core';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { APP_CONFIG } from '../src/common/config/app-config.js';
import { createTestApp, testConfig } from './helpers/test-app.js';
import { API } from './helpers/users.js';

describe('privacy policy (P13-06)', () => {
  const policy = async (env: Record<string, string>) => {
    const t = await createTestApp([[APP_CONFIG, testConfig(env)]]);
    try {
      return await request(t.http).get(`${API}/privacy`);
    } finally {
      await t.close();
    }
  };

  it('tells anyone what this deployment keeps, for how long and with whose help', async () => {
    const response = await policy({
      COMPANY_NAME: 'Example Ltd',
      COMPANY_ADDRESS: '1 Example Road, Pune, India',
      HOSTING_PROVIDER: 'Example Hosting',
      HOSTING_LOCATION: 'India',
      SUPPORT_EMAIL: 'help@example.com',
      ERASURE_GRACE_DAYS: '7',
      EVIDENCE_RETENTION_DAYS: '90',
      BACKUP_RETENTION_DAYS: '10',
    });
    expect(response.status).toBe(200);
    const { company, retention, subProcessors, sellsPlans } = response.body as PrivacyDto;
    expect(company).toEqual({
      name: 'Example Ltd',
      address: '1 Example Road, Pune, India',
      email: 'help@example.com',
    });
    expect(retention).toEqual({
      graceDays: 7,
      evidenceDays: 90,
      pageCopyDays: 14,
      sessionDays: 14,
      backupDays: 10,
    });
    expect(subProcessors.map(({ name }) => name)).toEqual(['Example Hosting']);
    expect(sellsPlans).toBe(false);
  });

  it('has none where no company answers for the deployment', async () => {
    expect((await policy({})).status).toBe(404);
  });
});
