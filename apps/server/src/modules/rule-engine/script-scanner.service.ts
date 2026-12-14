import { Inject, Injectable } from '@nestjs/common';
import { createSafeFetcher, type SafeFetcher, type StoreHeaders } from '@qa/crawler';
import {
  inlineSourceMap,
  type ScannedScript,
  type ScriptScan,
  type SecretMatch,
  scanForSecrets,
  sourceMapFiles,
  sourceMapReference,
} from '@qa/engine';
import { inParallel } from '../../common/concurrency/in-parallel.js';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import {
  CRAWLER_NETWORK_OPTIONS,
  type CrawlerNetworkOptions,
} from '../../common/crawler/crawler-network.module.js';

/** Scripts are read two at a time: extra requests to the store, kept gentle. */
const CONCURRENCY = 2;
const TIMEOUT_MS = 20_000;

type Read = { text: string; headers: Record<string, string>; bytes: number } | { skipped: string };

interface ScriptResult {
  script: ScannedScript | null;
  skipped: string | null;
  secrets: SecretMatch[];
}

/**
 * The STANDARD scan level's reading of the site's own scripts (P11-02, D-057): each script and,
 * when it publishes one on the same host, its source map — searched for credentials. Only what
 * `scanForSecrets` keeps (a prefix and a hash) leaves this service.
 */
@Injectable()
export class ScriptScannerService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CRAWLER_NETWORK_OPTIONS) private readonly network: CrawlerNetworkOptions,
  ) {}

  async scan(
    urls: readonly string[],
    storeHeaders: StoreHeaders | undefined,
  ): Promise<{ scripts: ScriptScan; secrets: SecretMatch[] }> {
    const { limit, maxBytes } = this.config.securityScripts;
    const fetcher = createSafeFetcher({
      userAgent: this.config.crawlerUserAgent,
      maxBodyBytes: maxBytes,
      timeoutMs: TIMEOUT_MS,
      retries: 1,
      ...(storeHeaders ? { storeHeaders } : {}),
      ...this.network,
    });
    const read = urls.slice(0, limit);
    const results: ScriptResult[] = [];
    try {
      await inParallel(read, CONCURRENCY, async (url, index) => {
        results[index] = await this.scanOne(fetcher, url, maxBytes);
      });
    } finally {
      await fetcher.close();
    }
    return {
      scripts: {
        scanned: results.flatMap((result) => (result.script ? [result.script] : [])),
        skipped: [
          ...read.flatMap((url, index) => {
            const reason = results[index]?.skipped;
            return reason ? [{ url, reason }] : [];
          }),
          ...urls
            .slice(limit)
            .map((url) => ({ url, reason: `over the limit of ${limit} scripts per audit` })),
        ],
      },
      secrets: results.flatMap((result) => result.secrets),
    };
  }

  private async scanOne(
    fetcher: SafeFetcher,
    url: string,
    maxBytes: number,
  ): Promise<ScriptResult> {
    const script = await this.read(fetcher, url, maxBytes);
    if ('skipped' in script) {
      return { script: null, skipped: script.skipped, secrets: [] };
    }
    const map = await this.sourceMap(fetcher, url, script, maxBytes);
    return {
      script: { url, bytes: script.bytes, sourceMap: map?.summary ?? null },
      skipped: null,
      secrets: [
        ...scanForSecrets(script.text, { via: 'SCRIPT', url, file: null }),
        ...(map?.secrets ?? []),
      ],
    };
  }

  /** A script's public source map, inlined or on the script's own host; null when it has none. */
  private async sourceMap(
    fetcher: SafeFetcher,
    scriptUrl: string,
    script: { text: string; headers: Record<string, string> },
    maxBytes: number,
  ): Promise<{ summary: NonNullable<ScannedScript['sourceMap']>; secrets: SecretMatch[] } | null> {
    const reference = sourceMapReference(script.text, script.headers);
    if (!reference) {
      return null;
    }
    const inline = inlineSourceMap(reference);
    let mapUrl: string | null = null;
    let json = inline;
    if (inline === null) {
      let resolved: URL;
      try {
        resolved = new URL(reference, scriptUrl);
      } catch {
        return null;
      }
      // A map kept elsewhere (an error tracker, another host) is not the site's to publish.
      if (resolved.host !== new URL(scriptUrl).host) {
        return null;
      }
      const answer = await this.read(fetcher, resolved.href, maxBytes);
      if ('skipped' in answer) {
        return null;
      }
      mapUrl = resolved.href;
      json = answer.text;
    }
    const files = json === null ? null : sourceMapFiles(json);
    if (!files) {
      return null;
    }
    const location = mapUrl ?? scriptUrl;
    return {
      summary: { url: mapUrl, files: files.files, withContent: files.contents.length },
      secrets: files.contents.flatMap(({ file, content }) =>
        scanForSecrets(content, { via: 'SOURCE_MAP', url: location, file }),
      ),
    };
  }

  private async read(fetcher: SafeFetcher, url: string, maxBytes: number): Promise<Read> {
    let response: Awaited<ReturnType<SafeFetcher['fetch']>>;
    try {
      response = await fetcher.fetch(url, { followRedirects: true });
    } catch (error) {
      return {
        skipped: error instanceof Error ? (error.message.split('\n')[0] ?? 'failed') : 'failed',
      };
    }
    if (response.status !== 200 || !response.body) {
      return { skipped: `HTTP ${response.status}` };
    }
    if (response.bodyTruncated) {
      return { skipped: `larger than ${Math.round(maxBytes / (1024 * 1024))} MB` };
    }
    // A store that answers with a page (a login, an error) didn't send the script.
    if (/html/i.test(response.contentType ?? '')) {
      return { skipped: 'the site answered with a page, not a script' };
    }
    return {
      text: response.body.toString('utf8'),
      headers: response.headers,
      bytes: response.body.length,
    };
  }
}
