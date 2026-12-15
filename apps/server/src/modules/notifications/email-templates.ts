import { esc } from '../../common/html/escape.js';
import type { OutgoingMail } from '../../common/mail/mail.module.js';

/** Plain, client-safe email layouts (inline styles, no images, every value escaped). */

const NOTIFICATION_FOOTER =
  "You receive this because your address is on this project's notification list.";

/** Subjects are headers: user-supplied names must not break them across lines. */
const oneLine = (value: string) => value.replace(/[\r\n\t]+/g, ' ').trim();

const shell = (title: string, body: string, footer = NOTIFICATION_FOOTER) =>
  `<!doctype html><html lang="en"><body style="margin:0;background:#f4f4f5;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#18181b">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:10px;padding:24px">
<tr><td><div style="font-size:12px;color:#71717a">QA Intelligence</div><h1 style="font-size:20px;margin:6px 0 16px">${esc(title)}</h1>${body}
<p style="font-size:12px;color:#a1a1aa;margin-top:24px">${esc(footer)}</p></td></tr>
</table></td></tr></table></body></html>`;

const button = (href: string, label: string) =>
  `<p style="margin:20px 0"><a href="${esc(href)}" style="background:#18181b;color:#fff;text-decoration:none;padding:10px 16px;border-radius:6px;font-size:14px">${esc(label)}</a></p>`;

export interface AuditSummary {
  projectName: string;
  status: string;
  overall: number | null;
  scores: { label: string; score: number | null }[];
  bySeverity: { CRITICAL: number; HIGH: number; MEDIUM: number; LOW: number };
  newIssues: number;
  fixedIssues: number;
  url: string;
}

export function auditCompletedEmail(summary: AuditSummary): Omit<OutgoingMail, 'to'> {
  const status = summary.status.toLowerCase();
  const subject = oneLine(
    `Audit ${status}: ${summary.projectName} — health ${summary.overall ?? '—'}`,
  );
  const scores = summary.scores
    .map(
      (row) =>
        `<tr><td style="padding:4px 0">${esc(row.label)}</td><td style="padding:4px 0;text-align:right;font-weight:600">${esc(row.score ?? '—')}</td></tr>`,
    )
    .join('');
  const html = shell(
    `Audit ${status} for ${summary.projectName}`,
    `<p style="font-size:14px">Overall health: <strong>${esc(summary.overall ?? '—')}</strong></p>
<table role="presentation" width="100%" style="font-size:14px;border-top:1px solid #e4e4e7;border-bottom:1px solid #e4e4e7;margin:8px 0">${scores}</table>
<p style="font-size:14px">Open findings: ${summary.bySeverity.CRITICAL} critical · ${summary.bySeverity.HIGH} high · ${summary.bySeverity.MEDIUM} medium · ${summary.bySeverity.LOW} low<br>
Since the previous audit: ${summary.newIssues} new · ${summary.fixedIssues} fixed</p>${button(summary.url, 'Open the audit')}`,
  );
  const text = [
    `Audit ${status} for ${summary.projectName}`,
    `Overall health: ${summary.overall ?? '—'}`,
    ...summary.scores.map((row) => `${row.label}: ${row.score ?? '—'}`),
    `Open findings: ${summary.bySeverity.CRITICAL} critical, ${summary.bySeverity.HIGH} high, ${summary.bySeverity.MEDIUM} medium, ${summary.bySeverity.LOW} low`,
    `Since the previous audit: ${summary.newIssues} new, ${summary.fixedIssues} fixed`,
    summary.url,
  ].join('\n');
  return { subject, html, text };
}

export function newCriticalIssuesEmail(input: {
  projectName: string;
  issues: { title: string; module: string }[];
  total: number;
  url: string;
}): Omit<OutgoingMail, 'to'> {
  const subject = oneLine(
    `${input.total} new critical issue${input.total === 1 ? '' : 's'} on ${input.projectName}`,
  );
  const items = input.issues
    .map(
      (issue) =>
        `<li style="margin:4px 0">${esc(issue.title)} <span style="color:#71717a">· ${esc(issue.module)}</span></li>`,
    )
    .join('');
  const html = shell(
    subject,
    `<p style="font-size:14px">The latest audit found critical problems that block shoppers or put the store at risk:</p>
<ul style="font-size:14px;padding-left:18px">${items}</ul>${input.total > input.issues.length ? `<p style="font-size:13px;color:#71717a">… and ${input.total - input.issues.length} more.</p>` : ''}${button(input.url, 'Review the issues')}`,
  );
  const text = [
    subject,
    ...input.issues.map((issue) => `- ${issue.title} (${issue.module})`),
    input.url,
  ].join('\n');
  return { subject, html, text };
}

