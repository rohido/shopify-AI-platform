import { type LoginPage, unanswered } from '../../login-pages.js';
import { type CrawlAuditInput, defineRule, type Finding } from '../../types.js';
import { framingProblem } from './frame-protection.js';

/**
 * Login pages (P11-05, D-061): read at the STANDARD level on self-hosted sites with a plain GET,
 * like a visitor opening them. Only the response is judged; nothing is ever submitted.
 */

const security = { module: 'SECURITY', category: 'SECURITY' } as const;

/**
 * Login forms the site serves itself: the page answered and shows a password field. Once each,
 * however many of the site's addresses lead there (`/account` → `/account/login`).
 */
export function ownLoginPages(input: CrawlAuditInput): LoginPage[] {
  const byUrl = new Map<string, LoginPage>();
  for (const page of input.login?.pages ?? []) {
    const own =
      page.offSite === null && page.passwordField && page.status >= 200 && page.status < 300;
    if (own && !byUrl.has(page.finalUrl)) {
      byUrl.set(page.finalUrl, page);
    }
  }
  return [...byUrl.values()];
}

export const loginFrameProtection = defineRule<CrawlAuditInput>({
  ...security,
  id: 'sec.login.frame_protection',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  scope: 'PAGE',
  title: 'Login page can be framed by other sites',
  description:
    'Another site can show the login form inside an invisible frame and trick visitors into clicking or typing on it (clickjacking).',
  recommendation:
    'Send "Content-Security-Policy: frame-ancestors \'self\'" (or X-Frame-Options: DENY) with every login page.',
  evaluate(input) {
    const scan = input.login;
    if (!scan) {
      // Not read at this scan level, or the platform serves the logins: nothing to vouch for.
      return { applicable: 0, findings: [], partial: true };
    }
    const pages = ownLoginPages(input);
    const findings: Finding[] = pages.flatMap((page) => {
      const problem = framingProblem(page.headers);
      return problem
        ? [
            {
              entityKey: page.finalUrl,
              pageUrl: page.finalUrl,
              detail: problem,
              evidence: [
                { kind: 'url', label: 'Login page', url: page.finalUrl },
                {
                  kind: 'code',
                  label: 'Response headers',
                  code: ['x-frame-options', 'content-security-policy']
                    .map((name) => `${name}: ${page.headers[name] ?? '(not sent)'}`)
                    .join('\n'),
                },
              ],
            },
          ]
        : [];
    });
    return {
      applicable: pages.length,
      findings,
      checked: pages.map((page) => page.finalUrl),
      // Candidates left unread can't vouch for login pages found earlier.
      partial: unanswered(scan) > 0,
    };
  },
});
