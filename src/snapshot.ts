import { Frame, Locator, Page } from 'playwright-core';

const INTERACTIVE_SELECTOR = [
  'a',
  'button',
  'input',
  'textarea',
  'select',
  '[role="button"]',
  '[role="link"]',
  '[role="textbox"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[contenteditable="true"]',
  '[onclick]',
].join(', ');

/**
 * Resolve a snapshot ref (`e1` or `f1:e2`) to a Playwright Locator.
 */
export function resolveRefLocator(page: Page, ref: string): Locator {
  const match = /^f(\d+):(e\d+)$/.exec(ref.trim());
  if (match) {
    const frameIndex = Number(match[1]);
    const elRef = match[2];
    const frame = page.frames()[frameIndex];
    if (!frame) {
      throw new Error(`Frame f${frameIndex} not found`);
    }
    return frame.locator(`[data-bnav-ref="${elRef}"]`).first();
  }
  return page.locator(`[data-bnav-ref="${ref.trim()}"]`).first();
}

async function scanFrame(
  frame: Frame,
  prefix: string,
  selector: string,
  scanAll = false
): Promise<string[]> {
  return frame.evaluate(
    ({ sel, refPrefix, all }) => {
      const clearRefs = (root: Document | ShadowRoot) => {
        root
          .querySelectorAll('[data-bnav-ref]')
          .forEach((el) => el.removeAttribute('data-bnav-ref'));
        root.querySelectorAll('*').forEach((el) => {
          if (el.shadowRoot) clearRefs(el.shadowRoot);
        });
      };
      clearRefs(document);

      const collected: HTMLElement[] = [];
      const seen = new Set<HTMLElement>();
      const walk = (root: Document | ShadowRoot) => {
        root.querySelectorAll<HTMLElement>(sel).forEach((el) => {
          if (!seen.has(el)) {
            seen.add(el);
            collected.push(el);
          }
        });
        root.querySelectorAll('*').forEach((el) => {
          if (el.shadowRoot) walk(el.shadowRoot);
        });
      };
      walk(document);

      const lines: string[] = [];
      let idx = 1;

      for (const el of collected) {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        const outOfViewport =
          !all &&
          (rect.bottom < 0 ||
            rect.top > window.innerHeight ||
            rect.right < 0 ||
            rect.left > window.innerWidth);
        if (
          rect.width === 0 ||
          rect.height === 0 ||
          style.visibility === 'hidden' ||
          style.display === 'none' ||
          outOfViewport ||
          el.closest('[inert], [aria-hidden="true"]')
        ) {
          continue;
        }

        const localRef = `e${idx++}`;
        el.setAttribute('data-bnav-ref', localRef);
        const displayRef = refPrefix ? `${refPrefix}:${localRef}` : localRef;

        const tag = el.tagName.toLowerCase();
        const typeAttr =
          tag === 'input' ? `[type=${el.getAttribute('type') || 'text'}]` : '';
        const text = (el.textContent || '')
          .trim()
          .replace(/\s+/g, ' ')
          .slice(0, 60);
        const hint =
          el.getAttribute('placeholder') ||
          el.getAttribute('aria-label') ||
          el.getAttribute('title') ||
          '';

        const states: string[] = [];
        if (el instanceof HTMLInputElement) {
          if (el.type === 'checkbox' || el.type === 'radio') {
            states.push(el.checked ? 'checked' : 'unchecked');
          } else if (el.type === 'password' && el.value) {
            states.push('val="***"');
          } else if (el.value) {
            states.push(`val="${el.value.slice(0, 40)}"`);
          }
        } else if (
          (el instanceof HTMLTextAreaElement ||
            el instanceof HTMLSelectElement) &&
          el.value
        ) {
          states.push(`val="${el.value.slice(0, 40)}"`);
        }

        if (
          (el as HTMLButtonElement).disabled ||
          el.getAttribute('aria-disabled') === 'true'
        ) {
          states.push('disabled');
        }

        const parts = [
          `[${displayRef}]`,
          `${tag}${typeAttr}`,
          text,
          hint ? `(${hint})` : '',
          states.length ? `{${states.join(', ')}}` : '',
        ].filter(Boolean);

        lines.push(parts.join(' '));
      }

      return lines;
    },
    { sel: selector, refPrefix: prefix, all: scanAll }
  );
}

export interface SnapshotOptions {
  text?: boolean;
  all?: boolean;
}

/**
 * Scan visible interactive elements in the current viewport (or entire page with `all: true`),
 * including Shadow DOM and visible child iframes, tag them with `data-bnav-ref`, and return compact text.
 */
