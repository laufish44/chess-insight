// Small DOM + misc helpers shared by all pages.

// Our pages build children with conditionals (`cond ? el : null`); let replaceChildren/append
// skip null/false and flatten arrays, like h() does. Only affects Chess Insight's own pages.
for (const proto of [Element.prototype, DocumentFragment.prototype]) {
  for (const name of ['replaceChildren', 'append', 'prepend']) {
    const orig = proto[name];
    if (orig.__ci) continue;
    const patched = function (...kids) { return orig.apply(this, kids.flat(Infinity).filter(k => k != null && k !== false)); };
    patched.__ci = true;
    proto[name] = patched;
  }
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** Hyperscript-style element builder: h('div', {class:'x', onclick}, child, ...) */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
    children.unshift(attrs);
    attrs = null;
  }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') {
      for (const [sk, sv] of Object.entries(v)) {
        if (sk.startsWith('--')) el.style.setProperty(sk, sv);
        else el.style[sk] = sv;
      }
    }
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

const SVGNS = 'http://www.w3.org/2000/svg';
export function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const sum = arr => arr.reduce((a, b) => a + b, 0);
export const mean = arr => (arr.length ? sum(arr) / arr.length : null);
export const round = (v, d = 0) => (v == null || Number.isNaN(v) ? null : Math.round(v * 10 ** d) / 10 ** d);
export const sleep = ms => new Promise(r => setTimeout(r, ms));

export function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function groupBy(arr, keyFn) {
  const m = new Map();
  for (const x of arr) {
    const k = keyFn(x);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(x);
  }
  return m;
}

export function download(filename, data, type = 'text/plain') {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const a = h('a', { href: URL.createObjectURL(blob), download: filename });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

export function toast(msg, ms = 2600) {
  let box = document.getElementById('toasts');
  if (!box) { box = h('div', { id: 'toasts' }); document.body.append(box); }
  const t = h('div', { class: 'toast' }, msg);
  box.append(t);
  setTimeout(() => t.classList.add('out'), ms);
  setTimeout(() => t.remove(), ms + 400);
}

export const isExtension = typeof chrome !== 'undefined' && !!chrome.runtime?.id;

/**
 * Which Chromium browser is this? The extension itself is identical in Chrome, Edge,
 * Opera and Opera GX; only links (extensions page) and performance tips differ.
 */
export function browserInfo() {
  const brands = (navigator.userAgentData?.brands || []).map(b => b.brand);
  const ua = navigator.userAgent || '';
  const has = re => brands.some(b => re.test(b));
  if (has(/Opera GX/i) || /OPRGX|Edition GX/i.test(ua)) return { key: 'operagx', name: 'Opera GX', extPage: 'opera://extensions' };
  if (has(/Opera/i) || /\bOPR\//.test(ua)) return { key: 'opera', name: 'Opera', extPage: 'opera://extensions' };
  if (has(/Edge/i) || /\bEdg\//.test(ua)) return { key: 'edge', name: 'Microsoft Edge', extPage: 'edge://extensions' };
  if (has(/Brave/i)) return { key: 'brave', name: 'Brave', extPage: 'brave://extensions' };
  return { key: 'chrome', name: 'Chrome', extPage: 'chrome://extensions' };
}

export function extUrl(path) {
  return isExtension ? chrome.runtime.getURL(path) : new URL('../../' + path, import.meta.url).href;
}

export function fmtClock(sec) {
  if (sec == null) return '';
  const neg = sec < 0; sec = Math.abs(sec);
  const m = Math.floor(sec / 60), s2 = sec - m * 60;
  const ss = s2 < 10 && m < 1 ? s2.toFixed(1) : String(Math.floor(s2)).padStart(2, '0');
  return (neg ? '-' : '') + (m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}` : m) + ':' + ss;
}

export function fmtEval(ev, pov = 'w') {
  if (!ev) return '';
  if (ev.mate != null) {
    if (ev.mate === 0) return '#';
    const m = pov === 'w' ? ev.mate : -ev.mate;
    return (m > 0 ? '+M' : '-M') + Math.abs(m);
  }
  const cp = (pov === 'w' ? ev.cp : -ev.cp) / 100;
  return (cp > 0 ? '+' : '') + cp.toFixed(cp >= 10 || cp <= -10 ? 1 : 2);
}

export function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function svgToPng(svgEl, width, height, background) {
  return new Promise((resolve, reject) => {
    const clone = svgEl.cloneNode(true);
    clone.setAttribute('xmlns', SVGNS);
    clone.setAttribute('width', width);
    clone.setAttribute('height', height);
    // inline computed colours so CSS variables survive serialisation
    const srcNodes = [svgEl, ...svgEl.querySelectorAll('*')];
    const dstNodes = [clone, ...clone.querySelectorAll('*')];
    srcNodes.forEach((n, i) => {
      const cs = getComputedStyle(n);
      for (const p of ['fill', 'stroke', 'stroke-width', 'font-size', 'font-family', 'opacity', 'stroke-dasharray']) {
        dstNodes[i].style.setProperty(p, cs.getPropertyValue(p));
      }
    });
    const data = new XMLSerializer().serializeToString(clone);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = width * 2; c.height = height * 2;
      const ctx = c.getContext('2d');
      ctx.scale(2, 2);
      if (background) { ctx.fillStyle = background; ctx.fillRect(0, 0, width, height); }
      ctx.drawImage(img, 0, 0, width, height);
      c.toBlob(resolve, 'image/png');
    };
    img.onerror = reject;
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(data);
  });
}
