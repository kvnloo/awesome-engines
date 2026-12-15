import test from 'node:test';
import assert from 'node:assert/strict';
import { ENGINES } from '../catalog.mjs';
import { solveEngine, engineSankey } from '../src/physics/engine-model.mjs';
import { loopWork } from '../src/physics/core.mjs';
import { resolveRoute, routeHash } from '../src/router.mjs';

// Efficiency sanity bands per solver: [min, max]. Ideal-cycle ceilings are intentionally wide but physically bounded.
const BAND = {
  otto: [0.3, 0.75], diesel: [0.35, 0.75], twostroke: [0.2, 0.7], lenoir: [0.01, 0.2], stirling: [0.3, 0.7], atmospheric: [0.0005, 0.05] /* Newcomen ~0.5-1%, Watt separate condenser ~2-4% */,
  savery: [0, 0.02], 'reaction-jet': [0, 0.3], 'steam-indicator': [0.03, 0.3], 'rankine-turbine': [0.25, 0.45], 'brayton-turbojet': [0.05, 0.4],
  'brayton-turbofan': [0.25, 0.5], homopolar: [0, 0.99], 'pmsm-dq': [0.85, 0.99], 'wankel-otto': [0.3, 0.75], 'radial-otto': [0.3, 0.7],
  'atkinson-hybrid': [0.4, 0.75], 'otto-multi': [0.3, 0.75],
};

test('catalog still has all 22 engines with unique ids', () => {
  assert.equal(ENGINES.length, 22);
  assert.equal(new Set(ENGINES.map(e => e.id)).size, 22);
});

for (const engine of ENGINES) {
  test(`engine ${engine.id}: solver dispatch, energy conservation, efficiency band, finite numbers`, () => {
    const r = solveEngine(engine, { rpm: 3000 });
    assert.ok(BAND[r.solver], `no band for solver ${r.solver}`);
    const [lo, hi] = BAND[r.solver];
    assert.ok(r.efficiency >= lo && r.efficiency <= hi, `${engine.id} ${r.solver} eta ${r.efficiency} not in [${lo},${hi}]`);
    const e = r.energyBalance;
    assert.ok(Math.abs(e.residual) <= 1e-6 * Math.max(1, Math.abs(e.in)), `energy residual ${e.residual} of ${e.in}`);
    assert.ok(e.out >= -1e-9 && e.work <= e.in + 1e-9, 'second law: work <= heat in');
    const walk = (v, path) => { if (typeof v === 'number') assert.ok(Number.isFinite(v), `${engine.id} ${path} not finite`); else if (v && typeof v === 'object' && !(path.split('.').length > 4)) for (const [k, x] of Object.entries(v)) if (!['samples'].includes(k)) walk(x, `${path}.${k}`); };
    walk(r.thermo, 'thermo');
    if (r.thermo?.pv?.length > 3 && ['otto', 'diesel', 'dual', 'atkinson', 'twostroke', 'stirling'].some(k => r.thermo.kind?.startsWith(k))) {
      assert.ok(Math.abs(loopWork(r.thermo.pv) - r.thermo.work) <= Math.abs(r.thermo.work) * 0.03, 'P-V loop area matches cycle work');
    }
    const s = engineSankey(r);
    assert.ok(Math.abs(s.residualKw) < 1e-9, 'Sankey closes');
    assert.ok(Math.abs(s.nodes[1].kw - 100 * Math.max(0.01, Math.min(0.9, r.efficiency))) < 1e-6);
  });
}

test('f1-2026: ERS lap attached, stamped, balanced, no MGU-H', () => {
  const r = solveEngine(ENGINES.find(e => e.id === 'f1-2026'));
  assert.equal(r.ers.stamp, 'RULES-LEVEL SIMULATED');
  assert.ok(Math.abs(r.ers.checks.balanceErrMJ) < 1e-9 && r.ers.checks.withinCap && r.ers.checks.kLimitRespected);
  assert.equal(r.ers.rules.hasMguH, false);
});

test('hash routing contract: valid, encoded, unknown and malformed hashes', () => {
  assert.deepEqual(resolveRoute('#v8', ENGINES), { id: 'v8', matched: true, requested: 'v8' });
  assert.equal(resolveRoute(routeHash('f1-2026'), ENGINES).id, 'f1-2026');
  assert.deepEqual(resolveRoute('#nope', ENGINES), { id: ENGINES[0].id, matched: false, requested: 'nope' });
  assert.equal(resolveRoute('#%E0%A4%A', ENGINES).id, ENGINES[0].id);
  assert.equal(resolveRoute('', ENGINES).id, ENGINES[0].id);
});
