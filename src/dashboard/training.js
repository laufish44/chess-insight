// Training: puzzles from own mistakes (spaced repetition) + opening trainer.
import { h } from '../lib/util.js';
import { t } from '../lib/i18n.js';
import { db } from '../lib/storage.js';
import { createBoard } from '../lib/board.js';
import { gradePuzzle, getEngine } from '../lib/service.js';
import { winChance, toWhite, Chess, uciToMove, epd } from '../lib/chessutil.js';
import { gamesFor, normUser } from '../lib/chesscom.js';
import { repertoire } from '../lib/stats.js';
import { lookup, loadOpenings } from '../lib/openings.js';
import { clsChip } from '../lib/present.js';
import { onboarding } from './games.js';

export async function render(root, params, app) {
  if (!app.user) { onboarding(root); return; }
  const mode = params[0] === 'openings' ? 'openings' : 'puzzles';
  root.append(h('div', { class: 'page-head' }, h('h1', {}, t('navTraining')),
    h('a', { class: 'btn' + (mode === 'puzzles' ? ' active' : ''), href: '#/train/puzzles' }, '🧩 ' + t('puzzles')),
    h('a', { class: 'btn' + (mode === 'openings' ? ' active' : ''), href: '#/train/openings' }, '📖 ' + t('openingTrainer'))));
  return mode === 'puzzles' ? puzzles(root, app) : openings(root, app);
}

async function puzzles(root, app) {
  const st = app.settings;
  const me = normUser(app.user);
  const all = (await db.all('puzzles')).filter(p => !p.player || normUser(p.player) === me);
  let pool = all.filter(p => p.due <= Date.now()).sort((a, b) => a.due - b.due);
  let practice = false;

  const layout = h('div', { class: 'train-layout' });
  const holder = h('div', { class: 'board-holder' });
  const side = h('div', { class: 'card' });
  layout.append(h('div', {}, holder), side);
  root.append(h('p', { class: 'muted' }, t('puzzlesIntro')), layout);

  if (!all.length) { layout.replaceChildren(h('div', { class: 'card' }, t('noPuzzles'))); return; }

  let pz = null, solved = false;
  const board = createBoard(holder, { theme: st.boardTheme, coords: st.showCoords, movable: 'none', onMove });

  function header() {
    const due = all.filter(p => p.due <= Date.now()).length;
    return h('div', { class: 'row' }, h('span', { class: 'pill' }, t('puzzlesDue', { n: due, t: all.length })));
  }

  function next() {
    solved = false;
    pz = pool.shift();
    if (!pz) {
      side.replaceChildren(header(), h('div', { class: 'feedback ok' }, t('allDone')),
        h('button', { class: 'btn', onclick: () => { practice = true; pool = all.slice().sort(() => Math.random() - 0.5); next(); } }, t('practiceAnyway')));
      board.setMovable('none');
      return;
    }
    board.setFen(pz.fen);
    board.setOrientation(pz.color);
    board.setMovable(pz.color);
    board.setArrows([]);
    board.setBadge(null);
    side.replaceChildren(header(),
      h('h2', {}, t('findBetter', { c: t(pz.color === 'w' ? 'white' : 'black'), m: pz.played })),
      h('div', { class: 'row small muted' }, clsChip(pz.cls), t('cls_' + pz.cls), '·', t('box', { n: pz.box }), pz.tags?.length ? '· ' + pz.tags.map(x => t('tag_' + x)).join(', ') : ''),
      h('div', { id: 'pz-fb' }),
      h('div', { class: 'row', style: { marginTop: '10px' } },
        h('button', { class: 'btn', onclick: () => reveal(false) }, t('showSolution')),
        h('a', { class: 'btn', href: `#/game/${encodeURIComponent(pz.gameId)}?ply=${pz.ply - 1}` }, t('toGame'))));
  }

  async function onMove(uci) {
    if (solved || !pz) return;
    board.setMovable('none');
    let ok = uci === pz.best;
    let alsoGood = false;
    if (!ok) {
      // accept alternatives that keep (almost) the same win chance as the best move
      const c = new Chess(pz.fen);
      c.move(uciToMove(uci));
      if (c.isCheckmate()) { ok = true; }
      else {
        const eng = await getEngine();
        const r = await eng.analyse(c.fen(), { depth: 14, multipv: 1 });
        const ev = toWhite(r.lines[0]?.score, c.turn());
        const win = pz.color === 'w' ? winChance(ev) : 100 - winChance(ev);
        if (win >= pz.winBest - 3) { ok = true; alsoGood = true; }
      }
    }
    await reveal(ok, alsoGood);
  }

  async function reveal(ok, alsoGood) {
    if (solved) return;
    solved = true;
    board.setMovable('none');
    board.setArrows([{ uci: pz.best, brush: 'best' }]);
    const fb = side.querySelector('#pz-fb');
    fb.replaceChildren(h('div', { class: 'feedback ' + (ok ? 'ok' : 'bad') },
      ok ? (alsoGood ? t('alsoGood', { m: pz.bestSan }) : t('correct', { m: pz.bestSan })) : t('wrong', { m: (pz.bestLine || [pz.bestSan]).slice(0, 4).join(' ') })),
      h('button', { class: 'btn primary', onclick: next }, t('nextPuzzle') + ' →'));
    if (!practice) await gradePuzzle(pz, ok);
  }

  next();
  return () => board.destroy();
}

