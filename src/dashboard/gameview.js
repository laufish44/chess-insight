// Analysis board for one game: board, eval bar, move list, report, charts, engine lines,
// variations, threats, guess mode, exports.
import { h, toast, download, fmtEval, fmtClock, svgToPng } from '../lib/util.js';
import { t, fmtNum, fmtDate } from '../lib/i18n.js';
import { db } from '../lib/storage.js';
import { createBoard, boardToPng } from '../lib/board.js';
import { Engine } from '../lib/engine.js';
import { toWhite, winChance, pvToSan, toPgn, Chess } from '../lib/chessutil.js';
import { CLASSES, BAD_CLASSES } from '../lib/classify.js';
import { findGame } from '../lib/chesscom.js';
import { parseGameRecord, getAnalysis, analyzeRecord } from '../lib/service.js';
import { getReview } from '../lib/calibration.js';
import { lineChart } from '../lib/charts.js';
import { clsChip, explanationText, summaryTable, evalGraph, movelistGrid, moveNumber } from '../lib/present.js';
import { updateSettings } from './main.js';

let liveEngine = null;
let threatEngine = null;
function getLiveEngine() {
  if (!liveEngine) liveEngine = new Engine({ threads: Math.max(1, (navigator.hardwareConcurrency || 2) - 1), hash: 64 });
  return liveEngine;
}

const GUESS = [
  ['great', 'guessGreat', ['brilliant', 'great']],
  ['good', 'guessGood', ['best', 'excellent', 'good', 'book', 'forced']],
  ['ok', 'guessOk', ['inaccuracy']],
  ['bad', 'guessBad', ['mistake', 'miss']],
  ['terrible', 'guessTerrible', ['blunder']],
];

