const BRIDGE_URL = 'http://127.0.0.1:19223';
let polling = false;

function mapSameSite(val) {
  if (val === 'no_restriction') return 'None';
  if (val === 'strict') return 'Strict';
  return 'Lax';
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
          const state = await collectForUrl(msg.url);
          await fetch(`${BRIDGE_URL}/push`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: msg.id, ...state }),
          });
        }
      } catch {
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  } finally {
    polling = false;
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create('bnav-keepalive', { periodInMinutes: 1 });
  void pollLoop();
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create('bnav-keepalive', { periodInMinutes: 1 });
  void pollLoop();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'bnav-keepalive') {
    void pollLoop();
  }
});

void pollLoop();
