// Aggregations over many games (records from chesscom.gamesFor + analyses).
import { mean, groupBy } from './util.js';
import { family } from './openings.js';
import { BAD_CLASSES } from './classify.js';
import { Chess } from './chessutil.js';

export function filterGames(games, f = {}) {
  const now = Date.now();
  return games.filter(g =>
    (!f.timeClass || f.timeClass === 'all' || g.timeClass === f.timeClass) &&
    (!f.color || f.color === 'all' || g.userColor === f.color) &&
    (!f.rated || f.rated === 'all' || (f.rated === 'rated') === g.rated) &&
    (!f.result || f.result === 'all' || g.result === f.result) &&
    (!f.days || f.days === 'all' || g.endTime >= now - f.days * 86400000) &&
    (!f.opponent || (g.opponent || '').toLowerCase().includes(f.opponent.toLowerCase())) &&
    (!f.opening || (g.ecoName || '').toLowerCase().includes(f.opening.toLowerCase())) &&
    (!f.analyzed || f.analyzed === 'all' || (f.analyzed === 'yes') === !!f._analyzedIds?.has(g.id)));
}

export function wdl(games) {
  const r = { w: 0, d: 0, l: 0, n: games.length };
  for (const g of games) { if (g.result === 'win') r.w++; else if (g.result === 'draw') r.d++; else if (g.result === 'loss') r.l++; }
  r.score = r.n ? ((r.w + r.d / 2) / r.n) * 100 : null;
  return r;
}

export function myAccuracy(g, a) {
  return a?.summary?.[g.userColor]?.accuracy ?? g.ccAccuracy?.[g.userColor] ?? null;
}

export function ratingHistory(games) {
  const byTc = groupBy(games.filter(g => g.myRating && g.rated), g => g.timeClass);
  const out = {};
  for (const [tc, list] of byTc) out[tc] = list.slice().sort((a, b) => a.endTime - b.endTime).map(g => ({ x: g.endTime, y: g.myRating, id: g.id }));
  return out;
}

export function openingStats(games, analyses) {
  const out = { w: [], b: [] };
  for (const color of ['w', 'b']) {
    const list = games.filter(g => g.userColor === color && g.ecoName);
    const groups = groupBy(list, g => family(g.ecoName));
    for (const [name, gs] of groups) {
      const accs = gs.map(g => myAccuracy(g, analyses.get(g.id))).filter(v => v != null);
      out[color].push({ name, ...wdl(gs), accuracy: mean(accs), games: gs });
    }
    out[color].sort((a, b) => b.n - a.n);
  }
  return out;
}

/** Opening tree of the first `depth` plies: nested {san, n, w, d, l, children}. */
export function openingTree(games, color, depth = 8) {
  const root = { san: '', n: 0, w: 0, d: 0, l: 0, children: new Map() };
  for (const g of games) {
    if (g.userColor !== color || !g.pgn) continue;
    const moves = sanList(g.pgn, depth);
    let node = root;
    add(node, g);
    for (const san of moves) {
      if (!node.children.has(san)) node.children.set(san, { san, n: 0, w: 0, d: 0, l: 0, children: new Map() });
      node = node.children.get(san);
      add(node, g);
    }
  }
  return root;
  function add(n, g) { n.n++; if (g.result === 'win') n.w++; else if (g.result === 'draw') n.d++; else n.l++; }
}

const sanCache = new Map();
export function sanList(pgn, depth) {
  const key = pgn.length + ':' + pgn.slice(-80) + ':' + depth;
  if (sanCache.has(key)) return sanCache.get(key);
  // fast path: strip headers/comments and read SAN tokens
  const body = pgn.replace(/^\s*\[[^\]]*\]\s*$/gm, '').replace(/\{[^}]*\}/g, '').replace(/\$\d+/g, '');
  const toks = body.split(/\s+/).filter(t => t && !/^\d+\.+$/.test(t) && !/^\d+\.\.\.$/.test(t) && !['1-0', '0-1', '1/2-1/2', '*'].includes(t))
    .map(t => t.replace(/^\d+\.+/, '')).filter(Boolean).slice(0, depth);
  sanCache.set(key, toks);
  return toks;
}

export function resultReasons(games) {
  const wins = new Map(), losses = new Map(), draws = new Map();
  for (const g of games) {
    const m = g.result === 'win' ? wins : g.result === 'loss' ? losses : draws;
    m.set(g.reason || 'other', (m.get(g.reason || 'other') || 0) + 1);
  }
  return { wins, losses, draws };
}

export function byWeekdayHour(games) {
  const wd = Array.from({ length: 7 }, () => ({ n: 0, s: 0 }));
  const hr = Array.from({ length: 24 }, () => ({ n: 0, s: 0 }));
  for (const g of games) {
    if (!g.endTime) continue;
    const d = new Date(g.endTime);
    const sc = g.result === 'win' ? 1 : g.result === 'draw' ? 0.5 : 0;
    const w = (d.getDay() + 6) % 7; // Monday first
    wd[w].n++; wd[w].s += sc;
    hr[d.getHours()].n++; hr[d.getHours()].s += sc;
  }
  return { wd, hr };
}

