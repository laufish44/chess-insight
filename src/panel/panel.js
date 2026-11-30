// Side panel embedded on chess.com. Receives a FINISHED game from the content script,
// analyses it and reports per-move classifications back for the board overlay.
import { h, $, fmtEval } from '../lib/util.js';
import { t, setLang, fmtNum } from '../lib/i18n.js';
import { getSettings, db } from '../lib/storage.js';
import { decodeTCN, normUser } from '../lib/chesscom.js';
import { buildGame, toPgn, START_FEN, Chess } from '../lib/chessutil.js';
import { analyzeRecord, getAnalysis } from '../lib/service.js';
import { clsChip, explanationText, summaryTable, evalGraph, movelistGrid, moveNumber } from '../lib/present.js';
import { CLASSES, iconSvg } from '../lib/classify.js';
import { getReview, saveReview, refitModel } from '../lib/calibration.js';

const PARENT = 'https://www.chess.com';
const root = $('#root');
let st, analysis = null, gameId = null, names = { w: '', b: '' }, graph = null, curPly = null, ccReview = null;

function send(msg) { parent.postMessage(msg, PARENT); }

async function init() {
  st = await getSettings();
  setLang(st.lang);
  const dark = st.theme !== 'light';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  $('#open').textContent = t('panelOpenFull');
  $('#open').onclick = () => send({ type: 'ci-open-dashboard' });
  $('#hide').title = t('panelHide');
  $('#hide').onclick = () => send({ type: 'ci-hide' });
  root.replaceChildren(h('div', { class: 'muted' }, t('panelWaiting')));
  window.addEventListener('message', onMessage);
  send({ type: 'ci-ready' });
}

function onMessage(e) {
  if (e.origin !== PARENT || e.source !== parent) return;
  const m = e.data || {};
  if (m.type === 'ci-game') handleGame(m);
  else if (m.type === 'ci-ply' && analysis) showPly(m.ply);
  else if (m.type === 'ci-ccreview') handleReview(m);
}

/** chess.com's own review summary of this (finished) game: store it, recalibrate, show it. */
async function handleReview(m) {
  if (!m.id || !validReview(m.review)) return;
  await saveReview(m.id, m.review);
  if (m.id === gameId && analysis) {
    analysis = await getAnalysis(gameId);   // estRating recomputed with the new model
    ccReview = m.review;
    renderReport();
  }
}

function validReview(r) {
  const ok = s => s && (s.accuracy == null || (s.accuracy >= 0 && s.accuracy <= 100)) && (s.gameRating == null || (s.gameRating >= 0 && s.gameRating <= 4000));
  return !!(r && ok(r.w) && ok(r.b));
}

function recordFromMessage(m) {
  const hd = m.headers || {};
  let moves = [];
  if (m.tcn) moves = decodeTCN(m.tcn);
  else if (m.domMoves?.length) {
    const c = new Chess();
    for (const san of m.domMoves) { try { const mv = c.move(san); moves.push({ from: mv.from, to: mv.to, promotion: mv.promotion }); } catch { break; } }
  }
  // chess.com moveTimestamps: remaining clock per move in tenths of a second
  const clocks = m.timestamps ? String(m.timestamps).split(',').map(x => +x / 10) : [];
  const startFen = hd.FEN && hd.SetUp === '1' ? hd.FEN : START_FEN;
  const parsed = buildGame(startFen, moves, hd, clocks);
  const pgn = toPgn(hd, startFen, parsed.plies);
  return { parsed, pgn, hd };
}

