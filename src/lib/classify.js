// Move classification modelled on chess.com's "expected points" system.
// chess.com does not publish its exact rules; this is an approximation:
//   expected-points loss = drop in the mover's win chance (0..100) caused by the move.

export const CLASSES = {
  brilliant:  { color: '#1fb3a5', nag: '$3', good: true },
  great:      { color: '#5b8dc2', nag: '$1', good: true },
  best:       { color: '#76ad3a', nag: '',   good: true },
  excellent:  { color: '#8cbc4c', nag: '',   good: true },
  good:       { color: '#93a983', nag: '',   good: true },
  book:       { color: '#b08c67', nag: '',   good: true },
  forced:     { color: '#8d98a2', nag: '',   good: true },
  inaccuracy: { color: '#efb526', nag: '$6', good: false },
  mistake:    { color: '#f28a33', nag: '$2', good: false },
  miss:       { color: '#ec6556', nag: '$2', good: false },
  blunder:    { color: '#dc3a2f', nag: '$4', good: false },
};

export const CLASS_ORDER = ['brilliant', 'great', 'best', 'excellent', 'good', 'book', 'forced', 'inaccuracy', 'mistake', 'miss', 'blunder'];
export const BAD_CLASSES = ['inaccuracy', 'mistake', 'miss', 'blunder'];

/** Plain-text symbol (used in exported text / PGN comments). */
export function badgeText(cls) {
  return { brilliant: '!!', great: '!', best: '★', excellent: '✓', good: '✓', book: '≡', forced: '→', inaccuracy: '?!', mistake: '?', miss: '✗', blunder: '??' }[cls] || '';
}

// Hand-drawn white glyphs in a 100x100 box (circle centre 50,50).
const TXT = (s, size = 50) =>
  `<text x="50" y="52" text-anchor="middle" dominant-baseline="central" font-family="'Segoe UI',system-ui,sans-serif" font-weight="900" font-size="${size}" letter-spacing="-3" fill="#fff">${s}</text>`;
const GLYPHS = {
  brilliant: TXT('!!', 50),
  great: TXT('!', 56),
  best: '<path d="M50 25 L56.8 42.7 L75.7 43.7 L60.9 55.6 L65.9 73.8 L50 63.5 L34.1 73.8 L39.1 55.6 L24.3 43.7 L43.2 42.7 Z" fill="#fff"/>',
  excellent: '<path d="M27 47 h10 v27 h-10 z M41 47 l9.5 -17 c2.6 -4.6 9.6 -2.6 8.9 2.7 l-1.5 10.3 h12.4 c4.4 0 7.4 4.2 6.3 8.3 l-4.2 16.3 c-.8 3 -3.4 5.4 -6.6 5.4 h-24.8 z" fill="#fff"/>',
  good: '<path d="M28 51 L43 65 L72 35" fill="none" stroke="#fff" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/>',
  book: '<path d="M23 33 c9 -3 19 -2 25 3 v34 c-6 -5 -16 -6 -25 -3 z M77 33 c-9 -3 -19 -2 -25 3 v34 c6 -5 16 -6 25 -3 z" fill="#fff"/>',
  forced: '<path d="M27 50 h40 M53 35 l15 15 l-15 15" fill="none" stroke="#fff" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>',
  inaccuracy: TXT('?!', 46),
  mistake: TXT('?', 56),
  miss: '<path d="M35 35 L65 65 M65 35 L35 65" fill="none" stroke="#fff" stroke-width="11" stroke-linecap="round"/>',
  blunder: TXT('??', 46),
};

/** Inner SVG for a classification icon (100x100 user space): coloured disc + white glyph. */
export function iconInner(cls) {
  const c = CLASSES[cls];
  if (!c) return '';
  return `<circle cx="50" cy="50" r="47" fill="${c.color}"/>` +
    `<path d="M10 42 A40 40 0 0 1 90 42 A50 30 0 0 0 10 42 Z" fill="#fff" opacity=".14"/>` +
    `<circle cx="50" cy="50" r="47" fill="none" stroke="rgba(0,0,0,.22)" stroke-width="3"/>` + GLYPHS[cls];
}

/** Standalone <svg> icon for HTML (move list chips, chess.com overlay). */
export function iconSvg(cls) {
  return CLASSES[cls] ? `<svg viewBox="0 0 100 100" aria-hidden="true">${iconInner(cls)}</svg>` : '';
}

/** Badge for chessground customSvg: sits on the top-right corner of the square (square = 100x100). */
export function badgeSvg(cls) {
  if (!CLASSES[cls]) return '';
  return `<g transform="translate(60 -8) scale(.48)"><circle cx="50" cy="54" r="47" fill="rgba(0,0,0,.25)"/>${iconInner(cls)}</g>`;
}

/**
 * ctx = {
 *   legalCount, isBook, played, best, isBest,
 *   winBefore, winAfter (mover POV, 0..100), winSecond (mover POV after 2nd best line or null),
 *   sacrifice (bool), isRecapture (bool), oppPrevLoss (number|null),
 *   bestWasMate (bool), playedKeepsMate (bool)
 * }
 */
