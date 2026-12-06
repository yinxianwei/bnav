import { ChildProcess, execFileSync, spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { Page } from 'playwright-core';
import {
  DialogState,
  importStorageState,
  RouteMock,
  runAction,
  StorageStateData,
} from './actions';
import {
  BASE_DIR,
  BRIDGE_PORT,
  findChromePid,
  launchBrowser,
  readSavedCdpPid,
  saveCdpPid,
  saveCdpUrl,
  SESSION_NAME,
  SOCKET_PATH,
} from './config';
import { DebugStore } from './debug';

function getFrontmostPid(): number | null {
  if (os.platform() !== 'darwin') return null;
  const binPath = path.join(__dirname, 'bnav-indicator');
  if (!fs.existsSync(binPath)) return null;
  try {
    const out = execFileSync(binPath, ['--frontmost'], { encoding: 'utf8' }).trim();
    const pid = Number(out);
    return pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function scheduleFocusRestore(restorePid: number | null): void {
  if (!restorePid || os.platform() !== 'darwin') return;
  const binPath = path.join(__dirname, 'bnav-indicator');
  if (!fs.existsSync(binPath)) return;

  for (const delayMs of [300, 1000]) {
    setTimeout(() => {
      try {
        execFileSync(binPath, ['--activate', String(restorePid)], {
          stdio: 'ignore',
        });
      } catch {
        // Ignore activation errors
      }
    }, delayMs).unref();
  }
}

function startMacIndicator(isCdp: boolean, headless: boolean): ChildProcess | null {
  if (
    os.platform() !== 'darwin' ||
    headless ||
    isCdp ||
    process.env.BNAV_INDICATOR === 'false'
  ) {
    return null;
  }

  const binPath = path.join(__dirname, 'bnav-indicator');
  if (!fs.existsSync(binPath)) return null;

  const chromePid = findChromePid(isCdp);
  if (!chromePid) return null;

  const child = spawn(binPath, [String(chromePid)], { stdio: 'ignore' });
  child.unref();
  return child;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function main(): Promise<void> {
  const restorePid =
    process.env.BNAV_HEADLESS === 'false' ? getFrontmostPid() : null;
  const handle = await launchBrowser();
  const { context, isCdp, headless, cdpUrl } = handle;
  const debug = new DebugStore();
  const routes = new Map<string, RouteMock>();
  const dialog: DialogState = {
    pending: null,
    autoMode: 'dismiss',
    oneShotAccept: false,
  };
  const wiredDialogs = new WeakSet<Page>();

  let activePage: Page | null = context.pages()[0] || (await context.newPage());
  if (!headless) scheduleFocusRestore(restorePid);
  const indicatorProc = startMacIndicator(isCdp, headless);

  const attachPageListeners = (page: Page) => {
    debug.attachPage(page);
    if (!wiredDialogs.has(page)) {
      wiredDialogs.add(page);
      page.on('dialog', async (d) => {
        debug.pushLog('DIALOG', `${d.type()}: ${d.message()}`);
        if (dialog.oneShotAccept) {
          dialog.oneShotAccept = false;
          await d.accept().catch(() => {});
          return;
        }
        if (dialog.autoMode === 'accept') {
          await d.accept(dialog.autoText).catch(() => {});
          return;
        }
        if (dialog.autoMode === 'dismiss') {
          await d.dismiss().catch(() => {});
          return;
        }
        dialog.pending = d;
      });
    }
    page.on('close', () => {
      if (activePage === page) {
        const remaining = context.pages().filter((p) => !p.isClosed());
        activePage = remaining[remaining.length - 1] || null;
      }
    });
  };

  context.pages().forEach(attachPageListeners);
  context.on('page', (newPage) => {
    activePage = newPage;
    attachPageListeners(newPage);
  });

  const getPage = async (): Promise<Page> => {
    if (!activePage || activePage.isClosed()) {
      const existing = context.pages().filter((p) => !p.isClosed());
      activePage = existing[existing.length - 1] || (await context.newPage());
      attachPageListeners(activePage);
    }
    return activePage;
  };

  if (fs.existsSync(SOCKET_PATH)) {
    fs.unlinkSync(SOCKET_PATH);
  }

  let queue: Promise<void> = Promise.resolve();
  let shuttingDown = false;
  let bridgeServer: http.Server | null = null;
  let pendingPullRes: http.ServerResponse | null = null;
  let pendingPullTimer: NodeJS.Timeout | null = null;
  const pendingSyncs = new Map<
    string,
    (data: StorageStateData | null) => void
  >();

  const isExtensionConnected = async (): Promise<boolean> => {
    if (bridgeServer) return Boolean(pendingPullRes);
    try {
      const r = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/ping`, {
        signal: AbortSignal.timeout(500),
      });
      if (!r.ok) return false;
      const data = (await r.json()) as { connected?: boolean };
      return Boolean(data.connected);
    } catch {
      return false;
    }
  };

  const pullStateFromExtension = async (
    url: string
  ): Promise<StorageStateData | null> => {
    if (!pendingPullRes) return null;
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const res = pendingPullRes;
    pendingPullRes = null;
    if (pendingPullTimer) {
      clearTimeout(pendingPullTimer);
      pendingPullTimer = null;
    }

    const state = await new Promise<StorageStateData | null>((resolve) => {
      const timeout = setTimeout(() => {
        pendingSyncs.delete(id);
        resolve(null);
      }, 5000);

      pendingSyncs.set(id, (data) => {
        clearTimeout(timeout);
        pendingSyncs.delete(id);
        resolve(data);
      });

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id, url }));
    });

    if (state) {
      const syncFile = path.join(BASE_DIR, 'last-sync.json');
      fs.mkdirSync(BASE_DIR, { recursive: true });
      fs.writeFileSync(
        syncFile,
        JSON.stringify(
          { cookies: state.cookies || [], origins: state.origins || [] },
          null,
          2
        ),
        { mode: 0o600 }
      );
    }

    return state;
  };

  const syncSessionForUrl = async (url: string): Promise<void> => {
    let state: StorageStateData | null = null;
    if (bridgeServer) {
      state = await pullStateFromExtension(url);
    } else {
      try {
        const r = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/request-sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url }),
          signal: AbortSignal.timeout(5500),
        });
        if (r.ok) {
          const data = (await r.json()) as { ok?: boolean; state?: StorageStateData | null };
          state = data.state ?? null;
        }
      } catch {
        state = null;
      }
    }

    if (state && (state.cookies?.length || state.origins?.length)) {
      const page = await getPage();
      await importStorageState(context, page, state).catch(() => {});
    }
  };

  const ensureBridge = (port = BRIDGE_PORT): Promise<string> =>
    new Promise((resolve, reject) => {
      if (bridgeServer) {
        resolve(`Chrome extension bridge already listening on http://127.0.0.1:${port}`);
        return;
      }

      const srv = http.createServer((req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          res.end();
          return;
        }

        if (req.method === 'GET' && req.url === '/ping') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, connected: Boolean(pendingPullRes) }));
          return;
        }

        if (req.method === 'POST' && req.url === '/request-sync') {
          readBody(req)
            .then(async (raw) => {
              const { url } = JSON.parse(raw || '{}') as { url?: string };
              const state = url ? await pullStateFromExtension(url) : null;
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: true, state }));
            })
            .catch(() => {
              res.writeHead(500, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: false, state: null }));
            });
          return;
        }

        if (req.method === 'GET' && req.url === '/pull') {
          if (pendingPullRes) {
            if (pendingPullTimer) clearTimeout(pendingPullTimer);
            pendingPullRes.writeHead(200, { 'Content-Type': 'application/json' });
            pendingPullRes.end(JSON.stringify({ idle: true }));
          }
          pendingPullRes = res;
          pendingPullTimer = setTimeout(() => {
            if (pendingPullRes === res) {
              pendingPullRes = null;
              pendingPullTimer = null;
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ idle: true }));
            }
          }, 25000);
          req.on('close', () => {
            if (pendingPullRes === res) {
              pendingPullRes = null;
              if (pendingPullTimer) {
                clearTimeout(pendingPullTimer);
                pendingPullTimer = null;
              }
            }
          });
          return;
        }

        if (req.method === 'POST' && req.url === '/push') {
          readBody(req)
            .then((raw) => {
              const payload = JSON.parse(raw || '{}') as StorageStateData & {
                id?: string;
              };
              const resolver = payload.id ? pendingSyncs.get(payload.id) : undefined;
              if (resolver) resolver(payload);
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: true }));
            })
            .catch(() => {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: false }));
            });
          return;
        }

        if (req.method === 'POST' && req.url === '/auth/import') {
          queue = queue.then(async () => {
            try {
              const raw = await readBody(req);
              const payload = JSON.parse(raw || '{}') as StorageStateData & {
                targetUrl?: string;
              };
              const page = await getPage();
              const summary = await importStorageState(context, page, payload);

              if (payload.targetUrl && /^https?:/.test(payload.targetUrl)) {
                const current = page.url();
                const targetOrigin = new URL(payload.targetUrl).origin;
                if (current === 'about:blank' || current.startsWith(targetOrigin)) {
                  await page
                    .goto(payload.targetUrl, {
                      waitUntil: 'domcontentloaded',
                      timeout: 15000,
                    })
                    .catch(() => {});
                }
              }

              const syncFile = path.join(BASE_DIR, 'last-sync.json');
              fs.mkdirSync(BASE_DIR, { recursive: true });
              fs.writeFileSync(
                syncFile,
                JSON.stringify(
                  { cookies: payload.cookies || [], origins: payload.origins || [] },
                  null,
                  2
                ),
                { mode: 0o600 }
              );

              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: true, summary, syncFile }));
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              res.writeHead(500, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: false, error: message }));
            }
          });
          return;
        }

        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Not found' }));
      });

      srv.on('error', (err) => {
        bridgeServer = null;
        reject(err);
      });

      srv.listen(port, '127.0.0.1', () => {
        bridgeServer = srv;
        resolve(
          `Chrome extension bridge listening on http://127.0.0.1:${port}\nSynced sessions are also saved to ${path.join(BASE_DIR, 'last-sync.json')}`
        );
      });
    });

  ensureBridge(BRIDGE_PORT).catch(() => {});

  const cleanupAndExit = async (code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (pendingPullTimer) clearTimeout(pendingPullTimer);
    pendingPullRes?.end();
    indicatorProc?.kill('SIGTERM');
    bridgeServer?.close();
    server.close();
    if (isCdp) saveCdpUrl(null);
    await handle.close().catch(() => {});
    const launchedPid = readSavedCdpPid();
    if (launchedPid) {
      try {
        process.kill(launchedPid, 'SIGTERM');
      } catch {
        // Ignore if already exited
      }
      saveCdpPid(null);
    }
    if (fs.existsSync(SOCKET_PATH)) {
      fs.unlinkSync(SOCKET_PATH);
    }
    process.exit(code);
  };

  context.on('close', () => {
    void cleanupAndExit(0);
  });

  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/cmd') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Not found' }));
      return;
    }

    queue = queue.then(async () => {
      try {
        const raw = await readBody(req);
        const { cmd, args = {} } = JSON.parse(raw || '{}');

        if (cmd === 'ping') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, output: 'pong' }));
          return;
        }

        if (cmd === 'bridge') {
          const port = Number(args.port || BRIDGE_PORT);
          const output = await ensureBridge(port);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, output }));
          return;
        }

        if (cmd === 'stop') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, output: 'Daemon stopped.' }));
          setImmediate(() => void cleanupAndExit(0));
          return;
        }

        const output = await runAction(
          {
            context,
            isCdp,
            headless,
            cdpUrl,
            debug,
            routes,
            dialog,
            getPage,
            setActivePage: (p) => {
              activePage = p;
            },
            syncSessionForUrl,
            isExtensionConnected,
          },
          cmd,
          args
        );
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, output }));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: message }));
      }
    });
  });

  server.listen(SOCKET_PATH, () => {
    try {
      fs.chmodSync(SOCKET_PATH, 0o600);
    } catch {
      // Ignore chmod errors on platforms/filesystems that don't support it
    }
  });

  process.on('SIGINT', () => void cleanupAndExit(0));
  process.on('SIGTERM', () => void cleanupAndExit(0));
}

main().catch((err) => {
  console.error('bnav daemon failed to start:', err);
  if (fs.existsSync(SOCKET_PATH)) {
    fs.unlinkSync(SOCKET_PATH);
  }
  process.exit(1);
});
