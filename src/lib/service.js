// High-level operations: analyse a stored game (with caching), background queue,
// puzzle generation from own mistakes.
import { db, getSettings } from './storage.js';
import { parsePgn, buildGame } from './chessutil.js';
import { analyzeGame, ANALYSIS_VERSION, resultFor } from './analyzer.js';
import { estimateRating } from './classify.js';
import { EnginePool, defaultThreads } from './engine.js';
import { normUser } from './chesscom.js';

let engine = null;
/** Shared pool of parallel engines (size = setting "engines", 0 = auto). */
export async function getEngine() {
  if (!engine) {
    const st = await getSettings();
    engine = new EnginePool(st.engineThreads || defaultThreads(), { hash: 16 });
  }
  return engine;
}

export function parseGameRecord(g) {
  if (g.pgn) return parsePgn(g.pgn);
  return buildGame(g.startFen, g.moves || [], g.headers || {}, g.clocks || []);
}

export async function getAnalysis(id) {
  const a = await db.get('analyses', id);
  if (!a || a.version !== ANALYSIS_VERSION) return null;
  // Game Rating uses the current (auto-calibrated) model, so recompute it on read
  const st = await getSettings();
  for (const c of ['w', 'b']) {
    const s = a.summary?.[c];
    if (!s) continue;
    s.estRating = estimateRating(s.acpl, s.accuracy, s.moves,
      +(a.headers?.[c === 'w' ? 'WhiteElo' : 'BlackElo']) || 0, resultFor(a.headers?.Result, c), st.grModel);
  }
  return a;
}

export async function analyzeRecord(g, { onProgress, signal, force } = {}) {
  if (!force) {
    const a = await getAnalysis(g.id);
    if (a) return a;
  }
  const settings = await getSettings();
  const parsed = parseGameRecord(g);
  const eng = await getEngine();
  const res = await analyzeGame(parsed, eng, settings, { onProgress, signal });
  const record = { id: g.id, ...res, headers: parsed.headers, timeControl: parsed.timeControl };
  await db.put('analyses', record);
  await createPuzzles(g, record);
  return record;
}

/** Turn the owner's mistakes, blunders and misses into training positions. */
async function createPuzzles(g, a) {
  const colors = [];
  const owners = new Set();
  const st = await getSettings();
  for (const u of st.usernames) owners.add(normUser(u));
  if (g.white?.username && owners.has(normUser(g.white.username))) colors.push('w');
  if (g.black?.username && owners.has(normUser(g.black.username))) colors.push('b');
  if (!colors.length && g.userColor) colors.push(g.userColor);
  const puzzles = [];
  for (const p of a.plies) {
    if (!colors.includes(p.color)) continue;
    if (!['mistake', 'blunder', 'miss'].includes(p.cls) || !p.best) continue;
    const id = `${g.id}:${p.ply}`;
    if (await db.get('puzzles', id)) continue;
    puzzles.push({
      id, gameId: g.id, ply: p.ply, fen: p.fenBefore, color: p.color,
      best: p.best, bestSan: p.bestSan, bestLine: p.bestLine, played: p.san, cls: p.cls,
      winBest: p.winBefore, tags: p.tags,
      player: p.color === 'w' ? g.white?.username : g.black?.username,
      box: 0, due: Date.now(), attempts: 0, solved: 0, created: Date.now(),
    });
  }
  if (puzzles.length) await db.putMany('puzzles', puzzles);
}

export const BOX_DAYS = [0, 1, 3, 7, 14, 30];
export async function gradePuzzle(pz, correct) {
  pz.attempts++;
  if (correct) { pz.solved++; pz.box = Math.min(BOX_DAYS.length - 1, pz.box + 1); }
  else pz.box = 0;
  pz.due = Date.now() + BOX_DAYS[pz.box] * 86400000 + (correct ? 0 : 60000);
  pz.last = Date.now();
  await db.put('puzzles', pz);
  return pz;
}

// ------------------------------------------------------------ background queue

const queue = [];
let running = null;
const listeners = new Set();
export function onQueue(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit() { const st = queueState(); listeners.forEach(f => f(st)); }
export function queueState() {
  return { pending: queue.length, running: running ? { id: running.id, done: running.done, total: running.total } : null };
}
let abort = null;

export function enqueue(games, { front = false } = {}) {
  const ids = new Set(queue.map(g => g.id));
  if (running) ids.add(running.id);
  const fresh = games.filter(g => !ids.has(g.id));
  if (front) queue.unshift(...fresh); else queue.push(...fresh);
  emit();
  pump();
}

export function clearQueue() {
  queue.length = 0;
  abort?.abort();
  emit();
}

async function pump() {
  if (running) return;
  const g = queue.shift();
  if (!g) { emit(); return; }
  running = { id: g.id, done: 0, total: 1 };
  abort = new AbortController();
  emit();
  try {
    await analyzeRecord(g, {
      signal: abort.signal,
      onProgress: (d, t) => { running.done = Math.round(d); running.total = t; emit(); },
    });
    window.dispatchEvent(new CustomEvent('analysis-done', { detail: { id: g.id } }));
  } catch (e) {
    if (e.name !== 'AbortError') console.warn('analysis failed', g.id, e);
  }
  running = null;
  emit();
  pump();
}
