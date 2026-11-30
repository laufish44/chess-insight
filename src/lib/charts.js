// Small dependency-free SVG charts with hover tooltips.
// Colours come from CSS custom properties (--series-1..8, --grid, --axis, --muted).
import { h, s, clamp } from './util.js';

export const SERIES = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)', 'var(--series-5)', 'var(--series-6)', 'var(--series-7)', 'var(--series-8)'];

function niceTicks(min, max, count = 5) {
  if (min === max) { min -= 1; max += 1; }
  const span = max - min;
  const step0 = span / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(st => span / st <= count) || 10 * mag;
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
  const out = [];
  for (let v = lo; v <= hi + step / 2; v += step) out.push(+v.toFixed(6));
  return out;
}

function tooltip(wrap) {
  const tip = h('div', { class: 'chart-tip', hidden: true });
  wrap.append(tip);
  return {
    show(x, y, html) {
      tip.innerHTML = html; tip.hidden = false;
      const w = wrap.clientWidth;
      tip.style.left = clamp(x + 12, 0, w - tip.offsetWidth - 4) + 'px';
      tip.style.top = Math.max(0, y - tip.offsetHeight - 8) + 'px';
    },
    hide() { tip.hidden = true; },
  };
}

/**
 * Line chart. opts:
 *  series: [{name, values:[{x, y, label?}], color?}]
 *  height, yMin, yMax, xType:'index'|'time', yFormat(v), xFormat(x),
 *  area (bool, first series filled toward `areaBase`), onClick(point, seriesIndex), markers:[{x, color, title}]
 *  centerLine (y value), cursorX (current x marker)
 */
export function lineChart(opts) {
  const W = opts.width || 640, H = opts.height || 200;
  const m = { l: opts.yAxis === false ? 6 : 40, r: 10, t: 10, b: opts.xAxis === false ? 6 : 22 };
  const all = opts.series.flatMap(se => se.values);
  const wrap = h('div', { class: 'chart' + (opts.class ? ' ' + opts.class : '') });
  if (!all.length) { wrap.append(h('div', { class: 'empty' }, opts.emptyText || '–')); return wrap; }
  const xs = all.map(p => p.x), ys = all.map(p => p.y).filter(v => v != null);
  const xMin = opts.xMin ?? Math.min(...xs), xMax = opts.xMax ?? Math.max(...xs);
  let yMin = opts.yMin ?? Math.min(...ys), yMax = opts.yMax ?? Math.max(...ys);
  const yTicks = opts.yTicks || niceTicks(yMin, yMax, 4);
  if (opts.yMin == null) yMin = yTicks[0];
  if (opts.yMax == null) yMax = yTicks[yTicks.length - 1];
  const X = x => m.l + (xMax === xMin ? 0.5 : (x - xMin) / (xMax - xMin)) * (W - m.l - m.r);
  const Y = y => m.t + (1 - (y - yMin) / (yMax - yMin || 1)) * (H - m.t - m.b);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart-svg', role: 'img', 'aria-label': opts.title || 'chart' });

  if (opts.yAxis !== false) {
    for (const t of yTicks) {
      if (t < yMin || t > yMax) continue;
      svg.append(s('line', { x1: m.l, x2: W - m.r, y1: Y(t), y2: Y(t), class: 'grid' }));
      svg.append(s('text', { x: m.l - 6, y: Y(t), class: 'tick', 'text-anchor': 'end', 'dominant-baseline': 'middle' }, opts.yFormat ? opts.yFormat(t) : t));
    }
  }
  const xTicks = opts.xTicks === 'auto' && xMax > xMin ? [0, 0.25, 0.5, 0.75, 1].map(f => xMin + f * (xMax - xMin)) : Array.isArray(opts.xTicks) ? opts.xTicks : null;
  if (opts.xAxis !== false && xTicks) {
    for (const t of xTicks) {
      svg.append(s('text', { x: X(t), y: H - 6, class: 'tick', 'text-anchor': 'middle' }, opts.xFormat ? opts.xFormat(t) : t));
    }
  }
  if (opts.centerLine != null) svg.append(s('line', { x1: m.l, x2: W - m.r, y1: Y(opts.centerLine), y2: Y(opts.centerLine), class: 'baseline' }));

  opts.series.forEach((se, si) => {
    const color = se.color || SERIES[si % SERIES.length];
    const pts = se.values.filter(p => p.y != null);
    if (!pts.length) return;
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join('');
    if (opts.area && si === 0) {
      const base = Y(opts.areaBase ?? yMin);
      svg.append(s('path', { d: `${d}L${X(pts[pts.length - 1].x)},${base}L${X(pts[0].x)},${base}Z`, class: 'area', style: opts.areaStyle || '' }));
    }
    svg.append(s('path', { d, fill: 'none', stroke: color, 'stroke-width': se.width || 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'vector-effect': 'non-scaling-stroke', 'stroke-dasharray': se.dash || null }));
    if (se.dots) for (const p of pts) svg.append(s('circle', { cx: X(p.x), cy: Y(p.y), r: 3, fill: color }));
  });

  for (const mk of opts.markers || []) {
    const pt = opts.series[0].values.find(p => p.x === mk.x);
    if (!pt) continue;
    const c = s('circle', { cx: X(mk.x), cy: Y(pt.y), r: 4.5, fill: mk.color, stroke: 'var(--surface)', 'stroke-width': 2, class: 'marker' });
    if (mk.title) c.append(s('title', {}, mk.title));
    svg.append(c);
  }

  const cursor = s('line', { class: 'cursor', y1: m.t, y2: H - m.b, x1: -10, x2: -10, visibility: 'hidden' });
  svg.append(cursor);
  const current = s('line', { class: 'current', y1: m.t, y2: H - m.b, x1: -10, x2: -10, visibility: 'hidden' });
  svg.append(current);
  wrap.append(svg);
  const tip = tooltip(wrap);
  const xVals = [...new Set(xs)].sort((a, b) => a - b);

  function nearestX(evt) {
    const r = svg.getBoundingClientRect();
    const px = ((evt.clientX - r.left) / r.width) * W;
    let best = xVals[0], bd = Infinity;
    for (const x of xVals) { const dd = Math.abs(X(x) - px); if (dd < bd) { bd = dd; best = x; } }
    return { x: best, rect: r };
  }
  svg.addEventListener('mousemove', evt => {
    const { x, rect } = nearestX(evt);
    cursor.setAttribute('x1', X(x)); cursor.setAttribute('x2', X(x)); cursor.setAttribute('visibility', 'visible');
    const rows = opts.series.map((se, si) => {
      const p = se.values.find(v => v.x === x);
      if (!p || p.y == null) return '';
      return `<div><span class="sw" style="background:${se.color || SERIES[si % SERIES.length]}"></span>${se.name ? se.name + ': ' : ''}<b>${opts.yFormat ? opts.yFormat(p.y) : p.y}</b>${p.label ? ' · ' + p.label : ''}</div>`;
    }).join('');
    const head = opts.xFormat ? `<div class="tip-head">${opts.xFormat(x)}</div>` : '';
    tip.show((X(x) / W) * rect.width, ((evt.clientY - rect.top)), head + rows);
  });
  svg.addEventListener('mouseleave', () => { tip.hide(); cursor.setAttribute('visibility', 'hidden'); });
  if (opts.onClick) {
    svg.style.cursor = 'pointer';
    svg.addEventListener('click', evt => { const { x } = nearestX(evt); opts.onClick(x); });
  }
  wrap.setCurrent = x => {
    const px = x == null ? -10 : X(x);
    current.setAttribute('x1', px); current.setAttribute('x2', px);
    current.setAttribute('visibility', x == null ? 'hidden' : 'visible');
  };
  wrap.svg = svg;
  return wrap;
}

