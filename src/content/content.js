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
  let overlay = null, badge = null, evalbar = null, lockNote = null;
  let lastPly = -1;
  let pollTimer = null;
  let collapsed = false;

  const CLS = {
    brilliant: ['#1baca6', '!!'], great: ['#5c8bb0', '!'], best: ['#81b64c', '★'], excellent: ['#81b64c', '✓'], good: ['#77915f', '✓'],
    book: ['#a88865', 'B'], forced: ['#97a2ab', '→'], inaccuracy: ['#f7c631', '?!'], mistake: ['#ffa459', '?'], miss: ['#ff7769', '✗'], blunder: ['#fa412d', '??'],
  };

  function loadSettings() {
    return new Promise(r => chrome.storage.local.get('settings', v => { settings = Object.assign({
      ccEnabled: true, ccAutoAnalyze: true, ccOverlayGlyphs: true, ccEvalBar: true, ccPanel: true, ccArchiveButtons: true, lang: 'de',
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
    if (current?.id === id && current.finished) { trackPly(); positionOverlay(); return; }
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
      frame = document.createElement('iframe');
      frame.className = 'ci-panel';
      frame.src = chrome.runtime.getURL('panel.html');
      frame.allow = '';
      document.documentElement.append(frame);
      const tab = document.createElement('button');
      tab.className = 'ci-toggle';
      tab.textContent = '♟';
      tab.title = 'Chess Insight';
      tab.onclick = () => { collapsed = !collapsed; refreshVisibility(); };
      document.documentElement.append(tab);
      frame._tab = tab;
    }
    refreshVisibility();
    const msg = buildGameMessage();
    if (frameReady) post(msg); else pendingMsg = msg;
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
    } else if (m.type === 'ci-hide') {
      collapsed = true; refreshVisibility();
    } else if (m.type === 'ci-open-dashboard') {
      chrome.runtime.sendMessage({ type: 'open-dashboard', hash: `#/game/${encodeURIComponent(current?.id || '')}` });
    }
  });

  function refreshVisibility() {
    const on = !!(settings?.ccEnabled && current?.finished);
    if (frame) {
      frame.style.display = on && settings.ccPanel && !collapsed ? 'block' : 'none';
      frame._tab.style.display = on && settings.ccPanel ? 'block' : 'none';
    }
    if (!on) removeOverlay(); else { lastPly = -1; trackPly(); }
  }

  function teardown() {
    current = null; plyData = null; lastPly = -1;
    if (frame) { frame._tab.remove(); frame.remove(); frame = null; frameReady = false; }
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
    overlay.append(badge, evalbar);
    document.documentElement.append(overlay);
    window.addEventListener('scroll', positionOverlay, { passive: true });
    window.addEventListener('resize', positionOverlay);
  }
  function removeOverlay() {
    overlay?.remove(); overlay = null; badge = null; evalbar = null;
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
    if (!settings.ccOverlayGlyphs && !settings.ccEvalBar) { removeOverlay(); return; }
    const n = displayedPly();
    const ply = n == null ? plyData.length : n;
    ensureOverlay();
    positionOverlay();
    if (ply === lastPly) return;
    lastPly = ply;
    if (ply >= 0) post({ type: 'ci-ply', ply });
    const p = ply > 0 ? plyData[ply - 1] : null;
    const b = findBoard();
    const flipped = !!b && (b.classList.contains('flipped') || b.getAttribute('flipped') === 'true');
    // badge
    if (p && settings.ccOverlayGlyphs && CLS[p.cls]) {
      const file = p.to.charCodeAt(0) - 97, rank = +p.to[1] - 1;
      const x = flipped ? 7 - file : file, y = flipped ? rank : 7 - rank;
      badge.style.display = 'flex';
      badge.style.left = `calc(${(x + 1) * 12.5}% - 3.2%)`;
      badge.style.top = `calc(${y * 12.5}% - 1.6%)`;
      badge.style.background = CLS[p.cls][0];
      badge.textContent = CLS[p.cls][1];
      badge.title = p.label || p.cls;
    } else badge.style.display = 'none';
    // eval bar
    if (settings.ccEvalBar && ply >= 0) {
      const win = p ? p.whiteWin : (plyData.startWin ?? 50);
      evalbar.style.display = 'block';
      evalbar.classList.toggle('ci-flipped', flipped);
      evalbar.querySelector('.ci-fill').style.height = win + '%';
      evalbar.querySelector('.ci-ev').textContent = p ? p.ev : '';
    } else evalbar.style.display = 'none';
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
