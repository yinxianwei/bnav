import { Page } from 'playwright-core';
import { resolveRefLocator } from './snapshot';

interface LogEntry {
  ts: string;
  level: string;
  text: string;
}

interface NetEntry {
  ts: string;
  method: string;
  status: string;
  type: string;
  url: string;
  failed: boolean;
  body?: string;
}

const MAX_BUFFER = 200;
const MAX_BODY_CHARS = 256 * 1024;

function isTextLike(contentType: string, resourceType: string): boolean {
  const ct = contentType.toLowerCase();
  if (
    ct.includes('json') ||
    ct.includes('text/') ||
    ct.includes('xml') ||
    ct.includes('javascript') ||
    ct.includes('x-www-form-urlencoded')
  ) {
    return true;
  }
  return !ct && (resourceType === 'xhr' || resourceType === 'fetch');
}

export class DebugStore {
  private logs: LogEntry[] = [];
  private network: NetEntry[] = [];
  private attachedPages = new WeakSet<Page>();
  public isTracing = false;

  attachPage(page: Page): void {
    if (this.attachedPages.has(page)) return;
    this.attachedPages.add(page);

    page.on('console', (msg) => {
      this.pushLog(msg.type().toUpperCase(), msg.text());
    });

    page.on('pageerror', (err) => {
      this.pushLog('PAGEERROR', err.stack || err.message);
    });

    page.on('response', (res) => {
      const req = res.request();
      const status = res.status();
      const resourceType = req.resourceType();
      const entry: NetEntry = {
        ts: new Date().toISOString().slice(11, 23),
        method: req.method(),
        status: String(status),
        type: resourceType,
        url: res.url(),
        failed: status >= 400,
      };
      this.pushNet(entry);

      const contentType = res.headers()['content-type'] || '';
      if (status !== 204 && isTextLike(contentType, resourceType)) {
        res
          .text()
          .then((txt) => {
            entry.body =
              txt.length > MAX_BODY_CHARS
                ? `${txt.slice(0, MAX_BODY_CHARS)}\n... (truncated)`
                : txt;
          })
          .catch(() => {});
      }
    });

    page.on('requestfailed', (req) => {
      const errText = req.failure()?.errorText || 'FAILED';
      this.pushNet({
        ts: new Date().toISOString().slice(11, 23),
        method: req.method(),
        status: errText,
        type: req.resourceType(),
        url: req.url(),
        failed: true,
      });
      this.pushLog('NET_FAIL', `${req.method()} ${req.url()} (${errText})`);
    });
  }

  public pushLog(level: string, text: string): void {
    this.logs.push({
      ts: new Date().toISOString().slice(11, 23),
      level,
      text: text.slice(0, 500),
    });
    if (this.logs.length > MAX_BUFFER) this.logs.shift();
  }

  private pushNet(entry: NetEntry): void {
    this.network.push(entry);
    if (this.network.length > MAX_BUFFER) this.network.shift();
  }

  getLogs(clear = false): string {
    const out = this.logs.length
      ? this.logs.map((l) => `[${l.ts}] ${l.level}: ${l.text}`).join('\n')
      : '(no console logs or page errors)';
    if (clear) this.logs = [];
    return out;
  }

  getNetwork(failedOnly = false, clear = false): string {
    const indexed = this.network
      .map((n, idx) => ({ n, idx }))
      .filter(({ n }) => !failedOnly || n.failed);
    const out = indexed.length
      ? indexed
          .map(
            ({ n, idx }) =>
              `[#${idx}] [${n.ts}] ${n.status} ${n.method} (${n.type}) ${n.url}`
          )
          .join('\n')
      : failedOnly
        ? '(no failed network requests)'
        : '(no network requests recorded)';
    if (clear) this.network = [];
    return out;
  }

  getNetworkBody(index: number): string {
    const entry = this.network[index];
    if (!entry) {
      throw new Error(
        `Network entry #${index} not found (0..${Math.max(0, this.network.length - 1)})`
      );
    }
    if (entry.body === undefined) {
      return `[#${index}] ${entry.method} ${entry.url}\n(no text/JSON response body cached)`;
    }
    try {
      const parsed = JSON.parse(entry.body);
      return JSON.stringify(parsed, null, 2);
    } catch {
      return entry.body;
    }
  }
}

export async function inspectElement(page: Page, ref: string): Promise<string> {
  const locator = resolveRefLocator(page, ref);
  const info = await locator.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    const attrs: Record<string, string> = {};
    for (const attr of Array.from(el.attributes)) {
      attrs[attr.name] = attr.value;
    }
    return {
      tag: el.tagName.toLowerCase(),
      attrs,
      rect: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
      styles: {
        display: style.display,
        visibility: style.visibility,
        opacity: style.opacity,
        position: style.position,
        zIndex: style.zIndex,
        pointerEvents: style.pointerEvents,
      },
      outerHTML: el.outerHTML.slice(0, 400),
    };
  });
  return JSON.stringify(info, null, 2);
}
