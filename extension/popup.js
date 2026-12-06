const originEl = document.getElementById('origin');
const statusEl = document.getElementById('status');
const portInput = document.getElementById('port');
const allowlistInput = document.getElementById('allowlist');
const syncBtn = document.getElementById('syncBtn');
const downloadBtn = document.getElementById('downloadBtn');

chrome.storage?.local?.get({ allowlist: '*' }, (res) => {
  if (allowlistInput && res?.allowlist) allowlistInput.value = res.allowlist;
});

allowlistInput?.addEventListener('change', () => {
  const val = allowlistInput.value.trim() || '*';
  allowlistInput.value = val;
  chrome.storage?.local?.set({ allowlist: val });
});

function mapSameSite(val) {
  if (val === 'no_restriction') return 'None';
  if (val === 'strict') return 'Strict';
  return 'Lax';
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url || !/^https?:/.test(tab.url)) {
    throw new Error('Open an http/https tab first.');
  }
  return tab;
}

async function collectState(tab) {
  const url = new URL(tab.url);
  const rawCookies = await chrome.cookies.getAll({ url: tab.url });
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
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () =>
        Object.keys(window.localStorage).map((name) => ({
          name,
          value: window.localStorage.getItem(name) || '',
        })),
    });
    if (Array.isArray(result)) localStorageItems = result;
  } catch {
    // Some restricted pages block scripting
  }

  return {
    hostname: url.hostname,
    state: {
      cookies,
      origins: localStorageItems.length
        ? [{ origin: url.origin, localStorage: localStorageItems }]
        : [],
    },
  };
}

getActiveTab()
  .then((tab) => {
    originEl.textContent = new URL(tab.url).origin;
  })
  .catch((err) => {
    originEl.textContent = err.message;
    syncBtn.disabled = true;
    downloadBtn.disabled = true;
  });

syncBtn.addEventListener('click', async () => {
  statusEl.textContent = 'Collecting session...';
  try {
    const tab = await getActiveTab();
    const { state } = await collectState(tab);
    const port = Number(portInput.value) || 19223;
    const res = await fetch(`http://127.0.0.1:${port}/auth/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...state, targetUrl: tab.url }),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'Import failed');
    statusEl.textContent = `Synced!\n${data.summary}\nSaved: ${data.syncFile}`;
  } catch (err) {
    statusEl.textContent = `Sync failed: ${err.message}\nTip: Run "bnav bridge" in terminal first, or click Download auth.json.`;
  }
});

downloadBtn.addEventListener('click', async () => {
  statusEl.textContent = 'Exporting auth.json...';
  try {
    const tab = await getActiveTab();
    const { hostname, state } = await collectState(tab);
    const blob = new Blob([JSON.stringify(state, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    await chrome.downloads.download({
      url,
      filename: `bnav-auth-${hostname}.json`,
      saveAs: true,
    });
    statusEl.textContent = `Exported ${state.cookies.length} cookies.`;
  } catch (err) {
    statusEl.textContent = `Export failed: ${err.message}`;
  }
});
