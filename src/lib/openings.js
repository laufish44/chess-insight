// Opening book from lichess-org/chess-openings (CC0). Builds an EPD -> {eco,name} map
// once and caches it in IndexedDB.
import { Chess, epd } from './chessutil.js';
import { cacheGet, cacheSet } from './storage.js';

const VERSION = 'openings-v1';
let book = null;
let loading = null;

export function loadOpenings() {
  if (book) return Promise.resolve(book);
  if (loading) return loading;
  loading = (async () => {
    try {
      const cached = await cacheGet(VERSION);
      if (cached) { book = new Map(cached); return book; }
    } catch { /* no db, build in memory */ }
    const url = new URL('../../data/openings.tsv', import.meta.url);
    const text = await (await fetch(url)).text();
    const map = new Map();
    const c = new Chess();
    for (const line of text.split(/\r?\n/)) {
      if (!line) continue;
      const [eco, name, pgn] = line.split('\t');
      c.reset();
      const tokens = pgn.replace(/\d+\.\s*/g, '').split(/\s+/).filter(Boolean);
      let ok = true;
      for (const t of tokens) { try { c.move(t); } catch { ok = false; break; } }
      if (!ok) continue;
      const key = epd(c.fen());
      const prev = map.get(key);
      // prefer the shortest (most general) name when several lines transpose
      if (!prev || tokens.length < prev.len) map.set(key, { eco, name, len: tokens.length });
    }
    book = map;
    try { await cacheSet(VERSION, [...map.entries()]); } catch { /* ignore */ }
    return book;
  })();
  return loading;
}

export function lookup(fen) {
  return book ? book.get(epd(fen)) || null : null;
}

/** Name of the deepest book position reached in a list of fens (after each ply). */
export function openingOf(fens) {
  let last = null;
  for (const f of fens) {
    const o = lookup(f);
    if (o) last = o;
  }
  return last;
}

/** Family name ("Sicilian Defense") from a full name ("Sicilian Defense: Najdorf Variation"). */
export function family(name) {
  if (!name) return null;
  if (name.includes(':')) return name.split(':')[0].trim();
  // chess.com names have no colon: cut after the first "Defense/Opening/Game/..." keyword
  const m = name.match(/^(.*?\b(?:Defense|Defence|Opening|Game|Gambit|Countergambit|Attack|System))\b/);
  return (m ? m[1] : name.split(' ').slice(0, 3).join(' ')).trim();
}
