// Service worker:
//  - opens the dashboard on request from the chess.com content script
//  - auto-update: checks GitHub for a newer release and reloads the extension as soon as
//    newer files are on disk (the files themselves are fetched by tools/update.ps1,
//    because Chromium browsers (Chrome, Edge, Opera) do not let an extension replace its own files).

const REPO = 'laufish44/chess-insight';
const CHECK_MINUTES = 180;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'open-dashboard') {
    if (!sender.url || !/^https:\/\/www\.chess\.com\//.test(sender.url)) return;
    const hash = typeof msg.hash === 'string' && /^#\/game\/[\w%.-]+$/.test(msg.hash) ? msg.hash : '';
    chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') + hash });
  } else if (msg?.type === 'check-update' && sender.id === chrome.runtime.id) {
    checkForUpdate().then(sendResponse);
    return true;
  }
});

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') });
  chrome.alarms.create('update-check', { periodInMinutes: CHECK_MINUTES, delayInMinutes: 1 });
  checkForUpdate();
});
chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create('update-check', { periodInMinutes: CHECK_MINUTES, delayInMinutes: 1 });
  checkForUpdate();
});
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'update-check') checkForUpdate(); });

/** "1.2.10" > "1.2.9" */
function newer(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map(Number), pb = String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0;
  }
  return false;
}

async function checkForUpdate() {
  const running = chrome.runtime.getManifest().version;
  const info = { running, checked: Date.now(), latest: null, url: null, error: null, onDisk: running };

  // 1) newer files already on disk (written by tools/update.ps1)? → reload to activate them
  try {
    const disk = await (await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' })).json();
    info.onDisk = disk.version;
    if (newer(disk.version, running)) {
      await chrome.storage.local.set({ updateInfo: { ...info, reloading: true } });
      chrome.runtime.reload();
      return info;
    }
  } catch { /* ignore */ }

  // 2) newer release on GitHub? → badge + hint in dashboard/popup
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } });
    if (r.ok) {
      const rel = await r.json();
      info.latest = rel.tag_name;
      info.url = rel.html_url;
      info.notes = (rel.body || '').slice(0, 600);
    } else info.error = r.status === 404 ? 'not-public' : `HTTP ${r.status}`;
  } catch (e) { info.error = String(e.message || e); }

  const available = info.latest && newer(info.latest, running);
  info.available = !!available;
  await chrome.storage.local.set({ updateInfo: info });
  chrome.action.setBadgeText({ text: available ? '↑' : '' });
  if (available) chrome.action.setBadgeBackgroundColor({ color: '#2a78d6' });
  return info;
}