export async function render(root, [id], app) {
  const st = app.settings;
  let g = await db.get('games', id);
  if (!g && id?.startsWith('cc-')) g = await findGame(id, [app.user, ...st.usernames]);
  if (!g) { root.append(h('div', { class: 'card' }, t('gameNotFound'))); return; }
  if (g.rules && g.rules !== 'chess') { root.append(h('div', { class: 'card' }, t('variantUnsupported'))); return; }

  const parsed = parseGameRecord(g);
  let a = await getAnalysis(g.id);
  const ccReview = await getReview(g.id);   // chess.com's own review numbers, if the user opened it there
  const names = { w: g.white?.username || parsed.headers.White || t('white'), b: g.black?.username || parsed.headers.Black || t('black') };
  const ratings = { w: g.white?.rating || parsed.headers.WhiteElo, b: g.black?.rating || parsed.headers.BlackElo };
  const myColor = g.userColor || 'w';

  const state = {
    cur: 0,
    orientation: myColor,
    variation: null,          // { base, moves:[{uci,san,fen}] }
    showBest: st.showBestArrow,
    showThreats: st.showThreats,
    guess: false,
    guessed: new Map(),       // ply -> correct?
    autoplay: null,
    tab: 'report',
    liveLines: null,
    stopLive: null,
  };

  // ---------------------------------------------------------------- layout
  const evalbar = h('div', { class: 'evalbar' }, h('div', { class: 'fill' }), h('div', { class: 'lbl top' }), h('div', { class: 'lbl bot' }));
  const boardHolder = h('div', { class: 'board-holder' });
  const topBar = h('div', { class: 'player-bar' });
  const botBar = h('div', { class: 'player-bar' });
  const info = h('div', { class: 'move-info' });
  const ctrl = h('div', { class: 'controls' });
  const left = h('div', { class: 'board-area' },
    h('div'), topBar,
    evalbar, boardHolder,
    h('div'), botBar,
    ctrl, info);
  const tabsEl = h('div', { class: 'tabs' });
  const tabBody = h('div');
  const right = h('div', { class: 'card' }, tabsEl, tabBody);
  const title = h('div', { class: 'page-head' },
    h('a', { href: '#/games', class: 'btn small' }, '←'),
    h('h1', {}, `${names.w} – ${names.b}`),
    h('span', { class: 'pill' }, parsed.headers.Result || ''),
    g.timeClass ? h('span', { class: 'pill' }, `${t(g.timeClass)} ${g.timeControl || ''}`) : null,
    g.rated === false ? h('span', { class: 'pill' }, t('unrated')) : null,
    h('span', { class: 'muted small' }, fmtDate(g.endTime || Date.now())),
    h('span', { class: 'spacer' }),
    g.url ? h('a', { class: 'btn small', href: g.url, target: '_blank', rel: 'noopener' }, t('openChesscom')) : null);
  root.append(title, h('div', { class: 'game-layout' }, left, right));

  const board = createBoard(boardHolder, {
    fen: parsed.startFen, orientation: state.orientation, movable: 'both', theme: st.boardTheme,
    coords: st.showCoords, animation: st.animation, onMove: onBoardMove,
  });

  // ---------------------------------------------------------------- helpers
  const plies = () => (a ? a.plies : parsed.plies);
  const curPly = () => (state.cur > 0 ? plies()[state.cur - 1] : null);
  const fenAt = i => (i === 0 ? parsed.startFen : parsed.plies[i - 1].fenAfter);
  const currentFen = () => state.variation ? (state.variation.moves.at(-1)?.fen || fenAt(state.variation.base)) : fenAt(state.cur);
  const hideCls = p => state.guess && p.color === myColor && !state.guessed.has(p.ply);

  function clockAt(color) {
    let c = null;
    for (let i = 0; i < state.cur; i++) if (parsed.plies[i].color === color && parsed.plies[i].clock != null) c = parsed.plies[i].clock;
    if (c == null && parsed.timeControl && !parsed.timeControl.daily) c = parsed.timeControl.base;
    return c;
  }

  function renderBars() {
    const top = state.orientation === 'w' ? 'b' : 'w', bot = state.orientation;
    const bar = (el, c) => {
      const clk = clockAt(c);
      const turn = currentFen().split(' ')[1] === c;
      el.replaceChildren(
        h('span', { style: { width: '12px', height: '12px', borderRadius: '3px', background: c === 'w' ? '#f4f3ef' : '#302e2b', border: '1px solid var(--border)' } }),
        names[c], ratings[c] ? h('span', { class: 'muted num' }, `(${ratings[c]})`) : null,
        a ? h('span', { class: 'pill' }, `${fmtNum(a.summary[c].accuracy, 1)} %`) : null,
        clk != null ? h('span', { class: 'clk' + (turn ? ' running' : '') }, fmtClock(clk)) : null);
    };
    bar(topBar, top); bar(botBar, bot);
  }

  function renderEvalBar(ev, win) {
    const flipped = state.orientation === 'b';
    evalbar.classList.toggle('flipped', flipped);
    const w = win ?? 50;
    evalbar.querySelector('.fill').style.height = w + '%';
    const txt = ev ? fmtEval(ev).replace('+', '') : '';
    const whiteAhead = w >= 50;
    const topLbl = evalbar.querySelector('.lbl.top'), botLbl = evalbar.querySelector('.lbl.bot');
    // label sits on the side that is better
    const onBottom = flipped ? !whiteAhead : whiteAhead;
    topLbl.textContent = onBottom ? '' : txt; botLbl.textContent = onBottom ? txt : '';
    topLbl.style.color = flipped ? '#403d39' : '#f4f3ef';
    botLbl.style.color = flipped ? '#f4f3ef' : '#403d39';
  }

  function renderControls() {
    const b = (label, fn, titleKey, active) => h('button', { class: 'btn icon' + (active ? ' active' : ''), title: titleKey ? t(titleKey) : '', onclick: fn }, label);
    ctrl.replaceChildren(
      b('⏮', () => go(0), 'first'), b('◀', () => go(state.cur - 1), 'prev'),
      b(state.autoplay ? '⏸' : '▶', toggleAutoplay, 'autoplay', !!state.autoplay),
      b('▶', () => go(state.cur + 1), 'next'), b('⏭', () => go(plies().length), 'last'),
      b('⇅', () => { state.orientation = state.orientation === 'w' ? 'b' : 'w'; board.setOrientation(state.orientation); update(); }, 'flip'),
      b('➶', () => { state.showBest = !state.showBest; updateSettings({ showBestArrow: state.showBest }); update(); }, 'showBest', state.showBest),
      b('⚠', () => { state.showThreats = !state.showThreats; updateSettings({ showThreats: state.showThreats }); update(); }, 'showThreats', state.showThreats),
      a ? b('❓', () => { state.guess = !state.guess; state.guessed.clear(); update(); }, 'guessMode', state.guess) : null,
    );
  }

  function renderInfo() {
    if (state.variation) {
      const v = state.variation;
      const evTxt = state.liveLines?.[0] ? fmtEval(state.liveLines[0].ev) : '…';
      info.replaceChildren(
        h('div', { class: 'head' }, '🔀 ' + t('variation'), h('span', { class: 'muted' }, evTxt), h('span', { class: 'spacer' }),
          h('button', { class: 'btn small', onclick: () => { state.variation = null; update(); } }, t('backToGame'))),
        h('div', { class: 'small' }, v.moves.map(m => m.san).join(' ')));
      return;
    }
    const p = curPly();
    if (!p) { info.replaceChildren(h('div', { class: 'muted' }, a ? (a.opening ? `${a.opening.eco} · ${a.opening.name}` : t('startPos')) : t('startPos'))); return; }
    if (!a) { info.replaceChildren(h('div', { class: 'head' }, `${moveNumber(p)} ${p.san}`)); return; }
    if (hideCls(p)) {
      info.replaceChildren(
        h('div', { class: 'head' }, `${moveNumber(p)} ${p.san}`, h('span', { class: 'muted small' }, t('guessIntro'))),
        h('div', { class: 'guess-box' }, GUESS.map(([key, label, classes]) =>
          h('button', { class: 'btn', onclick: () => {
            const ok = classes.includes(p.cls);
            state.guessed.set(p.ply, ok);
            toast(ok ? t('guessRight') : t('guessWrong', { c: t('cls_' + p.cls) }));
            const mine = a.plies.filter(q => q.color === myColor);
            if (state.guessed.size === mine.length) toast(t('guessDone', { c: [...state.guessed.values()].filter(Boolean).length, n: mine.length }), 5000);
            update();
          } }, t(label)))));
      return;
    }
    const c = CLASSES[p.cls];
    const guessScore = state.guess ? h('span', { class: 'pill' }, t('guessScore', { c: [...state.guessed.values()].filter(Boolean).length, n: state.guessed.size })) : null;
    info.replaceChildren(
      h('div', { class: 'head' }, clsChip(p.cls), h('span', { style: { color: c?.color } }, `${moveNumber(p)} ${p.san} · ${t('cls_' + p.cls)}`),
        h('span', { class: 'muted num' }, fmtEval(p.evalAfter)), h('span', { class: 'spacer' }), guessScore,
        p.timeSpent != null ? h('span', { class: 'muted small' }, `⏱ ${fmtNum(p.timeSpent, 1)} s`) : null),
      ...explanationText(p).map(line => h('div', { class: 'small' }, line)),
      !p.isBest && p.best && !['book', 'forced'].includes(p.cls) ? h('button', { class: 'btn small', style: { marginTop: '6px' }, onclick: () => showBestLine(p) }, '▶ ' + t('bestMove') + ': ' + (p.bestLine || []).slice(0, 5).join(' ')) : null);
  }

  function showBestLine(p) {
    state.cur = p.ply - 1;
    const c = new Chess(p.fenBefore);
    const moves = [];
    for (const san of (p.bestLine || []).slice(0, 6)) {
      try { const m = c.move(san); moves.push({ uci: m.from + m.to + (m.promotion || ''), san: m.san, fen: c.fen() }); } catch { break; }
    }
    state.variation = { base: p.ply - 1, moves: moves.slice(0, 1) };
    update();
    let i = 1;
    const step = () => { if (!state.variation || i >= moves.length) return; state.variation.moves.push(moves[i++]); update(); setTimeout(step, 700); };
    setTimeout(step, 700);
  }

  // ---------------------------------------------------------------- board sync
  function update() {
    stopLive();
    const fen = currentFen();
    const p = curPly();
    if (state.variation) {
      const last = state.variation.moves.at(-1);
      board.setFen(fen, last?.uci || p?.uci);
      board.setBadge(null);
    } else {
      board.setFen(fen, p?.uci);
      board.setBadge(st.showGlyphsOnBoard && p && a && !hideCls(p) ? p.to : null, p?.cls);
    }
    // stored eval
    let ev = null, win = 50;
    if (!state.variation && a) {
      if (p) { ev = p.evalAfter; win = p.whiteWin; } else { win = a.startWin; ev = a.plies[0]?.evalBefore; }
    }
    renderEvalBar(ev, win);
    // arrows: best move from this position (stored), played move of the next ply
    const arrows = [];
    if (!state.variation && a && state.showBest && !hideCls(plies()[state.cur] || {})) {
      const next = plies()[state.cur];
      if (next?.best) arrows.push({ uci: next.best, brush: 'best' });
    }
    board.setArrows(arrows);
    board.setExtraShapes([]);
    renderBars();
    renderControls();
    renderInfo();
    highlightMove();
    graphEl?.setCurrent?.(state.cur);
    // no live engine while the full analysis is running: it would steal CPU from the pool
    if (state.variation || (state.tab === 'engine' && a)) startLive(fen);
    if (state.showThreats) showThreat(fen);
  }

  function highlightMove() {
    tabBody.querySelectorAll('.mv.cur').forEach(e => e.classList.remove('cur'));
    const el = tabBody.querySelector(`.mv[data-ply="${state.cur}"]`);
    if (el) { el.classList.add('cur'); el.scrollIntoView({ block: 'nearest' }); }
  }

  function go(i) {
    state.variation = null;
    state.cur = Math.max(0, Math.min(plies().length, i));
    update();
  }

  function toggleAutoplay() {
    if (state.autoplay) { clearInterval(state.autoplay); state.autoplay = null; }
    else {
      if (state.cur >= plies().length) state.cur = 0;
      state.autoplay = setInterval(() => { if (state.cur >= plies().length) toggleAutoplay(); else go(state.cur + 1); }, 1100);
    }
    renderControls();
  }

  function onBoardMove(uci, san) {
    if (!state.variation) {
      const next = plies()[state.cur];
      if (next && next.uci === uci) { go(state.cur + 1); return; }
      state.variation = { base: state.cur, moves: [] };
    }
    state.variation.moves.push({ uci, san, fen: board.chess.fen() });
    update();
  }

  // ---------------------------------------------------------------- live engine
  function stopLive() { state.stopLive?.(); state.stopLive = null; }
  function startLive(fen) {
    const c = new Chess(fen);
    if (c.isGameOver()) { state.liveLines = null; renderEngineTab(); return; }
    const turn = c.turn();
    const eng = getLiveEngine();
    state.liveLines = null;
    state.stopLive = eng.live(fen, { multipv: st.engineLines, maxDepth: 24 }, upd => {
      state.liveLines = upd.lines.map(l => { const ev = toWhite(l.score, turn); return { ev, win: winChance(ev), pv: l.pv, san: pvToSan(fen, l.pv, 10), depth: upd.depth }; });
      if (state.variation || !a) {
        renderEvalBar(state.liveLines[0].ev, state.liveLines[0].win);
        if (state.showBest) board.setArrows(state.liveLines.slice(0, 3).map((l, i) => ({ uci: l.pv[0], brush: i === 0 ? 'best' : i === 1 ? 'alt' : 'alt2' })));
        if (state.variation) renderInfo();
      }
      renderEngineTab();
    });
  }

  let threatToken = 0;
  async function showThreat(fen) {
    const parts = fen.split(' ');
    const c0 = new Chess(fen);
    if (c0.inCheck() || c0.isGameOver()) return;
    parts[1] = parts[1] === 'w' ? 'b' : 'w';
    parts[3] = '-';
    const nullFen = parts.join(' ');
    let c;
    try { c = new Chess(nullFen); } catch { return; }
    if (c.inCheck() || !c.moves().length) return;
    const token = ++threatToken;
    if (!threatEngine) threatEngine = new Engine({ threads: 1, hash: 16 });
    const r = await threatEngine.analyse(nullFen, { depth: 12, multipv: 1 });
    if (token !== threatToken || !r.bestmove) return;
    board.setExtraShapes([{ orig: r.bestmove.slice(0, 2), dest: r.bestmove.slice(2, 4), brush: 'threat' }]);
    const san = pvToSan(nullFen, [r.bestmove], 1)[0];
    if (san) info.append(h('div', { class: 'small', style: { color: 'var(--bad)' } }, '⚠ ' + t('threat', { m: san })));
  }

  // ---------------------------------------------------------------- tabs
  let graphEl = null;
  const TABS = [['report', 'report'], ['moves', 'moves'], ['engine', 'engine'], ['charts', 'charts']];
  function renderTabs() {
    tabsEl.replaceChildren(...TABS.map(([k, label]) => h('button', { class: state.tab === k ? 'active' : '', onclick: () => { state.tab = k; renderTabs(); renderTab(); update(); } }, t(label))));
  }

  function renderTab() {
    graphEl = null;
    if (!a && state.tab !== 'engine') { tabBody.replaceChildren(progressBox); return; }
    if (state.tab === 'report') renderReport();
    else if (state.tab === 'moves') renderMoves();
    else if (state.tab === 'engine') renderEngineTab();
    else renderCharts();
  }

  function renderReport() {
    graphEl = evalGraph(a, { onClick: x => go(x), height: 130 });
    const moments = a.keyMoments.map(i => a.plies[i]).map(p => h('div', { class: 'keymoment', onclick: () => go(p.ply) },
      clsChip(p.cls), h('b', {}, `${moveNumber(p)} ${p.san}`), h('span', { class: 'muted small' }, `${names[p.color]} · ${t('cls_' + p.cls)} · ${fmtEval(p.evalAfter)}`)));
    tabBody.replaceChildren(
      a.opening ? h('div', { class: 'muted small', style: { marginBottom: '8px' } }, `📖 ${a.opening.eco} · ${a.opening.name}`) : null,
      graphEl,
      h('div', { style: { height: '12px' } }),
      summaryTable(a, names, { ccAccuracy: g.ccAccuracy, ccReview }),
      moments.length ? h('h3', { style: { marginTop: '16px' } }, t('keyMoments')) : null, ...moments,
      h('div', { class: 'row', style: { marginTop: '16px' } }, ...exportButtons()),
      h('div', { class: 'muted small', style: { marginTop: '10px' } }, `${a.engine} · ${t('depth', { d: a.depth })} · ${t('estHint')}`));
    graphEl.setCurrent(state.cur);
  }

  function renderMoves() {
    tabBody.replaceChildren(movelistGrid(a, { cur: state.cur, onPick: go, hideClsFor: hideCls }));
    highlightMove();
  }

  function renderEngineTab() {
    if (state.tab !== 'engine') return;
    const lines = state.liveLines;
    const fen = currentFen();
    tabBody.replaceChildren(
      h('div', { class: 'muted small', style: { marginBottom: '6px' } }, lines ? `Stockfish 19 · ${t('depth', { d: lines[0].depth })}` : t('thinking')),
      h('div', { class: 'lines' }, (lines || []).map(l => h('div', { class: 'line', onclick: () => {
        if (!state.variation) state.variation = { base: state.cur, moves: [] };
        const c = new Chess(fen);
        const m = c.move({ from: l.pv[0].slice(0, 2), to: l.pv[0].slice(2, 4), promotion: l.pv[0][4] });
        state.variation.moves.push({ uci: l.pv[0], san: m.san, fen: c.fen() });
        update();
      } }, h('span', { class: 'sc' }, fmtEval(l.ev)), h('span', { class: 'pv' }, l.san.join(' '))))),
      h('div', { class: 'row', style: { marginTop: '10px' } }, h('span', { class: 'small muted' }, 'FEN'), h('input', { type: 'text', value: fen, readOnly: true, style: { flex: 1, fontSize: '11px' }, onclick: e => e.target.select() })));
  }

  function renderCharts() {
    graphEl = evalGraph(a, { onClick: x => go(x), height: 180 });
    const hasClock = parsed.plies.some(p => p.timeSpent != null);
    let timeChart = h('div', { class: 'empty' }, t('timeNoData'));
    const notes = [];
    if (hasClock) {
      const series = ['w', 'b'].map((c, i) => ({
        name: names[c], color: `var(--series-${i + 1})`,
        values: a.plies.filter(p => p.color === c && p.timeSpent != null).map(p => ({ x: Math.ceil(p.ply / 2), y: p.timeSpent, label: `${p.san} · ${t('cls_' + p.cls)}` })),
      }));
      timeChart = h('div', {},
        h('div', { class: 'legend' }, series.map(s => h('span', { style: { '--c': s.color } }, s.name))),
        lineChart({ series, height: 180, yMin: 0, yFormat: v => fmtNum(v, 0) + ' s', xFormat: x => `${t('moves')} ${x}`, onClick: x => go(x * 2 - (myColor === 'w' ? 1 : 0)) }));
      const mine = a.plies.filter(p => p.color === myColor && BAD_CLASSES.includes(p.cls));
      const tt = mine.filter(p => p.tags.includes('timeTrouble')).length;
      const rushed = mine.filter(p => p.tags.includes('rushed')).length;
      if (tt) notes.push(t('timeTroubleNote', { n: tt }));
      if (rushed) notes.push(t('rushedNote', { n: rushed }));
    }
    const pngBtn = (el, name) => h('button', { class: 'btn small', onclick: async () => {
      const svg = el.querySelector('svg');
      if (svg) download(name, await svgToPng(svg, 640, svg.viewBox.baseVal.height, getComputedStyle(document.body).backgroundColor));
    } }, '🖼 ' + t('chartPng'));
    tabBody.replaceChildren(
      h('div', { class: 'row' }, h('h3', {}, t('evalGraph')), h('span', { class: 'spacer' }), pngBtn(graphEl, 'eval.png')), graphEl,
      h('div', { class: 'row', style: { marginTop: '16px' } }, h('h3', {}, t('timeGraph')), h('span', { class: 'spacer' }), hasClock ? pngBtn(timeChart, 'time.png') : null), timeChart,
      ...notes.map(n => h('div', { class: 'note', style: { marginTop: '8px' } }, '⏱ ' + n)));
    graphEl.setCurrent(state.cur);
  }

  function exportButtons() {
    const annotated = () => toPgn(
      { ...parsed.headers, Annotator: 'Chess Insight (Stockfish 19)' }, parsed.startFen, a.plies,
      p => {
        const c = CLASSES[p.cls];
        const parts = [`${t('cls_' + p.cls)} (${fmtEval(p.evalAfter)})`];
        if (!p.isBest && p.bestSan && !['book', 'forced'].includes(p.cls)) parts.push(t('bestWas', { m: p.bestSan }));
        return { nag: c?.nag, comment: parts.join('. ') };
      });
    return [
      h('button', { class: 'btn small', onclick: () => download(`${names.w}-${names.b}.pgn`, annotated(), 'application/x-chess-pgn') }, '⬇ ' + t('exportPgn')),
      h('button', { class: 'btn small', onclick: () => { navigator.clipboard.writeText(g.pgn || toPgn(parsed.headers, parsed.startFen, parsed.plies)); toast(t('copied')); } }, t('copyPgn')),
      h('button', { class: 'btn small', onclick: () => { navigator.clipboard.writeText(currentFen()); toast(t('copied')); } }, t('copyFen')),
      h('button', { class: 'btn small', onclick: async () => {
        const p = curPly();
        download('position.png', await boardToPng(currentFen(), { theme: st.boardTheme, set: st.pieceSet, orientation: state.orientation, lastMove: p?.uci, badge: p && { square: p.to, cls: p.cls } }));
      } }, '🖼 ' + t('boardPng')),
      h('a', { class: 'btn small', target: '_blank', rel: 'noopener', href: `https://lichess.org/analysis/pgn/${encodeURIComponent(toPgn({}, parsed.startFen, parsed.plies).trim())}` }, t('openLichess')),
    ];
  }

  // ---------------------------------------------------------------- analysis
  const progressBar = h('div', { style: { width: '0%' } });
  const progressText = h('div', {}, t('analyzingGame', { p: 0 }));
  const progressBox = h('div', {}, progressText, h('div', { class: 'progress' }, progressBar));

  async function runAnalysis(force) {
    a = null; renderTab();
    try {
      a = await analyzeRecord(g, { force, onProgress: (d, n) => { const p = Math.round((d / n) * 100); progressBar.style.width = p + '%'; progressText.textContent = t('analyzingGame', { p }); } });
    } catch (e) { progressText.textContent = String(e.message || e); return; }
    window.dispatchEvent(new CustomEvent('analysis-done', { detail: { id: g.id } }));
    renderTab(); update();
  }

  // ---------------------------------------------------------------- keys
  function onKey(e) {
    if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) return;
    const k = e.key;
    if (k === 'ArrowLeft') { e.preventDefault(); if (state.variation) { state.variation.moves.pop(); if (!state.variation.moves.length) state.variation = null; update(); } else go(state.cur - 1); }
    else if (k === 'ArrowRight') { e.preventDefault(); if (!state.variation) go(state.cur + 1); }
    else if (k === 'ArrowUp') { e.preventDefault(); go(0); }
    else if (k === 'ArrowDown') { e.preventDefault(); go(plies().length); }
    else if (k === 'f' || k === 'F') { state.orientation = state.orientation === 'w' ? 'b' : 'w'; board.setOrientation(state.orientation); update(); }
    else if (k === ' ') { e.preventDefault(); toggleAutoplay(); }
    else if (k === 'b' || k === 'B') { state.showBest = !state.showBest; update(); }
    else if (k === 't' || k === 'T') { state.showThreats = !state.showThreats; update(); }
    else if ((k === 'g' || k === 'G') && a) { state.guess = !state.guess; state.guessed.clear(); update(); }
  }
  document.addEventListener('keydown', onKey);

  renderTabs();
  if (a) { renderTab(); } else { renderTab(); runAnalysis(false); }
  const startPly = +new URLSearchParams(location.hash.split('?')[1] || '').get('ply');
  if (startPly) state.cur = startPly;
  update();
  right.append(h('div', { class: 'row', style: { marginTop: '12px' } }, h('span', { class: 'spacer' }),
    h('button', { class: 'btn small', onclick: () => runAnalysis(true) }, '⟳ ' + t('reanalyze'))));

  return () => {
    document.removeEventListener('keydown', onKey);
    stopLive();
    if (state.autoplay) clearInterval(state.autoplay);
    board.destroy();
  };
}
