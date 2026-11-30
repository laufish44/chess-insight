// Service worker: opens the dashboard on request from the chess.com content script.
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type !== 'open-dashboard') return;
  if (!sender.url || !/^https:\/\/www\.chess\.com\//.test(sender.url)) return;
  const hash = typeof msg.hash === 'string' && /^#\/game\/[\w%.-]+$/.test(msg.hash) ? msg.hash : '';
  chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') + hash });
});

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') });
});
