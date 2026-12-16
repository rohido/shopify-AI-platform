import { launchBrowser } from '@qa/browser';
import { loadAppConfig } from './common/config/app-config.js';

/**
 * Starts the browser once, the way audits do: `./qa update` finds out here whether this server gives
 * Chromium its sandbox, before it replaces anything.
 */
try {
  const browser = await launchBrowser(loadAppConfig().browser);
  await browser.close();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
