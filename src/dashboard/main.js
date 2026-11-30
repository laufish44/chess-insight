// Dashboard shell: sidebar, hash router, theme, account switcher, queue status.
import { h, $, toast } from '../lib/util.js';
import { t, setLang } from '../lib/i18n.js';
import { getSettings, setSettings } from '../lib/storage.js';
import { onQueue, queueState, clearQueue } from '../lib/service.js';
import { applyPieceSet } from '../lib/board.js';
import { getProfile, normUser } from '../lib/chesscom.js';

const routes = {
  games: () => import('./games.js'),
  game: () => import('./gameview.js'),
  stats: () => import('./stats.js'),
  train: () => import('./training.js'),
  friends: () => import('./friends.js'),
  play: () => import('./play.js'),
  import: () => import('./import.js'),
  settings: () => import('./settings.js'),
};

const NAV = [
  ['games', '♟', 'navGames'],
  ['stats', '📊', 'navStats'],
  ['train', '🎯', 'navTraining'],
  ['friends', '👥', 'navFriends'],
  ['play', '🤝', 'navPlay'],
  ['import', '📥', 'navImport'],
  ['settings', '⚙', 'navSettings'],
];

let current = null;   // { name, cleanup }
let routeToken = 0;
export const app = { settings: null, user: '' };

export function applyTheme(st) {
  const dark = st.theme === 'dark' || (st.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.pieceSet = st.pieceSet;
  applyPieceSet(st.pieceSet);
  setLang(st.lang);
}

export async function addAccount(name) {
  const u = normUser(name);
  if (!u) return false;
  try { await getProfile(u); } catch { toast(t('userNotFound', { u: name })); return false; }
  const st = await getSettings();
  const usernames = st.usernames.includes(u) ? st.usernames : [...st.usernames, u];
  app.settings = await setSettings({ usernames, activeUser: st.activeUser || u });
  app.user = app.settings.activeUser;
  renderSide();
  return true;
}

export async function setActiveUser(u) {
  app.settings = await setSettings({ activeUser: u });
  app.user = u;
  renderSide();
  route();
}

function renderSide() {
  const side = $('#side');
  const name = (location.hash.slice(2).split(/[/?]/)[0]) || 'games';
  const st = app.settings;
  side.replaceChildren(...[
    h('div', { class: 'brand' }, h('img', { src: 'icons/icon48.png', alt: '' }), t('appName')),
    st.usernames.length ? h('div', { class: 'account' },
      h('div', { class: 'small muted' }, t('activeAccount')),
      h('select', { onchange: e => setActiveUser(e.target.value) },
        st.usernames.map(u => h('option', { value: u, selected: u === app.user }, u)))) : null,
    h('nav', { class: 'nav' }, NAV.map(([r, ico, key]) =>
      h('a', { href: `#/${r}`, class: name === r || (name === 'game' && r === 'games') ? 'active' : '' }, h('span', { class: 'ico' }, ico), t(key)))),
    h('a', { href: '#', class: 'small muted', style: { padding: '8px 10px' }, onclick: e => { e.preventDefault(); showShortcuts(); } }, '⌨ ' + t('navHelp')),
    h('div', { class: 'queue', id: 'queue' }),
    app.update?.available ? h('a', { class: 'update-note', href: '#/settings' }, '↑ ' + t('updateAvailable', { v: app.update.latest })) : null,
    h('div', { class: 'small muted', style: { padding: '0 10px' } }, 'v' + (globalThis.chrome?.runtime?.getManifest?.().version || 'dev')),
  ].filter(Boolean));
  renderQueue(queueState());
}

function renderQueue(st) {
  const el = $('#queue');
  if (!el) return;
  if (!st.running && !st.pending) { el.replaceChildren(); return; }
  const pct = st.running ? Math.round((st.running.done / st.running.total) * 100) : 0;
  el.replaceChildren(
    h('div', {}, st.running ? t('analyzingProgress', { d: st.running.done, t: st.running.total }) : ''),
    h('div', { class: 'progress' }, h('div', { style: { width: pct + '%' } })),
    h('div', { class: 'row' }, t('queue', { n: st.pending }), h('span', { class: 'spacer' }),
      h('button', { class: 'btn small', onclick: () => clearQueue() }, t('stopQueue'))),
  );
}

export function showShortcuts() {
  const bg = h('div', { class: 'modal-bg', onclick: e => { if (e.target === bg) bg.remove(); } },
    h('div', { class: 'modal' },
      h('h2', {}, t('shortcuts')),
      ['scNav', 'scFlip', 'scPlay', 'scBest', 'scThreat', 'scGuess', 'scHelp'].map(k => h('div', { style: { padding: '4px 0' } }, t(k))),
      h('div', { class: 'row', style: { marginTop: '12px' } }, h('span', { class: 'spacer' }), h('button', { class: 'btn', onclick: () => bg.remove() }, t('close')))));
  document.body.append(bg);
}

async function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('?')[0].split('/');
  const name = routes[parts[0]] ? parts[0] : 'games';
  const params = parts.slice(1).map(decodeURIComponent);
  if (current?.cleanup) { try { current.cleanup(); } catch (e) { console.warn(e); } }
  renderSide();
  const token = ++routeToken;
  const view = $('#view');
  view.replaceChildren();
  const mod = await routes[name]();
  if (token !== routeToken) return;
  const holder = document.createElement('div');
  view.replaceChildren(holder);
  const cleanup = await mod.render(holder, params, app);
  if (token !== routeToken) { cleanup?.(); return; }
  current = { name, cleanup };
  window.scrollTo(0, 0);
}

async function init() {
  app.settings = await getSettings();
  app.user = app.settings.activeUser || app.settings.usernames[0] || '';
  applyTheme(app.settings);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme(app.settings));
  onQueue(renderQueue);
  if (globalThis.chrome?.storage?.local) {
    app.update = (await chrome.storage.local.get('updateInfo')).updateInfo || null;
    chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.updateInfo) { app.update = ch.updateInfo.newValue; renderSide(); } });
  }
  window.addEventListener('hashchange', route);
  document.addEventListener('keydown', e => {
    if (e.key === '?' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) showShortcuts();
  });
  if (!location.hash) location.hash = '#/games';   // triggers hashchange → route()
  else route();
}

export async function updateSettings(patch) {
  app.settings = await setSettings(patch);
  applyTheme(app.settings);
  return app.settings;
}

init();
