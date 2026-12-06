#!/usr/bin/env node
import './session-env';
import { execFileSync, spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import {
  BASE_DIR,
  BRIDGE_PORT,
  CDP_DATA_DIR,
  DATA_DIR,
  disableChromeTranslate,
  normalizeCdpUrl,
  readSavedCdpPid,
  resolveChromeExecutable,
  saveCdpPid,
  saveCdpUrl,
  SOCKET_PATH,
} from './config';

interface RpcResponse {
  ok: boolean;
  output?: string;
  error?: string;
}

const HELP = `bnav - Browser Navigator CLI

Navigation & Interaction:
  bnav open <url>                         Open URL and print snapshot
  bnav snap [--text] [--all]              Scan viewport (--all for full page)
  bnav click <ref|x y> [--accept-dialog]  Click ref or (x, y) coordinates
  bnav fill <ref> <text>                  Fill input ref with text
  bnav select <ref> <value>               Select dropdown option value
  bnav hover <ref>                        Hover over element ref
  bnav upload <ref> <file>                Upload file to <input type="file">
  bnav press <key>                        Press key (Enter, Escape, Tab, etc.)
  bnav back                               Navigate back
  bnav scroll <up|down>                   Scroll viewport one screen
  bnav wait <ms|text|css:sel>             Wait for delay, text, or selector
  bnav tabs                               List open tabs
  bnav tab <index>                        Switch to tab index
  bnav shot [--som] [--window] [path]     Screenshot (--som refs, --window full OS window)
  bnav eval <js|->                        Evaluate JS ('-' reads stdin)

Emulation, Mocking & Dialogs:
  bnav attach [url|port] [--launch]       Attach to CDP Chrome (default 9222)
  bnav route <pattern> --body <json|@f>   Mock network response (--status, --type)
  bnav route list | clear [pattern]       List or clear active route mocks
  bnav emulate [--viewport WxH] [--device name] [--color-scheme dark|light]
  bnav dialog <accept|dismiss|auto|status> [text]

Auth & Chrome Extension Bridge:
  bnav auth export <file>                 Export cookies & localStorage
  bnav auth import <file>                 Import cookies & localStorage
  bnav bridge [--port 19223]              Start bridge for Chrome extension

Developer Debug & Diagnostics:
  bnav logs [--clear]                     Show console logs & page errors
  bnav net [--failed] [--clear] [--body n] Show network logs or #n response body
  bnav inspect <ref>                      Inspect DOM attrs, rect & styles
  bnav trace <start|stop> [path]          Record Playwright Trace (.zip)
  bnav status                             Show daemon status and active tab
  bnav sessions                           List active bnav sessions
  bnav doctor                             Check browser & environment readiness
  bnav stop                               Close browser/detach & stop daemon

Global Options:
  --session <name>                        Isolate daemon, socket & browser profile
  --headed                                Launch visible browser window (default headless)`;

function requestSocket(payload: Record<string, unknown>): Promise<RpcResponse> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = http.request(
      {
        socketPath: SOCKET_PATH,
        path: '/cmd',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function stopDaemonIfRunning(): Promise<void> {
  try {
    await requestSocket({ cmd: 'stop', args: {} });
    await new Promise((r) => setTimeout(r, 300));
  } catch {
    if (fs.existsSync(SOCKET_PATH)) fs.unlinkSync(SOCKET_PATH);
  }
}

async function ensureDaemon(): Promise<void> {
  try {
    await requestSocket({ cmd: 'ping' });
    return;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ECONNREFUSED' && fs.existsSync(SOCKET_PATH)) {
      fs.unlinkSync(SOCKET_PATH);
    }
  }

  const daemonPath = path.join(__dirname, 'daemon.js');
  const child = spawn(process.execPath, [daemonPath], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();

  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 120));
    try {
      await requestSocket({ cmd: 'ping' });
      return;
    } catch {
      // keep polling until socket is ready
    }
  }
  throw new Error(`Timed out waiting for bnav daemon at ${SOCKET_PATH}`);
}

