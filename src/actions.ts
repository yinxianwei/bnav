import fs from 'fs';
import path from 'path';
import { BrowserContext, Cookie, Page } from 'playwright-core';
import { SHOTS_DIR, SOCKET_PATH, TRACES_DIR } from './config';
import { DebugStore, inspectElement } from './debug';
import {
  captureSnapshot,
  removeSomOverlay,
  renderSomOverlay,
  resolveRefLocator,
} from './snapshot';

export interface ActionContext {
  context: BrowserContext;
  isCdp: boolean;
  headless: boolean;
  debug: DebugStore;
  getPage: () => Promise<Page>;
  setActivePage: (page: Page) => void;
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
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await waitForStable(page);
      return captureSnapshot(await ctx.getPage());
    }

    case 'snap':
      return captureSnapshot(page, Boolean(args.text));

    case 'click': {
      await resolveRefLocator(page, String(args.ref || '')).click({ timeout: 5000 });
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
      await target.bringToFront().catch(() => {});
      return captureSnapshot(target);
    }

    case 'shot': {
      const outPath = args.path
        ? path.resolve(String(args.path))
        : path.join(SHOTS_DIR, `shot-${Date.now()}.png`);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });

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
      const mode = ctx.isCdp ? 'cdp' : ctx.headless ? 'headless' : 'headed';
      const tabs = ctx.context.pages().filter((p) => !p.isClosed()).length;
      const title = await page.title().catch(() => '');
      return [
        `Status: running (${mode})`,
        `Socket: ${SOCKET_PATH}`,
        `Tabs: ${tabs}`,
        `Tracing: ${ctx.debug.isTracing ? 'recording' : 'idle'}`,
        `URL: ${page.url()}`,
        `Title: ${title}`,
      ].join('\n');
    }

    default:
      throw new Error(`Unknown command: ${cmd}`);
  }
}
