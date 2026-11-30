// Move classification modelled on chess.com's "expected points" system.
// chess.com does not publish its exact rules; this is an approximation:
//   expected-points loss = drop in the mover's win chance (0..100) caused by the move.

export const CLASSES = {
  brilliant:  { symbol: '!!', color: '#1baca6', nag: '$3', good: true },
  great:      { symbol: '!',  color: '#5c8bb0', nag: '$1', good: true },
  best:       { symbol: '★',  color: '#81b64c', nag: '',   good: true },
  excellent:  { symbol: '👍', color: '#81b64c', nag: '',   good: true, glyph: 'E' },
  good:       { symbol: '✓',  color: '#77915f', nag: '',   good: true },
  book:       { symbol: '📖', color: '#a88865', nag: '',   good: true, glyph: 'B' },
  forced:     { symbol: '→',  color: '#97a2ab', nag: '',   good: true },
  inaccuracy: { symbol: '?!', color: '#f7c631', nag: '$6', good: false },
  mistake:    { symbol: '?',  color: '#ffa459', nag: '$2', good: false },
  miss:       { symbol: '✗',  color: '#ff7769', nag: '$2', good: false },
  blunder:    { symbol: '??', color: '#fa412d', nag: '$4', good: false },
};

export const CLASS_ORDER = ['brilliant', 'great', 'best', 'excellent', 'good', 'book', 'forced', 'inaccuracy', 'mistake', 'miss', 'blunder'];
export const BAD_CLASSES = ['inaccuracy', 'mistake', 'miss', 'blunder'];

/** Short text used inside board badges (emoji don't render well in SVG). */
export function badgeText(cls) {
  return { brilliant: '!!', great: '!', best: '★', excellent: '✓', good: '✓', book: 'B', forced: '→', inaccuracy: '?!', mistake: '?', miss: '✗', blunder: '??' }[cls] || '';
}

/** SVG badge (100x100 coordinate space, placed on the top-right corner of a square). */
export function badgeSvg(cls, size = 42) {
  const c = CLASSES[cls];
  if (!c) return '';
  const t = badgeText(cls);
  const fs = t.length > 1 ? 24 : 30;
  const x = 100 - size / 2 - 2, y = size / 2 + 2;
  return `<g><circle cx="${x}" cy="${y}" r="${size / 2}" fill="${c.color}" stroke="#fff" stroke-width="4"/>` +
    `<text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="central" font-family="system-ui,Segoe UI,sans-serif" font-weight="800" font-size="${fs}" fill="#fff">${t}</text></g>`;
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

/** Per-move accuracy from win-chance loss (lichess formula, open source). */
export function moveAccuracy(winBefore, winAfter) {
  const diff = Math.max(0, winBefore - winAfter);
  const raw = 103.1668100711649 * Math.exp(-0.04354415386753951 * diff) - 3.166924740191411 + 1;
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
export function estimateRating(acpl, accuracy, moves) {
  if (acpl == null || accuracy == null) return null;
  const fromAcpl = 3000 * Math.exp(-0.016 * acpl);          // 10 ~ 2550, 30 ~ 1850, 60 ~ 1150
  const fromAcc = 100 + Math.max(0, accuracy - 40) * 40;    // 70% ~ 1300, 85% ~ 1900, 95% ~ 2300
  let est = 0.6 * fromAcpl + 0.4 * fromAcc;
  if (moves < 15) est = 0.6 * est + 0.4 * 1500; // short games: pull toward the middle
  return Math.round(Math.max(100, Math.min(3200, est)) / 25) * 25;
}
