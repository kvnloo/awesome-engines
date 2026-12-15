// Quackles-style progressive asset streamer: performance architecture only, no UI.
// Pure runtime logic with injected fetch/clock so it is deterministic under test.
//
// Invariants (enforced + tested):
//   I1  inFlight <= maxInFlight at every instant.
//   I2  vramMB <= tier budget after every settle (LRU eviction; protected lod2 of the active engine is never evicted).
//   I3  a request whose generation is stale (engine switched / zoom moved on) is aborted and never lands.
//   I4  the active engine always has an lod2 resident once lod2 has loaded, so the view never goes blank.

export const DEVICE_TIERS = Object.freeze({
  mobile: { vramMB: 256, maxInFlight: 3, maxTilePx: 256 },
  laptop: { vramMB: 768, maxInFlight: 6, maxTilePx: 512 },
  desktop: { vramMB: 2048, maxInFlight: 10, maxTilePx: 512 },
});
export const LOD_ORDER = ['lod2', 'lod1', 'lod0']; // coarse -> fine
export const PRIORITY = { lod2: 0, lod1: 1, tile: 2, lod0: 3 };

/** Pick a tier from reported hardware. deviceMemoryGB from navigator.deviceMemory, coarse from matchMedia. */
export function detectTier({ deviceMemoryGB = 8, coarsePointer = false, hardwareConcurrency = 8 } = {}) {
  if (coarsePointer || deviceMemoryGB <= 4) return 'mobile';
  if (deviceMemoryGB <= 8 || hardwareConcurrency <= 8) return 'laptop';
  return 'desktop';
}

export class AssetBudgetManager {
  /**
   * @param {object} o
   * @param {(url:string,{signal:AbortSignal})=>Promise<{bytes:number, data?:any}>} o.fetchAsset
   * @param {string} [o.tier]
   * @param {number} [o.vramMB] override tier budget
   * @param {number} [o.maxInFlight] override tier concurrency
   */
  constructor({ fetchAsset, tier = 'desktop', vramMB, maxInFlight, now = () => Date.now() } = {}) {
    if (typeof fetchAsset !== 'function') throw new TypeError('fetchAsset required');
    const t = DEVICE_TIERS[tier];
    if (!t) throw new RangeError(`unknown tier ${tier}`);
    this.tier = tier; this.budgetBytes = (vramMB ?? t.vramMB) * 1048576; this.maxInFlight = maxInFlight ?? t.maxInFlight;
    this.fetchAsset = fetchAsset; this.now = now;
    this.generation = 0; this.activeEngine = null; this.activeView = null;
    this.queue = []; this.inflight = new Map(); this.resident = new Map(); // key -> {key,engine,lod,bytes,data,last,protected}
    this.counters = { requested: 0, completed: 0, aborted: 0, failed: 0, evictions: 0, staleDropped: 0, maxInFlightSeen: 0, bytesLoaded: 0, hits: 0 };
    this.listeners = new Set();
  }

  get inFlight() { return this.inflight.size; }
  get vramBytes() { let b = 0; for (const r of this.resident.values()) b += r.bytes; return b; }

  /** Highest-detail LOD resident for the active engine (what the renderer should show now). */
  activeLod() {
    const have = new Set([...this.resident.values()].filter(r => r.engine === this.activeEngine && r.kind === 'glb').map(r => r.lod));
    for (const l of ['lod0', 'lod1', 'lod2']) if (have.has(l)) return l;
    return null;
  }

  telemetry() {
    return { inFlight: this.inFlight, queued: this.queue.length, vramMB: +(this.vramBytes / 1048576).toFixed(3), budgetMB: this.budgetBytes / 1048576,
      activeLod: this.activeLod(), evictions: this.counters.evictions, tier: this.tier, generation: this.generation, ...this.counters };
  }
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  #emit() { const t = this.telemetry(); for (const f of this.listeners) f(t); }

  /**
   * Switch engine: aborts every in-flight and queued request of the previous generation, then enqueues the
   * progressive plan for the new one: lod2 first (blocking-priority), then lod1, then visible tiles and lod0 parts.
   */
  setActiveEngine(engineId, manifestEntry) {
    this.generation++;
    this.#abortStale();
    for (const r of this.resident.values()) r.protected = false;
    this.activeEngine = engineId;
    const lod2 = this.resident.get(`${engineId}:lod2`);
    if (lod2) { lod2.protected = true; lod2.last = this.now(); this.counters.hits++; }
    if (manifestEntry) this.#plan(engineId, manifestEntry);
    this.#pump(); this.#emit();
  }

