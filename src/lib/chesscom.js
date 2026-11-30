// chess.com Published-Data API (https://www.chess.com/news/view/published-data-api).
// Public, read-only, no login. Only finished games are published there.
import { db, cacheGet, cacheSet } from './storage.js';
import { sleep } from './util.js';

const API = 'https://api.chess.com/pub';

async function getJSON(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    const r = await fetch(url, { headers: { Accept: 'application/json' } });
    if (r.status === 429) { await sleep(1500 * (i + 1)); continue; }
    if (r.status === 404) throw Object.assign(new Error('not found'), { status: 404 });
    if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
    return r.json();
  }
  throw new Error('rate limited');
}

export const normUser = u => String(u || '').trim().toLowerCase();

export async function getProfile(user) {
  const key = `profile:${normUser(user)}`;
  const c = await cacheGet(key, 30 * 60 * 1000);
  if (c) return c;
  const p = await getJSON(`${API}/player/${encodeURIComponent(normUser(user))}`);
  await cacheSet(key, p);
  return p;
}

export async function getStats(user, maxAge = 10 * 60 * 1000) {
  const key = `stats:${normUser(user)}`;
  const c = await cacheGet(key, maxAge);
  if (c) return c;
  const s = await getJSON(`${API}/player/${encodeURIComponent(normUser(user))}/stats`);
  await cacheSet(key, s);
  return s;
}

export async function getArchives(user) {
  const r = await getJSON(`${API}/player/${encodeURIComponent(normUser(user))}/games/archives`);
  return r.archives || [];
}

export function gameIdFromUrl(url) {
  const m = String(url).match(/game\/(live|daily)\/(\d+)/) || String(url).match(/\/(live|daily)\/game\/(\d+)/);
  return m ? `cc-${m[1]}-${m[2]}` : null;
}

/** Normalise a chess.com API game object into our game record. */
export function normalizeGame(g, user) {
  const u = normUser(user);
  const white = { username: g.white.username, rating: g.white.rating, result: g.white.result };
  const black = { username: g.black.username, rating: g.black.rating, result: g.black.result };
  const userColor = normUser(white.username) === u ? 'w' : normUser(black.username) === u ? 'b' : null;
  const me = userColor === 'w' ? white : userColor === 'b' ? black : null;
  const opp = userColor === 'w' ? black : userColor === 'b' ? white : null;
  let result = null;
  if (me) result = me.result === 'win' ? 'win' : DRAW_CODES.has(me.result) ? 'draw' : 'loss';
  const ecoName = g.eco ? cleanEco(g.eco) : null;
  return {
    id: gameIdFromUrl(g.url) || `cc-${g.uuid}`,
    source: 'chess.com',
    url: g.url,
    pgn: g.pgn,
    timeClass: g.time_class,
    timeControl: g.time_control,
    rated: !!g.rated,
    rules: g.rules,
    endTime: (g.end_time || 0) * 1000,
    white, black,
    owner: u,
    userColor,
    opponent: opp?.username || null,
    myRating: me?.rating ?? null,
    oppRating: opp?.rating ?? null,
    result,
    reason: result === 'win' ? opp?.result : me?.result,
    ccAccuracy: g.accuracies ? { w: g.accuracies.white, b: g.accuracies.black } : null,
    ecoName,
    fen: g.fen,
  };
}

/** "https://www.chess.com/openings/Old-Benoni-Defense...3.e4-Bg7" -> "Old Benoni Defense" */
export function cleanEco(url) {
  let s = decodeURIComponent(String(url).split('/').pop());
  s = s.replace(/-?\d*\.\.\..*$/, '').replace(/-?\d+\..*$/, '');
  return s.replace(/-/g, ' ').trim();
}

export const DRAW_CODES = new Set(['agreed', 'repetition', 'stalemate', 'insufficient', '50move', 'timevsinsufficient']);

/**
 * Import games for a user. Months already fully imported (past months) are skipped;
 * the current month is always refreshed. Returns {added, total}.
 */
export async function importGames(user, { months = 6, onProgress } = {}) {
  const u = normUser(user);
  const archives = await getArchives(u);
  const wanted = months === 'all' ? archives : archives.slice(-months);
  const done = new Set((await cacheGet(`months:${u}`)) || []);
  const now = new Date();
  const curKey = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const existing = new Set(await db.keys('games'));
  let added = 0, total = 0;
  for (let i = 0; i < wanted.length; i++) {
    const url = wanted[i];
    const monthKey = url.split('/games/')[1];
    onProgress?.(i, wanted.length, monthKey);
    if (done.has(monthKey) && monthKey !== curKey) continue;
    const r = await getJSON(url);
    const games = (r.games || []).filter(g => g.pgn).map(g => normalizeGame(g, u));
    total += games.length;
    const fresh = games.filter(g => !existing.has(g.id));
    added += fresh.length;
    // keep ownership info if the game was imported via a friend before
    await db.putMany('games', games);
    if (monthKey !== curKey) done.add(monthKey);
  }
  await cacheSet(`months:${u}`, [...done]);
  await cacheSet(`lastImport:${u}`, Date.now());
  onProgress?.(wanted.length, wanted.length, '');
  return { added, total };
}

/** Find a single finished game by its chess.com id via the players' monthly archives. */
export async function findGame(id, usernames) {
  const local = await db.get('games', id);
  if (local) return local;
  const now = new Date();
  for (const u of usernames.filter(Boolean)) {
    for (const back of [0, 1]) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
      const url = `${API}/player/${normUser(u)}/games/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      try {
        const r = await getJSON(url);
        const g = (r.games || []).find(x => gameIdFromUrl(x.url) === id);
        if (g) { const n = normalizeGame(g, u); await db.put('games', n); return n; }
      } catch { /* try next */ }
    }
  }
  return null;
}

export async function gamesFor(user) {
  const u = normUser(user);
  const all = await db.all('games');
  return all.filter(g => normUser(g.white?.username) === u || normUser(g.black?.username) === u)
    .map(g => (g.owner === u ? g : rebase(g, u)))
    .sort((a, b) => b.endTime - a.endTime);
}

/** Re-express a stored game from the point of view of another player. */
function rebase(g, u) {
  const userColor = normUser(g.white?.username) === u ? 'w' : 'b';
  const me = userColor === 'w' ? g.white : g.black;
  const opp = userColor === 'w' ? g.black : g.white;
  const result = me.result === 'win' ? 'win' : DRAW_CODES.has(me.result) ? 'draw' : 'loss';
  return { ...g, owner: u, userColor, opponent: opp.username, myRating: me.rating, oppRating: opp.rating, result, reason: result === 'win' ? opp.result : me.result };
}

// TCN (chess.com's compact move encoding) -> [{from,to,promotion}]
const TCN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!?{~}(^)[_]@#$,./&-*++=';
export function decodeTCN(str) {
  const pieces = 'qnrbkp';
  const out = [];
  for (let i = 0; i + 1 < str.length; i += 2) {
    const a = TCN.indexOf(str[i]);
    let b = TCN.indexOf(str[i + 1]);
    const m = {};
    if (b > 63) {
      m.promotion = pieces[Math.floor((b - 64) / 3)];
      b = a + (a < 16 ? -8 : 8) + ((b - 1) % 3) - 1;
    }
    if (a > 75) continue; // drops (crazyhouse) unsupported
    m.from = TCN[a % 8] + (Math.floor(a / 8) + 1);
    m.to = TCN[b % 8] + (Math.floor(b / 8) + 1);
    out.push(m);
  }
  return out;
}
