// Auto-calibration against chess.com Game Reviews.
// When the user opens a chess.com review of a finished game, the content script reads its
// summary (accuracy, game rating, class counts). We store it, show it next to our own numbers,
// and refit the Game-Rating model  rating + a*(acc-75) + W*win - L*loss  by ridge regression
// (prior = DEFAULT_GR_MODEL, so a handful of reviews cannot pull it to extremes).
import { db, cacheGet, cacheSet, getSettings, setSettings } from './storage.js';
import { DEFAULT_GR_MODEL } from './classify.js';
import { resultFor } from './analyzer.js';

export const reviewKey = id => `ccreview:${id}`;

export async function getReview(id) { return cacheGet(reviewKey(id)); }

export async function saveReview(id, review) {
  await cacheSet(reviewKey(id), { ...review, time: Date.now() });
  return refitModel();
}

async function allReviews() {
  return (await db.all('cache')).filter(e => e.key.startsWith('ccreview:')).map(e => ({ id: e.key.slice(9), ...e.value }));
}

/** Solve a 3x3 linear system (Gauss-Jordan). */
function solve3(A, b) {
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < 3; c++) {
    let p = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-9) return null;
    for (let r = 0; r < 3; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k < 4; k++) M[r][k] -= f * M[c][k];
    }
  }
  return [0, 1, 2].map(i => M[i][3] / M[i][i]);
}

/** Pair stored reviews with our analyses and refit the Game-Rating model. */
export async function refitModel() {
  const samples = [];
  for (const r of await allReviews()) {
    const a = await db.get('analyses', r.id);
    if (!a?.summary) continue;
    for (const c of ['w', 'b']) {
      const rating = +(a.headers?.[c === 'w' ? 'WhiteElo' : 'BlackElo']) || 0;
      const gr = r[c]?.gameRating, acc = a.summary[c]?.accuracy;
      const res = resultFor(a.headers?.Result, c);
      if (!rating || gr == null || acc == null || !res) continue;
      samples.push({ y: gr - rating, x: [acc - 75, res === 'win' ? 1 : 0, res === 'loss' ? -1 : 0] });
    }
  }
  const p0 = [DEFAULT_GR_MODEL.a, DEFAULT_GR_MODEL.W, DEFAULT_GR_MODEL.L];
  const lambda = 2;                      // prior worth ~2 games
  const scale = [100, 1, 1];             // accuracy spreads ~10 points
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], b = [0, 0, 0];
  for (const s of samples) for (let i = 0; i < 3; i++) { b[i] += s.x[i] * s.y; for (let j = 0; j < 3; j++) A[i][j] += s.x[i] * s.x[j]; }
  for (let i = 0; i < 3; i++) { A[i][i] += lambda * scale[i]; b[i] += lambda * scale[i] * p0[i]; }
  const th = solve3(A, b) || p0;
  const model = { a: clampN(th[0], 0, 60), W: clampN(th[1], 0, 1500), L: clampN(th[2], -300, 1200), n: samples.length };
  await setSettings({ grModel: model });
  return model;
}

const clampN = (v, lo, hi) => Math.round(Math.max(lo, Math.min(hi, v)) * 10) / 10;

export async function calibrationStatus() {
  const st = await getSettings();
  const reviews = await allReviews();
  return { model: st.grModel || DEFAULT_GR_MODEL, reviews: reviews.length };
}
