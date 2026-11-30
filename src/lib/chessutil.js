// Chess helpers on top of chess.js: PGN parsing, material, phases, win chances.
import { Chess } from '../../vendor/chess.js';

export { Chess };
export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
export const VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

// Logistic slope of the win-chance curve. lichess uses 0.00368208; 1.2x that matched
// chess.com's published accuracies best on real games (calibration: 42 player-games,
// mean absolute error 9.7 -> 7.0 points, bias +6.7 -> about 0).
export const WIN_K = 0.00368208 * 1.2;

/** Win chance (0..100) for White from a white-POV evaluation ({cp}|{mate}). */
export function winChance(ev) {
  if (!ev) return 50;
  if (ev.mate != null) {
    const m = ev.mate === 0 ? (ev.sign || 0) : ev.mate;
    return m > 0 ? 100 : m < 0 ? 0 : 50;
  }
  const cp = Math.max(-1000, Math.min(1000, ev.cp));
  return 50 + 50 * (2 / (1 + Math.exp(-WIN_K * cp)) - 1);
}

/** Convert an engine score (side-to-move POV) to White POV. */
export function toWhite(score, turn) {
  if (!score) return null;
  const f = turn === 'w' ? 1 : -1;
  return score.mate != null ? { mate: score.mate * f } : { cp: score.cp * f };
}

export function evalToCp(ev) {
  if (!ev) return 0;
  if (ev.mate != null) {
    const m = ev.mate === 0 ? (ev.sign || 0) : ev.mate;
    return m > 0 ? 1000 : m < 0 ? -1000 : 0;
  }
  return Math.max(-1000, Math.min(1000, ev.cp));
}

export function epd(fen) { return fen.split(' ').slice(0, 4).join(' '); }

export function turnOf(fen) { return fen.split(' ')[1]; }

/** Material count per colour from a FEN. */
export function material(fen) {
  const board = fen.split(' ')[0];
  const m = { w: 0, b: 0, wNonPawn: 0, bNonPawn: 0 };
  for (const ch of board) {
    const lower = ch.toLowerCase();
    if (!(lower in VALUES)) continue;
    const c = ch === lower ? 'b' : 'w';
    m[c] += VALUES[lower];
    if (lower !== 'p') m[c + 'NonPawn'] += VALUES[lower];
  }
  return m;
}

export function materialDiff(fen, color) {
  const m = material(fen);
  return color === 'w' ? m.w - m.b : m.b - m.w;
}

/** opening | middlegame | endgame */
export function phaseOf(fen, ply) {
  const m = material(fen);
  const nonPawn = m.wNonPawn + m.bNonPawn;
  if (nonPawn <= 26) return 'endgame';
  if (ply <= 20) return 'opening';
  return 'middlegame';
}

export function uciToMove(uci) {
  return { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] };
}

export function moveToUci(m) { return m.from + m.to + (m.promotion || ''); }

/** Convert a list of UCI moves to SAN from a FEN (stops at the first illegal move). */
export function pvToSan(fen, pv, max = 12) {
  const c = new Chess(fen);
  const out = [];
  for (const u of pv.slice(0, max)) {
    try { out.push(c.move(uciToMove(u)).san); } catch { break; }
  }
  return out;
}

export function uciToSan(fen, uci) {
  if (!uci) return null;
  try { return new Chess(fen).move(uciToMove(uci)).san; } catch { return uci; }
}

export function legalDests(chess) {
  const dests = new Map();
  for (const m of chess.moves({ verbose: true })) {
    if (!dests.has(m.from)) dests.set(m.from, []);
    dests.get(m.from).push(m.to);
  }
  return dests;
}

function parseClock(str) {
  const p = str.split(':').map(Number);
  let s = 0;
  for (const x of p) s = s * 60 + x;
  return s;
}

/** Parse "180+2" / "600" / "1/86400" into {base, inc, daily} seconds. */
export function parseTimeControl(tc) {
  if (!tc || tc === '-') return null;
  if (tc.includes('/')) return { daily: true, base: +tc.split('/')[1], inc: 0 };
  const [b, i] = tc.split('+');
  return { base: +b, inc: +(i || 0), daily: false };
}

/**
 * Parse a PGN into a flat structure:
 * { headers, startFen, plies:[{san, uci, color, fenBefore, fenAfter, from, to, captured, piece, clock}], result }
 */
