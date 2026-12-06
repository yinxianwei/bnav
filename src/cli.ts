#!/usr/bin/env node
import { execFileSync, spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import {
  BASE_DIR,
  BRIDGE_PORT,
  DATA_DIR,
  resolveChromeExecutable,
  SOCKET_PATH,
} from './config';

interface RpcResponse {
  ok: boolean;
  output?: string;
  error?: string;
}

const HELP = `bnav - Browser Navigator CLI

Navigation & Interaction:
  bnav open <url>                 Open URL and print interactive snapshot
  bnav snap [--text]              Print viewport nodes (--text includes page text)
  bnav click <ref>                Click element ref (e.g. e1, f1:e2)
  bnav fill <ref> <text>          Fill input ref with text
  bnav select <ref> <value>       Select dropdown option value
  bnav hover <ref>                Hover over element ref
  bnav upload <ref> <file>        Upload file to <input type="file">
  bnav press <key>                Press key (Enter, Escape, Tab, etc.)
  bnav back                       Navigate back
  bnav scroll <up|down>           Scroll viewport one screen
  bnav wait <ms|text|css:sel>     Wait for delay, text, or CSS selector
  bnav tabs                       List open tabs
  bnav tab <index>                Switch to tab index
  bnav shot [--som] [path]        Take screenshot (--som overlays ref boxes)
  bnav eval <js|->                Evaluate JS in page ('-' reads from stdin)

Auth & Chrome Extension Bridge:
  bnav auth export <file>         Export cookies & localStorage to JSON
  bnav auth import <file>         Import cookies & localStorage from JSON
  bnav bridge [--port 19223]      Start localhost bridge for Chrome extension

Developer Debug & Diagnostics:
  bnav logs [--clear]             Show console logs, page errors & failed requests
  bnav net [--failed] [--clear]   Show network requests (--failed for >=400/errors)
  bnav inspect <ref>              Inspect DOM attrs, rect, styles & outerHTML
  bnav trace <start|stop> [path]  Record Playwright Trace (.zip) for show-trace
  bnav status                     Show daemon status and active tab info
  bnav doctor                     Check local/Ubuntu browser & env readiness
  bnav stop                       Close browser and stop daemon`;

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

async function parseArgs(
  argv: string[]
): Promise<{ cmd: string; args: Record<string, unknown> } | null> {
  const [sub, ...rest] = argv;
  if (!sub || sub === '-h' || sub === '--help' || sub === 'help') {
    console.log(HELP);
    return null;
  }

  switch (sub) {
    case 'doctor':
      runDoctor();
      return null;

    case 'open':
      if (!rest[0]) throw new Error('Usage: bnav open <url>');
      return { cmd: 'open', args: { url: rest[0] } };

    case 'snap':
      return { cmd: 'snap', args: { text: rest.includes('--text') } };

    case 'click':
      if (!rest[0]) throw new Error('Usage: bnav click <ref>');
      return { cmd: 'click', args: { ref: rest[0] } };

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
      const targetPath = rest.find((a) => a !== '--som');
      return { cmd: 'shot', args: { som, path: targetPath } };
    }

    case 'eval': {
      let js = rest.join(' ');
      if (js === '-' || (!js && !process.stdin.isTTY)) {
        js = await readStdin();
      }
      if (!js.trim()) throw new Error('Usage: bnav eval <js|->');
      return { cmd: 'eval', args: { js } };
    }

    case 'auth': {
      const [action, file] = rest;
      if ((action !== 'export' && action !== 'import') || !file) {
        throw new Error('Usage: bnav auth <export|import> <file>');
      }
      return { cmd: `auth_${action}`, args: { file } };
    }

    case 'bridge': {
      const portIdx = rest.indexOf('--port');
      const port = portIdx >= 0 ? Number(rest[portIdx + 1]) : BRIDGE_PORT;
      if (Number.isNaN(port)) throw new Error('Usage: bnav bridge [--port 19223]');
      return { cmd: 'bridge', args: { port } };
    }

    case 'logs':
      return { cmd: 'logs', args: { clear: rest.includes('--clear') } };

    case 'net':
      return {
        cmd: 'net',
        args: { failed: rest.includes('--failed'), clear: rest.includes('--clear') },
      };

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
