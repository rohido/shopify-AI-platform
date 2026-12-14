import type { SecurityFacts } from '@qa/core';
import { CheckIcon, XIcon } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

function LoginPages({ facts }: { facts: SecurityFacts }) {
  const { login } = facts;
  if (login === null) {
    return (
      <p className="text-muted-foreground">
        {facts.scanLevel === 'PASSIVE'
          ? 'Read at the Standard scan level.'
          : facts.platformManaged
            ? 'Not read: the platform serves the storefront’s login pages with its own headers.'
            : 'Not read in this audit.'}
      </p>
    );
  }
  return (
    <div className="space-y-1">
      {login.pages.length > 0 ? (
        <ul className="space-y-1">
          {login.pages.map((page) => (
            <li key={page.url} className="flex items-start gap-2">
              {page.framable ? (
                <XIcon
                  className="mt-0.5 size-4 shrink-0 text-destructive"
                  aria-label="Other sites can frame it"
                />
              ) : (
                <CheckIcon
                  className="mt-0.5 size-4 shrink-0 text-emerald-600"
                  aria-label="Refuses frames from other sites"
                />
              )}
              <span className="min-w-0">
                <span className="block break-all">{page.url}</span>
                <span className="text-muted-foreground">
                  {page.framable ? 'Other sites can frame it' : 'Refuses frames from other sites'}
                </span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">
          {login.candidates === 0
            ? 'No login page is linked from the crawled pages.'
            : `No login form at the ${count(login.candidates, 'likely login address')}.`}
        </p>
      )}
      {login.offSite.length > 0 ? (
        <p className="text-muted-foreground">Login handed to {login.offSite.join(', ')}.</p>
      ) : null}
    </div>
  );
}

function Cors({ cors }: { cors: NonNullable<SecurityFacts['cors']> }) {
  if (cors.responses === 0) {
    return <p className="text-muted-foreground">No CORS headers on the site’s responses.</p>;
  }
  const origins = cors.origins.map((origin) => `“${origin}”`).join(', ');
  return (
    <p className="text-muted-foreground">
      {count(cors.responses, 'response')} {cors.responses === 1 ? 'allows' : 'allow'} {origins}
      {cors.credentials ? ', with credentials' : ''}.
    </p>
  );
}

function RateLimits({ rateLimits }: { rateLimits: NonNullable<SecurityFacts['rateLimits']> }) {
  const { refused, announced } = rateLimits;
  if (refused === 0 && announced.length === 0) {
    return (
      <p className="text-muted-foreground">
        None seen. Normal page loads can’t show whether login attempts are limited.
      </p>
    );
  }
  return (
    <div className="space-y-1 text-muted-foreground">
      {refused > 0 ? <p>{count(refused, 'response')} were 429 Too Many Requests.</p> : null}
      {announced.length > 0 ? (
        <ul className="space-y-0.5">
          {announced.map((header) => (
            <li key={header.name} className="break-all font-mono text-xs">
              {header.name}: {header.value}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * Login pages, CORS and rate limiting as the site's own responses show them (P11-05, D-061).
 * Nothing here comes from test inputs: the audit sends none.
 */
export function SecurityAccessCard({ facts }: { facts: SecurityFacts }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Login, CORS & rate limits</CardTitle>
        <CardDescription>From the site’s own responses; no test inputs are sent</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <section className="space-y-1">
          <h3 className="font-medium">Login pages</h3>
          <LoginPages facts={facts} />
        </section>
        {facts.cors ? (
          <section className="space-y-1">
            <h3 className="font-medium">CORS</h3>
            <Cors cors={facts.cors} />
          </section>
        ) : null}
        {facts.rateLimits ? (
          <section className="space-y-1">
            <h3 className="font-medium">Rate limiting</h3>
            <RateLimits rateLimits={facts.rateLimits} />
          </section>
        ) : null}
      </CardContent>
    </Card>
  );
}
