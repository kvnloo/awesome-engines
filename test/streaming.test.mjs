import test from 'node:test';
import assert from 'node:assert/strict';
import { AssetBudgetManager, DEVICE_TIERS, detectTier } from '../src/streaming/budget.mjs';
import { validateManifest, levelSize, tileCount, totalTiles, visibleTiles, levelForScale } from '../src/streaming/manifest.mjs';

const MB = 1048576;
/** Fake network: each fetch is a deferred the test resolves manually; honours AbortSignal. */
function net(sizes = {}) {
  const calls = [];
  const fetchAsset = (url, { signal }) => new Promise((resolve, reject) => {
    const call = { url, aborted: false, resolve: () => resolve({ bytes: (sizes[url] ?? 1) * MB, data: url }) };
    signal.addEventListener('abort', () => { call.aborted = true; const e = new Error('abort'); e.name = 'AbortError'; reject(e); });
    calls.push(call);
  });
  return { calls, fetchAsset, pending: () => calls.filter(c => !c.aborted && !c.done) };
}
const tick = () => new Promise(r => setImmediate(r));
const entry = id => ({ assembly: { lod2: `${id}/l2.glb`, lod1: `${id}/l1.glb` } });
const tiles = n => Array.from({ length: n }, (_, i) => ({ x: i, y: 0, url: `t${i}.webp` }));

test('I1 bounded in-flight: never exceeds tier concurrency even with 50 tiles queued', async () => {
  const n = net(); const m = new AssetBudgetManager({ fetchAsset: n.fetchAsset, tier: 'mobile' });
  m.setActiveEngine('a', entry('a'));
  m.setView({ engineId: 'a', plate: 'p', level: 3, tiles: tiles(50) });
  await tick();
  assert.equal(m.inFlight, DEVICE_TIERS.mobile.maxInFlight);
  assert.ok(m.counters.maxInFlightSeen <= DEVICE_TIERS.mobile.maxInFlight);
  assert.equal(m.queue.length, 50 + 2 - DEVICE_TIERS.mobile.maxInFlight);
});

test('progressive order: lod2 requested before lod1 before tiles', async () => {
  const n = net(); const m = new AssetBudgetManager({ fetchAsset: n.fetchAsset, tier: 'mobile', maxInFlight: 1 });
  m.setActiveEngine('a', entry('a'));
  m.setView({ engineId: 'a', plate: 'p', level: 1, tiles: tiles(2) });
  for (let i = 0; i < 4; i++) { await tick(); n.calls.filter(c => !c.done).forEach(c => { if (!c.done) { c.done = true; c.resolve(); } }); await tick(); }
  assert.deepEqual(n.calls.map(c => c.url).slice(0, 4), ['a/l2.glb', 'a/l1.glb', 't0.webp', 't1.webp']);
});

test('I3 stale abort: engine switch aborts the old engine\'s in-flight and drops its queue', async () => {
  const n = net(); const m = new AssetBudgetManager({ fetchAsset: n.fetchAsset, tier: 'mobile' });
  m.setActiveEngine('a', entry('a'));
  m.setView({ engineId: 'a', plate: 'p', level: 2, tiles: tiles(10) });
  await tick();
  const first = n.calls.slice();
  m.setActiveEngine('b', entry('b'));
  await tick();
  assert.ok(first.every(c => c.aborted), 'every old in-flight request aborted');
  assert.ok(m.counters.aborted >= 3 && m.counters.staleDropped >= 9);
  // A late resolution of an aborted job must not land.
  first.forEach(c => c.resolve());
  await tick();
  assert.equal([...m.resident.values()].filter(r => r.engine === 'a').length, 0);
});

test('stale abort on rapid zoom: older level tiles aborted, same level kept', async () => {
  const n = net(); const m = new AssetBudgetManager({ fetchAsset: n.fetchAsset, tier: 'desktop' });
  m.setActiveEngine('a', null);
  m.setView({ engineId: 'a', plate: 'p', level: 3, tiles: tiles(4) });
  await tick();
  m.setView({ engineId: 'a', plate: 'p', level: 4, tiles: tiles(4).map(t => ({ ...t, url: `z${t.url}` })) });
  await tick();
  assert.equal(n.calls.filter(c => c.aborted).length, 4);
  assert.equal(n.calls.filter(c => !c.aborted).length, 4);
  assert.equal(m.telemetry().aborted, 4);
});

