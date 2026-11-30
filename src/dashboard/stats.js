// Statistics across many games.
import { h } from '../lib/util.js';
import { t, fmtNum, fmtPct, fmtDate } from '../lib/i18n.js';
import { db } from '../lib/storage.js';
import { gamesFor, getStats } from '../lib/chesscom.js';
import * as S from '../lib/stats.js';
import { lineChart, barChart, wdlBar, heatGrid, SERIES } from '../lib/charts.js';
import { CLASSES, CLASS_ORDER } from '../lib/classify.js';
import { clsChip } from '../lib/present.js';
import { onboarding, filterBar } from './games.js';

const state = { timeClass: 'all', color: 'all', rated: 'all', days: 'all', opponent: '', opening: '' };
const TC = ['bullet', 'blitz', 'rapid', 'daily'];

export async function render(root, params, app) {
  if (!app.user) { onboarding(root); return; }
  const user = app.user;
  const all = await gamesFor(user);
  const analyses = new Map((await db.all('analyses')).map(a => [a.id, a]));
  let ccStats = null;
  try { ccStats = await getStats(user); } catch { /* offline */ }

  const body = h('div');
  root.append(h('div', { class: 'page-head' }, h('h1', {}, t('navStats')), h('span', { class: 'pill' }, user)),
    filterBar(state, draw, { noResult: true, noAnalyzed: true }), body);

  function card(titleText, content, hint) {
    return h('div', { class: 'card' }, h('div', { class: 'row' }, h('h2', {}, titleText), h('span', { class: 'spacer' }), hint ? h('span', { class: 'muted small' }, hint) : null), content);
  }

  function draw() {
    const games = S.filterGames(all, { ...state, days: state.days === 'all' ? 'all' : +state.days });
    const res = S.wdl(games);
    const an = S.analysisStats(games, analyses);
    const sections = [];

    // --- tiles
    const tiles = h('div', { class: 'grid cols-4' });
    for (const tc of TC) {
      const r = ccStats?.[`chess_${tc}`];
      if (!r?.last) continue;
      tiles.append(h('div', { class: 'tile' }, h('div', { class: 'label' }, t(tc)), h('div', { class: 'value num' }, r.last.rating),
        h('div', { class: 'sub' }, `${t('best')}: ${r.best?.rating ?? '–'} · ${r.record ? `${r.record.win}/${r.record.draw}/${r.record.loss}` : ''}`)));
    }
    tiles.append(
      h('div', { class: 'tile' }, h('div', { class: 'label' }, t('games')), h('div', { class: 'value num' }, res.n), h('div', { class: 'sub' }, wdlBar(res.w, res.d, res.l, [t('wins'), t('draws'), t('losses')]))),
      h('div', { class: 'tile' }, h('div', { class: 'label' }, t('score')), h('div', { class: 'value num' }, fmtPct(res.score, 1)), h('div', { class: 'sub' }, `${res.w} / ${res.d} / ${res.l}`)),
      h('div', { class: 'tile' }, h('div', { class: 'label' }, t('avgAccuracy')), h('div', { class: 'value num' }, fmtNum(an.avgAccuracy, 1)), h('div', { class: 'sub' }, `${an.rows.length} ${t('analyzed').toLowerCase()}`)),
      h('div', { class: 'tile' }, h('div', { class: 'label' }, t('avgEst')), h('div', { class: 'value num' }, fmtNum(an.avgEst, 0)), h('div', { class: 'sub', title: t('estHint') }, 'ⓘ ' + t('estRating'))));
    sections.push(tiles);

    // --- rating history (one series per time control, max 4 → categorical slots 1-4)
    const hist = S.ratingHistory(games);
    const series = TC.filter(tc => hist[tc]?.length).map(tc => ({ name: t(tc), values: hist[tc], color: SERIES[TC.indexOf(tc)] }));
    sections.push(card(t('ratingHistory'), h('div', {},
      series.length > 1 ? h('div', { class: 'legend' }, series.map(s => h('span', { style: { '--c': s.color } }, s.name))) : null,
      lineChart({ series, height: 220, xType: 'time', xTicks: 'auto', xFormat: x => fmtDate(x), yFormat: v => fmtNum(v, 0), emptyText: t('noGames') }))));

    const needA = h('div', { class: 'empty' }, t('needAnalysis', { n: an.rows.length }));

    // --- accuracy trend
    const accPts = an.rows.filter(r => r.accuracy != null).map(r => ({ x: r.x, y: r.accuracy, label: `${r.g.opponent} · ${t(r.g.result)}` }));
    sections.push(card(t('accuracyTrend'), accPts.length < 2 ? needA.cloneNode(true) : lineChart({
      height: 200, yMin: 0, yMax: 100, xTicks: 'auto', xFormat: x => fmtDate(x), yFormat: v => fmtNum(v, 1),
      series: [
        { name: t('accuracy'), values: accPts, color: 'var(--series-1)', width: 1, dots: true },
        { name: 'Ø 5', values: S.rollingMean(accPts, 5), color: 'var(--series-2)', width: 2.5 },
      ],
      onClick: x => { const r = an.rows.find(q => q.x === x); if (r) location.hash = `#/game/${encodeURIComponent(r.g.id)}`; },
    }), t('accuracyTrendHint')));

    // --- openings
    const op = S.openingStats(games, analyses);
    const opTable = list => list.length ? h('table', { class: 'list' },
      h('thead', {}, h('tr', {}, h('th', {}, t('colOpening')), h('th', { class: 'r' }, t('games')), h('th', {}, `${t('wins')} / ${t('draws')} / ${t('losses')}`), h('th', { class: 'r' }, t('score')), h('th', { class: 'r' }, t('avgAccuracy')))),
      h('tbody', {}, list.slice(0, 12).map(o => h('tr', { class: 'clickable', onclick: () => { state.opening = o.name; draw(); } },
        h('td', {}, o.name), h('td', { class: 'r num' }, o.n), h('td', {}, wdlBar(o.w, o.d, o.l, [t('wins'), t('draws'), t('losses')])),
        h('td', { class: 'r num' }, fmtPct(o.score, 0)), h('td', { class: 'r num' }, fmtNum(o.accuracy, 1)))))) : h('div', { class: 'empty' }, '–');
    sections.push(h('div', { class: 'grid cols-2' }, card(t('openingsWhite'), opTable(op.w)), card(t('openingsBlack'), opTable(op.b))));

    // --- opening tree
    const treeColor = { v: 'w' };
    const treeBox = h('div', { class: 'tree' });
    const drawTree = () => {
      const root = S.openingTree(games, treeColor.v, 10);
      treeBox.replaceChildren(h('ul', {}, renderNode(root, 0, true)));
    };
    const renderNode = (node, depth, isRoot) => {
      const kids = [...node.children.values()].sort((a, b) => b.n - a.n).filter(k => k.n >= Math.max(2, node.n * 0.05)).slice(0, 5);
      const ul = kids.length ? h('ul', {}, kids.map(k => renderNode(k, depth + 1))) : null;
      if (isRoot) return ul ? [...ul.children] : h('li', { class: 'muted' }, '–');
      const open = depth <= 2;
      if (ul && !open) ul.hidden = true;
      const li = h('li', {}, h('span', { class: 'node', onclick: () => { if (ul) ul.hidden = !ul.hidden; } },
        h('span', { class: 'san' }, (ul ? (open ? '▾ ' : '▸ ') : '  ') + node.san),
        h('span', { class: 'muted small num' }, `${node.n}×`), wdlBar(node.w, node.d, node.l, [t('wins'), t('draws'), t('losses')])), ul);
      return li;
    };
    drawTree();
    sections.push(card(t('openingTree'), h('div', {},
      h('div', { class: 'row', style: { marginBottom: '8px' } }, ['w', 'b'].map(c => h('button', { class: 'btn small' + (treeColor.v === c ? ' active' : ''), onclick: e => { treeColor.v = c; e.target.parentElement.querySelectorAll('.btn').forEach(b => b.classList.remove('active')); e.target.classList.add('active'); drawTree(); } }, t(c === 'w' ? 'white' : 'black')))),
      treeBox)));

    // --- phases & where you lose
    const phases = ['opening', 'middlegame', 'endgame'];
    const phaseLabel = ph => t('phase' + ph[0].toUpperCase() + ph.slice(1));
    const lostTotal = phases.reduce((s, p) => s + an.lossPhase[p], 0);
    sections.push(h('div', { class: 'grid cols-2' },
      card(t('phaseAccuracy'), an.rows.length ? barChart({ max: 100, format: v => fmtNum(v, 1), bars: phases.map(ph => ({ label: phaseLabel(ph), value: an.phaseAcc[ph] ?? 0 })) }) : needA.cloneNode(true)),
      card(t('whereLose'), lostTotal ? barChart({ format: (v) => `${v} (${fmtPct((v / lostTotal) * 100)})`, bars: phases.map(ph => ({ label: phaseLabel(ph), value: an.lossPhase[ph], color: 'var(--series-2)' })) }) : needA.cloneNode(true), t('whereLoseHint'))));

    // --- result reasons
    const rr = S.resultReasons(games);
    const reasonBars = (m, color) => barChart({ bars: [...m.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ label: t('reason_' + k) === 'reason_' + k ? k : t('reason_' + k), value: v, color })) });
    sections.push(h('div', { class: 'grid cols-2' }, card(t('howWin'), reasonBars(rr.wins, 'var(--win)')), card(t('howLose'), reasonBars(rr.losses, 'var(--loss)'))));

    // --- weekday / hour
    const wh = S.byWeekdayHour(games);
    const wdNames = t('wd').split(',');
    sections.push(h('div', { class: 'grid cols-2' },
      card(t('weekday'), barChart({ max: 100, format: (v, b) => `${fmtPct(v)} · ${b.n}`, bars: wh.wd.map((d, i) => ({ label: wdNames[i], value: d.n ? (d.s / d.n) * 100 : 0, n: d.n, title: `${wdNames[i]}: ${d.n} ${t('games')}` })) })),
      card(t('hour'), heatGrid({
        rows: ['0–5', '6–11', '12–17', '18–23'], cols: ['+0', '+1', '+2', '+3', '+4', '+5'],
        cell: (r, c) => { const d = wh.hr[r * 6 + c]; return { v: d.n ? d.s / d.n : null, title: `${r * 6 + c}:00 · ${d.n} ${t('games')} · ${d.n ? fmtPct((d.s / d.n) * 100) : '–'}` }; },
      }))));

    // --- error patterns & time vs errors
    const tags = Object.entries(an.tagCounts).sort((a, b) => b[1] - a[1]);
    sections.push(h('div', { class: 'grid cols-2' },
      card(t('errorPatterns'), tags.length ? barChart({ format: v => fmtNum(v / an.tagGames, 2), bars: tags.map(([k, v]) => ({ label: t('tag_' + k), value: v, color: 'var(--series-8)' })) }) : needA.cloneNode(true), t('errorPatternsHint')),
      card(t('timeVsErrors'), an.timeBuckets.some(b => b.n) ? barChart({ max: 100, format: (v, b) => `${fmtPct(v, 1)} · ${b.n}`, bars: an.timeBuckets.map(b => ({ label: b.hi === Infinity ? `> ${b.lo} s` : `${b.lo}–${b.hi} s`, value: b.n ? (b.bad / b.n) * 100 : 0, n: b.n, color: 'var(--series-4)' })) }) : needA.cloneNode(true), t('timeVsErrorsHint'))));

    // --- class counts
    const totalMoves = Object.values(an.classCounts).reduce((a, b) => a + b, 0);
    sections.push(card(t('classCounts'), totalMoves ? h('div', { class: 'grid cols-4' }, CLASS_ORDER.map(c => h('div', { class: 'tile' },
      h('div', { class: 'label row' }, clsChip(c), t('cls_' + c)),
      h('div', { class: 'value num', style: { color: CLASSES[c].color } }, an.classCounts[c] || 0),
      h('div', { class: 'sub' }, `${fmtNum(((an.classCounts[c] || 0) / an.tagGames), 2)} / ${t('errorPatternsHint')}`)))) : needA.cloneNode(true)));

    // --- head to head
    const opps = S.opponents(games).slice(0, 15);
    sections.push(card(t('headToHead'), opps.length ? h('table', { class: 'list' },
      h('thead', {}, h('tr', {}, h('th', {}, t('colOpp')), h('th', { class: 'r' }, t('games')), h('th', {}, `${t('wins')} / ${t('draws')} / ${t('losses')}`), h('th', { class: 'r' }, t('score')), h('th', { class: 'r' }, 'Ø Elo'), h('th', {}, t('colDate')))),
      h('tbody', {}, opps.map(o => h('tr', { class: 'clickable', onclick: () => { state.opponent = o.name; draw(); } },
        h('td', {}, h('b', {}, o.name)), h('td', { class: 'r num' }, o.n), h('td', {}, wdlBar(o.w, o.d, o.l, [t('wins'), t('draws'), t('losses')])),
        h('td', { class: 'r num' }, fmtPct(o.score)), h('td', { class: 'r num' }, fmtNum(o.avgOpp, 0)), h('td', { class: 'small muted' }, fmtDate(o.last)))))) : h('div', { class: 'empty' }, '–')));

    // --- records
    const rec = S.records(games, analyses);
    const recTile = (label, r, fmt) => h('div', { class: 'tile' + (r?.game ? ' clickable' : ''), style: { cursor: r?.game ? 'pointer' : 'default' }, onclick: () => r?.game && (location.hash = `#/game/${encodeURIComponent(r.game.id)}`) },
      h('div', { class: 'label' }, label), h('div', { class: 'value num' }, r && r.value ? fmt(r.value) : '–'),
      h('div', { class: 'sub' }, r?.game ? `vs ${r.game.opponent} · ${fmtDate(r.game.endTime)}` : ''));
    sections.push(card(t('records'), h('div', { class: 'grid cols-4' },
      recTile(t('recWinStreak'), rec.winStreak, v => v),
      recTile(t('recTopAcc'), rec.topAcc, v => fmtNum(v, 1)),
      recTile(t('recTopBrill'), rec.topBrill, v => v + ' !!'),
      recTile(t('recUpset'), rec.upset, v => t('pointsMore', { n: v })),
      recTile(t('recFastest'), rec.fastest, v => t('movesN', { n: v })))));

    body.replaceChildren(...sections.map((s, i) => (i ? h('div', { style: { marginTop: '14px' } }, s) : s)));
  }
  draw();
}
