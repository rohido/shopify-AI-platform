import { type Browser, chromium, type LaunchOptions as PlaywrightOptions } from 'playwright-core';

export interface LaunchOptions {
  /** A custom Chromium/Chrome binary; defaults to Playwright's headless shell. */
  executablePath?: string | undefined;
  /**
   * Chromium's own sandbox around the processes that read a store's pages. On unless told otherwise: a
   * page may be made to break the browser, and without it would be in this process's place, with its
   * keys. Containers have to allow it (infra/server/chromium-seccomp.json).
   */
  sandbox?: boolean | undefined;
}

/** The system doesn't let Chromium build its sandbox. */
export class BrowserSandboxError extends Error {
  constructor(options?: ErrorOptions) {
    super('This system doesn’t let Chromium build its sandbox', options);
    this.name = 'BrowserSandboxError';
  }
}

/**
 * Chromium may only talk to each session's egress proxy (D-046): no loopback bypass, no name resolution
 * of its own, no direct UDP.
 */
const ISOLATION_ARGS = [
  // Chromium bypasses proxies for loopback unless told otherwise.
  '--proxy-bypass-list=<-loopback>',
  // Nothing resolves outside the proxy (it resolves and checks names itself)…
  '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
  // …and WebRTC may not open UDP sockets of its own.
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--disable-background-networking',
  '--disable-dev-shm-usage',
  '--no-first-run',
];

/** Every Chromium of ours starts here, headless and locked in. */
export async function startChromium(
  options: LaunchOptions,
  extra: Pick<PlaywrightOptions, 'args' | 'proxy'>,
): Promise<Browser> {
  try {
    return await chromium.launch({
      ...extra,
      headless: true,
      chromiumSandbox: options.sandbox ?? true,
      ...(options.executablePath ? { executablePath: options.executablePath } : {}),
      args: [...ISOLATION_ARGS, ...(extra.args ?? [])],
    });
  } catch (error) {
    // Playwright's own words: it has no error of its own for this.
    throw String(error).includes('sandboxing failed')
      ? new BrowserSandboxError({ cause: error })
      : error;
  }
}