/**
 * Horizontal or vertical bar chart. opts: bars:[{label, value, color?, title?}], max, format, vertical, height
 */
export function barChart(opts) {
  const wrap = h('div', { class: 'bars' + (opts.vertical ? ' vertical' : '') });
  if (!opts.bars.length) { wrap.append(h('div', { class: 'empty' }, opts.emptyText || '–')); return wrap; }
  const max = opts.max ?? Math.max(...opts.bars.map(b => b.value), 1);
  const tip = tooltip(wrap);
  for (const b of opts.bars) {
    const pct = clamp((b.value / max) * 100, 0, 100);
    const fill = h('div', { class: 'bar-fill', style: { [opts.vertical ? 'height' : 'width']: pct + '%', background: b.color || 'var(--series-1)' } });
    const row = h('div', { class: 'bar-row' },
      h('div', { class: 'bar-label' }, b.label),
      h('div', { class: 'bar-track' }, fill),
      h('div', { class: 'bar-value' }, opts.format ? opts.format(b.value, b) : b.value));
    if (b.title) {
      row.addEventListener('mousemove', e => { const r = wrap.getBoundingClientRect(); tip.show(e.clientX - r.left, e.clientY - r.top, b.title); });
      row.addEventListener('mouseleave', () => tip.hide());
    }
    if (b.onClick) { row.classList.add('clickable'); row.addEventListener('click', b.onClick); }
    wrap.append(row);
  }
  return wrap;
}

/** Stacked W/D/L bar. */
export function wdlBar(w, d, l, labels = ['W', 'D', 'L']) {
  const tot = w + d + l || 1;
  const seg = (v, cls, lab) => v ? h('div', { class: 'wdl-seg ' + cls, style: { flexGrow: v }, title: `${lab}: ${v} (${Math.round((v / tot) * 100)}%)` }, Math.round((v / tot) * 100) >= 12 ? Math.round((v / tot) * 100) + '%' : '') : null;
  return h('div', { class: 'wdl' }, seg(w, 'win', labels[0]), seg(d, 'draw', labels[1]), seg(l, 'loss', labels[2]));
}

/** Heat grid (rows x cols) with values 0..1 shading and per-cell titles. */
export function heatGrid({ rows, cols, cell }) {
  const g = h('div', { class: 'heat', style: { gridTemplateColumns: `auto repeat(${cols.length}, 1fr)` } });
  g.append(h('div'));
  cols.forEach(c => g.append(h('div', { class: 'heat-col' }, c)));
  rows.forEach((r, ri) => {
    g.append(h('div', { class: 'heat-row' }, r));
    cols.forEach((c, ci) => {
      const { v, title } = cell(ri, ci);
      g.append(h('div', { class: 'heat-cell', title, style: { '--v': v == null ? 0 : v, opacity: v == null ? 0.25 : 1 } }));
    });
  });
  return g;
}
