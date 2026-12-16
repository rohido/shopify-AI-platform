import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BrowserSandboxError, launchBrowser, runLighthouse } from '../src/index.js';

/** Stands in for Chromium: writes down how it was started, complains, and ends. */
const script = (complaint: string) =>
  `#!/bin/sh\nprintf '%s\\n' "$@" > "$0.args"\necho '${complaint}' >&2\nexit 1\n`;

describe('starting Chromium', () => {
  let folder: string;
  const binary = async (complaint: string) => {
    const executablePath = join(folder, 'chromium');
    await writeFile(executablePath, script(complaint), { mode: 0o755 });
    return {
      executablePath,
      args: async () => (await readFile(`${executablePath}.args`, 'utf8')).split('\n'),
    };
  };

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'qa-launch-'));
  });
  afterEach(() => rm(folder, { recursive: true, force: true }));

  it('keeps its sandbox and knows no way around the proxy', async () => {
    const { executablePath, args } = await binary('out of memory');
    await expect(launchBrowser({ executablePath })).rejects.toThrow('out of memory');
    expect(await args()).toEqual(
      expect.arrayContaining([
        '--proxy-bypass-list=<-loopback>',
        '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      ]),
    );
    expect(await args()).not.toContain('--no-sandbox');
  });

  it('does the same for Lighthouse', async () => {
    const { executablePath, args } = await binary('out of memory');
    const proxyUrl = 'http://127.0.0.1:9';
    await expect(
      runLighthouse({ url: 'http://store.test/', proxyUrl, executablePath }),
    ).rejects.toThrow('out of memory');
    expect(await args()).toEqual(
      expect.arrayContaining([
        `--proxy-server=${proxyUrl}`,
        '--proxy-bypass-list=<-loopback>',
        '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
      ]),
    );
    expect(await args()).not.toContain('--no-sandbox');
  });

  it('says so when the system has no sandbox for it, and goes without only when told', async () => {
    const { executablePath, args } = await binary('No usable sandbox!');
    await expect(launchBrowser({ executablePath })).rejects.toBeInstanceOf(BrowserSandboxError);
    await expect(launchBrowser({ executablePath, sandbox: false })).rejects.toThrow();
    expect(await args()).toContain('--no-sandbox');
  });
});