export async function captureSnapshot(
  page: Page,
  options: SnapshotOptions | boolean = false
): Promise<string> {
  const opts: SnapshotOptions =
    typeof options === 'boolean' ? { text: options } : options;
  const includeText = Boolean(opts.text);
  const scanAll = Boolean(opts.all);

  const mainFrame = page.mainFrame();
  const frames = page.frames();
  const allLines: string[] = [];

  const mainLines = await scanFrame(mainFrame, '', INTERACTIVE_SELECTOR, scanAll);
  allLines.push(...mainLines);

  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    if (frame === mainFrame || frame.isDetached()) continue;
    try {
      const frameEl = await frame.frameElement();
      const box = await frameEl.boundingBox();
      if (!box || box.width === 0 || box.height === 0) continue;
      const frameLines = await scanFrame(frame, `f${i}`, INTERACTIVE_SELECTOR, scanAll);
      if (frameLines.length) {
        allLines.push(`-- iframe f${i} (${frame.url().slice(0, 80)}) --`);
        allLines.push(...frameLines);
      }
    } catch {
      // Skip cross-origin detached or inaccessible frames
    }
  }

  const title = await page.title().catch(() => '');
  const header = `URL: ${page.url()}\nTitle: ${title}`;
  const body = allLines.length
    ? allLines.join('\n')
    : '(no interactive elements in viewport)';

  let output = `${header}\n${body}`;

  if (includeText) {
    const pageText = await page.evaluate(() =>
      (document.body?.innerText || '')
        .trim()
        .replace(/\n{3,}/g, '\n\n')
        .slice(0, 4000)
    );
    output += `\n\n--- TEXT ---\n${pageText}`;
  }

  return output;
}

/**
 * Render temporary Set-of-Mark (SoM) numbered bounding boxes over `[data-bnav-ref]`
 * elements across main frame, Shadow DOMs, and visible iframes.
 */
export async function renderSomOverlay(page: Page): Promise<void> {
  const frames = page.frames();
  const mainFrame = page.mainFrame();

  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    if (frame.isDetached()) continue;
    const prefix = frame === mainFrame ? '' : `f${i}`;
    await frame
      .evaluate((refPrefix) => {
        document.getElementById('__bnav_som_overlay')?.remove();

        const overlay = document.createElement('div');
        overlay.id = '__bnav_som_overlay';
        Object.assign(overlay.style, {
          position: 'fixed',
          inset: '0',
          pointerEvents: 'none',
          zIndex: '2147483647',
        });

        const collectTagged = (root: Document | ShadowRoot, out: HTMLElement[]) => {
          root.querySelectorAll<HTMLElement>('[data-bnav-ref]').forEach((el) => out.push(el));
          root.querySelectorAll('*').forEach((el) => {
            if (el.shadowRoot) collectTagged(el.shadowRoot, out);
          });
        };

        const tagged: HTMLElement[] = [];
        collectTagged(document, tagged);

        for (const el of tagged) {
          const ref = el.getAttribute('data-bnav-ref');
          if (!ref) continue;
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;

          const label = refPrefix ? `${refPrefix}:${ref}` : ref;
          const box = document.createElement('div');
          Object.assign(box.style, {
            position: 'fixed',
            left: `${rect.left}px`,
            top: `${rect.top}px`,
            width: `${rect.width}px`,
            height: `${rect.height}px`,
            border: '2px solid rgba(239, 68, 68, 0.9)',
            backgroundColor: 'rgba(239, 68, 68, 0.08)',
            boxSizing: 'border-box',
          });

          const badge = document.createElement('span');
          badge.textContent = label;
          Object.assign(badge.style, {
            position: 'absolute',
            top: '-1px',
            left: '-1px',
            backgroundColor: 'rgba(239, 68, 68, 0.95)',
            color: '#ffffff',
            fontSize: '11px',
            fontWeight: '700',
            fontFamily: 'monospace',
            lineHeight: '1',
            padding: '2px 4px',
            borderRadius: '2px',
          });

          box.appendChild(badge);
          overlay.appendChild(box);
        }

        document.documentElement.appendChild(overlay);
      }, prefix)
      .catch(() => {});
  }
}

export async function removeSomOverlay(page: Page): Promise<void> {
  for (const frame of page.frames()) {
    if (frame.isDetached()) continue;
    await frame
      .evaluate(() => {
        document.getElementById('__bnav_som_overlay')?.remove();
      })
      .catch(() => {});
  }
}