async function handleGame(m) {
  if (m.finished !== true || !m.id) return;     // never analyse unfinished games
  gameId = m.id;
  root.replaceChildren(h('div', { class: 'muted' }, t('panelFetching')));
  let rec = await db.get('games', m.id);
  const { parsed, pgn, hd } = recordFromMessage(m);
  if (hd.Variant && hd.Variant !== 'Standard') { root.replaceChildren(h('div', {}, t('variantUnsupported'))); return; }
  if (!rec) {
    const users = st.usernames.map(normUser);
    const white = { username: hd.White, rating: +hd.WhiteElo || null }, black = { username: hd.Black, rating: +hd.BlackElo || null };
    const userColor = users.includes(normUser(hd.White)) ? 'w' : users.includes(normUser(hd.Black)) ? 'b' : null;
    // store the PGN with clocks so the dashboard can show time charts
    const clk = s => { const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = (s % 60).toFixed(1); return `${hh}:${String(mm).padStart(2, '0')}:${ss.padStart(4, '0')}`; };
    const pgnWithClocks = toPgn(hd, parsed.startFen, parsed.plies, p => (p.clock != null ? { comment: `[%clk ${clk(p.clock)}]` } : null));
    rec = {
      id: m.id, source: 'chess.com', url: m.url, pgn: pgnWithClocks || pgn, rules: 'chess', white, black, userColor,
      timeControl: hd.TimeControl, endTime: Date.now(), rated: undefined,
      opponent: userColor ? (userColor === 'w' ? black.username : white.username) : null,
      result: null,
    };
    await db.put('games', rec);
  }
  names = { w: rec.white?.username || hd.White || t('white'), b: rec.black?.username || hd.Black || t('black') };
  analysis = await getAnalysis(rec.id);
  if (!analysis) {
    const bar = h('div', { style: { width: '0%' } });
    const txt = h('div', {}, t('analyzingGame', { p: 0 }));
    root.replaceChildren(txt, h('div', { class: 'progress' }, bar));
    analysis = await analyzeRecord(rec, { onProgress: (d, n) => { const p = Math.round((d / n) * 100); bar.style.width = p + '%'; txt.textContent = t('analyzingGame', { p }); } });
  }
  if (gameId !== m.id) return;
  // a chess.com review of this game may have arrived before our analysis was ready
  ccReview = await getReview(rec.id);
  if (ccReview) { await refitModel(); analysis = await getAnalysis(rec.id); }
  send({
    type: 'ci-analysis', id: m.id,
    startWin: analysis.startWin,
    plies: analysis.plies.map(p => {
      const noHint = ['book', 'forced'].includes(p.cls);
      const bad = CLASSES[p.cls] && !CLASSES[p.cls].good;
      return {
        ply: p.ply, to: p.to, from: p.from, cls: p.cls, color: p.color, whiteWin: p.whiteWin, ev: fmtEval(p.evalAfter),
        label: t('cls_' + p.cls), san: `${moveNumber(p)} ${p.san}`,
        icon: iconSvg(p.cls), color: CLASSES[p.cls]?.color || '#888',
        best: !noHint && !p.isBest ? p.best : null,          // what should have been played
        reply: bad ? sanToUci(p.fenAfter, p.replyLine?.[0]) : null, // how the opponent punishes it
        text: explanationText(p).join(' · '),
      };
    }),
  });
  renderReport();
}

function sanToUci(fen, san) {
  if (!san) return null;
  try { const m = new Chess(fen).move(san); return m.from + m.to + (m.promotion || ''); } catch { return null; }
}

/** Clicking a move in the panel shows it on the chess.com board. */
function pick(ply) {
  showPly(ply);
  send({ type: 'ci-goto', ply });
}

function renderReport() {
  graph = evalGraph(analysis, { height: 110, width: 320, onClick: x => pick(x) });
  root.replaceChildren(
    h('div', { id: 'cur', class: 'move-info', style: { marginBottom: '10px' } }),
    graph,
    h('div', { style: { height: '10px' } }),
    summaryTable(analysis, names, { ccReview }),
    h('h3', { style: { marginTop: '12px' } }, t('moves')),
    movelistGrid(analysis, { cur: curPly, onPick: pick }));
  showPly(curPly ?? analysis.plies.length);
}

function showPly(ply) {
  curPly = ply;
  const box = $('#cur');
  if (!box) return;
  graph?.setCurrent?.(ply);
  root.querySelectorAll('.mv.cur').forEach(e => e.classList.remove('cur'));
  const el = root.querySelector(`.mv[data-ply="${ply}"]`);
  el?.classList.add('cur');
  const p = analysis.plies[ply - 1];
  if (!p) { box.replaceChildren(h('div', { class: 'muted' }, analysis.opening ? `📖 ${analysis.opening.name}` : t('startPos'))); return; }
  box.replaceChildren(
    h('div', { class: 'head' }, clsChip(p.cls), h('span', { style: { color: CLASSES[p.cls]?.color } }, `${moveNumber(p)} ${p.san} · ${t('cls_' + p.cls)}`), h('span', { class: 'muted' }, fmtEval(p.evalAfter))),
    ...explanationText(p).map(l => h('div', { class: 'small' }, l)),
    h('div', { class: 'small muted', style: { marginTop: '4px' } }, `${t('accuracy')}: ${names.w} ${fmtNum(analysis.summary.w.accuracy, 1)} · ${names.b} ${fmtNum(analysis.summary.b.accuracy, 1)}`));
}

init();
