import type { Locator, Page, Request } from 'playwright-core';
import type { PageSession } from './session.js';
import { waitForQuietNetwork } from './stabilize.js';
import {
  type Ctx,
  inSessionSteps,
  type Outcome,
  open,
  type RecordStep,
  skipped,
} from './ux-session.js';
import type { UxTestId, UxTestResult } from './ux-types.js';

/**
 * Form journeys (P9-05): the platform's own newsletter signup and contact form must tell a shopper
 * that a required field is empty or the email is invalid. Only submissions the platform is sure
 * to refuse leave the page — the email empty or without an “@”, which the session's guard checks
 * again (`isSafeFormSubmission`) — so nothing is ever sent, subscribed or emailed.
 */

const FORM_MARK = 'data-qa-form';
const INVALID_MARK = 'data-qa-invalid';
const WATCHED_MARK = 'data-qa-watched';
/** Not an address (no “@”): the platform can never accept it. */
export const INVALID_EMAIL = 'qa-invalid-email';
/** For the other required fields, so the email is the only thing wrong. */
const FILLER = 'QA validation check, please ignore';
const FILLER_PHONE = '0000000000';
const EMAIL_FIELD = 'input[type="email"], input[name*="email" i]';
const SUBMIT_BUTTON = 'button[type="submit"], input[type="submit"], button:not([type])';
const CLICK_MS = 2_000;
/** A submission that reaches the store: the POST, its redirect and the page after it. */
const SUBMIT_WAIT_MS = 25_000;
/** Contact pages tried, at most (each is a page load). */
const MAX_CONTACT_PAGES = 2;

type Kind = 'newsletter' | 'contact';
type Probe = 'empty' | 'invalid';

const FORMS: Record<
  Kind,
  { formType: string; label: string; where: string; steps: Record<Probe, UxTestId> }
> = {
  newsletter: {
    formType: 'customer',
    label: 'newsletter signup',
    where: 'Store pages (footer)',
    steps: { empty: 'form.newsletter_required', invalid: 'form.newsletter_email' },
  },
  contact: {
    formType: 'contact',
    label: 'contact form',
    where: 'Contact page',
    steps: { empty: 'form.contact_required', invalid: 'form.contact_email' },
  },
};

const STEPS = [
  { testId: 'form.newsletter_required', name: 'Newsletter signup won’t go out empty' },
  { testId: 'form.newsletter_email', name: 'Newsletter signup rejects an invalid email' },
  { testId: 'form.contact_required', name: 'Contact form won’t go out with required fields empty' },
  { testId: 'form.contact_email', name: 'Contact form rejects an invalid email' },
] as const satisfies readonly { testId: UxTestId; name: string }[];

/** What a shopper saw after submitting: the evidence the verdict is drawn from. */
export interface Attempt {
  /** Fields the browser refused, with its message (`email`: the email field). */
  native: { email: boolean; message: string }[];
  /** Error messages shown with the form afterwards (by the theme or after the store answered). */
  messages: string[];
  /** A success state: the platform's `…_posted=true` or a success message. */
  success: boolean;
  /** The store answered with its bot check. */
  challenge: boolean;
  /** The page protects its forms with a captcha, which this audit doesn't load. */
  captcha: boolean;
  /** The audit's guard stopped the submission: not one the platform is sure to refuse. */
  refused: boolean;
}

type Verdict = Pick<Outcome, 'status' | 'actual' | 'failureReason' | 'details'>;

const notJudged = (actual: string): Verdict => ({
  status: 'SKIPPED',
  actual,
  failureReason: null,
  details: [],
});

/** The verdict on one submission (pure). */
export function judgeAttempt(attempt: Attempt, probe: Probe): Verdict {
  const native = probe === 'empty' ? attempt.native : attempt.native.filter((field) => field.email);
  const first = native[0];
  if (first) {
    return {
      status: 'PASSED',
      actual: `The browser stops it: “${first.message}”`,
      failureReason: null,
      details: native.map((field) => field.message),
    };
  }
  const other = attempt.native[0];
  if (other) {
    return notJudged(`Another field stopped the form first: “${other.message}”`);
  }
  const message = attempt.messages[0];
  if (message) {
    return {
      status: 'PASSED',
      actual: `Message shown: “${message}”`,
      failureReason: null,
      details: attempt.messages,
    };
  }
  if (attempt.success) {
    return {
      status: 'FAILED',
      actual: 'The form reported success',
      failureReason:
        probe === 'empty'
          ? 'The form accepts a submission with required fields empty'
          : 'The form accepts an invalid email',
      details: [],
    };
  }
  if (attempt.challenge) {
    return notJudged('The store answered with a captcha (bot protection), so it wasn’t judged');
  }
  if (attempt.refused) {
    return notJudged('The form sends its data in a way this audit doesn’t submit');
  }
  if (attempt.captcha) {
    return notJudged('The form is protected by a captcha this audit doesn’t load');
  }
  return {
    status: 'FAILED',
    actual: 'No message',
    failureReason:
      probe === 'empty'
        ? 'Nothing tells the shopper what’s missing'
        : 'Nothing tells the shopper the email is invalid',
    details: [],
  };
}

