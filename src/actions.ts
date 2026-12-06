import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { BrowserContext, Cookie, devices, Dialog, Page } from 'playwright-core';
import {
  findChromePid,
  SESSION_NAME,
  SHOTS_DIR,
  SOCKET_PATH,
  TRACES_DIR,
} from './config';
import { DebugStore, inspectElement } from './debug';
import {
  captureSnapshot,
  removeSomOverlay,
  renderSomOverlay,
  resolveRefLocator,
} from './snapshot';

export interface RouteMock {
  pattern: string;
  status: number;
  contentType: string;
  body: string;
  handler: (route: import('playwright-core').Route) => Promise<void>;
}

export interface DialogState {
  pending: Dialog | null;
  autoMode: 'none' | 'accept' | 'dismiss';
  autoText?: string;
  oneShotAccept: boolean;
}

export interface ActionContext {
  context: BrowserContext;
  isCdp: boolean;
  headless: boolean;
  cdpUrl?: string;
  debug: DebugStore;
  routes: Map<string, RouteMock>;
  dialog: DialogState;
  getPage: () => Promise<Page>;
  setActivePage: (page: Page) => void;
  syncSessionForUrl?: (url: string) => Promise<void>;
  isExtensionConnected?: () => Promise<boolean> | boolean;
}

interface StoredOrigin {
  origin: string;
  localStorage?: Array<{ name: string; value: string }>;
}

export interface StorageStateData {
  cookies?: Cookie[];
  origins?: StoredOrigin[];
}

async function waitForStable(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 2000 }).catch(() => {});
}

function normalizeUrl(raw: string): string {
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(raw)) return raw;
  return `https://${raw}`;
}

function resolveDevicePreset(name: string) {
  if (devices[name]) return { name, preset: devices[name] };
  const lower = name.toLowerCase();
  const key = Object.keys(devices).find((k) => k.toLowerCase() === lower);
  return key ? { name: key, preset: devices[key] } : null;
}

export async function importStorageState(
  context: BrowserContext,
  page: Page,
  state: StorageStateData
): Promise<string> {
  if (state.cookies?.length) {
    await context.addCookies(state.cookies);
  }

  const origins = state.origins || [];
  if (origins.length) {
    await context.addInitScript((originList: StoredOrigin[]) => {
      const match = originList.find((o) => o.origin === window.location.origin);
      if (!match?.localStorage) return;
      for (const item of match.localStorage) {
        if (window.localStorage.getItem(item.name) === null) {
          window.localStorage.setItem(item.name, item.value);
        }
      }
    }, origins);

    const currentOrigin = await page
      .evaluate(() => window.location.origin)
      .catch(() => '');
    const matched = origins.find((o) => o.origin === currentOrigin);
    if (matched?.localStorage?.length) {
      await page.evaluate((items) => {
        for (const item of items) {
          window.localStorage.setItem(item.name, item.value);
        }
      }, matched.localStorage);
    }
  }

  return `Imported ${state.cookies?.length || 0} cookies and ${origins.length} origins`;
}

