import { describe, expect, it } from 'vitest';
import { auditCompletedEmail, invitationEmail, newCriticalIssuesEmail } from './email-templates.js';

const summary = {
  projectName: '<img src=x onerror=alert(1)>\nShop',
  status: 'PARTIAL',
  overall: 72,
  scores: [
    { label: 'SEO', score: 80 },
    { label: 'UX', score: null },
  ],
  bySeverity: { CRITICAL: 1, HIGH: 2, MEDIUM: 3, LOW: 4 },
  newIssues: 5,
  fixedIssues: 6,
  url: 'https://app.example.com/audits/run-1?a=1&b=2',
};

describe('email templates', () => {
  it('summarize an audit with every user-supplied value escaped', () => {
    const mail = auditCompletedEmail(summary);
    expect(mail.subject).toBe('Audit partial: <img src=x onerror=alert(1)> Shop — health 72');
    expect(mail.html).not.toContain('<img');
    expect(mail.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(mail.html).toContain('href="https://app.example.com/audits/run-1?a=1&amp;b=2"');
    expect(mail.text).toContain('UX: —');
    expect(mail.text).toContain('Open findings: 1 critical, 2 high, 3 medium, 4 low');
    expect(mail.text).toContain('Since the previous audit: 5 new, 6 fixed');
    expect(mail.text.endsWith(summary.url)).toBe(true);
  });

  it('list new critical issues and say how many more there are', () => {
    const mail = newCriticalIssuesEmail({
      projectName: 'Shop',
      issues: [{ title: 'Secret <key> exposed', module: 'Security' }],
      total: 3,
      url: 'https://app.example.com/audits/run-1',
    });
    expect(mail.subject).toBe('3 new critical issues on Shop');
    expect(mail.html).toContain('Secret &lt;key&gt; exposed');
    expect(mail.html).toContain('… and 2 more.');
    expect(mail.text).toContain('- Secret <key> exposed (Security)');
    expect(
      newCriticalIssuesEmail({ projectName: 'Shop', issues: [], total: 1, url: 'u' }).subject,
    ).toBe('1 new critical issue on Shop');
  });

  it('invite with the inviter, role, link and expiry', () => {
    const mail = invitationEmail({
      organizationName: 'Acme & Co',
      inviterName: null,
      role: 'ADMIN',
      url: 'https://app.example.com/invite/token',
      expiresAt: new Date('2026-12-07T10:00:00Z'),
    });
    expect(mail.subject).toBe("You're invited to Acme & Co on QA Intelligence");
    expect(mail.html).toContain('<strong>Acme &amp; Co</strong> as admin');
    expect(mail.html).toContain('Sent on behalf of a workspace administrator.');
    expect(mail.html).not.toContain('notification list');
    expect(mail.text).toContain('You have been invited to join Acme & Co as admin.');
    expect(mail.text).toContain('Expires Mon, 07 Dec 2026 10:00:00 GMT');
  });
});
