// Stockfish 19 (WASM, lite network) wrapper. Runs entirely in a Web Worker.
// Uses the multi-threaded build when the page is cross-origin isolated,
// otherwise the single-threaded build.

export const DEPTHS = { fast: 10, normal: 14, deep: 18 };

function engineFile(threads) {
  const multi = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated && threads > 1;
  return new URL(`../../engine/stockfish-19-lite${multi ? '' : '-single'}.js`, import.meta.url).href;
}

export function defaultThreads() {
  const hc = navigator.hardwareConcurrency || 2;
  return Math.max(1, Math.min(8, hc - 1));
}

/** Parse "info ..." line into an object (only the fields we need). */
export function parseInfo(line) {
  const t = line.split(' ');
  const o = {};
  for (let i = 1; i < t.length; i++) {
    switch (t[i]) {
      case 'depth': o.depth = +t[++i]; break;
      case 'seldepth': o.seldepth = +t[++i]; break;
      case 'multipv': o.multipv = +t[++i]; break;
      case 'nodes': o.nodes = +t[++i]; break;
      case 'nps': o.nps = +t[++i]; break;
      case 'score':
        o.scoreType = t[++i];
        o.score = +t[++i];
        if (t[i + 1] === 'lowerbound' || t[i + 1] === 'upperbound') { o.bound = t[++i]; }
        break;
      case 'pv': o.pv = t.slice(i + 1); i = t.length; break;
    }
  }
  return o;
}

export class Engine {
  constructor({ threads = 1, hash = 32 } = {}) {
    this.threads = threads;
    this.hash = hash;
    this.multiThreaded = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated && threads > 1;
    this.worker = new Worker(engineFile(threads));
    this.listeners = new Set();
    this.queue = Promise.resolve();
    this.worker.onmessage = e => {
      const line = typeof e.data === 'string' ? e.data : String(e.data);
      for (const l of this.listeners) l(line);
    };
    this.worker.onerror = e => console.error('[engine]', e.message || e);
    this.ready = this._init();
    this.currentMultiPV = 1;
  }

  send(cmd) { this.worker.postMessage(cmd); }

  waitFor(pred) {
    return new Promise(resolve => {
      const fn = line => { if (pred(line)) { this.listeners.delete(fn); resolve(line); } };
      this.listeners.add(fn);
    });
  }

  async _init() {
    const ok = this.waitFor(l => l === 'uciok');
    this.send('uci');
    await ok;
    if (this.multiThreaded) this.send(`setoption name Threads value ${this.threads}`);
    this.send(`setoption name Hash value ${this.hash}`);
    await this.isReady();
  }

  async isReady() {
    const r = this.waitFor(l => l === 'readyok');
    this.send('isready');
    await r;
  }

  newGame() {
    return this._enqueue(async () => { this.send('ucinewgame'); await this.isReady(); });
  }

  _enqueue(fn) {
    const p = this.queue.then(() => this.ready).then(fn);
    this.queue = p.catch(() => {});
    return p;
  }

  /**
   * Analyse one position to a fixed depth. Returns lines sorted by multipv with
   * scores from the side-to-move's point of view ({cp} or {mate}) and the pv in UCI.
   */
  analyse(fen, { depth = 14, multipv = 1, movetime } = {}) {
    return this._enqueue(() => new Promise(resolve => {
      const lines = new Map();
      const onLine = line => {
        if (line.startsWith('info') && line.includes(' pv ') && line.includes('score')) {
          const info = parseInfo(line);
          if (info.bound) return;
          lines.set(info.multipv || 1, info);
        } else if (line.startsWith('bestmove')) {
          this.listeners.delete(onLine);
          const best = line.split(' ')[1];
          const out = [...lines.values()]
            .sort((a, b) => a.multipv - b.multipv)
            .map(i => ({ depth: i.depth, score: i.scoreType === 'mate' ? { mate: i.score } : { cp: i.score }, pv: i.pv || [] }));
          resolve({ bestmove: best === '(none)' ? null : best, lines: out });
        }
      };
      this.listeners.add(onLine);
      if (this.currentMultiPV !== multipv) { this.send(`setoption name MultiPV value ${multipv}`); this.currentMultiPV = multipv; }
      this.send(`position fen ${fen}`);
      this.send(movetime ? `go movetime ${movetime}` : `go depth ${depth}`);
    }));
  }

  /**
   * Continuous analysis for the interactive board. onUpdate gets
   * {depth, lines:[{score, pv}]} as the search deepens. Returns a stop() function.
   */
  live(fen, { multipv = 3, maxDepth = 30 } = {}, onUpdate) {
    let stopped = false;
    let stopFn = () => { stopped = true; };
    this._enqueue(() => new Promise(resolve => {
      if (stopped) return resolve();
      const lines = new Map();
      let lastDepth = 0;
      const onLine = line => {
        if (line.startsWith('info') && line.includes(' pv ') && line.includes('score')) {
          const info = parseInfo(line);
          if (info.bound) return;
          lines.set(info.multipv || 1, info);
          if ((info.multipv || 1) === Math.min(multipv, lines.size) && info.depth >= lastDepth) {
            lastDepth = info.depth;
            onUpdate({
              depth: info.depth,
              nps: info.nps,
              lines: [...lines.values()].sort((a, b) => a.multipv - b.multipv)
                .map(i => ({ depth: i.depth, score: i.scoreType === 'mate' ? { mate: i.score } : { cp: i.score }, pv: i.pv || [] })),
            });
          }
        } else if (line.startsWith('bestmove')) {
          this.listeners.delete(onLine);
          resolve();
        }
      };
      this.listeners.add(onLine);
      if (this.currentMultiPV !== multipv) { this.send(`setoption name MultiPV value ${multipv}`); this.currentMultiPV = multipv; }
      this.send(`position fen ${fen}`);
      this.send(`go depth ${maxDepth}`);
      stopFn = () => { this.send('stop'); };
      if (stopped) this.send('stop');
    }));
    return () => { stopped = true; stopFn(); };
  }

  terminate() { this.worker.terminate(); }
}

let shared = null;
export function sharedEngine(threads) {
  if (!shared) shared = new Engine({ threads: threads || defaultThreads(), hash: 64 });
  return shared;
}
