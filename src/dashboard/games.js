// Games list: import from chess.com, filters, bulk analysis.
import { h, toast } from '../lib/util.js';
import { t, fmtDate, fmtNum } from '../lib/i18n.js';
import { db, cacheGet, cacheSet } from '../lib/storage.js';
import { importGames, gamesFor } from '../lib/chesscom.js';
import { filterGames, myAccuracy } from '../lib/stats.js';
import { enqueue, onQueue } from '../lib/service.js';
import { addAccount } from './main.js';
import { family } from '../lib/openings.js';

export const filterState = { timeClass: 'all', color: 'all', result: 'all', rated: 'all', days: 'all', opponent: '', opening: '', analyzed: 'all' };

export function onboarding(root) {
  const input = h('input', { type: 'text', placeholder: t('username'), style: { minWidth: '240px' } });
  const go = async () => {
    if (await addAccount(input.value)) location.hash = '#/games?' + Date.now();
  };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
  root.append(h('div', { class: 'card', style: { maxWidth: '560px' } },
    h('h1', {}, '♟ ' + t('appName')),
    h('p', {}, t('noAccount')),
    h('div', { class: 'row' }, input, h('button', { class: 'btn primary', onclick: go }, t('addAccount')))));
}

export function filterBar(state, onChange, opts = {}) {
  const sel = (key, options) => h('select', { onchange: e => { state[key] = e.target.value; onChange(); } },
    options.map(([v, label]) => h('option', { value: v, selected: String(state[key]) === String(v) }, label)));
  const txt = (key, ph) => h('input', { type: 'search', placeholder: ph, value: state[key] || '', oninput: e => { state[key] = e.target.value; onChange(); } });
  return h('div', { class: 'filters' },
    sel('timeClass', [['all', t('filterTime') + ': ' + t('all')], ['bullet', t('bullet')], ['blitz', t('blitz')], ['rapid', t('rapid')], ['daily', t('daily')]]),
    sel('color', [['all', t('filterColor') + ': ' + t('all')], ['w', t('white')], ['b', t('black')]]),
    opts.noResult ? null : sel('result', [['all', t('filterResult') + ': ' + t('all')], ['win', t('win')], ['draw', t('draw')], ['loss', t('loss')]]),
    sel('rated', [['all', t('filterRated') + ': ' + t('all')], ['rated', t('rated')], ['unrated', t('unrated')]]),
    sel('days', [['all', t('allTime')], ['30', t('days30')], ['90', t('days90')], ['365', t('days365')]]),
    opts.noAnalyzed ? null : sel('analyzed', [['all', t('filterAnalyzed') + ': ' + t('all')], ['yes', t('analyzed')], ['no', t('notAnalyzed')]]),
    txt('opponent', t('filterOpponent')),
    txt('opening', t('filterOpening')));
}

export function resultBadge(r) {
  return h('span', { class: 'res ' + (r || 'draw') }, r === 'win' ? '1' : r === 'loss' ? '0' : '½');
}

