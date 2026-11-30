// Friends: saved accounts, leaderboard, side-by-side comparison, mutual games.
import { h, toast } from '../lib/util.js';
import { t, fmtNum, fmtPct, fmtDate } from '../lib/i18n.js';
import { db, setSettings } from '../lib/storage.js';
import { getStats, gamesFor, importGames, normUser } from '../lib/chesscom.js';
import { wdl, analysisStats, openingStats } from '../lib/stats.js';
import { wdlBar, barChart } from '../lib/charts.js';
import { addAccount, app as appState } from './main.js';
import { resultBadge } from './games.js';

const TC = ['bullet', 'blitz', 'rapid', 'daily'];

export async function render(root, params, app) {
  const analyses = new Map((await db.all('analyses')).map(a => [a.id, a]));
  const input = h('input', { type: 'text', placeholder: t('username') });
  const add = async () => { if (await addAccount(input.value)) { input.value = ''; draw(); } };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') add(); });
  let tc = 'blitz';
  let cmp = [app.user, app.settings.usernames.find(u => u !== app.user) || ''];
  const body = h('div');
  root.append(h('div', { class: 'page-head' }, h('h1', {}, t('navFriends')), h('span', { class: 'spacer' }), input, h('button', { class: 'btn primary', onclick: add }, t('addAccount'))),
    h('p', { class: 'muted' }, t('friendsIntro')), body);

  async function infoFor(u) {
    let stats = null;
    try { stats = await getStats(u); } catch { /* ignore */ }
    const games = await gamesFor(u);
    const an = analysisStats(games, analyses);
    return { u, stats, games, an, res: wdl(games) };
  }

  async function draw() {
    const users = appState.settings.usernames;
    const infos = await Promise.all(users.map(infoFor));
    const rating = i => i.stats?.[`chess_${tc}`]?.last?.rating ?? null;
    const board = infos.slice().sort((a, b) => (rating(b) ?? -1) - (rating(a) ?? -1));
    const tcBtns = h('div', { class: 'row' }, TC.map(x => h('button', { class: 'btn small' + (x === tc ? ' active' : ''), onclick: () => { tc = x; draw(); } }, t(x))));

    const table = h('table', { class: 'list' },
      h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Account'), h('th', { class: 'r' }, t(tc)), h('th', { class: 'r' }, t('best')),
        h('th', { class: 'r' }, t('games')), h('th', {}, `${t('wins')} / ${t('draws')} / ${t('losses')}`), h('th', { class: 'r' }, t('avgAccuracy')), h('th'))),
      h('tbody', {}, board.map((i, idx) => h('tr', {},
        h('td', { class: 'num' }, idx + 1),
        h('td', {}, h('b', {}, i.u), i.u === app.user ? h('span', { class: 'pill', style: { marginLeft: '6px' } }, '★') : null),
        h('td', { class: 'r num' }, rating(i) ?? '–'),
        h('td', { class: 'r num muted' }, i.stats?.[`chess_${tc}`]?.best?.rating ?? '–'),
        h('td', { class: 'r num' }, i.games.length),
        h('td', {}, i.games.length ? wdlBar(i.res.w, i.res.d, i.res.l, [t('wins'), t('draws'), t('losses')]) : ''),
        h('td', { class: 'r num' }, fmtNum(i.an.avgAccuracy, 1)),
        h('td', { class: 'r' },
          h('button', { class: 'btn small', onclick: async e => { e.target.disabled = true; try { const r = await importGames(i.u, { months: 3 }); toast(t('imported', { n: r.added, t: r.total })); } catch (err) { toast(String(err.message || err)); } draw(); } }, '⟳'),
          ' ',
          h('button', { class: 'btn small', title: t('remove'), onclick: async () => {
            const usernames = appState.settings.usernames.filter(x => x !== i.u);
            appState.settings = await setSettings({ usernames, activeUser: appState.settings.activeUser === i.u ? (usernames[0] || '') : appState.settings.activeUser });
            draw();
          } }, '✕'))))));

    // comparison
    const sel = idx => h('select', { onchange: e => { cmp[idx] = e.target.value; draw(); } }, users.map(u => h('option', { value: u, selected: u === cmp[idx] }, u)));
    const A = infos.find(i => i.u === cmp[0]), B = infos.find(i => i.u === cmp[1]);
    let compare = h('div', { class: 'empty' }, '–');
    if (A && B && A !== B) {
      const row = (label, fa, fb) => [h('div', { class: 'lab' }, label), h('div', { class: 'v' }, fa), h('div', { class: 'v' }, fb)];
      const topOps = i => { const o = openingStats(i.games, analyses); return [...o.w.slice(0, 2), ...o.b.slice(0, 2)].map(x => x.name).join(', ') || '–'; };
      const tagTop = i => Object.entries(i.an.tagCounts).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k]) => t('tag_' + k)).join(', ') || '–';
      const mutual = A.games.filter(g => normUser(g.opponent) === normUser(B.u));
      const mres = wdl(mutual);
      compare = h('div', {},
        h('div', { class: 'summary-grid', style: { gridTemplateColumns: '1fr 1fr 1fr' } },
          h('div'), h('div', { class: 'h' }, A.u), h('div', { class: 'h' }, B.u),
          ...TC.flatMap(x => row(t(x), A.stats?.[`chess_${x}`]?.last?.rating ?? '–', B.stats?.[`chess_${x}`]?.last?.rating ?? '–')),
          ...row(t('games'), A.games.length, B.games.length),
          ...row(t('score'), fmtPct(A.res.score, 0), fmtPct(B.res.score, 0)),
          ...row(t('avgAccuracy'), fmtNum(A.an.avgAccuracy, 1), fmtNum(B.an.avgAccuracy, 1)),
          ...row(t('avgEst'), fmtNum(A.an.avgEst, 0), fmtNum(B.an.avgEst, 0)),
          ...row(t('topOpenings'), h('span', { class: 'small' }, topOps(A)), h('span', { class: 'small' }, topOps(B))),
          ...row(t('errorPatterns'), h('span', { class: 'small' }, tagTop(A)), h('span', { class: 'small' }, tagTop(B)))),
        h('h3', { style: { marginTop: '16px' } }, `${t('mutualGames')}: ${mutual.length}`),
        mutual.length ? h('div', {}, wdlBar(mres.w, mres.d, mres.l, [A.u, t('draws'), B.u]),
          h('table', { class: 'list', style: { marginTop: '8px' } }, h('tbody', {}, mutual.slice(0, 20).map(g => h('tr', { class: 'clickable', onclick: () => { location.hash = `#/game/${encodeURIComponent(g.id)}`; } },
            h('td', {}, resultBadge(g.result)), h('td', {}, `${g.white.username} – ${g.black.username}`), h('td', {}, t(g.timeClass)), h('td', { class: 'small muted' }, fmtDate(g.endTime))))))) : null);
    }

    const accBars = barChart({ max: 100, format: v => fmtNum(v, 1), bars: infos.filter(i => i.an.avgAccuracy != null).sort((a, b) => b.an.avgAccuracy - a.an.avgAccuracy).map(i => ({ label: i.u, value: i.an.avgAccuracy })) });

    body.replaceChildren(
      h('div', { class: 'card' }, h('div', { class: 'row' }, h('h2', {}, t('leaderboard')), h('span', { class: 'spacer' }), tcBtns), users.length ? table : h('div', { class: 'empty' }, t('noAccount'))),
      h('div', { class: 'grid cols-2', style: { marginTop: '14px' } },
        h('div', { class: 'card' }, h('div', { class: 'row' }, h('h2', {}, t('compare')), h('span', { class: 'spacer' }), sel(0), 'vs', sel(1)), compare),
        h('div', { class: 'card' }, h('h2', {}, t('avgAccuracy')), accBars)));
  }
  draw();
}
