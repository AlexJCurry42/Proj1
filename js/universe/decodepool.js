// Map of the universe: the pool of decode workers (ENGINE-DESIGN.md 8.1).
// Two module workers (decodeworker.js) by default, each taking one point
// file at a time; files wait in order for a free worker. The pool is made
// per map session and terminated when the session ends, so no worker
// outlives a visit (the leak scenario counts them).

/**
 * A decoded point file as the worker returns it: parseUPC's result plus the chunk table.
 * @typedef {{header: any, count: number, points: Int16Array, attrs: Record<string, Uint8Array>,
 *   chunks: import('./chunks.js').Chunk[]}} DecodedPoints
 */

/** Workers alive in this page, over every pool: the leak scenario's count. */
let alive = 0;
/** How many decode workers exist right now. */
export const decodeWorkersAlive = () => alive;

/**
 * @param {{size?: number, url?: URL | string}} [options]
 * @returns {{decode: (buffer: ArrayBuffer, job: {sha256: string | null, id: string}) => Promise<DecodedPoints>,
 *   terminate: () => void, size: number}}
 */
export function createDecodePool({ size = 2, url = new URL('./decodeworker.js', import.meta.url) } = {}) {
  /** @type {{worker: Worker, busy: boolean}[]} */
  const workers = [];
  /** @type {{buffer: ArrayBuffer, job: {sha256: string | null, id: string}, resolve: (d: DecodedPoints) => void, reject: (e: Error) => void}[]} */
  const queue = [];
  /** @type {Map<number, {resolve: (d: DecodedPoints) => void, reject: (e: Error) => void, slot: {worker: Worker, busy: boolean}}>} */
  const waiting = new Map();
  let nextId = 1, ended = false;

  function slot() {
    const free = workers.find((w) => !w.busy);
    if (free || workers.length >= size) return free || null;
    const worker = new Worker(url, { type: 'module' });
    alive++;
    const s = { worker, busy: false };
    worker.addEventListener('message', (e) => {
      const w = waiting.get(e.data.id);
      if (!w) return;
      waiting.delete(e.data.id);
      s.busy = false;
      if (e.data.ok) w.resolve(e.data);
      else w.reject(new Error(e.data.error));
      pump();
    });
    worker.addEventListener('error', (e) => {
      // A worker that cannot run at all fails what it holds; the pool carries on with a new one.
      for (const [id, w] of waiting) if (w.slot === s) { waiting.delete(id); w.reject(new Error(e.message || 'decode worker failed')); }
      e.preventDefault();
      worker.terminate();
      alive--;
      workers.splice(workers.indexOf(s), 1);
      pump();
    });
    workers.push(s);
    return s;
  }

  function pump() {
    while (!ended && queue.length) {
      const s = slot();
      if (!s) return;
      const task = /** @type {(typeof queue)[number]} */ (queue.shift());
      const id = nextId++;
      s.busy = true;
      waiting.set(id, { resolve: task.resolve, reject: task.reject, slot: s });
      s.worker.postMessage({ id, buffer: task.buffer, sha256: task.job.sha256, name: task.job.id }, [task.buffer]);
    }
  }

  return {
    size,
    decode(buffer, job) {
      if (ended) return Promise.reject(new Error('the decode pool has ended'));
      return new Promise((resolve, reject) => { queue.push({ buffer, job, resolve, reject }); pump(); });
    },
    /** End every worker now; what was waiting fails. */
    terminate() {
      if (ended) return;
      ended = true;
      for (const w of workers) { w.worker.terminate(); alive--; }
      workers.length = 0;
      for (const w of waiting.values()) w.reject(new Error('the decode pool has ended'));
      waiting.clear();
      for (const t of queue) t.reject(new Error('the decode pool has ended'));
      queue.length = 0;
    }
  };
}