export function invitationEmail(input: {
  organizationName: string;
  inviterName: string | null;
  role: string;
  url: string;
  expiresAt: Date;
}): Omit<OutgoingMail, 'to'> {
  const subject = oneLine(`You're invited to ${input.organizationName} on QA Intelligence`);
  const who = input.inviterName ? `${input.inviterName} invited you` : 'You have been invited';
  const html = shell(
    `Join ${input.organizationName}`,
    `<p style="font-size:14px">${esc(who)} to join <strong>${esc(input.organizationName)}</strong> as ${esc(input.role.toLowerCase())}.</p>
${button(input.url, 'Accept the invitation')}
<p style="font-size:12px;color:#71717a">The link expires on ${esc(input.expiresAt.toUTCString())}. If you didn't expect this email, you can ignore it.</p>`,
    'Sent on behalf of a workspace administrator.',
  );
  const text = [
    `${who} to join ${input.organizationName} as ${input.role.toLowerCase()}.`,
    input.url,
    `Expires ${input.expiresAt.toUTCString()}`,
  ].join('\n');
  return { subject, html, text };
}

export function passwordResetEmail(input: {
  url: string;
  minutes: number;
}): Omit<OutgoingMail, 'to'> {
  const why = 'Someone, hopefully you, asked for a new password for this address.';
  const note = `The link works once, for ${input.minutes} minutes. If it wasn’t you, ignore this email: your password stays as it is.`;
  const html = shell(
    'Choose a new password',
    `<p style="font-size:14px">${why}</p>${button(input.url, 'Choose a new password')}
<p style="font-size:12px;color:#71717a">${note}</p>`,
    'Sent because a new password was asked for on the sign-in page.',
  );
  return {
    subject: 'Choose a new password for QA Intelligence',
    html,
    text: [why, input.url, note].join('\n'),
  };
}

export function passwordChangedEmail(input: {
  resetUrl: string;
  supportEmail: string | null;
}): Omit<OutgoingMail, 'to'> {
  const what = 'The password of your account was changed, and other devices were signed out.';
  const otherwise = `If it wasn’t you, choose a new one at once${input.supportEmail ? ` and tell ${input.supportEmail}` : ''}.`;
  const html = shell(
    'Your password was changed',
    `<p style="font-size:14px">${what}</p>
<p style="font-size:14px">${esc(otherwise)}</p>${button(input.resetUrl, 'Choose a new password')}`,
    'Sent to the address of the account, whenever its password changes.',
  );
  return {
    subject: 'Your QA Intelligence password was changed',
    html,
    text: [what, otherwise, input.resetUrl].join('\n'),
  };
}

export function workspaceDeletedEmail(input: {
  organizationName: string;
  deletedBy: string;
  erasedAfter: Date;
  supportEmail: string | null;
}): Omit<OutgoingMail, 'to'> {
  const until = input.erasedAfter.toUTCString();
  const subject = oneLine(`${input.organizationName} was deleted`);
  const what = `${input.deletedBy} deleted the workspace ${input.organizationName}. Nobody can open it any more, and its audits have stopped.`;
  const then = `Its projects, audits, issues and files are erased for good after ${until}.`;
  const back = input.supportEmail
    ? `If this was a mistake, write to ${input.supportEmail} before then and it can be restored.`
    : 'If this was a mistake, ask whoever runs the platform to restore it before then.';
  const html = shell(
    'A workspace was deleted',
    [what, then, back].map((text) => `<p style="font-size:14px">${esc(text)}</p>`).join('\n'),
    'Sent to the owners and admins of the workspace.',
  );
  return { subject, html, text: [what, then, back].join('\n') };
}

/** For the platform's operators: something about the server needs a hand. */
export function platformProblemEmail(input: {
  text: string;
  url: string;
}): Omit<OutgoingMail, 'to'> {
  const html = shell(
    'The platform needs attention',
    `<p style="font-size:14px">${esc(input.text)}</p>${button(input.url, 'Open the queues')}`,
    'You receive this because you operate this platform; once a day while it lasts.',
  );
  return {
    subject: 'The platform needs attention',
    html,
    text: [input.text, input.url].join('\n'),
  };
}

/** For the platform's operators: what failed since the last such email, queue by queue. */
export function jobsFailedEmail(input: {
  failures: { queue: string; count: number; reasons: string[] }[];
  url: string;
}): Omit<OutgoingMail, 'to'> {
  const total = input.failures.reduce((sum, { count }) => sum + count, 0);
  const jobs = `${total} ${total === 1 ? 'job' : 'jobs'} failed`;
  const line = (failure: (typeof input.failures)[number]) => `${failure.queue}: ${failure.count}`;
  const html = shell(
    jobs,
    `${input.failures
      .map(
        (failure) =>
          `<p style="font-size:14px;margin:12px 0 4px"><strong>${esc(line(failure))}</strong></p><ul style="font-size:13px;margin:0;padding-left:18px;color:#52525b">${failure.reasons.map((reason) => `<li>${esc(reason || 'No reason given')}</li>`).join('')}</ul>`,
      )
      .join('')}${button(input.url, 'Open the queues')}`,
    'You receive this because you operate this platform.',
  );
  const text = [
    jobs,
    ...input.failures.flatMap((failure) => [
      line(failure),
      ...failure.reasons.map((reason) => `- ${reason || 'No reason given'}`),
    ]),
    input.url,
  ].join('\n');
  return { subject: jobs, html, text };
}
