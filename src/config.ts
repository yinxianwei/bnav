import fs from 'fs';
import os from 'os';
import path from 'path';
import { BrowserContext, chromium } from 'playwright-core';

const uid = typeof process.getuid === 'function' ? process.getuid() : 'user';

export const SOCKET_PATH =
  process.env.BNAV_SOCKET || path.join(os.tmpdir(), `bnav-${uid}.sock`);
export const BASE_DIR =
  process.env.BNAV_HOME || path.join(os.homedir(), '.bnav');
export const DATA_DIR =
  process.env.BNAV_DATA_DIR || path.join(BASE_DIR, 'profile');
export const SHOTS_DIR = path.join(BASE_DIR, 'shots');
export const TRACES_DIR = path.join(BASE_DIR, 'traces');
export const BRIDGE_PORT = Number(process.env.BNAV_BRIDGE_PORT || 19223);
export const MAC_CHROME_PATH =
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export interface BrowserHandle {
  context: BrowserContext;
  isCdp: boolean;
  headless: boolean;
  close: () => Promise<void>;
}

export function resolveChromeExecutable(): string | undefined {
  if (process.env.BNAV_CHROME_PATH) return process.env.BNAV_CHROME_PATH;
  if (os.platform() === 'darwin' && fs.existsSync(MAC_CHROME_PATH)) {
    return MAC_CHROME_PATH;
  }
  return undefined;
}

export async function launchBrowser(): Promise<BrowserHandle> {
  if (process.env.BNAV_CDP_URL) {
    const browser = await chromium.connectOverCDP(process.env.BNAV_CDP_URL);
    const context = browser.contexts()[0] || (await browser.newContext());
    return {
      context,
      isCdp: true,
      headless: false,
      close: () => browser.close(),
    };
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });

  const isMac = os.platform() === 'darwin';
  const headless = process.env.BNAV_HEADLESS
    ? process.env.BNAV_HEADLESS === 'true'
    : !isMac;

  const context = await chromium.launchPersistentContext(DATA_DIR, {
    headless,
    executablePath: resolveChromeExecutable(),
    viewport: { width: 1280, height: 800 },
    args: [
      '--disable-blink-features=AutomationControlled',
      ...(isMac ? [] : ['--no-sandbox', '--disable-dev-shm-usage']),
    ],
  });

  return {
    context,
    isCdp: false,
    headless,
    close: () => context.close(),
  };
}