export async function render(root, params, app) {
  if (!app.user) { onboarding(root); return; }
  const user = app.user;
  let games = await gamesFor(user);
  let analyses = new Map((await db.all('analyses')).map(a => [a.id, a]));
  const lastSeen = (await cacheGet(`lastSeen:${user}`)) || 0;
  let shown = 100;

  const monthsSel = h('select', {}, [3, 6, 12, 24].map(n => h('option', { value: n, selected: n === 6 }, `${n} ${t('months')}`)), h('option', { value: 'all' }, t('allMonths')));
  const status = h('span', { class: 'muted small' });
  const loadBtn = h('button', { class: 'btn primary', onclick: load }, '⟳ ' + (games.length ? t('loadNew') : t('loadGames')));
  const last = await cacheGet(`lastImport:${user}`);
  if (last) status.textContent = t('lastImport', { d: fmtDate(last, { dateStyle: 'medium', timeStyle: 'short' }) });

  async function load() {
    loadBtn.disabled = true;
    try {
      const m = monthsSel.value === 'all' ? 'all' : +monthsSel.value;
      const r = await importGames(user, { months: m, onProgress: (i, n, month) => { status.textContent = month ? t('importing', { m: month }) : ''; } });
      toast(t('imported', { n: r.added, t: r.total }));
      games = await gamesFor(user);
      draw();
    } catch (e) {
      toast(e.status === 404 ? t('userNotFound', { u: user }) : String(e.message || e));
    }
    loadBtn.disabled = false;
    status.textContent = t('lastImport', { d: fmtDate(Date.now(), { dateStyle: 'medium', timeStyle: 'short' }) });
  }

  const newCount = games.filter(g => g.endTime > lastSeen).length;
  const head = h('div', { class: 'page-head' },
    h('h1', {}, t('navGames')),
    h('span', { class: 'pill' }, user),
    lastSeen && newCount ? h('span', { class: 'pill new' }, t('newSince', { n: newCount })) : null,
    h('span', { class: 'spacer' }), status, monthsSel, loadBtn);
  const listBox = h('div');
  const countEl = h('span', { class: 'muted' });
  const selected = new Set();
  const actions = h('div', { class: 'row', style: { marginBottom: '10px' } }, countEl, h('span', { class: 'spacer' }),
    h('button', { class: 'btn', onclick: () => { const vis = visible().filter(g => !analyses.has(g.id) && g.rules === 'chess'); enqueue(vis); toast(t('queue', { n: vis.length })); } }, '⚡ ' + t('analyzeAll')),
    h('button', { class: 'btn', onclick: () => { enqueue(games.filter(g => selected.has(g.id))); selected.clear(); draw(); } }, t('analyzeSelected')));

  root.append(head, filterBar(filterState, () => { shown = 100; draw(); }), actions, h('div', { class: 'card', style: { padding: '6px 10px' } }, listBox));

  function visible() {
    return filterGames(games, { ...filterState, days: filterState.days === 'all' ? 'all' : +filterState.days, _analyzedIds: new Set(analyses.keys()) });
  }

  function draw() {
    const list = visible();
    countEl.textContent = t('gamesCount', { n: list.length });
    if (!list.length) { listBox.replaceChildren(h('div', { class: 'empty' }, t('noGames'))); return; }
    const rows = list.slice(0, shown).map(g => {
      const a = analyses.get(g.id);
      const acc = myAccuracy(g, a);
      const oppColor = g.userColor === 'w' ? 'b' : 'w';
      const oppAcc = a?.summary?.[oppColor]?.accuracy ?? g.ccAccuracy?.[oppColor];
      const cb = h('input', { type: 'checkbox', checked: selected.has(g.id), onclick: e => { e.stopPropagation(); e.target.checked ? selected.add(g.id) : selected.delete(g.id); } });
      return h('tr', { class: 'clickable', onclick: () => { location.hash = `#/game/${encodeURIComponent(g.id)}`; } },
        h('td', {}, cb),
        h('td', {}, resultBadge(g.result)),
        h('td', {}, h('span', { style: { display: 'inline-block', width: '10px', height: '10px', borderRadius: '2px', marginRight: '6px', background: g.userColor === 'w' ? '#eee' : '#333', border: '1px solid var(--border)' } }),
          h('b', {}, g.opponent || '?'), ' ', h('span', { class: 'muted num' }, g.oppRating ? `(${g.oppRating})` : ''),
          g.endTime > lastSeen && lastSeen ? h('span', { class: 'pill new', style: { marginLeft: '6px' } }, 'neu') : null),
        h('td', { class: 'num' }, g.myRating ?? ''),
        h('td', {}, t(g.timeClass) || g.timeClass, ' ', h('span', { class: 'muted small' }, g.timeControl), !g.rated ? h('span', { class: 'pill', style: { marginLeft: '4px' } }, t('unrated')) : null),
        h('td', { class: 'small', title: g.ecoName || '' }, family(g.ecoName) || ''),
        h('td', { class: 'r num' }, acc != null ? fmtNum(acc, 1) : a ? '–' : ''),
        h('td', { class: 'r num muted' }, oppAcc != null ? fmtNum(oppAcc, 1) : ''),
        h('td', { class: 'r num' }, a?.summary?.[g.userColor]?.estRating ?? ''),
        h('td', { class: 'small muted' }, fmtDate(g.endTime)),
        h('td', { class: 'r' }, g.rules !== 'chess' ? h('span', { class: 'pill', title: t('variantUnsupported') }, g.rules) :
          a ? h('span', { class: 'pill' }, '✓') :
            h('button', { class: 'btn small', onclick: e => { e.stopPropagation(); enqueue([g], { front: true }); } }, t('analyze'))));
    });
    listBox.replaceChildren(h('table', { class: 'list' },
      h('thead', {}, h('tr', {}, h('th'), h('th'), h('th', {}, t('colOpp')), h('th', {}, 'Elo'), h('th', {}, t('colTc')), h('th', {}, t('colOpening')),
        h('th', { class: 'r' }, t('colAcc')), h('th', { class: 'r' }, t('colOpp') + ' %'), h('th', { class: 'r' }, t('colEst')), h('th', {}, t('colDate')), h('th'))),
      h('tbody', {}, rows)),
      list.length > shown ? h('div', { class: 'row', style: { justifyContent: 'center', padding: '10px' } },
        h('button', { class: 'btn', onclick: () => { shown += 200; draw(); } }, `+ ${Math.min(200, list.length - shown)}`)) : null);
  }
  draw();

  const onDone = async () => { analyses = new Map((await db.all('analyses')).map(a => [a.id, a])); draw(); };
  window.addEventListener('analysis-done', onDone);
  const off = onQueue(() => {});
  return () => {
    window.removeEventListener('analysis-done', onDone);
    off();
    cacheSet(`lastSeen:${user}`, Date.now());
  };
}
