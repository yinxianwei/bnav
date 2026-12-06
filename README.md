# bnav (Browser Navigator)

English | [中文](./README.zh-CN.md)

A minimal, cross-platform browser control CLI & resident daemon (`TypeScript` + `playwright-core` + Unix Domain Socket), built for both **AI Agent automation** and **developer debugging**.

## Features

- **Minimal Architecture**: `playwright-core` as the only runtime dependency, millisecond-level responses via a persistent Unix Domain Socket daemon.
- **Cross-Platform**: Default headless mode (`--headless=new`) on macOS & Linux for zero focus stealing; on-demand `--headed` mode on macOS with automatic focus restoration and optional native ScreenCaptureKit window sharing indicator & full-window screenshots (`shot --window`).
- **Deep DOM Perception**: Scans main document, **open Shadow DOM**, and **same-origin `iframe`s** (`[f1:e1]`), with Set-of-Mark (`shot --som`) numbered overlay screenshots.
- **Live Chrome Session Sync**: Includes an MV3 Chrome extension (`extension/`) that syncs cookies & `localStorage` from your daily Chrome on demand when `bnav open <url>` runs (with configurable domain/`host:port` allowlist).
- **Multi-Session Isolation**: `--session <name>` isolates daemons, sockets, and browser profiles for parallel agents.
- **Developer Debug Suite**: Built-in `logs` (console/errors), `net` (requests & `--body` inspection), `route` (network mocking), `emulate` (viewport/device/color-scheme), `inspect` (DOM/styles), and `trace` (Playwright Trace `.zip`).

## Installation

```bash
npm install
npm run build
npm link
```

### Ubuntu Server One-Time Setup

```bash
sudo apt-get update && sudo apt-get install -y xvfb fonts-noto-cjk
npx playwright-core install chromium
npx playwright-core install-deps chromium
```

## CLI Reference

### Navigation & Interaction
```bash
bnav open <url>                         # Open URL and print viewport interactive refs
bnav snap [--text] [--all]              # Scan viewport (--all for full page, --text for body text)
bnav click <ref|x y> [--accept-dialog]  # Click ref (e1/f1:e2) or (x, y) coords
bnav fill <ref> <text>                  # Clear and fill input
bnav select <ref> <value>               # Select dropdown option
bnav hover <ref>                        # Hover element
bnav upload <ref> <file>                # Upload file to <input type="file">
bnav press <key>                        # Press key (Enter, Escape, Tab, etc.)
bnav back                               # Navigate back
bnav scroll <up|down>                   # Scroll one screen and return new snapshot
bnav wait <ms|text|css:sel>             # Wait for delay, text, or CSS selector
bnav tabs                               # List open tabs
bnav tab <index>                        # Switch active tab
bnav shot [--som] [--window] [path]     # Screenshot (--som refs, --window full macOS window)
bnav eval <js|->                        # Evaluate JS and print JSON ('-' reads from stdin)
```

### CDP Attach, Mocking, Emulation & Dialogs
```bash
bnav attach [url|port] [--launch]       # Attach to CDP Chrome (--launch spawns isolated Chrome)
bnav route <pattern> --body <json|@f>   # Mock response (--status 200 --type application/json)
bnav route list | clear [pattern]       # List or clear active route mocks
bnav emulate [--viewport WxH] [--device "iPhone 15"] [--color-scheme dark|light]
bnav dialog <accept|dismiss|auto|status> [text]  # Handle alert/confirm/prompt dialogs
```

### Auth & Chrome Extension Sync
```bash
bnav auth export <file>                 # Export storageState (Cookies + LocalStorage)
bnav auth import <file>                 # Import storageState (e.g. Mac -> Ubuntu)
bnav bridge [--port 19223]              # Ensure localhost bridge for Chrome extension
```

**Install the Chrome Sync Extension:**
1. Open `chrome://extensions` in Chrome and enable **Developer mode**.
2. Click **Load unpacked** and select the `extension/` directory.
3. Once loaded, `bnav open <url>` automatically pulls live cookies & `localStorage` from your running Chrome (use the extension popup **Allowlist** to restrict domains or `host:port`, e.g. `localhost:7807`).

### Developer Debug & Diagnostics
```bash
bnav logs [--clear]                       # Console logs, page errors & failed requests
bnav net [--failed] [--clear] [--body n]  # Network requests or #n response body
bnav inspect <ref>                        # Element attributes, rect, computed styles & outerHTML
bnav trace <start|stop> [out]             # Record Playwright Trace (.zip) for show-trace
bnav status                               # Daemon status, session, extension & active tab
bnav sessions                             # List active isolated sessions
bnav doctor                               # Check browser, fonts & xvfb readiness
bnav stop                                 # Close browser / detach CDP & stop daemon
```

### Multi-Session Isolation (Parallel Agents)
```bash
bnav --session agent-a open https://example.com
bnav --session agent-b open https://news.ycombinator.com
bnav sessions
bnav --session agent-a stop
bnav --session agent-b stop
```

## Environment Variables

| Variable | Description | Default |
| --- | --- | --- |
| `BNAV_HEADLESS` | Run headless (`true` / `false`) | `true` (pass `--headed` for visible window) |
| `BNAV_CDP_URL` | Attach to an existing CDP Chrome (e.g. `http://127.0.0.1:9222`) | Unset (persistent context) |
| `BNAV_CHROME_PATH` | Custom Chrome/Chromium executable path | Auto-detected on macOS |
| `BNAV_DATA_DIR` | Persistent browser profile directory | `~/.bnav/profile` |
| `BNAV_SOCKET` | Unix Domain Socket path | `/tmp/bnav-<uid>.sock` |
| `BNAV_BRIDGE_PORT` | Local HTTP bridge port for Chrome extension | `19223` |
| `BNAV_INDICATOR` | Enable macOS ScreenCaptureKit indicator in headed mode (`true` / `false`) | `true` (macOS headed) |
| `BNAV_SESSION` | Isolated session name (same as `--session <name>`) | `default` |

## License

[MIT](./LICENSE)
