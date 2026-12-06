const BRIDGE_URL = 'http://127.0.0.1:19223';
let polling = false;

function mapSameSite(val) {
  if (val === 'no_restriction') return 'None';
  if (val === 'strict') return 'Strict';
  return 'Lax';
}

async function isOriginAllowed(targetUrl) {
  try {
    const { allowlist } = await chrome.storage.local.get({ allowlist: '*' });
    const raw = (allowlist || '*').trim();
    if (!raw || raw === '*') return true;
    const u = new URL(targetUrl);
    const hostname = u.hostname.toLowerCase();
    const host = u.host.toLowerCase();
    const patterns = raw
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    return patterns.some((p) => {
      if (p.includes(':')) {
        return host === p;
      }
      if (p.startsWith('*.')) {
        const suffix = p.slice(1);
        return hostname === p.slice(2) || hostname.endsWith(suffix);
      }
      return hostname === p || hostname.endsWith(`.${p}`);
    });
  } catch {
    return true;
  }
}

async function collectForUrl(targetUrl) {
  const url = new URL(targetUrl);
  const rawCookies = await chrome.cookies.getAll({ url: targetUrl });
  const cookies = rawCookies.map((c) => ({
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: c.path || '/',
    expires: c.expirationDate ? Math.floor(c.expirationDate) : -1,
    httpOnly: Boolean(c.httpOnly),
    secure: Boolean(c.secure),
    sameSite: mapSameSite(c.sameSite),
  }));

  let localStorageItems = [];
  try {
    const matchingTabs = await chrome.tabs.query({ url: `${url.origin}/*` });
    const tab = matchingTabs[0];
    if (tab?.id) {
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () =>
          Object.keys(window.localStorage).map((name) => ({
            name,
            value: window.localStorage.getItem(name) || '',
          })),
      });
      if (Array.isArray(result)) localStorageItems = result;
    }
  } catch {
    // Tab not open or restricted
  }

  return {
    cookies,
    origins: localStorageItems.length
      ? [{ origin: url.origin, localStorage: localStorageItems }]
      : [],
  };
}

async function pollLoop() {
  if (polling) return;
  polling = true;
  try {
    while (true) {
      try {
        const res = await fetch(`${BRIDGE_URL}/pull`);
        if (!res.ok) throw new Error('Bridge not ready');
        const msg = await res.json();
        if (msg?.id && msg?.url) {
          let payload;
          if (await isOriginAllowed(msg.url)) {
            const state = await collectForUrl(msg.url);
            payload = { id: msg.id, ...state };
          } else {
            payload = { id: msg.id, cookies: [], origins: [], blocked: true };
          }
          await fetch(`${BRIDGE_URL}/push`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
        }
      } catch {
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  } finally {
    polling = false;
  }
}

function ensureAlarmAndPoll() {
  chrome.alarms.create('bnav-keepalive', { periodInMinutes: 1 });
  void pollLoop();
}

chrome.runtime.onInstalled.addListener(ensureAlarmAndPoll);
chrome.runtime.onStartup.addListener(ensureAlarmAndPoll);
chrome.tabs.onActivated.addListener(() => void pollLoop());
chrome.tabs.onUpdated.addListener(() => void pollLoop());
chrome.windows.onFocusChanged.addListener(() => void pollLoop());

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'bnav-keepalive') {
    void pollLoop();
  }
});

ensureAlarmAndPoll();