export function opponents(games) {
  const groups = groupBy(games.filter(g => g.opponent), g => g.opponent.toLowerCase());
  return [...groups.values()].map(gs => ({ name: gs[0].opponent, ...wdl(gs), last: Math.max(...gs.map(g => g.endTime)), avgOpp: mean(gs.map(g => g.oppRating).filter(Boolean)) }))
    .sort((a, b) => b.n - a.n);
}

/** Aggregates over analysed games: accuracy trend, phases, error tags, class counts, time buckets. */
export function analysisStats(games, analyses) {
  const rows = [];
  const tagCounts = {}, classCounts = {};
  const phaseAcc = { opening: [], middlegame: [], endgame: [] };
  const lossPhase = { opening: 0, middlegame: 0, endgame: 0 };
  const timeBuckets = [[0, 2], [2, 5], [5, 15], [15, 60], [60, Infinity]].map(([lo, hi]) => ({ lo, hi, n: 0, bad: 0, blunders: 0 }));
  let tagGames = 0;
  for (const g of games) {
    const a = analyses.get(g.id);
    if (!a) continue;
    const me = g.userColor;
    if (!me) continue;
    const sm = a.summary[me];
    rows.push({ g, a, accuracy: sm.accuracy, acpl: sm.acpl, est: sm.estRating, x: g.endTime });
    tagGames++;
    for (const [k, v] of Object.entries(sm.counts)) classCounts[k] = (classCounts[k] || 0) + v;
    for (const ph of Object.keys(phaseAcc)) if (sm.phases[ph] != null) phaseAcc[ph].push(sm.phases[ph]);
    let worst = null;
    for (const p of a.plies) {
      if (p.color !== me) continue;
      for (const t of p.tags || []) tagCounts[t] = (tagCounts[t] || 0) + 1;
      if (p.timeSpent != null) {
        const b = timeBuckets.find(b => p.timeSpent >= b.lo && p.timeSpent < b.hi);
        if (b) { b.n++; if (BAD_CLASSES.includes(p.cls)) b.bad++; if (p.cls === 'blunder') b.blunders++; }
      }
      if (BAD_CLASSES.includes(p.cls) && (!worst || p.loss > worst.loss)) worst = p;
    }
    if (g.result === 'loss' && worst) lossPhase[worst.phase]++;
  }
  rows.sort((a, b) => a.x - b.x);
  return {
    rows, tagCounts, classCounts, tagGames,
    phaseAcc: Object.fromEntries(Object.entries(phaseAcc).map(([k, v]) => [k, mean(v)])),
    lossPhase, timeBuckets,
    avgAccuracy: mean(rows.map(r => r.accuracy).filter(v => v != null)),
    avgAcpl: mean(rows.map(r => r.acpl).filter(v => v != null)),
    avgEst: mean(rows.map(r => r.est).filter(v => v != null)),
  };
}

export function rollingMean(points, k = 5) {
  return points.map((p, i) => {
    const win = points.slice(Math.max(0, i - k + 1), i + 1).map(q => q.y).filter(v => v != null);
    return { x: p.x, y: win.length ? win.reduce((a, b) => a + b, 0) / win.length : null };
  });
}

export function records(games, analyses) {
  const rec = {};
  let streak = 0, best = 0, bestEnd = null;
  for (const g of games.slice().sort((a, b) => a.endTime - b.endTime)) {
    if (g.result === 'win') { streak++; if (streak > best) { best = streak; bestEnd = g; } } else streak = 0;
  }
  rec.winStreak = { value: best, game: bestEnd };
  let topAcc = null, topBrill = null, upset = null, fastest = null;
  for (const g of games) {
    const a = analyses.get(g.id);
    if (a && g.userColor) {
      const sm = a.summary[g.userColor];
      if (sm.accuracy != null && sm.moves >= 10 && (!topAcc || sm.accuracy > topAcc.value)) topAcc = { value: sm.accuracy, game: g };
      const br = sm.counts.brilliant || 0;
      if (br && (!topBrill || br > topBrill.value)) topBrill = { value: br, game: g };
    }
    if (g.result === 'win' && g.oppRating && g.myRating) {
      const diff = g.oppRating - g.myRating;
      if (diff > 0 && (!upset || diff > upset.value)) upset = { value: diff, game: g };
    }
    if (g.result === 'win' && g.pgn && ['checkmated', 'resigned'].includes(g.reason)) {
      const n = Math.ceil(sanList(g.pgn, 400).length / 2);
      if (!fastest || n < fastest.value) fastest = { value: n, game: g };
    }
  }
  Object.assign(rec, { topAcc, topBrill, upset, fastest });
  return rec;
}

/** Opening repertoire for the trainer: map EPD -> {mine: Map(uci->count), theirs: Map(uci->count)}. */
export function repertoire(games, color, depth = 14) {
  const map = new Map();
  for (const g of games) {
    if (g.userColor !== color || !g.pgn) continue;
    const c = new Chess();
    for (const san of sanList(g.pgn, depth)) {
      const key = c.fen().split(' ').slice(0, 4).join(' ');
      let m;
      try { m = c.move(san); } catch { break; }
      const uci = m.from + m.to + (m.promotion || '');
      if (!map.has(key)) map.set(key, { mine: new Map(), theirs: new Map() });
      const e = map.get(key);
      const bucket = m.color === color ? e.mine : e.theirs;
      bucket.set(uci, { n: (bucket.get(uci)?.n || 0) + 1, san: m.san });
    }
  }
  return map;
}
