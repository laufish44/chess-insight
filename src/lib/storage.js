// Settings (chrome.storage.local, falls back to localStorage outside the extension)
// and an IndexedDB store for games, analyses, puzzles and cached data.

export const DEFAULT_SETTINGS = {
  lang: 'de',
  theme: 'auto',            // auto | light | dark
  usernames: [],            // saved chess.com accounts (own + friends)
  activeUser: '',
  engineDepth: 'normal',    // fast | normal | deep
  engineLines: 3,           // multipv on the analysis board
  engineThreads: 0,         // 0 = auto
  boardTheme: 'brown',      // brown | green | blue | grey | purple
  pieceSet: 'cburnett',     // cburnett | merida | cardinal
  showBestArrow: true,
  showThreats: false,
  showGlyphsOnBoard: true,
  showCoords: true,
  animation: true,
  // chess.com integration (finished games only)
  ccEnabled: true,
  ccAutoAnalyze: true,
  ccOverlayGlyphs: true,
  ccEvalBar: true,
  ccArrows: true,
  ccPanel: true,
  ccArchiveButtons: true,
  // classification thresholds (expected-points loss in %)
  thresholds: { excellent: 3, good: 5, inaccuracy: 10, mistake: 20 },
  grModel: null,            // Game-Rating model fitted from the user's chess.com reviews (calibration.js)
  settingsVersion: 2,
  greatGap: 15,
  brilliantMinSac: 2,
  // local friend mode
  localLiveEval: true,
  localLiveGlyphs: true,
  localBestArrow: false,
  localRevealAfter: false,
  localClock: '10+0',
};

const hasChromeStorage = typeof chrome !== 'undefined' && !!chrome.storage?.local;
const LS_KEY = 'chess-insight-settings';
let cache = null;
const listeners = new Set();

export async function getSettings() {
  if (cache) return cache;
  let stored = {};
  if (hasChromeStorage) stored = (await chrome.storage.local.get('settings')).settings || {};
  else try { stored = JSON.parse(localStorage.getItem(LS_KEY) || '{}'); } catch { stored = {}; }
  // v2: classification thresholds re-fitted to chess.com reviews → reset stored copies once
  if ((stored.settingsVersion || 1) < 2) {
    delete stored.thresholds; delete stored.greatGap;
    stored.settingsVersion = 2;
  }
  cache = { ...DEFAULT_SETTINGS, ...stored, thresholds: { ...DEFAULT_SETTINGS.thresholds, ...(stored.thresholds || {}) } };
  return cache;
}

export async function setSettings(patch) {
  const cur = await getSettings();
  cache = { ...cur, ...patch };
  if (hasChromeStorage) await chrome.storage.local.set({ settings: cache });
  else localStorage.setItem(LS_KEY, JSON.stringify(cache));
  listeners.forEach(fn => fn(cache));
  return cache;
}

export async function resetSettings() {
  cache = null;
  if (hasChromeStorage) await chrome.storage.local.remove('settings');
  else localStorage.removeItem(LS_KEY);
  return getSettings();
}

export function onSettingsChanged(fn) {
  listeners.add(fn);
  if (hasChromeStorage) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.settings) {
        cache = { ...DEFAULT_SETTINGS, ...changes.settings.newValue };
        fn(cache);
      }
    });
  }
}

// ---------------------------------------------------------------- IndexedDB

const DB_NAME = 'chess-insight';
const DB_VERSION = 1;
const STORES = {
  games: 'id',       // normalised chess.com / imported / local games
  analyses: 'id',    // engine analysis per game id
  puzzles: 'id',     // training positions from own mistakes
  cache: 'key',      // misc cached API responses / opening book
};

let dbPromise = null;
function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      for (const [name, keyPath] of Object.entries(STORES)) {
        if (!d.objectStoreNames.contains(name)) d.createObjectStore(name, { keyPath });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(store, mode, fn) {
  return openDB().then(d => new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const st = t.objectStore(store);
    let result;
    const r = fn(st);
    if (r && 'onsuccess' in r) r.onsuccess = () => { result = r.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

export const db = {
  get: (store, key) => tx(store, 'readonly', st => st.get(key)),
  put: (store, val) => tx(store, 'readwrite', st => st.put(val)),
  del: (store, key) => tx(store, 'readwrite', st => st.delete(key)),
  all: (store) => tx(store, 'readonly', st => st.getAll()),
  keys: (store) => tx(store, 'readonly', st => st.getAllKeys()),
  clear: (store) => tx(store, 'readwrite', st => st.clear()),
  putMany: (store, vals) => tx(store, 'readwrite', st => { vals.forEach(v => st.put(v)); }),
  count: (store) => tx(store, 'readonly', st => st.count()),
};

export async function cacheGet(key, maxAgeMs = Infinity) {
  const e = await db.get('cache', key);
  if (!e) return null;
  if (Date.now() - e.time > maxAgeMs) return null;
  return e.value;
}

export async function cacheSet(key, value) {
  await db.put('cache', { key, value, time: Date.now() });
}

export async function storageEstimate() {
  if (navigator.storage?.estimate) return navigator.storage.estimate();
  return null;
}
