// Local friend mode: two players on one device with an optional live coach.
// This is not a chess.com game, so live engine aids are fine here.
import { h, fmtEval, fmtClock } from '../lib/util.js';
import { t, fmtNum } from '../lib/i18n.js';
import { db } from '../lib/storage.js';
import { createBoard } from '../lib/board.js';
import { Engine, DEPTHS } from '../lib/engine.js';
import { Chess, START_FEN, buildGame, toPgn } from '../lib/chessutil.js';
import { evalPosition, enrichPly, finalizePly, summarize } from '../lib/analyzer.js';
import { loadOpenings } from '../lib/openings.js';
import { CLASSES } from '../lib/classify.js';
import { clsChip, explanationText, moveNumber } from '../lib/present.js';
import { updateSettings } from './main.js';

let engine = null;
const CLOCKS = ['none', '1+0', '3+2', '5+0', '10+0', '15+10', '30+0'];

export async function render(root, params, app) {
  let st = app.settings;
  await loadOpenings();
  if (!engine) engine = new Engine({ threads: Math.max(1, (navigator.hardwareConcurrency || 2) - 1), hash: 64 });
  const depth = Math.min(DEPTHS[st.engineDepth] || 14, 14);

  const names = { w: t('white'), b: t('black') };
  const game = { plies: [], startFen: START_FEN, timeControl: null, terminal: null };
  let evals = [];
  let enriched = [];
  let over = null;
  let clocks = null, tickTimer = null, lastTick = 0;
  let evalToken = 0;

  // ---------------------------------------------------------------- layout
  const evalbar = h('div', { class: 'evalbar' }, h('div', { class: 'fill' }), h('div', { class: 'lbl top' }), h('div', { class: 'lbl bot' }));
  const holder = h('div', { class: 'board-holder' });
  const topBar = h('div', { class: 'player-bar' }), botBar = h('div', { class: 'player-bar' });
  const info = h('div', { class: 'move-info' });
  const side = h('div', { class: 'card' });
  root.append(h('div', { class: 'page-head' }, h('h1', {}, t('navPlay'))), h('p', { class: 'muted' }, t('playIntro')),
    h('div', { class: 'game-layout' }, h('div', { class: 'board-area' }, h('div'), topBar, evalbar, holder, h('div'), botBar, h('div'), info), side));

  const board = createBoard(holder, { theme: st.boardTheme, coords: st.showCoords, movable: 'both', onMove });

  const liveOn = () => !st.localRevealAfter || over;

  // ---------------------------------------------------------------- settings panel
  function renderSide() {
    const toggle = (key, label) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: st[key], onchange: async e => { st = await updateSettings({ [key]: e.target.checked }); refresh(); } }), t(label));
    const nameInput = c => h('input', { type: 'text', value: names[c], style: { width: '100%' }, oninput: e => { names[c] = e.target.value || (c === 'w' ? t('white') : t('black')); bars(); } });
    const clockSel = h('select', { onchange: async e => { st = await updateSettings({ localClock: e.target.value }); } },
      CLOCKS.map(c => h('option', { value: c, selected: st.localClock === c }, c === 'none' ? t('noClock') : c)));
    const acc = summaryNow();
    side.replaceChildren(
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', onclick: newGame }, t('newGame')),
        h('button', { class: 'btn', onclick: undo, disabled: !game.plies.length || !!over }, '↶ ' + t('undo')),
        h('button', { class: 'btn', onclick: () => { board.flip(); bars(); } }, '⇅'),
        h('button', { class: 'btn', onclick: () => finish(t('drawn'), '1/2-1/2'), disabled: !!over || !game.plies.length }, '½ ' + t('offerDraw')),
        h('button', { class: 'btn', onclick: () => { const c = board.chess.turn(); finish(t('resigned', { c: names[c] }), c === 'w' ? '0-1' : '1-0'); }, disabled: !!over || !game.plies.length }, '⚑ ' + t('resign'))),
      h('div', { class: 'grid cols-2', style: { marginTop: '12px', gap: '8px' } },
        h('div', {}, h('div', { class: 'small muted' }, t('playerWhite')), nameInput('w')),
        h('div', {}, h('div', { class: 'small muted' }, t('playerBlack')), nameInput('b'))),
      h('div', { class: 'row', style: { marginTop: '8px' } }, h('span', { class: 'small muted' }, t('clock')), clockSel),
      h('div', { style: { marginTop: '10px' } },
        toggle('localLiveEval', 'liveEval'), toggle('localLiveGlyphs', 'liveGlyphs'), toggle('localBestArrow', 'liveBest'), toggle('localRevealAfter', 'revealAfter')),
      liveOn() && acc ? h('div', { style: { marginTop: '10px' } },
        h('h3', {}, t('liveAcc')),
        h('div', { class: 'summary-grid' },
          h('div'), h('div', { class: 'h' }, names.w), h('div', { class: 'h' }, names.b),
          h('div', { class: 'lab' }, t('accuracy')), h('div', { class: 'big' }, fmtNum(acc.summary.w.accuracy, 1)), h('div', { class: 'big' }, fmtNum(acc.summary.b.accuracy, 1)),
          h('div', { class: 'lab' }, t('estRating')), h('div', { class: 'v' }, acc.summary.w.estRating ?? '–'), h('div', { class: 'v' }, acc.summary.b.estRating ?? '–'),
          ...['brilliant', 'great', 'best', 'inaccuracy', 'mistake', 'blunder'].flatMap(c => [h('div', { class: 'lab row' }, clsChip(c), t('cls_' + c)), h('div', { class: 'v' }, acc.summary.w.counts[c] || 0), h('div', { class: 'v' }, acc.summary.b.counts[c] || 0)]))) : null,
      h('h3', { style: { marginTop: '12px' } }, t('moves')),
      h('div', { class: 'small', style: { maxHeight: '200px', overflow: 'auto' } }, enriched.map(p => h('span', { style: { marginRight: '8px', whiteSpace: 'nowrap' } },
        p.color === 'w' ? h('span', { class: 'muted' }, moveNumber(p) + ' ') : null, liveOn() && st.localLiveGlyphs ? clsChip(p.cls) : null, ' ', p.san))),
      over ? h('div', { class: 'feedback info', style: { marginTop: '10px' } }, t('gameOver', { r: over.text }),
        h('div', { class: 'row', style: { marginTop: '8px' } }, h('a', { class: 'btn primary', href: `#/game/${encodeURIComponent(over.id)}` }, t('analyzeFull')))) : null);
  }

  function summaryNow() {
    if (!enriched.length || enriched.length !== game.plies.length) return null;
    return summarize(game, enriched, evals.map(e => e.lines[0].win), depth);
  }

  function bars() {
    const orient = board.orientation() === 'white' ? 'w' : 'b';
    const top = orient === 'w' ? 'b' : 'w';
    const turn = board.chess.turn();
    const bar = (el, c) => el.replaceChildren(
      h('span', { style: { width: '12px', height: '12px', borderRadius: '3px', background: c === 'w' ? '#f4f3ef' : '#302e2b', border: '1px solid var(--border)' } }),
      names[c], clocks ? h('span', { class: 'clk' + (turn === c && !over && game.plies.length ? ' running' : '') }, fmtClock(Math.max(0, clocks[c]))) : null);
    bar(topBar, top); bar(botBar, orient);
    evalbar.classList.toggle('flipped', orient === 'b');
  }

  function evalBar() {
    const e = evals[game.plies.length];
    const show = liveOn() && st.localLiveEval && e;
    evalbar.style.visibility = show ? 'visible' : 'hidden';
    if (!show) return;
    const w = e.lines[0].win;
    evalbar.querySelector('.fill').style.height = w + '%';
    const flipped = evalbar.classList.contains('flipped');
    const onBottom = flipped ? w < 50 : w >= 50;
    const txt = fmtEval(e.lines[0].ev).replace('+', '');
    evalbar.querySelector('.lbl.top').textContent = onBottom ? '' : txt;
    evalbar.querySelector('.lbl.bot').textContent = onBottom ? txt : '';
    evalbar.querySelector('.lbl.top').style.color = flipped ? '#403d39' : '#f4f3ef';
    evalbar.querySelector('.lbl.bot').style.color = flipped ? '#f4f3ef' : '#403d39';
  }

  function renderInfo() {
    const p = enriched[game.plies.length - 1];
    if (!game.plies.length) { info.replaceChildren(h('div', { class: 'muted' }, t('toMove', { c: names.w }))); return; }
    if (!p) { info.replaceChildren(h('div', { class: 'muted' }, t('thinking'))); return; }
    if (!liveOn() || !st.localLiveGlyphs) { info.replaceChildren(h('div', {}, `${moveNumber(p)} ${p.san}`)); return; }
    info.replaceChildren(h('div', { class: 'head' }, clsChip(p.cls), h('span', { style: { color: CLASSES[p.cls]?.color } }, `${moveNumber(p)} ${p.san} · ${t('cls_' + p.cls)}`), h('span', { class: 'muted' }, fmtEval(p.evalAfter))),
      ...explanationText(p).map(l => h('div', { class: 'small' }, l)));
  }

  function refresh() {
    const p = enriched[game.plies.length - 1];
    board.setBadge(liveOn() && st.localLiveGlyphs && p ? p.to : null, p?.cls);
    const e = evals[game.plies.length];
    board.setArrows(liveOn() && st.localBestArrow && e?.lines[0]?.pv[0] && !over ? [{ uci: e.lines[0].pv[0], brush: 'best' }] : []);
    evalBar(); bars(); renderInfo(); renderSide();
  }

  // ---------------------------------------------------------------- game flow
  async function evaluateUpTo() {
    const token = ++evalToken;
    while (evals.length <= game.plies.length) {
      const i = evals.length;
      const fen = i === 0 ? game.startFen : game.plies[i - 1].fenAfter;
      const e = await evalPosition(engine, fen, { depth, multipv: 2 }, new Map());
      if (token !== evalToken) return;
      evals.push(e);
      if (i > 0) {
        let inBook = enriched.length === 0 || !!enriched[enriched.length - 1].book;
        const p = enrichPly(game.plies[i - 1], evals[i - 1], e, game.plies[i - 2], inBook, st, i - 1);
        finalizePly(p, enriched[i - 2], game, st);
        enriched.push(p);
      }
    }
    refresh();
  }

  function onMove() {
    if (over) return;
    rebuild();
    if (clocks && game.plies.length >= 1) {
      const mover = game.plies.at(-1).color;
      if (game.plies.length > 1) clocks[mover] += clocks.inc;
      if (!tickTimer) startClock();
    }
    const c = board.chess;
    if (c.isCheckmate()) finish(t('checkmate'), c.turn() === 'w' ? '0-1' : '1-0');
    else if (c.isStalemate()) finish(t('stalemate'), '1/2-1/2');
    else if (c.isDraw()) finish(t('drawn'), '1/2-1/2');
    refresh();
    evaluateUpTo();
  }

  function rebuild() {
    const hist = board.chess.history({ verbose: true });
    const g = buildGame(game.startFen, hist.map(m => ({ from: m.from, to: m.to, promotion: m.promotion })));
    game.plies = g.plies;
  }

  function undo() {
    if (!game.plies.length || over) return;
    evalToken++;
    const c = new Chess(game.startFen);
    const keep = game.plies.slice(0, -1);
    keep.forEach(p => c.move({ from: p.from, to: p.to, promotion: p.promotion || undefined }));
    // rebuild board chess with history
    board.setFen(game.startFen);
    keep.forEach(p => board.playUci(p.uci));
    game.plies = keep;
    evals = evals.slice(0, keep.length + 1);
    enriched = enriched.slice(0, keep.length);
    refresh();
    evaluateUpTo();
  }

  function startClock() {
    lastTick = performance.now();
    tickTimer = setInterval(() => {
      const now = performance.now();
      const turn = board.chess.turn();
      clocks[turn] -= (now - lastTick) / 1000;
      lastTick = now;
      if (clocks[turn] <= 0) { clocks[turn] = 0; finish(t('timeUp') + ' · ' + names[turn], turn === 'w' ? '0-1' : '1-0'); }
      bars();
    }, 100);
  }

  async function finish(text, result) {
    if (over) return;
    clearInterval(tickTimer); tickTimer = null;
    board.setMovable('none');
    const id = `local-${Date.now()}`;
    over = { text, result, id };
    const headers = { Event: 'Chess Insight local game', Date: new Date().toISOString().slice(0, 10).replace(/-/g, '.'), White: names.w, Black: names.b, Result: result };
    const pgn = toPgn(headers, game.startFen, game.plies);
    await db.put('games', { id, source: 'local', pgn, white: { username: names.w }, black: { username: names.b }, endTime: Date.now(), rules: 'chess', result: null, timeClass: null });
    refresh();
  }

  function newGame() {
    evalToken++;
    clearInterval(tickTimer); tickTimer = null;
    over = null;
    game.plies = []; evals = []; enriched = [];
    const tc = st.localClock;
    clocks = tc && tc !== 'none' ? (() => { const [m, inc] = tc.split('+').map(Number); return { w: m * 60, b: m * 60, inc }; })() : null;
    board.setFen(START_FEN);
    board.setMovable('both');
    refresh();
    evaluateUpTo();
  }

  newGame();
  return () => { clearInterval(tickTimer); evalToken++; board.destroy(); };
}
