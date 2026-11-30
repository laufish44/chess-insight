// Chessground wrapper: themes, piece sets, classification badges, arrows, PNG export.
import { Chessground } from '../../vendor/chessground/chessground.js';
import { Chess, legalDests, uciToMove } from './chessutil.js';
import { badgeSvg, iconSvg, CLASSES } from './classify.js';
import { h } from './util.js';

export const BOARD_THEMES = {
  brown:  ['#f0d9b5', '#b58863'],
  green:  ['#eeeed2', '#769656'],
  blue:   ['#dee3e6', '#8ca2ad'],
  grey:   ['#e0e0e0', '#9e9e9e'],
  purple: ['#e9e1f1', '#9579b6'],
};
export const PIECE_SETS = ['cburnett', 'merida', 'cardinal'];
const ROLES = { pawn: 'P', knight: 'N', bishop: 'B', rook: 'R', queen: 'Q', king: 'K' };

let pieceStyleEl = null;
export function applyPieceSet(set) {
  const base = new URL(`../../pieces/${set}/`, import.meta.url).href;
  let css = '';
  for (const [role, l] of Object.entries(ROLES)) {
    css += `.cg-wrap piece.${role}.white{background-image:url('${base}w${l}.svg')}`;
    css += `.cg-wrap piece.${role}.black{background-image:url('${base}b${l}.svg')}`;
  }
  if (!pieceStyleEl) { pieceStyleEl = document.createElement('style'); document.head.append(pieceStyleEl); }
  pieceStyleEl.textContent = css;
}

export function applyBoardTheme(el, theme) {
  const [light, dark] = BOARD_THEMES[theme] || BOARD_THEMES.brown;
  el.style.setProperty('--sq-light', light);
  el.style.setProperty('--sq-dark', dark);
}

/**
 * Create a board. opts: { fen, orientation, movable: 'none'|'both'|'w'|'b', onMove(uci, san), coords, animation }
 */
export function createBoard(container, opts = {}) {
  const wrap = h('div', { class: 'board-wrap' });
  container.append(wrap);
  applyBoardTheme(wrap, opts.theme);
  let chess = new Chess(opts.fen || undefined);
  let movable = opts.movable || 'none';
  let shapes = { arrows: [], badges: [], extra: [] };

  const cg = Chessground(wrap, {
    fen: chess.fen(),
    orientation: opts.orientation === 'b' || opts.orientation === 'black' ? 'black' : 'white',
    coordinates: opts.coords !== false,
    animation: { enabled: opts.animation !== false, duration: 180 },
    highlight: { lastMove: true, check: true },
    draggable: { showGhost: true },
    drawable: { enabled: true, visible: true, defaultSnapToValidMove: true },
    movable: { free: false, showDests: true },
    premovable: { enabled: false },
  });

  function turnColor() { return chess.turn() === 'w' ? 'white' : 'black'; }

  function syncMovable() {
    const c = movable === 'both' ? turnColor() : movable === 'w' ? 'white' : movable === 'b' ? 'black' : undefined;
    cg.set({
      turnColor: turnColor(),
      check: chess.inCheck() ? turnColor() : false,
      movable: {
        color: movable === 'none' ? undefined : c,
        dests: movable === 'none' ? new Map() : legalDests(chess),
        events: { after: onUserMove },
      },
    });
  }

  async function onUserMove(from, to) {
    const piece = chess.get(from);
    let promotion;
    if (piece?.type === 'p' && (to[1] === '8' || to[1] === '1')) {
      promotion = await askPromotion(wrap, piece.color);
    }
    let m;
    try { m = chess.move({ from, to, promotion }); } catch { api.setFen(chess.fen()); return; }
    if (promotion || m.flags.includes('e') || m.flags.includes('k') || m.flags.includes('q')) cg.set({ fen: chess.fen() });
    cg.set({ lastMove: [from, to] });
    syncMovable();
    opts.onMove?.(m.from + m.to + (m.promotion || ''), m.san, m);
  }

  function redrawShapes() {
    cg.setAutoShapes([...shapes.arrows, ...shapes.extra, ...shapes.badges]);
  }

  const api = {
    cg, el: wrap,
    get chess() { return chess; },
    setFen(fen, lastMoveUci) {
      chess = new Chess(fen);
      cg.set({ fen, lastMove: lastMoveUci ? [lastMoveUci.slice(0, 2), lastMoveUci.slice(2, 4)] : undefined });
      syncMovable();
    },
    setMovable(m) { movable = m; syncMovable(); },
    flip() { cg.toggleOrientation(); },
    orientation() { return cg.state.orientation; },
    setOrientation(o) { cg.set({ orientation: o === 'b' || o === 'black' ? 'black' : 'white' }); },
    /** arrows: [{uci, brush:'green'|'red'|'blue'|'yellow'|'paleBlue'|..., lineWidth}] */
    setArrows(arrows) {
      shapes.arrows = (arrows || []).filter(a => a?.uci).map(a => ({
        orig: a.uci.slice(0, 2), dest: a.uci.slice(2, 4), brush: a.brush || 'green',
        modifiers: a.lineWidth ? { lineWidth: a.lineWidth } : undefined,
      }));
      redrawShapes();
    },
    setBadge(square, cls) {
      const on = !!(square && cls && CLASSES[cls]);
      shapes.badges = on ? [{ orig: square, customSvg: { html: badgeSvg(cls) } }] : [];
      // tint the last-move squares in the classification colour (like a game review)
      if (on) wrap.style.setProperty('--lm', hexAlpha(CLASSES[cls].color, 0.55));
      else wrap.style.removeProperty('--lm');
      redrawShapes();
    },
    setExtraShapes(list) { shapes.extra = list || []; redrawShapes(); },
    playUci(uci) {
      const m = chess.move(uciToMove(uci));
      cg.move(m.from, m.to);
      if (m.promotion || m.flags.includes('e') || m.flags.includes('k') || m.flags.includes('q')) cg.set({ fen: chess.fen() });
      cg.set({ lastMove: [m.from, m.to] });
      syncMovable();
      return m;
    },
    setTheme(theme) { applyBoardTheme(wrap, theme); },
    setCoords(on) { cg.set({ coordinates: on }); cg.redrawAll(); },
    destroy() { cg.destroy(); wrap.remove(); },
    redraw() { cg.redrawAll(); },
  };
  brushes(cg);
  syncMovable();
  return api;
}

