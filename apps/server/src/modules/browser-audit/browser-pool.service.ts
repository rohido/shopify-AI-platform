import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { AssetCache, HostGate, launchBrowser } from '@qa/browser';
import type { Browser } from 'playwright-core';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';

/**
 * One headless Chromium per worker process, started on first use and restarted if it crashed.
 * Pages never share state: every capture or test opens its own context.
 */
@Injectable()
export class BrowserPool implements OnModuleDestroy {
  private readonly logger = new Logger(BrowserPool.name);
  private browser: Promise<Browser> | null = null;
  /**
   * Shared by the UI and UX jobs of this worker, so their sessions together stay polite to a
   * store and all stop when it refuses one of them (D-054).
   */
  readonly gate: HostGate;
  /** One copy of a store's CDN files for all sessions (a shopper's browser cache, in effect). */
  readonly assetCache = new AssetCache();

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    // Page loads on one host are spaced out (BROWSER_PAGE_INTERVAL_MS; tests use 0).
    this.gate = new HostGate({
      navigationIntervalMs: config.browserPageIntervalMs,
      writeIntervalMs: config.browserCartIntervalMs,
      challengeCooldownsMs: config.browserBlockCooldownsMs,
    });
  }

  async get(): Promise<Browser> {
    if (this.browser !== null) {
      const current = await this.browser.catch(() => null);
      if (current?.isConnected()) {
        return current;
      }
    }
    this.browser = launchBrowser(
      this.config.browserExecutablePath
        ? { executablePath: this.config.browserExecutablePath }
        : {},
    );
    this.browser.catch((error: unknown) => {
      this.logger.error(
        { err: error },
        'Chromium failed to start (run `pnpm --filter @qa/browser install-browser`)',
      );
      this.browser = null;
    });
    return this.browser;
  }

  async onModuleDestroy(): Promise<void> {
    const browser = await this.browser?.catch(() => null);
    await browser?.close().catch(() => undefined);
  }
}
