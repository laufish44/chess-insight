// Shared presentation helpers for analysis results (dashboard + chess.com panel).
import { h, fmtEval } from './util.js';
import { t, fmtNum } from './i18n.js';
import { CLASSES, CLASS_ORDER, iconSvg } from './classify.js';
import { lineChart } from './charts.js';

export function clsChip(cls, extra = {}) {
  const c = CLASSES[cls];
  if (!c) return null;
  return h('span', { class: 'cls', title: t('cls_' + cls), html: iconSvg(cls), ...extra });
}

export function moveNumber(p) {
  const n = Math.ceil(p.ply / 2);
  return p.color === 'w' ? `${n}.` : `${n}...`;
}

/** Human-readable explanation lines for a classified ply. */
export function explanationText(p) {
  const e = p.explanation || {};
  const out = [];
  switch (e.reason) {
    case 'allowsMate': out.push(e.mateIn ? t('reasonAllowsMate', { n: e.mateIn }) : t('reasonAllowsMateShort')); break;
    case 'missedMate': out.push(t('reasonMissedMate')); break;
    case 'hangsMaterial': out.push(t('reasonHangs')); break;
    case 'missedChance': out.push(t('reasonMissedChance')); break;
    case 'sacrifice': out.push(t('reasonSacrifice')); break;
    case 'onlyMove': out.push(t('reasonOnlyMove')); break;
    case 'book': out.push(t('reasonBook') + (p.book ? ` · ${p.book.eco} ${p.book.name}` : '')); break;
    case 'forced': out.push(t('reasonForced')); break;
  }
  if (!['book', 'forced'].includes(p.cls)) {
    if (p.isBest) out.push(t('isBestMove', { m: p.san }));
    else if (p.bestSan) out.push(t('bestWas', { m: `${p.bestSan} (${fmtEval(p.evalBefore)})` }));
  }
  if (CLASSES[p.cls] && !CLASSES[p.cls].good && e.reply) out.push(t('opponentReply', { m: e.reply }));
  return out;
}

/** Summary table: accuracy, rating estimate, counts per class, phase accuracy. */
export function summaryTable(a, names, opts = {}) {
  const sw = a.summary.w, sb = a.summary.b;
  const rows = [
    h('div'), h('div', { class: 'h' }, names.w), h('div', { class: 'h' }, names.b),
    h('div', { class: 'lab' }, t('accuracy')), h('div', { class: 'big' }, fmtNum(sw.accuracy, 1)), h('div', { class: 'big' }, fmtNum(sb.accuracy, 1)),
    h('div', { class: 'lab', title: t('estHint') }, t('estRating'), ' ⓘ'), h('div', { class: 'v' }, h('b', {}, sw.estRating ?? '–')), h('div', { class: 'v' }, h('b', {}, sb.estRating ?? '–')),
    h('div', { class: 'lab' }, t('acpl')), h('div', { class: 'v' }, fmtNum(sw.acpl, 0)), h('div', { class: 'v' }, fmtNum(sb.acpl, 0)),
  ];
  const ccAcc = opts.ccReview ? { w: opts.ccReview.w?.accuracy, b: opts.ccReview.b?.accuracy } : opts.ccAccuracy;
  if (ccAcc) rows.push(h('div', { class: 'lab' }, t('ccAccuracy')), h('div', { class: 'v muted' }, fmtNum(ccAcc.w, 1)), h('div', { class: 'v muted' }, fmtNum(ccAcc.b, 1)));
  if (opts.ccReview?.w?.gameRating != null) rows.push(h('div', { class: 'lab' }, t('ccGameRating')), h('div', { class: 'v muted' }, opts.ccReview.w.gameRating), h('div', { class: 'v muted' }, opts.ccReview.b?.gameRating ?? '–'));
  for (const cls of CLASS_ORDER) {
    const w = sw.counts[cls] || 0, b = sb.counts[cls] || 0;
    if (!w && !b && (cls === 'forced' || cls === 'miss')) continue;
    rows.push(h('div', { class: 'lab row', style: { gap: '8px' } }, clsChip(cls), t('cls_' + cls)),
      h('div', { class: 'v', style: { color: CLASSES[cls].color, fontWeight: 700 } }, w),
      h('div', { class: 'v', style: { color: CLASSES[cls].color, fontWeight: 700 } }, b));
  }
  for (const ph of ['opening', 'middlegame', 'endgame']) {
    rows.push(h('div', { class: 'lab' }, t('phase' + ph[0].toUpperCase() + ph.slice(1))),
      h('div', { class: 'v' }, fmtNum(sw.phases[ph], 1)), h('div', { class: 'v' }, fmtNum(sb.phases[ph], 1)));
  }
  return h('div', { class: 'summary-grid' }, rows);
}

/** Evaluation graph (white win chance) with markers for notable moves. */
export function evalGraph(a, { onClick, height = 160, width = 640 } = {}) {
  const values = [{ x: 0, y: a.startWin, label: t('startPos') }, ...a.plies.map(p => ({ x: p.ply, y: p.whiteWin, label: `${moveNumber(p)} ${p.san} · ${fmtEval(p.evalAfter)}` }))];
  const markers = a.plies.filter(p => ['brilliant', 'great', 'blunder', 'mistake', 'miss'].includes(p.cls))
    .map(p => ({ x: p.ply, color: CLASSES[p.cls].color, title: `${moveNumber(p)} ${p.san}: ${t('cls_' + p.cls)}` }));
  return lineChart({
    class: 'eval', width, height, yMin: 0, yMax: 100, yAxis: false, centerLine: 50,
    series: [{ name: '', values, color: 'var(--accent)', width: 1.5 }],
    area: true, areaBase: 0, markers, onClick,
    yFormat: v => fmtNum(v, 0) + ' %', xFormat: x => (x === 0 ? t('startPos') : `${Math.ceil(x / 2)}. ${x % 2 ? t('white') : t('black')}`),
    title: t('evalGraph'),
  });
}

export function movelistGrid(a, { cur, onPick, hideClsFor } = {}) {
  const grid = h('div', { class: 'movelist' });
  let first = a.plies[0];
  if (first && first.color === 'b') grid.append(h('div', { class: 'no' }, Math.ceil(first.ply / 2) + '.'), h('div'));
  for (const p of a.plies) {
    if (p.color === 'w') grid.append(h('div', { class: 'no' }, Math.ceil(p.ply / 2) + '.'));
    const hidden = hideClsFor?.(p);
    const mv = h('div', { class: 'mv' + (cur === p.ply ? ' cur' : ''), dataset: { ply: p.ply }, onclick: () => onPick?.(p.ply) },
      hidden ? null : clsChip(p.cls), p.san, h('span', { class: 'ev' }, fmtEval(p.evalAfter)));
    grid.append(mv);
  }
  return grid;
}