function outcomeOf(kind: Kind, probe: Probe, url: string, attempt: Attempt): Outcome {
  const form = FORMS[kind];
  return {
    ...judgeAttempt(attempt, probe),
    preconditions: `The ${form.label} on ${url}`,
    pageUrl: url,
    target: `form:has(input[name="form_type"][value="${form.formType}"])`,
    action:
      probe === 'empty'
        ? 'Submit it with the required fields empty'
        : `Submit it with the email “${INVALID_EMAIL}”`,
    expected:
      probe === 'empty'
        ? 'The shopper is told what’s missing'
        : 'The shopper is told the email isn’t valid',
  };
}

/** Marks the first visible form of this type that asks for an email. */
function markForm(page: Page, formType: string): Promise<boolean> {
  return page.evaluate(
    ({ formType, mark, emailField }) => {
      for (const old of document.querySelectorAll(`[${mark}]`)) {
        old.removeAttribute(mark);
      }
      const form = [...document.querySelectorAll('form')].find(
        (candidate) =>
          candidate.querySelector('input[name="form_type"]')?.getAttribute('value') === formType &&
          candidate.querySelector(emailField) !== null &&
          candidate.checkVisibility({ checkVisibilityCSS: true }),
      );
      form?.setAttribute(mark, '');
      return form !== undefined;
    },
    { formType, mark: FORM_MARK, emailField: EMAIL_FIELD },
  );
}

/** The other required fields get filler, so the email is the only thing wrong. */
async function fillRequired(form: Locator): Promise<void> {
  const fields = form.locator(
    ':is(input, textarea, select):is([required], [aria-required="true"])',
  );
  for (const field of await fields.all()) {
    const info = await field
      .evaluate((element) => ({
        tag: element.tagName,
        type: element.getAttribute('type') ?? '',
        name: element.getAttribute('name') ?? '',
      }))
      .catch(() => null);
    if (
      !info ||
      info.type === 'email' ||
      /email/i.test(info.name) ||
      ['hidden', 'submit', 'button', 'file', 'radio'].includes(info.type)
    ) {
      continue;
    }
    if (info.type === 'checkbox') {
      await field.check({ timeout: CLICK_MS }).catch(() => undefined);
    } else if (info.tag === 'SELECT') {
      await field.selectOption({ index: 1 }, { timeout: CLICK_MS }).catch(() => undefined);
    } else {
      await field
        .fill(info.type === 'tel' ? FILLER_PHONE : FILLER, { timeout: CLICK_MS })
        .catch(() => undefined);
    }
  }
}

/** Records the fields the browser refuses (its `invalid` events) on the marked form. */
function watchInvalid(page: Page): Promise<void> {
  return page.evaluate(
    ({ mark, invalid, watched, emailField }) => {
      const form = document.querySelector(`[${mark}]`);
      if (!form) {
        return;
      }
      form.setAttribute(invalid, '[]');
      if (form.hasAttribute(watched)) {
        return;
      }
      form.setAttribute(watched, '');
      form.addEventListener(
        'invalid',
        (event) => {
          const field = event.target;
          if (
            !(
              field instanceof HTMLInputElement ||
              field instanceof HTMLTextAreaElement ||
              field instanceof HTMLSelectElement
            )
          ) {
            return;
          }
          const seen: unknown = JSON.parse(form.getAttribute(invalid) ?? '[]');
          form.setAttribute(
            invalid,
            JSON.stringify([
              ...(Array.isArray(seen) ? seen : []),
              { email: field.matches(emailField), message: field.validationMessage || 'Invalid' },
            ]),
          );
        },
        true,
      );
    },
    { mark: FORM_MARK, invalid: INVALID_MARK, watched: WATCHED_MARK, emailField: EMAIL_FIELD },
  );
}

/** Whether a request comes from the page's own document (service workers have no frame). */
function fromPage(request: Request, page: Page): boolean {
  try {
    return request.frame() === page.mainFrame();
  } catch {
    return false;
  }
}

