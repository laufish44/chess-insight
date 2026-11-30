// Toolbar popup: account, current ratings, recent games, quick toggles.
import { h, $ } from '../lib/util.js';
import { t, setLang, fmtNum, fmtDate } from '../lib/i18n.js';
import { getSettings, setSettings, db } from '../lib/storage.js';
import { getStats, getProfile, gamesFor, importGames, normUser } from '../lib/chesscom.js';
import { myAccuracy } from '../lib/stats.js';

const root = $('#root');

function openDashboard(hash = '') {
  chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') + hash });
  window.close();
}

async function render() {
  const st = await getSettings();
  setLang(st.lang);
  const dark = st.theme === 'dark' || (st.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const user = st.activeUser;

  if (!user) {
    const input = h('input', { type: 'text', placeholder: t('username'), style: { flex: 1 } });
    const err = h('div', { class: 'small danger' });
    const go = async () => {
      const u = normUser(input.value);
      try { await getProfile(u); } catch { err.textContent = t('userNotFound', { u: input.value }); return; }
      await setSettings({ usernames: [...new Set([...st.usernames, u])], activeUser: u });
      render();
    };
    input.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
    root.replaceChildren(h('p', {}, t('noAccount')), h('div', { class: 'row' }, input, h('button', { class: 'btn primary', onclick: go }, '✓')), err);
    input.focus();
    return;
  }

  let stats = null;
  try { stats = await getStats(user); } catch { /* offline */ }
  const tiles = h('div', { class: 'tiles' }, ['rapid', 'blitz', 'bullet', 'daily'].map(tc => {
    const r = stats?.[`chess_${tc}`];
    return h('div', { class: 'tile' }, h('div', { class: 'label' }, t(tc)), h('div', { class: 'value num' }, r?.last?.rating ?? '–'));
  }));
  const list = h('div');
  const drawGames = async () => {
    const games = (await gamesFor(user)).slice(0, 6);
    const analyses = new Map((await db.all('analyses')).map(a => [a.id, a]));
    list.replaceChildren(...(games.length ? games.map(g => {
      const acc = myAccuracy(g, analyses.get(g.id));
      return h('div', { class: 'g', onclick: () => openDashboard(`#/game/${encodeURIComponent(g.id)}`) },
        h('span', { class: 'res ' + (g.result || 'draw') }, g.result === 'win' ? '1' : g.result === 'loss' ? '0' : '½'),
        h('b', {}, g.opponent), h('span', { class: 'muted small' }, g.oppRating || ''), h('span', { class: 'spacer' }),
        acc != null ? h('span', { class: 'pill' }, fmtNum(acc, 1) + ' %') : null,
        h('span', { class: 'muted small' }, fmtDate(g.endTime, { day: '2-digit', month: '2-digit' })));
    }) : [h('div', { class: 'muted small' }, t('noGames'))]));
  };
  const loadBtn = h('button', { class: 'btn', onclick: async () => { loadBtn.disabled = true; loadBtn.textContent = '…'; try { await importGames(user, { months: 2 }); } catch { /* ignore */ } await drawGames(); loadBtn.disabled = false; loadBtn.textContent = '⟳ ' + t('loadNew'); } }, '⟳ ' + t('loadNew'));
  const toggle = (key, label) => h('label', { class: 'check small' }, h('input', { type: 'checkbox', checked: st[key], onchange: e => setSettings({ [key]: e.target.checked }) }), t(label));

  root.replaceChildren(
    h('div', { class: 'row' }, h('select', { onchange: async e => { await setSettings({ activeUser: e.target.value }); render(); } },
      st.usernames.map(u => h('option', { value: u, selected: u === user }, u))), h('span', { class: 'spacer' }), loadBtn),
    tiles,
    h('h3', {}, t('recentGames')), list,
    h('div', { style: { marginTop: '10px' } }, toggle('ccEnabled', 'ccEnabled'), toggle('ccOverlayGlyphs', 'ccOverlayGlyphs')),
    h('div', { class: 'muted small' }, '🔒 ' + t('ccNote')),
    h('div', { class: 'row', style: { marginTop: '12px' } },
      h('button', { class: 'btn primary', style: { flex: 1, justifyContent: 'center' }, onclick: () => openDashboard() }, t('openDashboard')),
      h('button', { class: 'btn', onclick: () => openDashboard('#/play') }, '🤝'),
      h('button', { class: 'btn', onclick: () => openDashboard('#/settings') }, '⚙')));
  drawGames();
}

render();
