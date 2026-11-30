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

  const nearBest = ctx.isBest || loss <= 0.5;
  if (nearBest || loss <= th.excellent) {
    // Brilliant: a sound sacrifice, not already completely winning, not a simple recapture.
    if (ctx.sacrifice && !ctx.isRecapture && ctx.winBefore < 95 && ctx.winAfter >= 45 && loss <= th.excellent) {
      return { cls: 'brilliant', loss };
    }
    if (nearBest) {
      // Great: the only move that keeps the evaluation (big gap to the second best),
      // or the move that punishes the opponent's mistake.
      if (ctx.winSecond != null && !ctx.isRecapture && ctx.winAfter >= 40 && ctx.winBefore < 90 &&
          (ctx.winBefore - ctx.winSecond) >= settings.greatGap) {
        return { cls: 'great', loss };
      }
      return { cls: 'best', loss };
    }
    return { cls: 'excellent', loss };
  }
  if (loss <= th.good) return { cls: 'good', loss };

  let cls = loss <= th.inaccuracy ? 'inaccuracy' : loss <= th.mistake ? 'mistake' : 'blunder';
  // Miss: the opponent just made a mistake and we failed to exploit it, but our
  // position is still fine afterwards (if it became bad, it stays a mistake/blunder).
  const missedMate = ctx.bestWasMate && !ctx.playedKeepsMate && ctx.winAfter >= 50;
  if ((ctx.oppPrevLoss != null && ctx.oppPrevLoss >= th.inaccuracy && ctx.winAfter >= 40 && cls !== 'inaccuracy') ||
      (missedMate && cls !== 'inaccuracy')) {
    cls = 'miss';
  }
  return { cls, loss };
}

/**
 * Per-move accuracy from win-chance loss. Shape of the open lichess formula, with decay and
 * offset fitted to chess.com's published accuracies (see WIN_K in chessutil.js).
 */
export function moveAccuracy(winBefore, winAfter) {
  const diff = Math.max(0, winBefore - winAfter);
  // offset +4.5: zero mean bias against chess.com with the "normal" preset (+3 → -2.8, +6 → +3.2)
  const raw = 103.1668100711649 * Math.exp(-0.06 * diff) - 3.166924740191411 + 4.5;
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

/**
 * Rough "game rating" estimate from average centipawn loss and accuracy.
 * This is a heuristic fit; chess.com's own Game Rating formula is not public.
 */
export function estimateRating(acpl, accuracy, moves, ownRating) {
  if (acpl == null || accuracy == null) return null;
  const fromAcpl = 3000 * Math.exp(-0.016 * acpl);          // 10 ~ 2550, 30 ~ 1850, 60 ~ 1150
  const fromAcc = 100 + Math.max(0, accuracy - 40) * 40;    // 70% ~ 1300, 85% ~ 1900, 95% ~ 2300
  let est = 0.6 * fromAcpl + 0.4 * fromAcc;
  // A single game says little: anchor on the player's real rating when known
  // (keeps a 300-rated player's good game from being reported as 2400).
  if (ownRating > 0) est = 0.55 * est + 0.45 * ownRating;
  else if (moves < 15) est = 0.6 * est + 0.4 * 1500;       // short games: pull toward the middle
  return Math.round(Math.max(100, Math.min(3200, est)) / 25) * 25;
}