/** Submits like a shopper (the button, else Enter) and waits for what follows. */
async function submit(page: Page, form: Locator, email: Locator): Promise<boolean> {
  const sent: Request[] = [];
  const onRequest = (request: Request) => {
    if ((request.method() === 'POST' || request.isNavigationRequest()) && fromPage(request, page)) {
      sent.push(request);
    }
  };
  page.on('request', onRequest);
  const navigated = page
    .waitForEvent('framenavigated', {
      predicate: (frame) => frame === page.mainFrame(),
      timeout: SUBMIT_WAIT_MS,
    })
    .then(
      () => true,
      () => false,
    );
  try {
    await form.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    const clicked = await form
      .locator(SUBMIT_BUTTON)
      .filter({ visible: true })
      .first()
      .click({ timeout: CLICK_MS })
      .then(
        () => true,
        () => false,
      );
    if (!clicked) {
      await email.press('Enter', { timeout: CLICK_MS }).catch(() => undefined);
    }
    await page.waitForTimeout(800);
    if (sent.some((request) => request.isNavigationRequest())) {
      if (await navigated) {
        await page.waitForLoadState('load', { timeout: SUBMIT_WAIT_MS }).catch(() => undefined);
      }
      await waitForQuietNetwork(page, 300, 3_000);
    } else if (sent.length > 0) {
      await waitForQuietNetwork(page, 500, 8_000);
    } else {
      // A theme script that checks the form shows its message without a request.
      await page.waitForTimeout(1_200);
    }
  } finally {
    page.off('request', onRequest);
  }
  return sent.length > 0;
}

/** The form after the submission (found again by its type when the page changed). */
function formState(page: Page, formType: string) {
  return page.evaluate(
    ({ formType, mark, invalid, emailField }) => {
      const form =
        document.querySelector(`[${mark}]`) ??
        [...document.querySelectorAll('form')].find(
          (candidate) =>
            candidate.querySelector('input[name="form_type"]')?.getAttribute('value') ===
              formType && candidate.querySelector(emailField) !== null,
        ) ??
        null;
      form?.scrollIntoView({ block: 'center' });
      const scope = form?.parentElement ?? null;
      const shown = (element: Element) =>
        element.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }) &&
        element.getBoundingClientRect().height > 0;
      const text = (element: Element) =>
        (element.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
      const messages = new Set<string>();
      if (scope) {
        const described = [...scope.querySelectorAll('[aria-invalid="true"]')].flatMap((field) =>
          (field.getAttribute('aria-describedby') ?? '').split(/\s+/).flatMap((id) => {
            const target = id ? document.getElementById(id) : null;
            return target ? [target] : [];
          }),
        );
        for (const element of [
          ...scope.querySelectorAll(
            '[role="alert"], [class*="error" i], [id*="error" i], [class*="invalid" i]',
          ),
          ...described,
        ]) {
          if (
            !element.matches('input, textarea, select, button, form') &&
            !element.querySelector('input, textarea, select') &&
            shown(element) &&
            text(element)
          ) {
            messages.add(text(element));
          }
        }
      }
      let seen: unknown = [];
      try {
        seen = JSON.parse(form?.getAttribute(invalid) ?? '[]');
      } catch {
        seen = [];
      }
      const native = (Array.isArray(seen) ? seen : []).flatMap((entry: unknown) =>
        typeof entry === 'object' &&
        entry !== null &&
        'email' in entry &&
        'message' in entry &&
        typeof entry.email === 'boolean' &&
        typeof entry.message === 'string'
          ? [{ email: entry.email, message: entry.message }]
          : [],
      );
      return {
        native,
        messages: [...messages].slice(0, 5),
        success:
          scope !== null &&
          [...scope.querySelectorAll('[class*="success" i], [id*="success" i]')].some(
            (element) => shown(element) && text(element) !== '',
          ),
        captcha:
          document.querySelector(
            'script[src*="captcha" i], iframe[src*="captcha" i], [class*="captcha" i], [data-shopify-captcha]',
          ) !== null,
      };
    },
    { formType, mark: FORM_MARK, invalid: INVALID_MARK, emailField: EMAIL_FIELD },
  );
}

/** One submission of the marked form, with the email given (empty: the required-field probe). */
async function attempt(
  session: PageSession,
  formType: string,
  email: string,
): Promise<Attempt & { submitted: boolean }> {
  const { page } = session;
  const form = page.locator(`[${FORM_MARK}]`);
  const field = form.locator(EMAIL_FIELD).first();
  await field.fill(email, { timeout: CLICK_MS });
  if (email !== '') {
    await fillRequired(form);
  }
  await watchInvalid(page);
  const refusedBefore = session.log.blockedRequests.length;
  const submitted = await submit(page, form, field);
  const state = await formState(page, formType);
  const refused = session.log.blockedRequests.slice(refusedBefore);
  const after = new URL(page.url());
  return {
    ...state,
    success:
      state.success || /(^|&)(contact|customer)_posted=true(&|$)/.test(after.search.slice(1)),
    challenge: /^\/challenge\b/.test(after.pathname),
    captcha: state.captcha || refused.some((request) => /captcha/i.test(request.url)),
    refused: refused.some((request) => request.reason === 'FORBIDDEN'),
    submitted,
  };
}