async function checkCdpReachable(cdpUrl: string): Promise<boolean> {
  try {
    const res = await fetch(`${cdpUrl.replace(/\/$/, '')}/json/version`);
    return res.ok;
  } catch {
    return false;
  }
}

async function handleAttach(rest: string[]): Promise<void> {
  const shouldLaunch = rest.includes('--launch');
  const rawTarget = rest.find((a) => a !== '--launch');
  const cdpUrl = normalizeCdpUrl(rawTarget);

  if (shouldLaunch) {
    const exe = resolveChromeExecutable();
    if (!exe) {
      throw new Error('Chrome executable not found. Set BNAV_CHROME_PATH.');
    }
    const port = new URL(cdpUrl).port || '9222';
    fs.mkdirSync(CDP_DATA_DIR, { recursive: true });
    disableChromeTranslate(CDP_DATA_DIR);
    const isMac = os.platform() === 'darwin';
    const headless = process.env.BNAV_HEADLESS
      ? process.env.BNAV_HEADLESS === 'true'
      : true;
    const chromeArgs = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${CDP_DATA_DIR}`,
      '--no-first-run',
      ...(headless ? ['--headless=new'] : []),
      ...(isMac ? [] : ['--no-sandbox', '--disable-dev-shm-usage']),
    ];
    const child = spawn(exe, chromeArgs, { detached: true, stdio: 'ignore' });
    child.unref();
    saveCdpPid(child.pid ?? null);

    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (await checkCdpReachable(cdpUrl)) break;
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  if (!(await checkCdpReachable(cdpUrl))) {
    const failedPid = readSavedCdpPid();
    if (failedPid) {
      try {
        process.kill(failedPid, 'SIGTERM');
      } catch {
        // Ignore
      }
      saveCdpPid(null);
    }
    throw new Error(
      `Cannot reach Chrome CDP at ${cdpUrl}.\nStart Chrome with --remote-debugging-port=9222 --user-data-dir="${CDP_DATA_DIR}" or run: bnav attach --launch`
    );
  }

  await stopDaemonIfRunning();
  saveCdpUrl(cdpUrl);
  await ensureDaemon();
  const res = await requestSocket({ cmd: 'status', args: {} });
  if (!res.ok) throw new Error(res.error || 'Attach failed');
  console.log(res.output);
}

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', reject);
  });
}

function commandExists(bin: string): boolean {
  try {
    execFileSync('which', [bin], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function runDoctor(): void {
  const platform = os.platform();
  const chromePath = resolveChromeExecutable();
  const lines = [
    `Platform: ${platform} (${os.arch()})`,
    `Node: ${process.version}`,
    `Data dir: ${DATA_DIR} (${fs.existsSync(DATA_DIR) ? 'exists' : 'not created yet'})`,
    `Socket: ${SOCKET_PATH} (${fs.existsSync(SOCKET_PATH) ? 'present' : 'not running'})`,
    `Chrome path: ${chromePath || 'Playwright bundled Chromium'}`,
  ];

  if (platform === 'linux') {
    lines.push(`xvfb-run: ${commandExists('xvfb-run') ? 'ok' : 'missing (apt install xvfb)'}`);
    let hasCjk = false;
    try {
      const fonts = execFileSync('fc-list', [':lang=zh'], { encoding: 'utf8' });
      hasCjk = fonts.trim().length > 0;
    } catch {
      hasCjk = false;
    }
    lines.push(`CJK fonts: ${hasCjk ? 'ok' : 'missing (apt install fonts-noto-cjk)'}`);
  }

  console.log(lines.join('\n'));
}

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  return undefined;
}

function stripGlobalFlags(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--session' && i + 1 < argv.length) {
      i++;
      continue;
    }
    if (argv[i].startsWith('--session=')) continue;
    if (argv[i] === '--headed') continue;
    out.push(argv[i]);
  }
  return out;
}

function listSessions(): void {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'user';
  const prefix = `bnav-${uid}`;
  const files = fs
    .readdirSync(os.tmpdir())
    .filter((f) => f.startsWith(prefix) && f.endsWith('.sock'));
  if (!files.length) {
    console.log('(no active sessions)');
    return;
  }
  const lines = files.map((f) => {
    const rest = f.slice(prefix.length, -'.sock'.length);
    const name = rest.startsWith('-') ? rest.slice(1) : 'default';
    return `${name} (${path.join(os.tmpdir(), f)})`;
  });
  console.log(lines.join('\n'));
}

async function parseArgs(
  rawArgv: string[]
): Promise<{ cmd: string; args: Record<string, unknown> } | null> {
  const argv = stripGlobalFlags(rawArgv);
  const [sub, ...rest] = argv;
  if (!sub || sub === '-h' || sub === '--help' || sub === 'help') {
    console.log(HELP);
    return null;
  }

  switch (sub) {
    case 'doctor':
      runDoctor();
      return null;

    case 'sessions':
      listSessions();
      return null;

    case 'attach':
      await handleAttach(rest);
      return null;

    case 'open':
      if (!rest[0]) throw new Error('Usage: bnav open <url>');
      return { cmd: 'open', args: { url: rest[0] } };

    case 'snap':
      return {
        cmd: 'snap',
        args: { text: rest.includes('--text'), all: rest.includes('--all') },
      };

    case 'click': {
      const acceptDialog = rest.includes('--accept-dialog');
      const pos = rest.filter((a) => a !== '--accept-dialog');
      if (pos.length >= 2 && /^\d+(\.\d+)?$/.test(pos[0]) && /^\d+(\.\d+)?$/.test(pos[1])) {
        return {
          cmd: 'click',
          args: { x: Number(pos[0]), y: Number(pos[1]), acceptDialog },
        };
      }
      if (!pos[0]) throw new Error('Usage: bnav click <ref|x y> [--accept-dialog]');
      return { cmd: 'click', args: { ref: pos[0], acceptDialog } };
    }

    case 'fill':
      if (!rest[0] || rest.length < 2) throw new Error('Usage: bnav fill <ref> <text>');
      return { cmd: 'fill', args: { ref: rest[0], text: rest.slice(1).join(' ') } };

    case 'select':
      if (!rest[0] || !rest[1]) throw new Error('Usage: bnav select <ref> <value>');
      return { cmd: 'select', args: { ref: rest[0], value: rest[1] } };

    case 'hover':
      if (!rest[0]) throw new Error('Usage: bnav hover <ref>');
      return { cmd: 'hover', args: { ref: rest[0] } };

    case 'upload':
      if (!rest[0] || !rest[1]) throw new Error('Usage: bnav upload <ref> <file>');
      return { cmd: 'upload', args: { ref: rest[0], file: rest[1] } };

    case 'press':
      if (!rest[0]) throw new Error('Usage: bnav press <key>');
      return { cmd: 'press', args: { key: rest[0] } };

    case 'back':
      return { cmd: 'back', args: {} };

    case 'scroll': {
      const dir = rest[0] || 'down';
      if (dir !== 'up' && dir !== 'down') throw new Error('Usage: bnav scroll <up|down>');
      return { cmd: 'scroll', args: { dir } };
    }

    case 'wait':
      if (!rest[0]) throw new Error('Usage: bnav wait <ms|text|css:selector>');
      return { cmd: 'wait', args: { target: rest.join(' ') } };

    case 'tabs':
      return { cmd: 'tabs', args: {} };

    case 'tab':
      if (rest[0] === undefined || Number.isNaN(Number(rest[0]))) {
        throw new Error('Usage: bnav tab <index>');
      }
      return { cmd: 'tab', args: { index: Number(rest[0]) } };

    case 'shot': {
      const som = rest.includes('--som');
      const win = rest.includes('--window');
      const targetPath = rest.find((a) => a !== '--som' && a !== '--window');
      return { cmd: 'shot', args: { som, window: win, path: targetPath } };
    }

    case 'eval': {
      let js = rest.join(' ');
      if (js === '-' || (!js && !process.stdin.isTTY)) {
        js = await readStdin();
      }
      if (!js.trim()) throw new Error('Usage: bnav eval <js|->');
      return { cmd: 'eval', args: { js } };
    }

    case 'route': {
      if (rest[0] === 'list') return { cmd: 'route_list', args: {} };
      if (rest[0] === 'clear') return { cmd: 'route_clear', args: { pattern: rest[1] } };
      const pattern = rest[0];
      const body = getFlagValue(rest, '--body');
      if (!pattern || body === undefined) {
        throw new Error(
          'Usage: bnav route <pattern> --body <json|@file> [--status 200] [--type application/json]'
        );
      }
      return {
        cmd: 'route_add',
        args: {
          pattern,
          body,
          status: Number(getFlagValue(rest, '--status') || 200),
          contentType: getFlagValue(rest, '--type') || 'application/json',
        },
      };
    }

    case 'emulate': {
      const viewport = getFlagValue(rest, '--viewport');
      const device = getFlagValue(rest, '--device');
      const colorScheme = getFlagValue(rest, '--color-scheme');
      if (!viewport && !device && !colorScheme) {
        throw new Error(
          'Usage: bnav emulate [--viewport WxH] [--device <name>] [--color-scheme dark|light]'
        );
      }
      return { cmd: 'emulate', args: { viewport, device, colorScheme } };
    }

    case 'dialog': {
      const [action = 'status', ...more] = rest;
      if (action === 'auto') {
        return {
          cmd: 'dialog',
          args: { action: 'auto', mode: more[0] || 'none', text: more[1] },
        };
      }
      return { cmd: 'dialog', args: { action, text: more.join(' ') || undefined } };
    }

    case 'auth': {
      const [action, file] = rest;
      if ((action !== 'export' && action !== 'import') || !file) {
        throw new Error('Usage: bnav auth <export|import> <file>');
      }
      return { cmd: `auth_${action}`, args: { file } };
    }

    case 'bridge': {
      const port = Number(getFlagValue(rest, '--port') || BRIDGE_PORT);
      if (Number.isNaN(port)) throw new Error('Usage: bnav bridge [--port 19223]');
      return { cmd: 'bridge', args: { port } };
    }

    case 'logs':
      return { cmd: 'logs', args: { clear: rest.includes('--clear') } };

    case 'net': {
      const bodyIdx = getFlagValue(rest, '--body');
      if (bodyIdx !== undefined) {
        return { cmd: 'net_body', args: { index: Number(bodyIdx) } };
      }
      return {
        cmd: 'net',
        args: { failed: rest.includes('--failed'), clear: rest.includes('--clear') },
      };
    }

    case 'inspect':
      if (!rest[0]) throw new Error('Usage: bnav inspect <ref>');
      return { cmd: 'inspect', args: { ref: rest[0] } };

    case 'trace': {
      const [action, targetPath] = rest;
      if (action !== 'start' && action !== 'stop') {
        throw new Error('Usage: bnav trace <start|stop> [path]');
      }
      return { cmd: `trace_${action}`, args: { path: targetPath } };
    }

    case 'status':
      return { cmd: 'status', args: {} };

    case 'stop':
      return { cmd: 'stop', args: {} };

    default:
      throw new Error(`Unknown command: ${sub}. Run "bnav --help" for usage.`);
  }
}

async function main(): Promise<void> {
  const parsed = await parseArgs(process.argv.slice(2));
  if (!parsed) return;

  if (parsed.cmd === 'stop' || parsed.cmd === 'status') {
    try {
      const res = await requestSocket(parsed);
      if (!res.ok) throw new Error(res.error || 'Command failed');
      if (res.output) console.log(res.output);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ECONNREFUSED') {
        if (fs.existsSync(SOCKET_PATH)) fs.unlinkSync(SOCKET_PATH);
        if (parsed.cmd === 'stop') {
          saveCdpUrl(null);
          const launchedPid = readSavedCdpPid();
          if (launchedPid) {
            try {
              process.kill(launchedPid, 'SIGTERM');
            } catch {
              // Ignore if already exited
            }
            saveCdpPid(null);
          }
        }
        console.log(`Daemon is not running. (base: ${BASE_DIR})`);
        return;
      }
      throw err;
    }
    return;
  }

  await ensureDaemon();
  const res = await requestSocket(parsed);
  if (!res.ok) {
    throw new Error(res.error || 'Command failed');
  }
  if (res.output !== undefined) {
    console.log(res.output);
  }
}

main().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
