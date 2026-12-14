/**
 * Whether a response may be shown inside another site's frame (clickjacking). Browsers enforce a
 * CSP `frame-ancestors` directive when there is one and then ignore X-Frame-Options.
 */

/** Sources that let any site (or any site on a scheme) be the frame's parent. */
const ANY_PARENT = new Set(['*', 'http:', 'https:', 'data:', 'blob:', 'filesystem:']);

/** The sources of every `frame-ancestors` directive; several policies arrive joined by commas. */
function frameAncestors(policies: string): string[][] {
  return policies.split(',').flatMap((policy) =>
    policy.split(';').flatMap((directive) => {
      const [name, ...sources] = directive.trim().split(/\s+/);
      return name?.toLowerCase() === 'frame-ancestors'
        ? [sources.map((source) => source.toLowerCase())]
        : [];
    }),
  );
}

/** Why other sites may frame the response, or null when browsers refuse to. */
export function framingProblem(headers: Readonly<Record<string, string>>): string | null {
  const directives = frameAncestors(headers['content-security-policy'] ?? '');
  if (directives.length > 0) {
    // Each policy is enforced on its own, so one restrictive directive is enough; an empty
    // source list is the same as 'none'.
    const restricted = directives.some((sources) =>
      sources.every((source) => !ANY_PARENT.has(source)),
    );
    return restricted ? null : 'CSP frame-ancestors lets any site frame the page';
  }
  const frameOptions = headers['x-frame-options'];
  if (frameOptions === undefined) {
    return 'Neither X-Frame-Options nor CSP frame-ancestors is set';
  }
  const values = frameOptions.split(',').map((value) => value.trim().toUpperCase());
  return values.every((value) => value === 'DENY' || value === 'SAMEORIGIN')
    ? null
    : `X-Frame-Options "${frameOptions}" isn’t a value browsers enforce (DENY or SAMEORIGIN)`;
}
