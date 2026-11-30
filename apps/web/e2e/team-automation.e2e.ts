import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { launchBrowser } from '@qa/browser';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Schedules, notifications and invitations (P6-05, P6-07) through the real UI. Invitation links
 * are read from the API's file mail driver (MAIL_DIR), as a developer would.
 */
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3100';
const MAIL_DIR = process.env.E2E_MAIL_DIR ?? path.resolve('../server/.data/mail');
const PASSWORD = 'e2e-password-123';
const stamp = Date.now();
const inviteeEmail = `e2e-invitee-${stamp}@example.com`;

async function register(page: Page, name: string, email: string): Promise<void> {
  await page.getByLabel('Full name').fill(name);
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
}

/** The invitation link from the newest email sent to `to`. */
async function invitationLink(to: string): Promise<string> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const files = (await readdir(MAIL_DIR).catch(() => [])).filter((file) =>
      file.endsWith('.json'),
    );
    const dated = await Promise.all(
      files.map(async (file) => ({ file, at: (await stat(path.join(MAIL_DIR, file))).mtimeMs })),
    );
    for (const { file } of dated.sort((a, b) => b.at - a.at)) {
      const mail = JSON.parse(await readFile(path.join(MAIL_DIR, file), 'utf8')) as {
        to: string[];
        text: string;
      };
      const link = mail.to.includes(to)
        ? /https?:\/\/\S+\/invite\/[\w-]{43}/.exec(mail.text)
        : null;
      if (link) {
        return link[0];
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`No invitation email for ${to} in ${MAIL_DIR}`);
}

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

describe('team and automation (P6-05, P6-07)', () => {
  let browser: Browser;
  let owner: BrowserContext;
  let page: Page;

  beforeAll(async () => {
    const health = await fetch(`${BASE}/login`).catch(() => null);
    if (!health?.ok) {
      throw new Error(`No web app at ${BASE}: start the local stack first.`);
    }
    browser = await launchBrowser();
    owner = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    page = await owner.newPage();
    await page.goto(`${BASE}/register`);
    await register(page, 'E2E Admin', `e2e-admin-${stamp}@example.com`);
    await page.waitForURL('**/dashboard');
  });
  afterAll(async () => {
    await browser?.close();
  });

  it('schedules weekly audits and email notifications for a project', async () => {
    await page.getByRole('button', { name: 'New project' }).first().click();
    await page.getByLabel('Project name').fill(`Scheduled store ${stamp}`);
    await page.getByLabel('Store URL').fill('http://demo-shop.com');
    await page.getByRole('button', { name: 'Create project' }).click();
    await page.waitForURL('**/projects/*');
    await page.goto(`${page.url()}/settings`);
    await page.getByText('Scheduled audits').waitFor();

    await page.getByRole('combobox', { name: 'Day' }).click();
    await page.getByRole('option', { name: 'Friday' }).click();
    await page.getByRole('combobox', { name: 'Time' }).click();
    await page.getByRole('option', { name: '09:00 UTC' }).click();
    await page.getByRole('button', { name: 'Create schedule' }).click();
    await page.getByText('Schedule saved').waitFor();
    await page.getByText('Next audit:').waitFor();
    await page.getByRole('button', { name: 'Remove schedule' }).waitFor();

    await page.getByRole('checkbox', { name: 'When an audit finishes' }).click();
    await page.getByRole('button', { name: 'Add my email' }).click();
    await expect(page.getByLabel('Recipients').inputValue()).resolves.toBe(
      `e2e-admin-${stamp}@example.com`,
    );
    await page.getByRole('button', { name: 'Save notifications' }).click();
    await page.getByText('Notification settings saved').waitFor();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(500);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  it('invites a teammate who signs up from the link and joins with the invited role', async () => {
    await page.goto(`${BASE}/settings`);
    await page.getByRole('button', { name: 'Invite member' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Email').fill(inviteeEmail);
    await dialog.getByRole('combobox', { name: 'Role' }).click();
    await page.getByRole('option', { name: /^Viewer/ }).click();
    await dialog.getByRole('button', { name: 'Send invitation' }).click();
    await page.getByText(`Invitation sent to ${inviteeEmail}`).waitFor();
    await page.getByRole('cell', { name: inviteeEmail, exact: true }).waitFor();

    const link = await invitationLink(inviteeEmail);
    const inviteeContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const invitee = await inviteeContext.newPage();
    await invitee.goto(link.replace(/^https?:\/\/[^/]+/, BASE));
    const heading = invitee.getByText(/^Join /).first();
    await heading.waitFor();
    const organizationName = ((await heading.textContent()) ?? '').replace(/^Join /, '');
    expect(await overflow(invitee)).toBeLessThanOrEqual(0);

    // Link-styled buttons (Base UI `nativeButton={false}`) expose role=button.
    await invitee.getByText('Create an account').click();
    await invitee.waitForURL('**/register?next=*');
    await register(invitee, 'E2E Invitee', inviteeEmail);
    await invitee.waitForURL('**/invite/*');
    await invitee.getByRole('button', { name: 'Accept invitation' }).click();
    await invitee.waitForURL('**/dashboard');
    await invitee.getByText(`You joined ${organizationName}`).waitFor();
    await invitee.getByText(organizationName).first().waitFor();

    // Used links stop working; the pending list empties.
    await invitee.goto(link.replace(/^https?:\/\/[^/]+/, BASE));
    await invitee.getByText('Invitation not valid').waitFor();
    await page.reload();
    await page.getByText('No pending invitations.').waitFor();
    await page.getByText('E2E Invitee').waitFor();
    await inviteeContext.close();
  });
});
