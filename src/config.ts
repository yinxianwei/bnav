import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { BrowserContext, chromium } from 'playwright-core';

const uid = typeof process.getuid === 'function' ? process.getuid() : 'user';

export const SESSION_NAME = (process.env.BNAV_SESSION || 'default').replace(
  /[^a-zA-Z0-9_-]/g,
  '_'
);
const isDefault = SESSION_NAME === 'default';

export const SOCKET_PATH =
  process.env.BNAV_SOCKET ||
  path.join(
    os.tmpdir(),
    isDefault ? `bnav-${uid}.sock` : `bnav-${uid}-${SESSION_NAME}.sock`
  );
export const BASE_DIR =
  process.env.BNAV_HOME || path.join(os.homedir(), '.bnav');
export const DATA_DIR =
  process.env.BNAV_DATA_DIR ||
  (isDefault
    ? path.join(BASE_DIR, 'profile')
    : path.join(BASE_DIR, 'profiles', SESSION_NAME));
export const CDP_DATA_DIR = isDefault
  ? path.join(BASE_DIR, 'cdp-profile')
  : path.join(BASE_DIR, 'cdp-profiles', SESSION_NAME);
export const CDP_FILE = path.join(
  BASE_DIR,
  isDefault ? 'cdp-url' : `cdp-url-${SESSION_NAME}`
);
export const CDP_PID_FILE = path.join(
  BASE_DIR,
  isDefault ? 'cdp-pid' : `cdp-pid-${SESSION_NAME}`
);
export const SHOTS_DIR = path.join(BASE_DIR, 'shots');
export const TRACES_DIR = path.join(BASE_DIR, 'traces');
export const BRIDGE_PORT = Number(process.env.BNAV_BRIDGE_PORT || 19223);
export const MAC_CHROME_PATH =
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export interface BrowserHandle {
  context: BrowserContext;
  isCdp: boolean;
  headless: boolean;
  cdpUrl?: string;
  close: () => Promise<void>;
}

export function resolveChromeExecutable(): string | undefined {
  if (process.env.BNAV_CHROME_PATH) return process.env.BNAV_CHROME_PATH;
  if (os.platform() === 'darwin' && fs.existsSync(MAC_CHROME_PATH)) {
    return MAC_CHROME_PATH;
  }
  return undefined;
}

export function normalizeCdpUrl(raw?: string): string {
  const val = (raw || '9222').trim();
  if (/^\d+$/.test(val)) return `http://127.0.0.1:${val}`;
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(val)) return val;
  return `http://${val}`;
}

export function readSavedCdpUrl(): string | undefined {
  try {
    if (fs.existsSync(CDP_FILE)) {
      const val = fs.readFileSync(CDP_FILE, 'utf8').trim();
      return val || undefined;
    }
  } catch {
    // Ignore read errors
  }
  return undefined;
}

export function saveCdpUrl(url: string | null): void {
  if (!url) {
    if (fs.existsSync(CDP_FILE)) fs.unlinkSync(CDP_FILE);
    return;
  }
  fs.mkdirSync(BASE_DIR, { recursive: true });
  fs.writeFileSync(CDP_FILE, url, 'utf8');
}

export function readSavedCdpPid(): number | null {
  try {
    if (fs.existsSync(CDP_PID_FILE)) {
      const pid = Number(fs.readFileSync(CDP_PID_FILE, 'utf8').trim());
      return pid > 0 ? pid : null;
    }
  } catch {
    // Ignore read errors
  }
  return null;
}

export function saveCdpPid(pid: number | null): void {
  if (!pid) {
    if (fs.existsSync(CDP_PID_FILE)) fs.unlinkSync(CDP_PID_FILE);
    return;
  }
  fs.mkdirSync(BASE_DIR, { recursive: true });
  fs.writeFileSync(CDP_PID_FILE, String(pid), 'utf8');
}

export function findChromePid(isCdp: boolean): number | null {
  try {
    const out = execFileSync('ps', ['-eo', 'pid,args'], { encoding: 'utf8' });
    const marker = isCdp
      ? `--user-data-dir=${CDP_DATA_DIR}`
      : `--user-data-dir=${DATA_DIR}`;
    for (const line of out.split('\n')) {
      if (!line.includes(marker) || line.includes('--type=')) continue;
      const pid = Number(line.trim().split(/\s+/, 1)[0]);
      if (pid > 0) return pid;
    }
    if (isCdp) {
      for (const line of out.split('\n')) {
        if (
          line.includes('Google Chrome.app/Contents/MacOS/Google Chrome') &&
          !line.includes('--type=')
        ) {
          const pid = Number(line.trim().split(/\s+/, 1)[0]);
          if (pid > 0) return pid;
        }
      }
    }
  } catch {
    // Ignore ps errors
  }
  return null;
}

export function disableChromeTranslate(profileDir: string): void {
  try {
    const defaultDir = path.join(profileDir, 'Default');
    fs.mkdirSync(defaultDir, { recursive: true });
    const prefsPath = path.join(defaultDir, 'Preferences');
    let prefs: Record<string, unknown> = {};
    if (fs.existsSync(prefsPath)) {
      prefs = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
    }
    const existingTranslate =
      typeof prefs.translate === 'object' && prefs.translate !== null
        ? (prefs.translate as Record<string, unknown>)
        : {};
    if (existingTranslate.enabled !== false) {
      prefs.translate = { ...existingTranslate, enabled: false };
      fs.writeFileSync(prefsPath, JSON.stringify(prefs), 'utf8');
    }
  } catch {
    // Ignore preference write errors
  }
}

export async function launchBrowser(): Promise<BrowserHandle> {
  const cdpUrl = process.env.BNAV_CDP_URL || readSavedCdpUrl();
  if (cdpUrl) {
    const browser = await chromium.connectOverCDP(cdpUrl);
    const context = browser.contexts()[0] || (await browser.newContext());
    return {
      context,
      isCdp: true,
      headless: false,
      cdpUrl,
      close: () => browser.close(),
    };
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });
  disableChromeTranslate(DATA_DIR);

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
