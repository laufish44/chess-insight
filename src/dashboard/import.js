// PGN import (paste or file) + list of imported / local games.
import { h, toast } from '../lib/util.js';
import { t, fmtDate } from '../lib/i18n.js';
import { db } from '../lib/storage.js';
import { parsePgn } from '../lib/chessutil.js';
import { enqueue } from '../lib/service.js';

function splitPgns(text) {
  return text.replace(/\r/g, '').split(/\n\s*\n(?=\[Event )/).map(s => s.trim()).filter(Boolean);
}

async function hash(str) {
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function importPgnText(text) {
  const out = [];
  for (const pgn of splitPgns(text)) {
    const parsed = parsePgn(pgn);
    if (!parsed.plies.length) continue;
    const hd = parsed.headers;
    const id = `pgn-${await hash(pgn)}`;
    const d = hd.Date && /^\d{4}\.\d{2}\.\d{2}$/.test(hd.Date) ? Date.parse(hd.Date.replace(/\./g, '-')) : Date.now();
    out.push({ id, source: 'import', pgn, white: { username: hd.White || '?', rating: +hd.WhiteElo || null }, black: { username: hd.Black || '?', rating: +hd.BlackElo || null }, endTime: d, rules: 'chess', timeControl: hd.TimeControl, result: null });
  }
  if (out.length) await db.putMany('games', out);
  return out;
}

export async function render(root) {
  const ta = h('textarea', { placeholder: '[Event "..."]\n\n1. e4 e5 2. Nf3 ...' });
  const file = h('input', { type: 'file', accept: '.pgn,.txt', multiple: true, hidden: true, onchange: async e => {
    let text = '';
    for (const f of e.target.files) text += (await f.text()) + '\n\n';
    await doImport(text);
  } });
  const listBox = h('div');
  async function doImport(text) {
    try {
      const games = await importPgnText(text);
      toast(t('importedN', { n: games.length }));
      if (games.length === 1) location.hash = `#/game/${encodeURIComponent(games[0].id)}`;
      else drawList();
    } catch (e) { toast(t('importFailed', { e: e.message || e })); }
  }
  root.append(h('div', { class: 'page-head' }, h('h1', {}, t('navImport'))),
    h('div', { class: 'card' }, h('p', { class: 'muted' }, t('importIntro')), ta,
      h('div', { class: 'row', style: { marginTop: '10px' } },
        h('button', { class: 'btn primary', onclick: () => doImport(ta.value) }, t('importBtn')),
        h('button', { class: 'btn', onclick: () => file.click() }, '📂 ' + t('uploadPgn')), file)),
    h('div', { class: 'card' }, h('h2', {}, t('importedGames')), listBox));

  async function drawList() {
    const games = (await db.all('games')).filter(g => g.source === 'import' || g.source === 'local').sort((a, b) => b.endTime - a.endTime);
    const analyzed = new Set(await db.keys('analyses'));
    listBox.replaceChildren(games.length ? h('table', { class: 'list' }, h('tbody', {}, games.map(g => h('tr', { class: 'clickable', onclick: () => { location.hash = `#/game/${encodeURIComponent(g.id)}`; } },
      h('td', {}, h('span', { class: 'pill' }, g.source === 'local' ? '🤝' : '📥')),
      h('td', {}, h('b', {}, `${g.white.username} – ${g.black.username}`)),
      h('td', { class: 'small muted' }, fmtDate(g.endTime)),
      h('td', { class: 'r' }, analyzed.has(g.id) ? h('span', { class: 'pill' }, '✓') : h('button', { class: 'btn small', onclick: e => { e.stopPropagation(); enqueue([g], { front: true }); } }, t('analyze'))),
      h('td', { class: 'r' }, h('button', { class: 'btn small', title: t('remove'), onclick: async e => { e.stopPropagation(); await db.del('games', g.id); await db.del('analyses', g.id); drawList(); } }, '✕')))))) : h('div', { class: 'empty' }, '–'));
  }
  drawList();
  const onDone = () => drawList();
  window.addEventListener('analysis-done', onDone);
  return () => window.removeEventListener('analysis-done', onDone);
}