/** Both probes of one form on its page: empty, then an invalid email (on a fresh page if needed). */
async function checkForm(
  ctx: Ctx,
  session: PageSession,
  record: RecordStep,
  kind: Kind,
  url: string,
): Promise<void> {
  const form = FORMS[kind];
  const missing = async () => {
    const outcome = { ...skipped(form.where, `No ${form.label} found`), pageUrl: url };
    await record(form.steps.empty, outcome);
    await record(form.steps.invalid, outcome);
  };
  if (!(await markForm(session.page, form.formType))) {
    return missing();
  }
  const empty = await attempt(session, form.formType, '');
  await record(form.steps.empty, outcomeOf(kind, 'empty', url, empty));
  const clean = !empty.submitted && empty.messages.length === 0 && !empty.success;
  if (!clean) {
    await open(ctx, session.page, url);
  }
  if (!(await markForm(session.page, form.formType))) {
    return missing();
  }
  const invalid = await attempt(session, form.formType, INVALID_EMAIL);
  await record(form.steps.invalid, outcomeOf(kind, 'invalid', url, invalid));
}

/** Contact pages as absolute addresses on the store (never the form's `/contact` endpoint). */
function contactUrls(ctx: Ctx, hrefs: readonly string[]): string[] {
  const origin = new URL(ctx.plan.origin).origin;
  const urls = hrefs.flatMap((href) => {
    try {
      const url = new URL(href, origin);
      if (
        url.origin !== origin ||
        /^(\/[a-z]{2}(-[a-z]{2,4})?)?\/contact\/?$/i.test(url.pathname)
      ) {
        return [];
      }
      url.hash = '';
      url.search = '';
      return [url.href];
    } catch {
      return [];
    }
  });
  return [...new Set(urls)];
}

/** Contact links on the page (header, footer): a contact page's path or a “Contact (us)” text. */
function contactLinks(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLAnchorElement>('a[href]')]
      .filter(
        (link) =>
          link.origin === location.origin &&
          (/\/pages\/[^/]*contact/i.test(link.pathname) ||
            /^\s*contact(\s+us)?\s*$/i.test(link.textContent ?? '')),
      )
      .map((link) => link.href),
  );
}

/**
 * The newsletter signup, then the contact form, in one desktop session. The signup sits in every
 * page's footer, so the contact page (the admin menu's contact item, else `/pages/contact`)
 * usually serves both: one page load, since stores throttle bursts (D-043). Without a contact
 * form there, the home page's signup and contact links are used.
 */
export function formJourneys(ctx: Ctx): Promise<UxTestResult[]> {
  return inSessionSteps(ctx, ctx.plan.desktop, STEPS, async (session, record) => {
    const { page } = session;
    const tried: string[] = [];
    const contactAmong = async (urls: readonly string[]): Promise<string | null> => {
      for (const url of urls.filter((candidate) => !tried.includes(candidate))) {
        if (tried.length >= MAX_CONTACT_PAGES) {
          break;
        }
        tried.push(url);
        await open(ctx, page, url);
        if (await markForm(page, FORMS.contact.formType)) {
          return url;
        }
      }
      return null;
    };
    const menu = (ctx.plan.menu ?? [])
      .filter((item) => /contact/i.test(`${item.title} ${item.url}`))
      .map((item) => item.url);
    const usual = contactUrls(ctx, [...menu, '/pages/contact']).slice(0, 1);
    let contact = await contactAmong(usual);
    if (contact) {
      await checkForm(ctx, session, record, 'newsletter', contact);
    } else {
      const home = `${ctx.plan.origin}/`;
      await open(ctx, page, home);
      const links = contactUrls(ctx, await contactLinks(page));
      await checkForm(ctx, session, record, 'newsletter', home);
      contact = await contactAmong(links);
    }
    if (contact) {
      await checkForm(ctx, session, record, 'contact', contact);
      return;
    }
    const outcome = skipped(FORMS.contact.where, `No contact form found (${tried.join(', ')})`);
    await record(FORMS.contact.steps.empty, outcome);
    await record(FORMS.contact.steps.invalid, outcome);
  });
}