export function classifyMove(ctx, settings) {
  const th = settings.thresholds;
  const loss = Math.max(0, ctx.winBefore - ctx.winAfter);

  if (ctx.legalCount === 1) return { cls: 'forced', loss };
  if (ctx.isBook) return { cls: 'book', loss };

  // The rules below were fitted to 190 moves of real chess.com Game Reviews
  // (exact class 62 %, at most one class off 89 %; see tools/calibration/).

  // Missed a short mate (mate in 1-2 on the board): a Miss even if the move still wins or
  // mates more slowly (e.g. Ra6 instead of Qa6#, or a mate in 5 instead of mate in 1).
  if (ctx.bestMateIn != null && ctx.bestMateIn <= 2 && !ctx.isBest &&
      (ctx.afterMateIn == null || ctx.afterMateIn >= ctx.bestMateIn + 1)) {
    return { cls: 'miss', loss };
  }

  let cls;
  // Brilliant: a sound sacrifice, not already completely winning, not a simple recapture.
  if (ctx.sacrifice && !ctx.isRecapture && ctx.winBefore < 95 && ctx.winAfter >= 45 && loss <= th.excellent) {
    return { cls: 'brilliant', loss };
  }
  if (ctx.isBest) {
    // Great: the only move that keeps the evaluation (big gap to the second best).
    if (ctx.winSecond != null && !ctx.isRecapture && ctx.winAfter >= 40 && ctx.winBefore < 90 &&
        (ctx.winBefore - ctx.winSecond) >= settings.greatGap) return { cls: 'great', loss };
    cls = 'best';   // "Best" = exactly the engine's move; equally good alternatives are "Excellent"
  } else if (loss <= th.excellent) cls = 'excellent';
  else if (loss <= th.good) cls = 'good';
  else if (loss <= th.inaccuracy) cls = 'inaccuracy';
  else if (loss <= th.mistake) cls = 'mistake';
  else cls = 'blunder';

  // Allowing a forced mate is at least a Mistake, even in an already lost position.
  if (ctx.allowsMate && ['best', 'excellent', 'good', 'inaccuracy'].includes(cls)) cls = 'mistake';

  // Miss: the opponent's previous move was an error and this move does not exploit it,
  // while the position is still fine afterwards.
  if (ctx.oppPrevLoss != null && ctx.oppPrevLoss >= 5 && ['inaccuracy', 'mistake', 'blunder'].includes(cls) &&
      ctx.winAfter >= 40 && !ctx.allowsMate) cls = 'miss';
  return { cls, loss };
}

/**
 * Per-move accuracy from win-chance loss. Shape of the open lichess formula, with decay and
 * offset fitted to chess.com's published accuracies (see WIN_K in chessutil.js).
 */
export function moveAccuracy(winBefore, winAfter) {
  const diff = Math.max(0, winBefore - winAfter);
  // decay 0.08 / offset +8: best fit to 44 chess.com accuracies with the "normal" preset
  // (mean absolute error 5.9 points, no bias; lichess original: 0.0435 / +1)
  const raw = 103.1668100711649 * Math.exp(-0.08 * diff) - 3.166924740191411 + 8;
  return Math.max(0, Math.min(100, raw));
}

function stdDev(arr) {
  const m = arr.reduce((a, b) => a + b, 0) / arr.length;
  return Math.sqrt(arr.reduce((a, b) => a + (b - m) ** 2, 0) / arr.length);
}

/**
 * Game accuracy per colour, lichess style: mean of the volatility-weighted mean and the
 * harmonic mean of per-move accuracies. `wins` = white win chance after each ply, starting
 * with the initial position (length = plies + 1).
 */
export function gameAccuracy(wins, plies, startColor = 'w') {
  const n = plies.length;
  if (!n) return { w: null, b: null };
  const windowSize = Math.max(2, Math.min(8, Math.floor(n / 10)));
  const windows = [];
  for (let i = 0; i < n; i++) {
    const start = Math.max(0, Math.min(i + 1 - windowSize, wins.length - windowSize));
    windows.push(wins.slice(Math.max(0, start), Math.max(0, start) + windowSize));
  }
  const weights = windows.map(w => Math.max(0.5, Math.min(12, stdDev(w))));
  const res = {};
  for (const color of ['w', 'b']) {
    let wsum = 0, wtot = 0, hsum = 0, hcount = 0;
    plies.forEach((p, i) => {
      if (p.color !== color || p.accuracy == null) return;
      const acc = p.accuracy;
      wsum += acc * weights[i]; wtot += weights[i];
      hsum += 1 / Math.max(acc, 1); hcount++;
    });
    res[color] = hcount ? (wsum / wtot + hcount / hsum) / 2 : null;
  }
  void startColor;
  return res;
}

/** Default Game-Rating model, fitted to chess.com reviews; refined by auto-calibration. */
export const DEFAULT_GR_MODEL = { a: 10, W: 635, L: 120, n: 0 };

/**
 * "Game rating" estimate. chess.com's formula is not public; its Game Ratings depend strongly on
 * the result (winners ~+600, losers ~-120 around their rating at similar accuracy) and on accuracy.
 * Model: rating + a * (accuracy - 75) + (win ? W : loss ? -L : 0). The parameters are refined from
 * every chess.com review the user opens (see calibration.js).
 */
export function estimateRating(acpl, accuracy, moves, ownRating, result, model = DEFAULT_GR_MODEL) {
  if (accuracy == null) return null;
  model = model || DEFAULT_GR_MODEL;
  let est;
  if (ownRating > 0) {
    est = ownRating + model.a * (accuracy - 75) + (result === 'win' ? model.W : result === 'loss' ? -model.L : 0);
  } else {
    // no rating known (PGN import / local game): accuracy/ACPL heuristic
    const fromAcpl = 3000 * Math.exp(-0.016 * (acpl ?? 60));
    const fromAcc = 100 + Math.max(0, accuracy - 40) * 40;
    est = 0.6 * fromAcpl + 0.4 * fromAcc;
    if (moves < 15) est = 0.6 * est + 0.4 * 1500;
  }
  return Math.round(Math.max(100, Math.min(3200, est)) / 50) * 50;   // chess.com shows steps of 50
}