export async function runAction(
  ctx: ActionContext,
  cmd: string,
  args: Record<string, unknown>
): Promise<string> {
  const page = await ctx.getPage();

  switch (cmd) {
    case 'open': {
      const url = normalizeUrl(String(args.url || ''));
      if (/^https?:/.test(url) && ctx.syncSessionForUrl) {
        await ctx.syncSessionForUrl(url).catch(() => {});
      }
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await waitForStable(page);
      return captureSnapshot(await ctx.getPage());
    }

    case 'snap':
      return captureSnapshot(page, {
        text: Boolean(args.text),
        all: Boolean(args.all),
      });

    case 'click': {
      if (args.acceptDialog) {
        if (ctx.dialog.pending) {
          await ctx.dialog.pending.accept().catch(() => {});
          ctx.dialog.pending = null;
        } else {
          ctx.dialog.oneShotAccept = true;
        }
      }
      try {
        if (args.x !== undefined && args.y !== undefined) {
          await page.mouse.click(Number(args.x), Number(args.y));
        } else {
          await resolveRefLocator(page, String(args.ref || '')).click({
            timeout: 5000,
          });
        }
      } finally {
        ctx.dialog.oneShotAccept = false;
      }
      await waitForStable(await ctx.getPage());
      return captureSnapshot(await ctx.getPage());
    }

    case 'fill': {
      await resolveRefLocator(page, String(args.ref || '')).fill(
        String(args.text ?? ''),
        { timeout: 5000 }
      );
      return captureSnapshot(page);
    }

    case 'select': {
      await resolveRefLocator(page, String(args.ref || '')).selectOption(
        String(args.value ?? ''),
        { timeout: 5000 }
      );
      return captureSnapshot(page);
    }

    case 'hover': {
      await resolveRefLocator(page, String(args.ref || '')).hover({ timeout: 5000 });
      await page.waitForTimeout(200);
      return captureSnapshot(page);
    }

    case 'upload': {
      const filePath = path.resolve(String(args.file || ''));
      if (!fs.existsSync(filePath)) {
        throw new Error(`File not found: ${filePath}`);
      }
      await resolveRefLocator(page, String(args.ref || '')).setInputFiles(filePath);
      return captureSnapshot(page);
    }

    case 'press': {
      await page.keyboard.press(String(args.key || ''));
      await waitForStable(await ctx.getPage());
      return captureSnapshot(await ctx.getPage());
    }

    case 'back': {
      await page.goBack({ waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
      await waitForStable(page);
      return captureSnapshot(page);
    }

    case 'scroll': {
      const delta = String(args.dir || 'down') === 'up' ? -680 : 680;
      await page.evaluate((d) => window.scrollBy(0, d), delta);
      await page.waitForTimeout(250);
      return captureSnapshot(page);
    }

    case 'wait': {
      const target = String(args.target || '');
      const timeout = Number(args.timeout || 10000);
      if (/^\d+$/.test(target)) {
        await page.waitForTimeout(Number(target));
      } else if (target.startsWith('css:')) {
        await page.locator(target.slice(4)).first().waitFor({ state: 'visible', timeout });
      } else {
        await page.getByText(target).first().waitFor({ state: 'visible', timeout });
      }
      return captureSnapshot(page);
    }

    case 'tabs': {
      const pages = ctx.context.pages().filter((p) => !p.isClosed());
      const lines = await Promise.all(
        pages.map(async (p, i) => {
          const marker = p === page ? '*' : ' ';
          const title = await p.title().catch(() => '');
          return `${marker} [${i}] ${title || '(untitled)'} — ${p.url()}`;
        })
      );
      return lines.join('\n') || '(no open tabs)';
    }

    case 'tab': {
      const index = Number(args.index);
      const pages = ctx.context.pages().filter((p) => !p.isClosed());
      const target = pages[index];
      if (!target) throw new Error(`Tab index ${index} out of range (0..${pages.length - 1})`);
      ctx.setActivePage(target);
      return captureSnapshot(target);
    }

    case 'shot': {
      const outPath = args.path
        ? path.resolve(String(args.path))
        : path.join(SHOTS_DIR, `shot-${Date.now()}.png`);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });

      if (args.window) {
        if (os.platform() !== 'darwin' || ctx.headless) {
          throw new Error('shot --window is only supported in macOS headed mode.');
        }
        const binPath = path.join(__dirname, 'bnav-indicator');
        if (!fs.existsSync(binPath)) {
          throw new Error('bnav-indicator binary not found. Run npm run build.');
        }
        const pid = findChromePid(ctx.isCdp);
        if (!pid) throw new Error('Could not locate Chrome window process.');
        execFileSync(binPath, ['--shot', String(pid), outPath], { stdio: 'pipe' });
        return outPath;
      }

      if (args.som) {
        await captureSnapshot(page);
        await renderSomOverlay(page);
        try {
          await page.screenshot({ path: outPath });
        } finally {
          await removeSomOverlay(page).catch(() => {});
        }
      } else {
        await page.screenshot({ path: outPath });
      }
      return outPath;
    }

    case 'eval': {
      const result = await page.evaluate((expr) => (0, eval)(expr), String(args.js || ''));
      return result === undefined ? 'undefined' : JSON.stringify(result, null, 2);
    }

    case 'route_add': {
      const pattern = String(args.pattern || '');
      const status = Number(args.status || 200);
      const contentType = String(args.contentType || 'application/json');
      let body = String(args.body ?? '');
      if (body.startsWith('@')) {
        const filePath = path.resolve(body.slice(1));
        if (!fs.existsSync(filePath)) throw new Error(`Mock file not found: ${filePath}`);
        body = fs.readFileSync(filePath, 'utf8');
      }

      const prev = ctx.routes.get(pattern);
      if (prev) {
        await ctx.context.unroute(pattern, prev.handler).catch(() => {});
      }

      const handler = async (route: import('playwright-core').Route) => {
        await route.fulfill({ status, contentType, body });
      };
      await ctx.context.route(pattern, handler);
      ctx.routes.set(pattern, { pattern, status, contentType, body, handler });
      return `Mocked route ${pattern} -> ${status} (${contentType}, ${body.length} bytes)`;
    }

    case 'route_list': {
      if (!ctx.routes.size) return '(no active route mocks)';
      return Array.from(ctx.routes.values())
        .map((r) => `${r.pattern} -> ${r.status} (${r.contentType}, ${r.body.length} bytes)`)
        .join('\n');
    }

    case 'route_clear': {
      const pattern = args.pattern ? String(args.pattern) : undefined;
      if (pattern) {
        const existing = ctx.routes.get(pattern);
        if (!existing) return `No route mock found for: ${pattern}`;
        await ctx.context.unroute(pattern, existing.handler);
        ctx.routes.delete(pattern);
        return `Cleared route mock: ${pattern}`;
      }
      await ctx.context.unrouteAll({ behavior: 'ignoreErrors' });
      const count = ctx.routes.size;
      ctx.routes.clear();
      return `Cleared ${count} route mock(s).`;
    }

    case 'emulate': {
      const applied: string[] = [];
      if (args.device) {
        const found = resolveDevicePreset(String(args.device));
        if (!found) {
          throw new Error(`Unknown Playwright device preset: ${args.device}`);
        }
        if (found.preset.viewport) {
          await page.setViewportSize(found.preset.viewport);
          applied.push(
            `device=${found.name} (${found.preset.viewport.width}x${found.preset.viewport.height})`
          );
        }
      }
      if (args.viewport) {
        const m = /^(\d+)x(\d+)$/i.exec(String(args.viewport));
        if (!m) throw new Error('Invalid viewport format. Use WxH, e.g. 390x844');
        const width = Number(m[1]);
        const height = Number(m[2]);
        await page.setViewportSize({ width, height });
        applied.push(`viewport=${width}x${height}`);
      }
      if (args.colorScheme) {
        const scheme = String(args.colorScheme) as 'dark' | 'light' | 'no-preference';
        await page.emulateMedia({ colorScheme: scheme });
        applied.push(`colorScheme=${scheme}`);
      }
      const snap = await captureSnapshot(page);
      return `Emulated: ${applied.join(', ')}\n${snap}`;
    }

    case 'dialog': {
      const action = String(args.action || 'status');
      const text = args.text !== undefined ? String(args.text) : undefined;
      if (action === 'auto') {
        const mode = String(args.mode || 'none');
        if (mode !== 'accept' && mode !== 'dismiss' && mode !== 'none') {
          throw new Error('Usage: bnav dialog auto <accept|dismiss|none> [text]');
        }
        ctx.dialog.autoMode = mode;
        ctx.dialog.autoText = text;
        return `Dialog auto mode set to: ${mode}`;
      }
      if (action === 'accept') {
        if (!ctx.dialog.pending) return 'No pending dialog.';
        const d = ctx.dialog.pending;
        ctx.dialog.pending = null;
        await d.accept(text);
        return `Accepted ${d.type()}: ${d.message()}`;
      }
      if (action === 'dismiss') {
        if (!ctx.dialog.pending) return 'No pending dialog.';
        const d = ctx.dialog.pending;
        ctx.dialog.pending = null;
        await d.dismiss();
        return `Dismissed ${d.type()}: ${d.message()}`;
      }
      return [
        `Auto mode: ${ctx.dialog.autoMode}`,
        ctx.dialog.pending
          ? `Pending ${ctx.dialog.pending.type()}: ${ctx.dialog.pending.message()}`
          : 'Pending: none',
      ].join('\n');
    }

    case 'auth_export': {
      const outPath = path.resolve(String(args.file || 'auth.json'));
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      await ctx.context.storageState({ path: outPath });
      return `Exported auth state to ${outPath}`;
    }

    case 'auth_import': {
      const inPath = path.resolve(String(args.file || 'auth.json'));
      const state: StorageStateData = JSON.parse(fs.readFileSync(inPath, 'utf8'));
      const summary = await importStorageState(ctx.context, page, state);
      return `${summary} from ${inPath}`;
    }

    case 'logs':
      return ctx.debug.getLogs(Boolean(args.clear));

    case 'net':
      return ctx.debug.getNetwork(Boolean(args.failed), Boolean(args.clear));

    case 'net_body':
      return ctx.debug.getNetworkBody(Number(args.index));

    case 'inspect':
      return inspectElement(page, String(args.ref || ''));

    case 'trace_start': {
      if (ctx.debug.isTracing) return 'Trace is already recording.';
      await ctx.context.tracing.start({
        screenshots: true,
        snapshots: true,
        sources: true,
      });
      ctx.debug.isTracing = true;
      return 'Trace recording started.';
    }

    case 'trace_stop': {
      if (!ctx.debug.isTracing) return 'Trace is not currently recording.';
      const outPath = args.path
        ? path.resolve(String(args.path))
        : path.join(TRACES_DIR, `trace-${Date.now()}.zip`);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      await ctx.context.tracing.stop({ path: outPath });
      ctx.debug.isTracing = false;
      return `${outPath}\nView with: npx playwright show-trace "${outPath}"`;
    }

    case 'status': {
      const mode = ctx.isCdp ? `cdp (${ctx.cdpUrl})` : ctx.headless ? 'headless' : 'headed';
      const tabs = ctx.context.pages().filter((p) => !p.isClosed()).length;
      const title = await page.title().catch(() => '');
      const extConnected = ctx.isExtensionConnected
        ? await ctx.isExtensionConnected()
        : false;
      return [
        `Status: running (${mode})`,
        `Session: ${SESSION_NAME}`,
        `Socket: ${SOCKET_PATH}`,
        `Extension: ${extConnected ? 'connected' : 'not connected'}`,
        `Tabs: ${tabs}`,
        `Routes: ${ctx.routes.size}`,
        `Dialog: ${ctx.dialog.autoMode}${ctx.dialog.pending ? ' (pending)' : ''}`,
        `Tracing: ${ctx.debug.isTracing ? 'recording' : 'idle'}`,
        `URL: ${page.url()}`,
        `Title: ${title}`,
      ].join('\n');
    }

    default:
      throw new Error(`Unknown command: ${cmd}`);
  }
}
