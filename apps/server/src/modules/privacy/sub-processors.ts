import type { SubProcessorDto } from '@qa/core';
import type { AppConfig } from '../../common/config/app-config.js';

/** Providers known by their host. Anyone else is listed by the host itself. */
const KNOWN_HOSTS: [suffix: string, provider: Pick<SubProcessorDto, 'name' | 'location'>][] = [
  ['aliyuncs.com', { name: 'Alibaba Cloud (Model Studio)', location: 'Singapore' }],
  ['de.sentry.io', { name: 'Sentry', location: 'Germany' }],
  ['sentry.io', { name: 'Sentry', location: 'United States' }],
];

function providerAt(url: string): Pick<SubProcessorDto, 'name' | 'location'> {
  const { hostname } = new URL(url);
  const known = KNOWN_HOSTS.find(
    ([suffix]) => hostname === suffix || hostname.endsWith(`.${suffix}`),
  );
  return known?.[1] ?? { name: hostname, location: null };
}

/**
 * The companies that get to see data of this deployment, worked out from what is switched on: a
 * service that isn't configured isn't listed, and none can be forgotten.
 */
export function subProcessorsOf(
  config: Pick<AppConfig, 'mail' | 'ai' | 'billing' | 'sentry' | 'pagespeedApiKey'>,
  hosting: Pick<SubProcessorDto, 'name' | 'location'>,
): SubProcessorDto[] {
  const { mail, ai, billing, sentry, pagespeedApiKey } = config;
  return [
    {
      ...hosting,
      purpose: 'Servers, database, stored files and backups',
      data: 'Everything the platform keeps',
    },
    ...(mail.driver === 'ses'
      ? [
          {
            name: 'Amazon Web Services (SES)',
            purpose: 'Sending emails',
            data: 'Email addresses and the emails themselves',
            location: mail.sesRegion ?? null,
          },
        ]
      : []),
    ...(billing
      ? [
          {
            name: 'Stripe',
            purpose: 'Payments and invoices',
            data: 'Workspace name, the buyer’s email address, and what is entered on its payment page',
            location: 'United States and Ireland',
          },
        ]
      : []),
    ...(ai.apiKey
      ? [
          {
            ...providerAt(ai.baseUrl),
            purpose: 'AI explanations and suggestions, where they are switched on',
            data: `Texts and pictures of audited stores${ai.privateDataAllowed ? ', also ones only the store’s admin shows' : ' that anyone can see'}; email addresses, phone numbers and credentials are taken out of the texts first`,
          },
        ]
      : []),
    ...(pagespeedApiKey
      ? [
          {
            name: 'Google (PageSpeed Insights, Chrome UX Report)',
            purpose: 'Measuring how fast pages load',
            data: 'Addresses of public pages of audited stores',
            location: 'United States',
          },
        ]
      : []),
    ...(sentry
      ? [
          {
            ...providerAt(sentry.endpoint),
            purpose: 'Reports about errors of the platform',
            data: 'Where the error happened in our code; no names, addresses or ids',
          },
        ]
      : []),
  ];
}