test('I2+I4 VRAM budget: LRU evicts other engines, never the protected active lod2', async () => {
  const sizes = { 'a/l2.glb': 60, 'a/l1.glb': 120, 'b/l2.glb': 60, 'b/l1.glb': 120 };
  const n = net(sizes); const m = new AssetBudgetManager({ fetchAsset: n.fetchAsset, vramMB: 200, maxInFlight: 4 });
  m.setActiveEngine('a', entry('a')); await tick(); n.calls.forEach(c => c.resolve()); await m.idle();
  assert.equal(m.activeLod(), 'lod1');
  const before = n.calls.length;
  m.setActiveEngine('b', entry('b')); await tick(); n.calls.slice(before).forEach(c => c.resolve()); await m.idle();
  const t = m.telemetry();
  assert.ok(t.vramMB <= 200, `vram ${t.vramMB}`);
  assert.ok(t.evictions >= 1);
  assert.ok(m.resident.has('b:lod2') && m.resident.get('b:lod2').protected);
  assert.equal(t.activeLod, 'lod1');
});

test('instant lod2 retention: switching back finds lod2 resident (hit, no refetch) while lod1 streams', async () => {
  const n = net(); const m = new AssetBudgetManager({ fetchAsset: n.fetchAsset, vramMB: 500 });
  m.setActiveEngine('a', entry('a')); await tick(); n.calls.forEach(c => c.resolve()); await m.idle();
  m.setActiveEngine('b', entry('b')); await tick(); n.calls.filter(c => !c.aborted).forEach(c => c.resolve()); await m.idle();
  const fetches = n.calls.length;
  m.setActiveEngine('a', entry('a'));
  assert.equal(m.activeLod() !== null, true, 'a renderable lod exists synchronously after switch');
  await tick(); assert.equal(n.calls.length, fetches, 'no refetch for resident lods');
  assert.ok(m.counters.hits >= 2);
});

test('part lod0 request replaces previous part; telemetry fields exist', async () => {
  const n = net(); const m = new AssetBudgetManager({ fetchAsset: n.fetchAsset, tier: 'desktop' });
  m.setActiveEngine('a', null);
  m.requestPart('a', 'piston', 'a/piston.glb'); await tick();
  m.requestPart('a', 'valve', 'a/valve.glb'); await tick();
  assert.equal(n.calls[0].aborted, true); assert.equal(n.calls[1].aborted, false);
  for (const k of ['inFlight', 'evictions', 'vramMB', 'activeLod']) assert.ok(k in m.telemetry(), k);
});

test('failures counted, abort not counted as failure', async () => {
  const m = new AssetBudgetManager({ fetchAsset: async () => { throw new Error('404'); }, tier: 'desktop' });
  m.setActiveEngine('a', entry('a')); await m.idle(); await tick();
  assert.equal(m.counters.failed, 2); assert.equal(m.counters.aborted, 0);
});

test('tier detection: phone vs desktop budgets', () => {
  assert.equal(detectTier({ coarsePointer: true }), 'mobile');
  assert.equal(detectTier({ deviceMemoryGB: 32, hardwareConcurrency: 16 }), 'desktop');
  assert.ok(DEVICE_TIERS.mobile.vramMB < DEVICE_TIERS.desktop.vramMB);
});

test('manifest validator: accepts a good manifest, rejects traversal / bad pyramid / missing lod2', () => {
  const plate = { width: 16384, height: 8192, tileSize: 512, format: 'webp', base: 'tiles/a', maxLevel: 14 };
  const good = { schemaVersion: 1, engines: { 'v8-engine': { assembly: { lod2: 'models/v8/l2.glb', lod1: 'models/v8/l1.glb' }, parts: { piston: { lod0: 'models/v8/piston.glb' } }, plates: { macro: plate } } } };
  assert.deepEqual(validateManifest(good), { ok: true, errors: [] });
  const bad = structuredClone(good); bad.engines['v8-engine'].assembly = { lod1: '../etc/x.glb' }; bad.engines['v8-engine'].plates.macro.maxLevel = 9;
  const r = validateManifest(bad);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => /lod2/.test(e)) && r.errors.some(e => /lod1/.test(e)) && r.errors.some(e => /maxLevel/.test(e)));
});

test('DZI math: gigapixel pyramid size, tile counts, visible tiles centre-out', () => {
  const plate = { width: 40000, height: 30000, tileSize: 512, format: 'webp', base: 'tiles/x', maxLevel: Math.ceil(Math.log2(40000)) };
  assert.equal(plate.maxLevel, 16);
  assert.deepEqual(levelSize(plate, 16), { width: 40000, height: 30000 });
  assert.deepEqual(levelSize(plate, 15), { width: 20000, height: 15000 });
  assert.deepEqual(tileCount(plate, 16), { cols: 79, rows: 59 });
  assert.equal(tileCount(plate, 0).cols, 1);
  assert.ok(totalTiles(plate) > 79 * 59 && totalTiles(plate) < 79 * 59 * 1.4);
  const v = visibleTiles(plate, 16, { x: 1000, y: 1000, w: 1024, h: 600 }, 'cdn/');
  assert.ok(v.length >= 4 && v.every(t => t.url.startsWith('cdn/tiles/x/16/')));
  assert.equal(levelForScale(plate, 1), 16); assert.equal(levelForScale(plate, 4), 14);
});