async function openings(root, app) {
  const st = app.settings;
  await loadOpenings();
  const games = await gamesFor(app.user);
  let color = 'w';
  let rep = repertoire(games, color);
  let streak = 0;

  const layout = h('div', { class: 'train-layout' });
  const holder = h('div', { class: 'board-holder' });
  const side = h('div', { class: 'card' });
  layout.append(h('div', {}, holder), side);
  root.append(h('p', { class: 'muted' }, t('openingTrainerIntro')), layout);
  const board = createBoard(holder, { theme: st.boardTheme, coords: st.showCoords, movable: 'none', onMove });
  const fb = h('div');
  const nameEl = h('div', { class: 'muted small' });
  const streakEl = h('span', { class: 'pill' });
  const colorBtns = h('div', { class: 'row' }, h('span', {}, t('trainAs')), ...['w', 'b'].map(c =>
    h('button', { class: 'btn small' + (c === color ? ' active' : ''), onclick: e => {
      color = c; rep = repertoire(games, color);
      colorBtns.querySelectorAll('.btn').forEach(b => b.classList.remove('active')); e.target.classList.add('active');
      restart();
    } }, t(c === 'w' ? 'white' : 'black'))));
  side.append(colorBtns, h('div', { class: 'row', style: { margin: '10px 0' } }, streakEl, h('span', { class: 'spacer' }), h('button', { class: 'btn small', onclick: restart }, t('restart'))), nameEl, fb);

  let chess;
  function pick(map) {
    const entries = [...map.entries()];
    const total = entries.reduce((s, [, v]) => s + v.n, 0);
    let r = Math.random() * total;
    for (const [uci, v] of entries) { r -= v.n; if (r <= 0) return uci; }
    return entries[0]?.[0];
  }
  function key() { return epd(chess.fen()); }

  function restart() {
    chess = new Chess();
    board.setFen(chess.fen());
    board.setOrientation(color);
    board.setArrows([]);
    fb.replaceChildren();
    streakEl.textContent = t('streak', { n: streak });
    if (color === 'b') opponentMove(); else yourTurn();
  }

  function yourTurn() {
    const e = rep.get(key());
    if (!e || !e.mine.size) { fb.replaceChildren(h('div', { class: 'feedback info' }, t('unknownPos'))); setTimeout(restart, 1500); return; }
    board.setMovable(color);
    fb.prepend(h('div', { class: 'small' }, t('yourMove')));
  }

  function opponentMove() {
    const e = rep.get(key());
    if (!e || !e.theirs.size) { fb.replaceChildren(h('div', { class: 'feedback info' }, t('unknownPos'))); setTimeout(restart, 1500); return; }
    const uci = pick(e.theirs);
    setTimeout(() => {
      chess.move(uciToMove(uci));
      board.setFen(chess.fen(), uci);
      const o = lookup(chess.fen()); if (o) nameEl.textContent = `${o.eco} · ${o.name}`;
      yourTurn();
    }, 450);
  }

  function onMove(uci) {
    board.setMovable('none');
    const e = rep.get(key());
    const sorted = [...e.mine.entries()].sort((a, b) => b[1].n - a[1].n);
    const [mainUci, main] = sorted[0];
    if (uci === mainUci) {
      streak++;
      chess.move(uciToMove(uci));
      fb.replaceChildren(h('div', { class: 'feedback ok' }, t('rightMove', { n: main.n })));
      const o = lookup(chess.fen()); if (o) nameEl.textContent = `${o.eco} · ${o.name}`;
      streakEl.textContent = t('streak', { n: streak });
      opponentMove();
    } else {
      streak = 0;
      streakEl.textContent = t('streak', { n: streak });
      fb.replaceChildren(h('div', { class: 'feedback bad' }, t('otherMove', { m: main.san, n: main.n })));
      board.setFen(chess.fen());
      board.setArrows([{ uci: mainUci, brush: 'best' }]);
      setTimeout(() => { board.setArrows([]); board.setMovable(color); }, 1200);
    }
  }

  restart();
  return () => board.destroy();
}