export function hexAlpha(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

function brushes(cg) {
  const b = cg.state.drawable.brushes;
  b.best = { key: 'bst', color: '#3aa64a', opacity: 0.85, lineWidth: 12 };
  b.alt = { key: 'alt', color: '#3b82c4', opacity: 0.6, lineWidth: 9 };
  b.alt2 = { key: 'al2', color: '#3b82c4', opacity: 0.4, lineWidth: 7 };
  b.threat = { key: 'thr', color: '#d64545', opacity: 0.75, lineWidth: 10 };
  b.played = { key: 'ply', color: '#e0a100', opacity: 0.7, lineWidth: 10 };
}

function askPromotion(wrap, color) {
  return new Promise(resolve => {
    const set = document.documentElement.dataset.pieceSet || 'cburnett';
    const box = h('div', { class: 'promo-box' });
    for (const p of ['q', 'r', 'b', 'n']) {
      box.append(h('button', {
        class: 'promo-btn', title: p,
        style: { backgroundImage: `url(${new URL(`../../pieces/${set}/${color}${p.toUpperCase()}.svg`, import.meta.url).href})` },
        onclick: () => { box.remove(); resolve(p); },
      }));
    }
    wrap.parentElement.append(box);
  });
}

/** Render a FEN to a PNG blob (board + pieces + optional arrow/badge). */
export async function boardToPng(fen, { size = 640, theme = 'brown', set = 'cburnett', orientation = 'white', lastMove, badge } = {}) {
  const [light, dark] = BOARD_THEMES[theme] || BOARD_THEMES.brown;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const sq = size / 8;
  const flip = orientation === 'black' || orientation === 'b';
  const pos = (file, rank) => flip ? [(7 - file) * sq, rank * sq] : [file * sq, (7 - rank) * sq];
  for (let f = 0; f < 8; f++) for (let r = 0; r < 8; r++) {
    const [x, y] = pos(f, r);
    ctx.fillStyle = (f + r) % 2 === 0 ? dark : light;
    ctx.fillRect(x, y, sq, sq);
  }
  if (lastMove) {
    for (const s of [lastMove.slice(0, 2), lastMove.slice(2, 4)]) {
      const [x, y] = pos(s.charCodeAt(0) - 97, +s[1] - 1);
      ctx.fillStyle = badge?.cls && CLASSES[badge.cls] ? hexAlpha(CLASSES[badge.cls].color, 0.55) : 'rgba(155,199,0,0.41)';
      ctx.fillRect(x, y, sq, sq);
    }
  }
  const rows = fen.split(' ')[0].split('/');
  const loads = [];
  rows.forEach((row, ri) => {
    let f = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) { f += +ch; continue; }
      const color = ch === ch.toUpperCase() ? 'w' : 'b';
      const [x, y] = pos(f, 7 - ri);
      const img = new Image();
      img.src = new URL(`../../pieces/${set}/${color}${ch.toUpperCase()}.svg`, import.meta.url).href;
      loads.push(img.decode().then(() => ctx.drawImage(img, x, y, sq, sq)).catch(() => {}));
      f++;
    }
  });
  await Promise.all(loads);
  if (badge?.square && CLASSES[badge.cls]) {
    const s = badge.square;
    const [x, y] = pos(s.charCodeAt(0) - 97, +s[1] - 1);
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(iconSvg(badge.cls).replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" '));
    try { await img.decode(); ctx.drawImage(img, x + sq * 0.58, y + 2, sq * 0.4, sq * 0.4); } catch { /* ignore */ }
  }
  return new Promise(r => c.toBlob(r, 'image/png'));
}
