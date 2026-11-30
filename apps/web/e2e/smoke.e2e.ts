import { launchBrowser } from '@qa/browser';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_BASE } from '../src/lib/api/client';
import { e2eEnv } from './e2e-env';

/**
 * Web app smoke suite (P5-09) against a running local stack — see README "End-to-end smoke
 * tests". It drives the real UI in Playwright's headless shell (the browser engine's setup).
 */
const { baseUrl: BASE, storeUrl: STORE, password: PASSWORD } = e2eEnv;
const stamp = Date.now();

async function register(context: BrowserContext, name: string, email: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${BASE}/register`);
  await page.getByLabel('Full name').fill(name);
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.waitForURL('**/dashboard');
  return page;
}

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

describe('web app smoke (P5-09)', () => {
  let browser: Browser;
  let owner: BrowserContext;
  let page: Page;
  let projectUrl = '';
  let auditUrl = '';

  beforeAll(async () => {
    const health = await fetch(`${BASE}/login`).catch(() => null);
    if (!health?.ok) {
      throw new Error(
        `No web app at ${BASE}: start the local stack first (README "End-to-end smoke tests").`,
      );
    }
    browser = await launchBrowser();
    owner = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    page = await register(owner, 'E2E Owner', `e2e-owner-${stamp}@example.com`);
  });
  afterAll(async () => {
    await browser?.close();
  });

  it('creates a project and runs an audit to completion with live progress', async () => {
    await page.getByRole('button', { name: 'New project' }).first().click();
    await page.getByLabel('Project name').fill(`E2E store ${stamp}`);
    await page.getByLabel('Store URL').fill(STORE);
    await page.getByRole('button', { name: 'Create project' }).click();
    await page.waitForURL('**/projects/*');
    projectUrl = page.url();

    await page.getByRole('button', { name: 'Start audit' }).click();
    for (const module of [/UX/, /Content/, /Security/]) {
      const box = page.getByRole('checkbox', { name: module });
      if (await box.isChecked()) {
        await box.click();
      }
    }
    await page.getByRole('dialog').getByRole('button', { name: 'Start audit' }).click();
    await page.waitForURL('**/audits/*');
    auditUrl = page.url();
    await page.getByText('Completed', { exact: true }).first().waitFor({ timeout: 240_000 });
    await expect(page.getByText('SEO').first().isVisible()).resolves.toBe(true);
    await expect(page.getByText('UI', { exact: true }).first().isVisible()).resolves.toBe(true);
  }, 300_000);

  it('hides changes from viewers', async () => {
    const viewerEmail = `e2e-viewer-${stamp}@example.com`;
    const viewerContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const viewer = await register(viewerContext, 'E2E Viewer', viewerEmail);
    const added = await page.evaluate(
      async ({ api, email }) => {
        const me = await (await fetch(`${api}/auth/me`)).json();
        const orgId = me.organizations[0].id as string;
        const response = await fetch(`${api}/organizations/${orgId}/members`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email, role: 'VIEWER' }),
        });
        return { status: response.status, orgId };
      },
      { api: API_BASE, email: viewerEmail },
    );
    expect(added.status).toBe(201);
    await viewer.evaluate(
      (orgId) => window.localStorage.setItem('qa.activeOrganization', orgId),
      added.orgId,
    );
    await viewer.goto(projectUrl);
    await viewer.getByRole('link', { name: 'Overview' }).first().waitFor();
    expect(await viewer.getByRole('button', { name: 'Start audit' }).count()).toBe(0);
    await viewerContext.close();
  });

  it('fits a 390 px phone and switches to dark mode', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const url of [`${BASE}/dashboard`, projectUrl, auditUrl, `${projectUrl}/issues`]) {
      await page.goto(url);
      await page.waitForLoadState('load');
      await page.waitForTimeout(800);
      expect(await overflow(page), url).toBeLessThanOrEqual(0);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: 'Change theme' }).click();
    await page.getByRole('menuitem', { name: 'Dark' }).click();
    await expect(
      page.evaluate(() => document.documentElement.classList.contains('dark')),
    ).resolves.toBe(true);
  });
});
