// Full-game analysis: evaluates every position, classifies every move,
// computes accuracy, ACPL, estimated rating, phases, key moments and error tags.
import { Chess, winChance, toWhite, evalToCp, materialDiff, phaseOf, playPv, bestCaptureGain, uciToSan, pvToSan } from './chessutil.js';
import { classifyMove, moveAccuracy, gameAccuracy, estimateRating, BAD_CLASSES } from './classify.js';
import { DEPTHS } from './engine.js';
import { loadOpenings, lookup } from './openings.js';

export const ANALYSIS_VERSION = 4;

async function evalPosition(engine, fen, depth, cache) {
  if (cache.has(fen)) return cache.get(fen);
  const c = new Chess(fen);
  const turn = c.turn();
  const legal = c.moves().length;
  let res;
  if (c.isCheckmate()) res = { terminal: 'mate', legal: 0, lines: [{ ev: { mate: 0, sign: turn === 'w' ? -1 : 1 }, win: turn === 'w' ? 0 : 100, pv: [] }] };
  else if (c.isStalemate() || c.isInsufficientMaterial() || c.isThreefoldRepetition()) res = { terminal: 'draw', legal, lines: [{ ev: { cp: 0 }, win: 50, pv: [] }] };
  else {
    const r = await engine.analyse(fen, { depth, multipv: Math.min(2, legal) });
    const lines = r.lines.map(l => { const ev = toWhite(l.score, turn); return { ev, win: winChance(ev), pv: l.pv }; });
    if (!lines.length) lines.push({ ev: { cp: 0 }, win: 50, pv: r.bestmove ? [r.bestmove] : [] });
    res = { legal, lines, best: r.bestmove };
  }
  cache.set(fen, res);
  return res;
}

const povWin = (w, color) => (color === 'w' ? w : 100 - w);

/**
 * game: result of parsePgn/buildGame. Returns an analysis object.
 * onProgress(done, total) is called after every position.
 */
export async function analyzeGame(game, engine, settings, { onProgress, signal } = {}) {
  await loadOpenings();
  const depth = DEPTHS[settings.engineDepth] || DEPTHS.normal;
  const fens = [game.startFen, ...game.plies.map(p => p.fenAfter)];
  const cache = new Map();
  const evals = [];
  await engine.newGame();
  for (let i = 0; i < fens.length; i++) {
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
    evals.push(await evalPosition(engine, fens[i], depth, cache));
    onProgress?.(i + 1, fens.length);
  }

  const wins = evals.map(e => e.lines[0].win);
  let inBook = true;
  const plies = game.plies.map((p, i) => {
    const r = enrichPly(p, evals[i], evals[i + 1], game.plies[i - 1], inBook, settings, i);
    if (!r.book) inBook = false;
    return r;
  });
  plies.forEach((p, i) => finalizePly(p, plies[i - 1], game, settings));
  return summarize(game, plies, wins, depth);
}

export { evalPosition };

/** Attach engine data to one ply. before/after = evalPosition results. */
export function enrichPly(p, before, after, prev, inBook, settings, i) {
    const color = p.color;
    const winBefore = povWin(before.lines[0].win, color);
    const winAfter = povWin(after.lines[0].win, color);
    const bestUci = before.lines[0].pv[0] || before.best;
    const isBest = bestUci === p.uci;
    const second = before.lines[1];
    const winSecond = second ? povWin(second.win, color) : null;

    const book = inBook ? lookup(p.fenAfter) : null;

    // sacrifice detection: material is given up and not regained within the engine line,
    // or the moved piece is left en prise to a favourable capture.
    const matBefore = materialDiff(p.fenBefore, color);
    const pvAfter = after.lines[0].pv || [];
    const line = playPv(p.fenAfter, pvAfter, 4);
    const afterReplyAndMine = line[1] ?? line[0] ?? p.fenAfter;
    const pvSac = matBefore - materialDiff(afterReplyAndMine, color) >= settings.brilliantMinSac;
    const enPrise = after.terminal ? 0 : bestCaptureGain(p.fenAfter);
    const capturedValue = p.captured ? { p: 1, n: 3, b: 3, r: 5, q: 9 }[p.captured] : 0;
    const sacrifice = (pvSac || enPrise - capturedValue >= settings.brilliantMinSac) && !p.promotion;

    const isRecapture = !!(prev && prev.captured && p.captured && prev.to === p.to);

    const bestEv = before.lines[0].ev;
    const bestWasMate = bestEv.mate != null && (color === 'w' ? bestEv.mate > 0 : bestEv.mate < 0);
    const afterEv = after.lines[0].ev;
    const playedKeepsMate = after.terminal === 'mate' || (afterEv.mate != null && (color === 'w' ? afterEv.mate > 0 : afterEv.mate < 0));

    return {
      ...p,
      evalBefore: bestEv,
      evalAfter: afterEv,
      winBefore, winAfter, winSecond,
      whiteWin: after.lines[0].win,
      best: bestUci,
      bestSan: uciToSan(p.fenBefore, bestUci),
      bestLine: pvToSan(p.fenBefore, before.lines[0].pv, 10),
      secondSan: second ? uciToSan(p.fenBefore, second.pv[0]) : null,
      replyLine: pvToSan(p.fenAfter, pvAfter, 8),
      legalCount: before.legal,
      isBest, sacrifice, isRecapture,
      book: book ? { eco: book.eco, name: book.name } : null,
      bestWasMate, playedKeepsMate,
      phase: phaseOf(p.fenBefore, i + 1),
      cpLoss: Math.max(0, color === 'w' ? evalToCp(bestEv) - evalToCp(afterEv) : evalToCp(afterEv) - evalToCp(bestEv)),
    };
}

