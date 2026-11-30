// Chess Insight – chess.com content script.
//
// FAIR PLAY: everything here is strictly limited to FINISHED games. While a game is in
// progress (or its state cannot be confirmed), nothing is analysed and nothing is shown
// besides a "locked" notice. The finished state is taken from chess.com's own game data
// (isFinished) and, as a fallback, from a visible game result on the page.
(() => {
  if (window.__chessInsight) return;
  window.__chessInsight = true;

  const EXT_ORIGIN = new URL(chrome.runtime.getURL('/')).origin;
  let settings = null;
  let current = null;      // { id, kind, finished, data }
  let frame = null, frameReady = false, pendingMsg = null;
  let plyData = null;      // [{ply, to, from, cls, color, symbol, whiteWin, ev}]
  let overlay = null, badge = null, evalbar = null, arrows = null, caption = null, lockNote = null;
  let lastPly = -1;
  let pollTimer = null;
  let collapsed = false;


  function loadSettings() {
    return new Promise(r => chrome.storage.local.get('settings', v => { settings = Object.assign({
      ccEnabled: true, ccAutoAnalyze: true, ccOverlayGlyphs: true, ccEvalBar: true, ccArrows: true, ccPanel: true, ccArchiveButtons: true, lang: 'de',
    }, v.settings || {}); r(settings); }));
  }
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && ch.settings) { settings = Object.assign(settings || {}, ch.settings.newValue); refreshVisibility(); }
  });

  const L = (de, en) => (settings?.lang === 'en' ? en : de);

  // ------------------------------------------------------------------ game detection
  function parseUrl() {
    const p = location.pathname;
    let m = p.match(/\/(?:analysis\/)?game\/(live|daily)\/(\d+)/) || p.match(/\/(live|daily)\/game\/(\d+)/);
    if (m) return { kind: m[1], gid: m[2] };
    m = p.match(/\/(?:analysis\/)?game\/(\d+)/);
    if (m) return { kind: 'live', gid: m[1] };
    return null;
  }

  async function fetchGame(kind, gid) {
    try {
      const r = await fetch(`/callback/${kind}/game/${gid}`, { credentials: 'include', headers: { Accept: 'application/json' } });
      if (!r.ok) return null;
      const j = await r.json();
      return j?.game ? j : null;
    } catch { return null; }
  }

  /** Fallback finished check from the DOM: a visible game result. */
  function domShowsResult() {
    if (document.querySelector('.game-over-modal-content, .game-over-modal-container, [data-cy="game-over-modal"], .game-result-component')) return true;
    const ml = document.querySelector('wc-simple-move-list, .move-list, vertical-move-list, .play-controller-moves');
    if (ml && /(^|\s)(1-0|0-1|½-½|1\/2-1\/2)(\s|$)/.test(ml.textContent || '')) return true;
    return false;
  }

  async function poll() {
    if (!settings?.ccEnabled) { teardown(); return; }
    archiveButtons();
    const u = parseUrl();
    if (!u) { teardown(); return; }
    const id = `cc-${u.kind}-${u.gid}`;
    if (current?.id === id && current.finished) { trackPly(); positionOverlay(); maybeSendReview(); return; }
    const data = await fetchGame(u.kind, u.gid);
    let finished = false;
    if (data) finished = data.game.isFinished === true;
    else finished = domShowsResult() && !document.querySelector('.clock-player-turn, .clock-component.clock-running');
    if (!finished) {
      // LOCKED: game running or state unknown → show only a lock notice, never analyse.
      if (current?.id !== id || current.finished) { teardown(); }
      current = { id, kind: u.kind, finished: false };
      showLock();
      return;
    }
    hideLock();
    current = { id, kind: u.kind, finished: true, data };
    plyData = null; lastPly = -1;
    if (settings.ccAutoAnalyze) openPanel();
  }

  // ------------------------------------------------------------------ panel iframe
  function openPanel() {
    if (!current?.finished) return;
    if (!frame) {
      const wrap = document.createElement('div');
      wrap.className = 'ci-panel-wrap';
      const bar = document.createElement('div');
      bar.className = 'ci-panel-bar';
      bar.textContent = '⠿ Chess Insight';
      bar.title = L('Ziehen zum Verschieben', 'Drag to move');
      const grip = document.createElement('div');
      grip.className = 'ci-panel-grip';
      grip.title = L('Ziehen zum Ändern der Größe', 'Drag to resize');
      frame = document.createElement('iframe');
      frame.className = 'ci-panel';
      frame.src = chrome.runtime.getURL('panel.html');
      wrap.append(bar, frame, grip);
      document.documentElement.append(wrap);
      makeMovable(wrap, bar, grip);
      const tab = document.createElement('button');
      tab.className = 'ci-toggle';
      tab.textContent = '♟';
      tab.title = 'Chess Insight';
      tab.onclick = () => { collapsed = !collapsed; refreshVisibility(); };
      document.documentElement.append(tab);
      frame._tab = tab;
      frame._wrap = wrap;
    }
    refreshVisibility();
    const msg = buildGameMessage();
    if (frameReady) post(msg); else pendingMsg = msg;
  }

  /** Drag the panel by its bar, resize it with the bottom-left grip; remembers the rect. */
  function makeMovable(wrap, bar, grip) {
    chrome.storage.local.get('ccPanelRect', v => {
      const r = v.ccPanelRect;
      if (r) applyRect(wrap, r);
    });
    const start = (e, mode) => {
      e.preventDefault();
      const r0 = wrap.getBoundingClientRect();
      const x0 = e.clientX, y0 = e.clientY;
      wrap.classList.add('ci-dragging');
      const move = ev => {
        const dx = ev.clientX - x0, dy = ev.clientY - y0;
        if (mode === 'move') applyRect(wrap, { left: r0.left + dx, top: r0.top + dy, width: r0.width, height: r0.height });
        else applyRect(wrap, { left: r0.left + dx, top: r0.top, width: r0.width - dx, height: r0.height + dy });
      };
      const up = () => {
        wrap.classList.remove('ci-dragging');
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        const r = wrap.getBoundingClientRect();
        chrome.storage.local.set({ ccPanelRect: { left: r.left, top: r.top, width: r.width, height: r.height } });
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    };
    bar.addEventListener('pointerdown', e => start(e, 'move'));
    grip.addEventListener('pointerdown', e => start(e, 'resize'));
  }

  function applyRect(wrap, r) {
    const w = Math.max(260, Math.min(window.innerWidth, r.width));
    const h = Math.max(220, Math.min(window.innerHeight, r.height));
    const left = Math.max(0, Math.min(window.innerWidth - 80, r.left));
    const top = Math.max(0, Math.min(window.innerHeight - 40, r.top));
    Object.assign(wrap.style, { left: left + 'px', top: top + 'px', width: w + 'px', height: h + 'px', right: 'auto' });
  }

  /** Show a given ply on chess.com's own board by clicking its move list (finished games only). */
  function gotoPly(ply) {
    if (!current?.finished) return;
    const visible = el => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
    if (ply <= 0) {
      const first = [...document.querySelectorAll('button[aria-label="First Move"], button[aria-label="Erster Zug"], [data-cy="first-move"], .icon-font-chess.chevron-double-left')].find(visible);
      if (first) { (first.closest('button') || first).click(); return; }
      const n0 = [...document.querySelectorAll('[data-node="0-0"] .node-highlight-content, [data-node="0-0"]')].find(visible);
      n0?.click();
      setTimeout(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37, bubbles: true })), 50);
      return;
    }
    const node = [...document.querySelectorAll(`[data-node="0-${ply - 1}"] .node-highlight-content, [data-node="0-${ply - 1}"]`)].find(visible);
    if (node) { node.click(); node.scrollIntoView({ block: 'nearest' }); }
  }

  // ------------------------------------------------------------------ chess.com review → calibration
  let reviewSentFor = null;
  /** Read chess.com's Game Review summary (columns: White, Black) if it is on screen. */
  function readReviewSummary() {
    const t = document.body?.innerText || '';
    const grab = label => {
      const m = t.match(new RegExp(`(?:^|\\n)(?:${label})\\n([\\d.,]+)\\n([\\d.,]+)(?:\\n|$)`));
      return m ? [parseFloat(m[1].replace(',', '.')), parseFloat(m[2].replace(',', '.'))] : null;
    };
    const acc = grab('Accuracy|Genauigkeit');
    const gr = grab('Game Rating|Spielwertung|Partiebewertung|Spiel-Rating');
    if (!acc || !gr) return null;
    const labels = { brilliant: 'Brilliant|Brillant', great: 'Great|Stark|Großartig', book: 'Book|Theorie|Buch', best: 'Best|Bester',
      excellent: 'Excellent|Exzellent|Ausgezeichnet', good: 'Good|Gut', inaccuracy: 'Inaccuracy|Ungenauigkeit',
      mistake: 'Mistake|Fehler', miss: 'Miss|Verpasst', blunder: 'Blunder|Patzer' };
    const cw = {}, cb = {};
    for (const [k, lab] of Object.entries(labels)) { const v = grab(lab); if (v) { cw[k] = v[0]; cb[k] = v[1]; } }
    return { w: { accuracy: acc[0], gameRating: gr[0], counts: cw }, b: { accuracy: acc[1], gameRating: gr[1], counts: cb } };
  }

  function maybeSendReview() {
    if (!current?.finished || reviewSentFor === current.id || !frameReady) return;
    const review = readReviewSummary();
    if (!review) return;
    reviewSentFor = current.id;
    post({ type: 'ci-ccreview', id: current.id, review });
  }

  function buildGameMessage() {
    const g = current.data?.game;
    return {
      type: 'ci-game',
      id: current.id,
      finished: true,
      tcn: g?.moveList || null,
      timestamps: g?.moveTimestamps || null,
      headers: g?.pgnHeaders || null,
      url: location.origin + location.pathname,
      domMoves: g ? null : readDomMoves(),
    };
  }

  /** Fallback: SAN moves from the visible move list (only used for finished games). */
  function readDomMoves() {
    const nodes = [...document.querySelectorAll('[data-node].main-line-ply .node-highlight-content')];
    const sans = [];
    for (const n of nodes) {
      const fig = n.querySelector('[data-figurine]');
      const txt = ((fig ? fig.getAttribute('data-figurine') : '') + n.textContent.trim()).replace(/\s+/g, '');
      if (txt && !/^\d+\.$/.test(txt)) sans.push(txt);
    }
    return sans;
  }

  function post(msg) { frame?.contentWindow?.postMessage(msg, EXT_ORIGIN); }

  window.addEventListener('message', e => {
    if (e.origin !== EXT_ORIGIN || !frame || e.source !== frame.contentWindow) return;
    const m = e.data || {};
    if (m.type === 'ci-ready') {
      frameReady = true;
      if (pendingMsg) { post(pendingMsg); pendingMsg = null; }
    } else if (m.type === 'ci-analysis' && current?.finished && m.id === current.id) {
      plyData = m.plies;
      plyData.startWin = m.startWin;
      lastPly = -1;
      trackPly();
    } else if (m.type === 'ci-goto' && Number.isInteger(m.ply)) {
      gotoPly(m.ply);
    } else if (m.type === 'ci-hide') {
      collapsed = true; refreshVisibility();
    } else if (m.type === 'ci-open-dashboard') {
      chrome.runtime.sendMessage({ type: 'open-dashboard', hash: `#/game/${encodeURIComponent(current?.id || '')}` });
    }
  });

  function refreshVisibility() {
    const on = !!(settings?.ccEnabled && current?.finished);
    if (frame) {
      frame._wrap.style.display = on && settings.ccPanel && !collapsed ? 'flex' : 'none';
      frame._tab.style.display = on && settings.ccPanel ? 'block' : 'none';
    }
    if (!on) removeOverlay(); else { lastPly = -1; trackPly(); }
  }

  function teardown() {
    current = null; plyData = null; lastPly = -1;
    if (frame) { frame._tab.remove(); frame._wrap.remove(); frame = null; frameReady = false; }
    removeOverlay(); hideLock();
  }

  // ------------------------------------------------------------------ lock notice
  function showLock() {
    if (lockNote) return;
    lockNote = document.createElement('div');
    lockNote.className = 'ci-lock';
    lockNote.textContent = '🔒 ' + L('Chess Insight: Partie läuft – Analyse erst nach Spielende', 'Chess Insight: game in progress – analysis after it ends');
    lockNote.onclick = () => lockNote.classList.toggle('ci-min');
    document.documentElement.append(lockNote);
    setTimeout(() => lockNote?.classList.add('ci-min'), 4000);
  }
  function hideLock() { lockNote?.remove(); lockNote = null; }

  // ------------------------------------------------------------------ board overlay
  function findBoard() {
    return document.querySelector('wc-chess-board, chess-board, #board-layout-chessboard .board, .board');
  }

  /** Index (1-based ply) of the move currently shown in chess.com's move list. */
  function displayedPly() {
    // chess.com: <div data-node="0-N" class="node main-line-ply"><span class="node-highlight-content selected">
    // there can be several move lists (one hidden per sidebar tab) → only visible ones count
    const visible = el => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
    const nodes = [...document.querySelectorAll('[data-node]')].filter(visible);
    if (nodes.length) {
      const sel = [...document.querySelectorAll('[data-node] .selected, [data-node].selected')].find(visible);
      if (!sel) return 0;                                 // start position
      const m = sel.closest('[data-node]')?.getAttribute('data-node')?.match(/^0-(\d+)$/);
      return m ? +m[1] + 1 : -1;                          // -1: a side variation is shown
    }
    const mv = new URLSearchParams(location.search).get('move');
    return mv != null && /^\d+$/.test(mv) ? +mv : null;
  }

  function ensureOverlay() {
    if (overlay) return;
    overlay = document.createElement('div');
    overlay.className = 'ci-overlay';
    badge = document.createElement('div');
    badge.className = 'ci-badge';
    evalbar = document.createElement('div');
    evalbar.className = 'ci-evalbar';
    evalbar.innerHTML = '<div class="ci-fill"></div><div class="ci-ev"></div>';
    arrows = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    arrows.setAttribute('class', 'ci-arrows');
    arrows.setAttribute('viewBox', '0 0 8 8');
    arrows.innerHTML = '<defs>' +
      '<marker id="ci-ah-g" markerWidth="4" markerHeight="4" refX="2.2" refY="2" orient="auto"><path d="M0,0 L4,2 L0,4 Z" fill="#3aa64a"/></marker>' +
      '<marker id="ci-ah-r" markerWidth="4" markerHeight="4" refX="2.2" refY="2" orient="auto"><path d="M0,0 L4,2 L0,4 Z" fill="#e0403a"/></marker>' +
      '</defs><g></g>';
    caption = document.createElement('div');
    caption.className = 'ci-caption';
    overlay.append(arrows, badge, evalbar, caption);
    document.documentElement.append(overlay);
    window.addEventListener('scroll', positionOverlay, { passive: true });
    window.addEventListener('resize', positionOverlay);
  }
  function removeOverlay() {
    overlay?.remove(); overlay = null; badge = null; evalbar = null; arrows = null; caption = null;
    window.removeEventListener('scroll', positionOverlay);
    window.removeEventListener('resize', positionOverlay);
  }

  function positionOverlay() {
    if (!overlay) return;
    const b = findBoard();
    if (!b) { overlay.style.display = 'none'; return; }
    const r = b.getBoundingClientRect();
    overlay.style.display = 'block';
    Object.assign(overlay.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
  }

  function trackPly() {
    if (!current?.finished || !plyData) return;
    if (!settings.ccOverlayGlyphs && !settings.ccEvalBar && settings.ccArrows === false) { removeOverlay(); return; }
    const n = displayedPly();
    const ply = n == null ? plyData.length : n;
    ensureOverlay();
    positionOverlay();
    if (ply === lastPly) { tintSquares(ply > 0 ? plyData[ply - 1] : null); return; }   // chess.com may redraw its highlights
    lastPly = ply;
    if (ply >= 0) post({ type: 'ci-ply', ply });
    const p = ply > 0 ? plyData[ply - 1] : null;
    const b = findBoard();
    const flipped = !!b && (b.classList.contains('flipped') || b.getAttribute('flipped') === 'true');
    // badge (icon SVG built by the extension panel)
    if (p && settings.ccOverlayGlyphs && p.icon) {
      const file = p.to.charCodeAt(0) - 97, rank = +p.to[1] - 1;
      const x = flipped ? 7 - file : file, y = flipped ? rank : 7 - rank;
      badge.style.display = 'block';
      badge.style.left = `calc(${(x + 1) * 12.5}% - 3.6%)`;
      badge.style.top = `calc(${y * 12.5}% - 1.4%)`;
      badge.innerHTML = p.icon;
      badge.title = p.label || p.cls;
    } else badge.style.display = 'none';
    tintSquares(p);
    // eval bar
    if (settings.ccEvalBar && ply >= 0) {
      const win = p ? p.whiteWin : (plyData.startWin ?? 50);
      evalbar.style.display = 'block';
      evalbar.classList.toggle('ci-flipped', flipped);
      evalbar.querySelector('.ci-fill').style.height = win + '%';
      evalbar.querySelector('.ci-ev').textContent = p ? p.ev : '';
    } else evalbar.style.display = 'none';
    // arrows: green = what should have been played, red = how the opponent punishes the move
    const g = arrows.querySelector('g');
    g.innerHTML = '';
    const sqXY = sq => {
      const f = sq.charCodeAt(0) - 97, r = +sq[1] - 1;
      return flipped ? [7 - f + 0.5, r + 0.5] : [f + 0.5, 7 - r + 0.5];
    };
    const arrow = (uci, color, marker) => {
      if (!uci || uci.length < 4) return;
      const [x1, y1] = sqXY(uci.slice(0, 2)), [x2, y2] = sqXY(uci.slice(2, 4));
      const len = Math.hypot(x2 - x1, y2 - y1) || 1;
      const ex = x2 - ((x2 - x1) / len) * 0.35, ey = y2 - ((y2 - y1) / len) * 0.35;
      const l = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      Object.entries({ x1, y1, x2: ex, y2: ey, stroke: color, 'stroke-width': 0.16, 'stroke-linecap': 'round', opacity: 0.85, 'marker-end': `url(#${marker})` })
        .forEach(([k, v]) => l.setAttribute(k, v));
      g.append(l);
    };
    if (p && settings.ccArrows !== false) {
      arrow(p.best, '#3aa64a', 'ci-ah-g');
      arrow(p.reply, '#e0403a', 'ci-ah-r');
    }
    // caption: classification + best move + why
    if (p && settings.ccArrows !== false && p.text) {
      caption.style.display = 'block';
      caption.innerHTML = '';
      const head = document.createElement('b');
      const ic = document.createElement('span');
      ic.className = 'ci-cap-icon';
      ic.innerHTML = p.icon || '';
      head.append(ic, document.createTextNode(`${p.san} · ${p.label}`));
      head.style.color = p.color;
      const body = document.createElement('div');
      body.textContent = p.text;
      caption.append(head, body);
    } else caption.style.display = 'none';
  }

  /** Recolour chess.com's own last-move highlight squares in the classification colour. */
  function tintSquares(p) {
    const b = findBoard();
    if (!b) return;
    for (const el of b.querySelectorAll('.highlight[data-ci-tint]')) {
      el.style.removeProperty('background-color'); el.style.removeProperty('opacity'); el.removeAttribute('data-ci-tint');
    }
    if (!p || !settings.ccOverlayGlyphs || !p.color) return;
    const cls = sq => `square-${sq.charCodeAt(0) - 96}${sq[1]}`;
    for (const sq of [p.from, p.to]) {
      const el = b.querySelector(`.highlight.${cls(sq)}`);
      if (el) { el.style.setProperty('background-color', p.color, 'important'); el.style.setProperty('opacity', '0.6', 'important'); el.setAttribute('data-ci-tint', '1'); }
    }
  }

  // ------------------------------------------------------------------ archive buttons
  function archiveButtons() {
    if (!settings.ccArchiveButtons || !/\/games\/archive|\/games\b/.test(location.pathname)) return;
    for (const a of document.querySelectorAll('a[href*="/game/live/"], a[href*="/game/daily/"]')) {
      const m = a.href.match(/game\/(live|daily)\/(\d+)/);
      if (!m) continue;
      const row = a.closest('tr, .archive-games-row, li') || a.parentElement;
      if (!row || row.querySelector('.ci-archive-btn')) continue;
      const btn = document.createElement('button');
      btn.className = 'ci-archive-btn';
      btn.textContent = '♟';
      btn.title = L('In Chess Insight analysieren', 'Analyse in Chess Insight');
      btn.onclick = e => { e.preventDefault(); e.stopPropagation(); chrome.runtime.sendMessage({ type: 'open-dashboard', hash: `#/game/cc-${m[1]}-${m[2]}` }); };
      (a.parentElement || row).append(btn);
    }
  }

  // ------------------------------------------------------------------ start
  loadSettings().then(() => {
    poll();
    pollTimer = setInterval(poll, 1500);
    setInterval(() => { if (current?.finished && plyData) trackPly(); }, 300);
  });
})();