export function parsePgn(pgn) {
  const chess = new Chess();
  chess.loadPgn(pgn);
  const headers = chess.getHeaders();
  const history = chess.history({ verbose: true });
  // clocks in move order
  const body = pgn.replace(/^\s*\[[^\]]*\]\s*$/gm, '');
  const clocks = [...body.matchAll(/\[%clk\s+([\d:.]+)\]/g)].map(m => parseClock(m[1]));
  const startFen = headers.FEN || START_FEN;
  return buildGame(startFen, history.map(m => ({ from: m.from, to: m.to, promotion: m.promotion })), headers, clocks);
}

/** Build the flat structure from a start FEN and a list of {from,to,promotion}. */
export function buildGame(startFen, moves, headers = {}, clocks = []) {
  const c = new Chess(startFen);
  const plies = [];
  for (let i = 0; i < moves.length; i++) {
    const fenBefore = c.fen();
    let m;
    try { m = c.move(moves[i]); } catch { break; }
    plies.push({
      ply: i + 1,
      san: m.san,
      uci: moveToUci(m),
      from: m.from,
      to: m.to,
      color: m.color,
      piece: m.piece,
      captured: m.captured || null,
      promotion: m.promotion || null,
      check: m.san.includes('+') || m.san.includes('#'),
      fenBefore,
      fenAfter: c.fen(),
      clock: clocks[i] ?? null,
    });
  }
  const tc = parseTimeControl(headers.TimeControl);
  // time spent per move
  for (let i = 0; i < plies.length; i++) {
    const p = plies[i];
    if (p.clock == null || !tc || tc.daily) { p.timeSpent = null; continue; }
    const prev = i >= 2 ? plies[i - 2].clock : tc.base;
    p.timeSpent = prev != null ? Math.max(0, +(prev - p.clock + tc.inc).toFixed(1)) : null;
  }
  let terminal = null;
  if (c.isCheckmate()) terminal = 'checkmate';
  else if (c.isStalemate()) terminal = 'stalemate';
  else if (c.isInsufficientMaterial()) terminal = 'insufficient';
  else if (c.isThreefoldRepetition()) terminal = 'repetition';
  else if (c.isDraw()) terminal = 'draw';
  return { headers, startFen, plies, terminal, finalFen: c.fen(), timeControl: tc };
}

/** Build a PGN string from headers + plies, optionally with comments/NAGs per ply. */
export function toPgn(headers, startFen, plies, annotate) {
  const tags = Object.entries(headers || {})
    .filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => `[${k} "${String(v).replace(/"/g, "'")}"]`).join('\n');
  let out = '';
  plies.forEach((p, i) => {
    const moveNo = Math.floor((i + (startFen && turnOf(startFen) === 'b' ? 1 : 0)) / 2) + 1;
    if (p.color === 'w') out += `${moveNo}. `;
    else if (i === 0) out += `${moveNo}... `;
    out += p.san;
    if (annotate) {
      const a = annotate(p, i);
      if (a?.nag) out += ` ${a.nag}`;
      if (a?.comment) out += ` {${a.comment.replace(/[{}]/g, '')}}`;
    }
    out += ' ';
  });
  out += headers?.Result || '*';
  return `${tags}\n\n${out.trim()}\n`;
}

/** Captures available to `color` with a 2-ply static exchange check. Returns max material the opponent nets. */
export function bestCaptureGain(fen) {
  // side to move captures; we return the best net material gain for the side to move
  // considering the opponent's best single recapture.
  const c = new Chess(fen);
  const stm = c.turn();
  const before = materialDiff(fen, stm);
  let best = 0;
  for (const m of c.moves({ verbose: true })) {
    if (!m.captured) continue;
    c.move(m);
    const afterCap = c.fen();
    let worstForUs = materialDiff(afterCap, stm);
    for (const r of c.moves({ verbose: true })) {
      if (!r.captured) continue;
      c.move(r);
      worstForUs = Math.min(worstForUs, materialDiff(c.fen(), stm));
      c.undo();
    }
    c.undo();
    best = Math.max(best, worstForUs - before);
  }
  return best;
}

/** Play up to n plies of a UCI pv from fen, returning the list of fens reached. */
export function playPv(fen, pv, n) {
  const c = new Chess(fen);
  const fens = [];
  for (const u of pv.slice(0, n)) {
    try { c.move(uciToMove(u)); fens.push(c.fen()); } catch { break; }
  }
  return fens;
}