  #plan(engineId, m) {
    const add = (kind, lod, url, prio, extra = {}) => this.#enqueue({ key: extra.key ?? `${engineId}:${lod}`, engine: engineId, kind, lod, url, prio, ...extra });
    if (m.assembly?.lod2) add('glb', 'lod2', m.assembly.lod2, PRIORITY.lod2);
    if (m.assembly?.lod1) add('glb', 'lod1', m.assembly.lod1, PRIORITY.lod1);
  }

  /** Request DZI tiles for the current viewport. Replaces the previous view: older tile requests become stale. */
  setView({ engineId, plate, level, tiles }) {
    if (engineId !== this.activeEngine) return;
    const viewId = `${plate}@${level}`;
    // Stale-abort: tile requests belonging to another zoom level / plate are cancelled right away.
    this.activeView = viewId;
    for (const [k, j] of [...this.inflight]) if (j.kind === 'tile' && j.viewId !== viewId) this.#abort(k, j);
    this.queue = this.queue.filter(j => { const stale = j.kind === 'tile' && j.viewId !== viewId; if (stale) this.counters.staleDropped++; return !stale; });
    for (const t of tiles) this.#enqueue({ key: `${engineId}:tile:${plate}:${level}:${t.x}_${t.y}`, engine: engineId, kind: 'tile', lod: 'tile', url: t.url, prio: PRIORITY.tile, viewId, bytes: t.bytes });
    this.#pump(); this.#emit();
  }

  /** Part-level detail (lod0.glb) for the selected part. Replaces any previous lod0 selection. */
  requestPart(engineId, partId, url) {
    if (engineId !== this.activeEngine) return;
    for (const [k, j] of [...this.inflight]) if (j.lod === 'lod0' && j.part !== partId) this.#abort(k, j);
    this.queue = this.queue.filter(j => !(j.lod === 'lod0' && j.part !== partId));
    this.#enqueue({ key: `${engineId}:lod0:${partId}`, engine: engineId, kind: 'glb', lod: 'lod0', url, prio: PRIORITY.lod0, part: partId });
    this.#pump(); this.#emit();
  }

  #enqueue(job) {
    if (this.resident.has(job.key)) { const r = this.resident.get(job.key); r.last = this.now(); this.counters.hits++; return; }
    if (this.inflight.has(job.key) || this.queue.some(q => q.key === job.key)) return;
    this.counters.requested++;
    this.queue.push({ ...job, gen: this.generation });
    this.queue.sort((a, b) => a.prio - b.prio);
  }

  #abort(key, job) {
    job.controller.abort(); this.inflight.delete(key); this.counters.aborted++;
  }
  #abortStale() {
    for (const [k, j] of [...this.inflight]) if (j.gen !== this.generation) this.#abort(k, j);
    const before = this.queue.length;
    this.queue = this.queue.filter(j => j.gen === this.generation);
    this.counters.staleDropped += before - this.queue.length;
  }

  #pump() {
    while (this.inflight.size < this.maxInFlight && this.queue.length) {
      const job = this.queue.shift();
      const controller = new AbortController();
      const run = { ...job, controller };
      this.inflight.set(job.key, run);
      this.counters.maxInFlightSeen = Math.max(this.counters.maxInFlightSeen, this.inflight.size);
      Promise.resolve().then(() => this.fetchAsset(job.url, { signal: controller.signal })).then(
        res => this.#land(job.key, run, res),
        err => this.#fail(job.key, run, err),
      );
    }
  }

  #land(key, run, res) {
    if (this.inflight.get(key) !== run) return; // aborted: never lands (I3)
    this.inflight.delete(key);
    if (run.gen !== this.generation) { this.counters.staleDropped++; this.#pump(); this.#emit(); return; }
    this.counters.completed++; this.counters.bytesLoaded += res.bytes;
    this.resident.set(key, { key, engine: run.engine, kind: run.kind, lod: run.lod, bytes: res.bytes, data: res.data, last: this.now(), protected: run.lod === 'lod2' && run.engine === this.activeEngine, viewId: run.viewId, part: run.part });
    this.#evict(); this.#pump(); this.#emit();
  }
  #fail(key, run, err) {
    if (this.inflight.get(key) !== run) return;
    this.inflight.delete(key);
    if (err?.name !== 'AbortError') this.counters.failed++;
    this.#pump(); this.#emit();
  }

  /** LRU eviction until under budget. Never evicts the protected active lod2 (I4); lod2 of other engines go last. */
  #evict() {
    while (this.vramBytes > this.budgetBytes) {
      const victims = [...this.resident.values()].filter(r => !r.protected)
        .sort((a, b) => (a.engine === this.activeEngine) - (b.engine === this.activeEngine) || (a.lod === 'lod2') - (b.lod === 'lod2') || a.last - b.last);
      // Prefer: other engines first (their lod1/tiles/lod0 before their lod2), then the active engine's oldest.
      const v = victims[0];
      if (!v) break; // only protected data left; budget is below one lod2: reported, not hidden
      this.resident.delete(v.key); this.counters.evictions++;
    }
  }

  /** Resolves when queue and in-flight are both empty. */
  async idle() {
    while (this.inflight.size || this.queue.length) await new Promise(r => setTimeout(r, 0));
  }
}
