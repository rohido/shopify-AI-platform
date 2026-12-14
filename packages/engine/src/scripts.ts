import { z } from 'zod';
import type { CrawlAuditInput } from './types.js';

/**
 * The site's own scripts and their source maps (P11-02): which scripts to read at the STANDARD
 * scan level, and what a script's source map gives away. Pure: fetching is the caller's.
 */

/**
 * Scripts loaded from the site's own hosts, minus the hosting platform's code served there
 * (`isPlatformScript`, from the platform adapter), in the order pages load them.
 */
export function firstPartyScripts(
  input: CrawlAuditInput,
  isPlatformScript: (url: URL) => boolean,
): string[] {
  const hosts = new Set(input.siteHosts);
  const scripts = new Set<string>();
  for (const page of input.pages) {
    for (const resource of page.resources) {
      if (resource.type !== 'SCRIPT' || resource.thirdParty) {
        continue;
      }
      let url: URL;
      try {
        url = new URL(resource.url);
      } catch {
        continue;
      }
      if (
        (url.protocol === 'https:' || url.protocol === 'http:') &&
        hosts.has(url.hostname) &&
        !isPlatformScript(url)
      ) {
        scripts.add(url.href);
      }
    }
  }
  return [...scripts];
}

const MAP_COMMENT = 'sourceMappingURL=';

/**
 * Where a script says its source map is: the `SourceMap` header, else its last
 * `//# sourceMappingURL=` comment. Null when it names none.
 */
export function sourceMapReference(
  script: string,
  headers: Readonly<Record<string, string>>,
): string | null {
  const header = (headers.sourcemap ?? headers['x-sourcemap'])?.trim();
  if (header) {
    return header;
  }
  const at = script.lastIndexOf(MAP_COMMENT);
  // Only as a `//#` or `/*#` comment (older bundlers wrote `//@`), not inside a string.
  if (at === -1 || !/[/*][#@]\s?$/.test(script.slice(Math.max(0, at - 4), at))) {
    return null;
  }
  const reference = script.slice(at + MAP_COMMENT.length).split(/[\s'"]|\*\//, 1)[0] ?? '';
  return reference || null;
}

/** The JSON of a source map inlined as a `data:` URL; null for a map elsewhere. */
export function inlineSourceMap(reference: string): string | null {
  const match = /^data:application\/json((?:;[^,;]*)*?),(.*)$/s.exec(reference);
  if (!match) {
    return null;
  }
  const [, parameters = '', data = ''] = match;
  try {
    return parameters.includes(';base64')
      ? Buffer.from(data, 'base64').toString('utf8')
      : decodeURIComponent(data);
  } catch {
    return null;
  }
}

const sourceMapSchema = z.object({
  version: z.number(),
  sources: z.array(z.string().nullable()).default([]),
  sourcesContent: z.array(z.string().nullable()).optional(),
});

export interface SourceMapFiles {
  /** Original files the map lists. */
  files: number;
  /** The ones it carries in full: the original code, comments included. */
  contents: { file: string; content: string }[];
}

/** What a source map gives away; null when the text isn't a source map. */
export function sourceMapFiles(json: string): SourceMapFiles | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  const parsed = sourceMapSchema.safeParse(raw);
  if (!parsed.success) {
    return null;
  }
  const { sources, sourcesContent = [] } = parsed.data;
  return {
    files: sources.length,
    contents: sources.flatMap((file, index) => {
      const content = sourcesContent[index];
      return file !== null && typeof content === 'string' ? [{ file, content }] : [];
    }),
  };
}
