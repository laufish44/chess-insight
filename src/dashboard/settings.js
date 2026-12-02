// Settings page.
import { h, toast, download, browserInfo } from '../lib/util.js';
import { t, fmtNum } from '../lib/i18n.js';
import { db, resetSettings, storageEstimate, DEFAULT_SETTINGS } from '../lib/storage.js';
import { BOARD_THEMES, PIECE_SETS } from '../lib/board.js';
import { defaultThreads } from '../lib/engine.js';
import { calibrationStatus } from '../lib/calibration.js';
import { gamesFor } from '../lib/chesscom.js';
import { myAccuracy } from '../lib/stats.js';
import { updateSettings, addAccount, setActiveUser, app as appState } from './main.js';

export async function render(root, params, app) {
  const body = h('div');
  root.append(h('div', { class: 'page-head' }, h('h1', {}, t('navSettings'))), body);

  async function save(patch) {
    await updateSettings(patch);
    toast(t('saved'), 1200);
    draw();
  }

  function setting(label, control, hint) {
    return h('div', { class: 'setting' }, h('div', {}, label, hint ? h('div', { class: 'small muted' }, hint) : null), control);
  }
  const select = (key, options) => h('select', { onchange: e => save({ [key]: isNaN(+e.target.value) || e.target.value === '' ? e.target.value : +e.target.value }) },
    options.map(([v, l]) => h('option', { value: v, selected: String(appState.settings[key]) === String(v) }, l)));
  const check = key => h('input', { type: 'checkbox', checked: !!appState.settings[key], onchange: e => save({ [key]: e.target.checked }) });
  const num = (value, onChange, min = 0, max = 100) => h('input', { type: 'number', value, min, max, step: 1, style: { width: '90px' }, onchange: e => onChange(+e.target.value) });

  async function draw() {
    const st = appState.settings;
    const est = await storageEstimate();
    const input = h('input', { type: 'text', placeholder: t('username') });
    const addBtn = h('button', { class: 'btn primary', onclick: async () => { if (await addAccount(input.value)) { input.value = ''; draw(); } } }, t('addAccount'));
    input.addEventListener('keydown', e => { if (e.key === 'Enter') addBtn.click(); });

    body.replaceChildren(
      h('div', { class: 'card' }, h('h2', {}, 'Accounts'),
        st.usernames.map(u => h('div', { class: 'setting' }, h('div', {}, h('b', {}, u), u === st.activeUser ? h('span', { class: 'pill', style: { marginLeft: '6px' } }, t('activeAccount')) : null),
          h('div', { class: 'row' }, u !== st.activeUser ? h('button', { class: 'btn small', onclick: () => setActiveUser(u) }, '★') : null,
            h('button', { class: 'btn small', onclick: async () => { await updateSettings({ usernames: st.usernames.filter(x => x !== u), activeUser: st.activeUser === u ? (st.usernames.find(x => x !== u) || '') : st.activeUser }); appState.user = appState.settings.activeUser; draw(); } }, t('remove'))))),
        h('div', { class: 'row', style: { marginTop: '10px' } }, input, addBtn)),

      h('div', { class: 'card' }, h('h2', {}, t('general')),
        setting(t('language'), select('lang', [['de', 'Deutsch'], ['en', 'English']])),
        setting(t('theme'), select('theme', [['auto', t('themeAuto')], ['light', t('themeLight')], ['dark', t('themeDark')]])),
        setting(t('boardTheme'), select('boardTheme', Object.keys(BOARD_THEMES).map(k => [k, k]))),
        setting(t('pieceSet'), select('pieceSet', PIECE_SETS.map(k => [k, k]))),
        setting(t('coords'), check('showCoords')),
        setting(t('animation'), check('animation')),
        setting(t('glyphsOnBoard'), check('showGlyphsOnBoard')),
        setting(t('showBest'), check('showBestArrow')),
        setting(t('showThreats'), check('showThreats'))),

      h('div', { class: 'card' }, h('h2', {}, t('engineSettings')),
        setting(t('engineDepth'), select('engineDepth', [['fast', t('depthFast')], ['normal', t('depthNormal')], ['deep', t('depthDeep')]])),
        setting(t('engineLines'), select('engineLines', [1, 2, 3, 4, 5].map(n => [n, n]))),
        setting(t('engineThreads'), num(st.engineThreads, v => save({ engineThreads: v }), 0, 16), t('threadsInfo', { v: defaultThreads() })),
        browserTip(),
        h('div', { class: 'small muted', style: { marginTop: '6px' } }, `Stockfish 19 (lite NNUE, WebAssembly) · GPL-3.0 · ${browserInfo().name}`)),

      h('div', { class: 'card' }, h('h2', {}, t('ccSettings')),
        h('div', { class: 'note' }, '🔒 ' + t('ccNote')),
        setting(t('ccEnabled'), check('ccEnabled')),
        setting(t('ccAutoAnalyze'), check('ccAutoAnalyze')),
        setting(t('ccPanel'), check('ccPanel')),
        setting(t('ccOverlayGlyphs'), check('ccOverlayGlyphs')),
        setting(t('ccEvalBar'), check('ccEvalBar')),
        setting(t('ccArrows'), check('ccArrows')),
        setting(t('ccArchiveButtons'), check('ccArchiveButtons'))),

      h('div', { class: 'card' }, h('h2', {}, t('classSettings')),
        h('div', { class: 'note' }, t('classNote')),
        ...[['excellent', 'thExcellent'], ['good', 'thGood'], ['inaccuracy', 'thInaccuracy'], ['mistake', 'thMistake']].map(([k, label]) =>
          setting(t(label), num(st.thresholds[k], v => save({ thresholds: { ...appState.settings.thresholds, [k]: v } })))),
        setting(t('greatGap'), num(st.greatGap, v => save({ greatGap: v }))),
        setting(t('brilliantMinSac'), num(st.brilliantMinSac, v => save({ brilliantMinSac: v }), 1, 9)),
        h('button', { class: 'btn small', style: { marginTop: '8px' }, onclick: () => save({ thresholds: DEFAULT_SETTINGS.thresholds, greatGap: DEFAULT_SETTINGS.greatGap, brilliantMinSac: DEFAULT_SETTINGS.brilliantMinSac }) }, '↺ Default')),

      await calibCard(),

      updateCard(),

      h('div', { class: 'card' }, h('h2', {}, t('data')),
        est ? h('p', { class: 'muted' }, t('storageUsed', { v: fmtNum(est.usage / 1048576, 1) + ' MB' })) : null,
        h('div', { class: 'row' },
          h('button', { class: 'btn', onclick: exportBackup }, '⬇ ' + t('exportData')),
          h('button', { class: 'btn', onclick: importBackup }, '⬆ ' + t('importData')),
          h('button', { class: 'btn', onclick: exportCsv }, '⬇ ' + t('exportStats'))),
        h('div', { class: 'row', style: { marginTop: '10px' } },
          h('button', { class: 'btn danger', onclick: async () => { if (confirm(t('confirmClear'))) { await db.clear('analyses'); await db.clear('puzzles'); toast(t('saved')); } } }, t('clearAnalyses')),
          h('button', { class: 'btn danger', onclick: async () => { if (confirm(t('confirmClear'))) { for (const s of ['games', 'analyses', 'puzzles', 'cache']) await db.clear(s); toast(t('saved')); } } }, t('clearAll')),
          h('button', { class: 'btn', onclick: async () => { appState.settings = await resetSettings(); await updateSettings({}); draw(); } }, t('resetSettings')))));
  }

  /** Browser-specific performance hints (Opera GX limiters, Edge sleeping tabs). */
  function browserTip() {
    const b = browserInfo();
    const key = b.key === 'operagx' ? 'tipOperaGx' : b.key === 'edge' ? 'tipEdge' : b.key === 'opera' ? 'tipOpera' : null;
    return key ? h('div', { class: 'note', style: { marginTop: '10px' } }, '💡 ' + t(key)) : null;
  }

  async function calibCard() {
    const { model, reviews } = await calibrationStatus();
    return h('div', { class: 'card' }, h('h2', {}, t('calibTitle')),
      h('p', { class: 'muted' }, t('calibInfo', { n: reviews })),
      h('div', { class: 'small' }, t('calibModel', { a: fmtNum(model.a, 1), W: Math.round(model.W), L: Math.round(model.L) })));
  }

  function updateCard() {
    const hasChrome = !!globalThis.chrome?.runtime?.getManifest;
    const version = hasChrome ? chrome.runtime.getManifest().version : 'dev';
    const status = h('div', { class: 'small muted' });
    const show = info => {
      if (!info) { status.textContent = ''; return; }
      const parts = [t('updateChecked', { d: new Date(info.checked).toLocaleString() })];
      if (info.available) parts.push(t('updateAvailable', { v: info.latest }));
      else if (info.latest) parts.push(t('updateCurrent'));
      if (info.error === 'not-public') parts.push(t('updatePrivate'));
      else if (info.error) parts.push(info.error);
      status.textContent = parts.join(' · ');
    };
    if (hasChrome) chrome.storage.local.get('updateInfo').then(v => show(v.updateInfo));
    const cmd = 'powershell -ExecutionPolicy Bypass -File "<Ordner>\\tools\\install-autoupdate.ps1"';
    return h('div', { class: 'card' }, h('h2', {}, t('updates')),
      setting(t('versionInstalled'), h('b', {}, 'v' + version)),
      h('div', { class: 'row', style: { margin: '8px 0' } },
        h('button', { class: 'btn', disabled: !hasChrome, onclick: async () => { status.textContent = '…'; show(await chrome.runtime.sendMessage({ type: 'check-update' })); } }, '⟳ ' + t('updateCheckNow')),
        h('a', { class: 'btn', href: 'https://github.com/laufish44/chess-insight/releases/latest', target: '_blank', rel: 'noopener' }, 'GitHub')),
      status,
      h('div', { class: 'note', style: { marginTop: '10px' } }, t('updateHowTo'), h('pre', { style: { whiteSpace: 'pre-wrap', margin: '6px 0 0', fontSize: '12px' } }, cmd)),
      h('div', { class: 'small muted', style: { marginTop: '8px' } }, t('updateBrowsers', { page: browserInfo().extPage })));
  }

  async function exportBackup() {
    const data = { app: 'chess-insight', version: 1, settings: appState.settings };
    for (const s of ['games', 'analyses', 'puzzles']) data[s] = await db.all(s);
    download(`chess-insight-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data), 'application/json');
  }

  function importBackup() {
    const inp = h('input', { type: 'file', accept: '.json', onchange: async e => {
      try {
        const data = JSON.parse(await e.target.files[0].text());
        if (data.app !== 'chess-insight') throw new Error('invalid file');
        for (const s of ['games', 'analyses', 'puzzles']) if (data[s]?.length) await db.putMany(s, data[s]);
        if (data.settings) await updateSettings(data.settings);
        toast(t('saved')); draw();
      } catch (err) { toast(String(err.message || err)); }
    } });
    inp.click();
  }

  async function exportCsv() {
    const games = await gamesFor(app.user);
    const analyses = new Map((await db.all('analyses')).map(a => [a.id, a]));
    const cols = ['date', 'url', 'time_class', 'time_control', 'rated', 'color', 'opponent', 'my_rating', 'opp_rating', 'result', 'reason', 'opening', 'accuracy', 'est_rating', 'acpl', 'blunders', 'mistakes', 'inaccuracies', 'brilliants'];
    const esc = v => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const rows = games.map(g => {
      const a = analyses.get(g.id);
      const sm = a?.summary?.[g.userColor];
      return [new Date(g.endTime).toISOString(), g.url, g.timeClass, g.timeControl, g.rated, g.userColor, g.opponent, g.myRating, g.oppRating, g.result, g.reason, g.ecoName,
        myAccuracy(g, a)?.toFixed(1), sm?.estRating, sm?.acpl?.toFixed(1), sm?.counts.blunder || 0, sm?.counts.mistake || 0, sm?.counts.inaccuracy || 0, sm?.counts.brilliant || 0].map(esc).join(',');
    });
    download(`chess-insight-${app.user}.csv`, [cols.join(','), ...rows].join('\n'), 'text/csv');
  }

  draw();
}