/** Classify an enriched ply (needs the previous enriched ply for "miss"). */
export function finalizePly(p, prevPly, game, settings) {
    const prevLoss = prevPly ? prevPly.loss : null;
    const { cls, loss } = classifyMove({
      legalCount: p.legalCount, isBook: !!p.book, played: p.uci, best: p.best, isBest: p.isBest,
      winBefore: p.winBefore, winAfter: p.winAfter, winSecond: p.winSecond,
      sacrifice: p.sacrifice, isRecapture: p.isRecapture, oppPrevLoss: prevLoss,
      bestWasMate: p.bestWasMate, playedKeepsMate: p.playedKeepsMate,
    }, settings);
    p.cls = cls;
    p.loss = loss;
    p.accuracy = cls === 'book' || cls === 'forced' ? null : moveAccuracy(p.winBefore, p.winAfter);
    p.tags = errorTags(p, game);
    p.explanation = explain(p);
    return p;
}

/** Summary per colour + key moments. wins = white win chance per position (plies+1). */
export function summarize(game, plies, wins, depth) {
  const acc = gameAccuracy(wins, plies);
  const summary = {};
  for (const color of ['w', 'b']) {
    const mine = plies.filter(p => p.color === color);
    const counted = mine.filter(p => p.cls !== 'book' && p.cls !== 'forced');
    const acpl = counted.length ? counted.reduce((a, p) => a + Math.min(p.cpLoss, 1000), 0) / counted.length : null;
    const counts = {};
    for (const p of mine) counts[p.cls] = (counts[p.cls] || 0) + 1;
    const phases = {};
    for (const ph of ['opening', 'middlegame', 'endgame']) {
      const pm = counted.filter(p => p.phase === ph && p.accuracy != null);
      phases[ph] = pm.length ? pm.reduce((a, p) => a + p.accuracy, 0) / pm.length : null;
    }
    const times = mine.map(p => p.timeSpent).filter(t => t != null);
    summary[color] = {
      accuracy: acc[color],
      acpl,
      counts,
      phases,
      estRating: estimateRating(acpl, acc[color], mine.length),
      avgTime: times.length ? times.reduce((a, b) => a + b, 0) / times.length : null,
      moves: mine.length,
    };
  }

  // key moments: biggest swings in white win chance
  const swings = plies.map((p, i) => ({ i, swing: Math.abs(p.whiteWin - (i === 0 ? wins[0] : plies[i - 1].whiteWin)) }))
    .sort((a, b) => b.swing - a.swing).slice(0, 3).filter(x => x.swing >= 8).map(x => x.i).sort((a, b) => a - b);

  const lastBook = [...plies].reverse().find(p => p.book);
  return {
    version: ANALYSIS_VERSION,
    depth,
    engine: 'Stockfish 19 lite',
    date: Date.now(),
    startFen: game.startFen,
    startWin: wins[0],
    plies,
    summary,
    keyMoments: swings,
    opening: lastBook?.book || null,
    terminal: game.terminal,
  };
}

/** Tags used for the "typical error patterns" statistics. */
function errorTags(p, game) {
  if (!BAD_CLASSES.includes(p.cls)) return [];
  const tags = [];
  const afterEv = p.evalAfter;
  const opp = p.color === 'w' ? 'b' : 'w';
  if (afterEv.mate != null && (opp === 'w' ? afterEv.mate > 0 : afterEv.mate < 0)) tags.push('allowedMate');
  if (p.bestWasMate && !p.playedKeepsMate) tags.push('missedMate');
  const gain = bestCaptureGain(p.fenAfter);
  if (gain >= 2) tags.push('hangingPiece');
  if (p.cls === 'miss') tags.push('missedTactic');
  if (p.phase === 'endgame') tags.push('endgameError');
  if (p.phase === 'opening') tags.push('openingError');
  const tc = game.timeControl;
  if (p.clock != null && tc && !tc.daily && (p.clock < 10 || p.clock < tc.base * 0.1)) tags.push('timeTrouble');
  if (p.timeSpent != null && p.timeSpent < 2 && tc && !tc.daily) tags.push('rushed');
  return tags;
}

/** Structured explanation; the UI turns it into localised text. */
function explain(p) {
  const e = { cls: p.cls, best: p.bestSan, bestEval: p.evalBefore, isBest: p.isBest };
  if (p.tags.includes('allowedMate')) e.reason = 'allowsMate';
  else if (p.tags.includes('missedMate')) e.reason = 'missedMate';
  else if (p.tags.includes('hangingPiece')) e.reason = 'hangsMaterial';
  else if (p.cls === 'miss') e.reason = 'missedChance';
  else if (p.cls === 'brilliant') e.reason = 'sacrifice';
  else if (p.cls === 'great') e.reason = 'onlyMove';
  else if (p.cls === 'book') e.reason = 'book';
  else if (p.cls === 'forced') e.reason = 'forced';
  e.reply = p.replyLine?.[0] || null;
  if (p.evalAfter?.mate) e.mateIn = Math.abs(p.evalAfter.mate);
  return e;
}
