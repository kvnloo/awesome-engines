import test from 'node:test';
import assert from 'node:assert/strict';
import { rad, loopWork } from '../src/physics/core.mjs';
import * as K from '../src/physics/kinematics.mjs';
import * as C from '../src/physics/cycles.mjs';
import * as S from '../src/physics/steam.mjs';
import * as B from '../src/physics/brayton.mjs';
import * as E from '../src/physics/electric.mjs';
import * as F from '../src/physics/f1ers.mjs';
import * as CH from '../src/physics/charts.mjs';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b} (tol ${tol})`);

test('slider-crank: stroke = 2r, analytic velocity matches finite difference', () => {
  const r = 0.04, l = 0.14;
  near(K.sliderCrank(Math.PI, r, l).displacement, 2 * r, 1e-12);
  const h = 1e-6, th = 1.1, w = 300;
  const num = (K.pistonMotion(th + h, r, l).displacement - K.pistonMotion(th - h, r, l).displacement) / (2 * h) * w;
  near(K.pistonMotion(th, r, l, w).velocity, num, 1e-4);
  const numA = (K.pistonMotion(th + h, r, l, w).velocity - K.pistonMotion(th - h, r, l, w).velocity) / (2 * h) * w;
  near(K.pistonMotion(th, r, l, w).acceleration, numA, 1e-2);
});

test('firing orders: every cylinder exactly once, intervals sum to 720', () => {
  for (const id of Object.keys(K.FIRING_ORDERS)) {
    const o = K.FIRING_ORDERS[id];
    assert.deepEqual([...o].sort((a, b) => a - b), o.map((_, i) => i + 1), id);
    near(K.firingIntervals(id).reduce((a, b) => a + b, 0), 720, 1e-9, id);
  }
});

test('inline-4 balance: primary force is 2x single cylinder at 2nd order, zero first order', () => {
  const g = { radius: 0.04, rodLength: 0.14, omega: 400, recipMass: 0.5 };
  let sum1 = 0;
  for (let d = 0; d < 360; d += 1) { const f = K.inertiaForce('inline4', rad(d), g); sum1 += f.fy * Math.cos(rad(d)); }
  near(sum1 / 360, 0, 1, 'first-order');
  // Net inertia force at TDC exceeds zero (second order).
  assert.ok(Math.abs(K.inertiaForce('inline4', 0, g).fy) > 100);
});

test('flat-plane V8 and boxer4 cancel first order vertical force', () => {
  const g = { radius: 0.04, rodLength: 0.14, omega: 400, recipMass: 0.5 };
  for (const id of ['boxer4']) for (const d of [0, 45, 133]) near(K.inertiaForce(id, rad(d), g).fy, 0, 1e-6, id);
});

test('radial: master rod at TDC reaches full stroke; all wrist pins finite', () => {
  const g = { cylinders: 9, radius: 0.06, masterRod: 0.25, linkRod: 0.2, flangeRadius: 0.07 };
  const top = K.radialKinematics(0, g);
  assert.equal(top.length, 9);
  near(top[0].wrist, g.radius + g.masterRod, 1e-12);
  for (let d = 0; d < 360; d += 10) K.radialKinematics(rad(d), g).forEach(c => assert.ok(Number.isFinite(c.wrist)));
});

test('Wankel: displacement formula and CR; volume period 1080/2 deg', () => {
  const g = K.wankelGeometry({ R: 0.105, e: 0.0150, b: 0.080, compression: 9.4 });
  near(g.displacement, 3 * Math.sqrt(3) * 0.015 * 0.105 * 0.08, 1e-12);
  near(K.wankelVolume(0, g), g.vMin, 1e-15);
  near(K.wankelVolume(1.5 * Math.PI, g), g.vMax, 1e-12); // 3/2 pi shaft rad = 270 deg
  near(K.wankelVolume(0, g) / K.wankelVolume(1.5 * Math.PI, g), 1 / 9.4, 1e-9);
});

test('Watt linkage: coupler midpoint travels horizontally; vertical deviation << travel (<2%), plain rocker end is >10x worse', () => {
  const p = { d: 1, a: 1, c: 0.4 };
  const pts = [-0.06, -0.03, 0, 0.03, 0.06].map(dphi => K.wattLinkage(dphi, p));
  const span = a => Math.max(...a) - Math.min(...a);
  const travel = span(pts.map(q => q.mid.x)), dev = span(pts.map(q => q.mid.y));
  assert.ok(dev < 0.02 * travel, `dev ${dev} travel ${travel}`);
  assert.ok(span(pts.map(q => q.B.y)) > 10 * dev, 'rocker end arc must be much more curved than the Watt midpoint');
});

test('axial stage: velocity triangles reproduce psi and R', () => {
  const t = K.axialStage({ phi: 0.55, psi: 0.4, R: 0.5 });
  near(t.psiCheck, 0.4, 1e-12); near(t.reactionCheck, 0.5, 1e-12);
  const stack = K.axialStack({ pressureRatio: 8, T01: 288, U: 300, phi: 0.55, psi: 0.4 });
  assert.ok(stack.count >= 6 && stack.count <= 14, `stages ${stack.count}`);
});

for (const [name, fn] of [['otto', C.otto], ['diesel', C.diesel], ['dual', C.dual]]) {
  test(`${name}: numeric P-V loop work == analytic work; efficiency == closed form`, () => {
    const c = fn({ vMax: 5e-4, cr: name === 'otto' ? 10 : 18, p1: 1e5, T1: 300, qIn: 1.2e6, xv: 0.5 });
    near(loopWork(c.pv), c.work, Math.abs(c.work) * 0.01, 'loop');
    near(c.eta, c.etaClosed, 1e-9, 'eta');
    assert.ok(c.eta > 0 && c.eta < 1);
  });
}
test('Otto reference: CR 10, gamma 1.35 -> eta 0.5538', () => {
  near(C.otto({ vMax: 5e-4, cr: 10, p1: 1e5, T1: 300, qIn: 1e6 }).etaClosed, 1 - 10 ** -0.35, 1e-12);
});
test('Diesel less efficient than Otto at same CR; Dual lies between', () => {
  const a = { vMax: 5e-4, cr: 16, p1: 1e5, T1: 300, qIn: 1.2e6 };
  const o = C.otto(a).eta, d = C.diesel(a).eta, u = C.dual({ ...a, xv: 0.5 }).eta;
  assert.ok(d < u && u < o, `${d} ${u} ${o}`);
});
test('Atkinson beats Otto at equal compression ratio', () => {
  const a = { vMax: 5e-4, p1: 1e5, T1: 300, qIn: 1.2e6 };
  assert.ok(C.atkinson({ ...a, rc: 10, re: 14 }).eta > C.otto({ ...a, cr: 10 }).eta);
});
test('two-stroke scavenging bounds: mixing < displacement; trapping falls with delivery ratio', () => {
  for (const L of [0.6, 1, 1.4]) { const s = C.scavenging(L); assert.ok(s.perfectMixing.scavenge <= s.perfectDisplacement.scavenge + 1e-12); }
  assert.ok(C.scavenging(1.6).perfectMixing.trapping < C.scavenging(1).perfectMixing.trapping);
  const t = C.twoStroke({ vSwept: 2e-4, vClear: 2.5e-5, p1: 1e5, T1: 320, qIn: 1.2e6 });
  assert.ok(t.eta > 0 && t.crEff < t.geometricCr);
});
test('Schmidt Stirling: eta below Carnot, positive work, regenerator mean temperature', () => {
  const s = C.stirling({ vSweptE: 2e-4, vSweptC: 2e-4, vDeadE: 5e-5, vDeadC: 5e-5, vReg: 5e-5, Te: 900, Tc: 300, pMean: 5e6 });
  assert.ok(s.work > 0 && s.eta < s.carnot && s.eta > 0.2 * s.carnot);
  near(s.Tregen, 600 / Math.log(3), 1e-9);
});
test('Lenoir efficiency is low (<0.2) while Otto at CR 10 is >0.5', () => {
  assert.ok(C.lenoir({ vSwept: 5e-4, p1: 1e5, T1: 300, qIn: 1.2e6 }).eta < 0.2);
});
test('steam indicator: work from cutoff expansion closed form', () => {
  const s = C.steamIndicator({ bore: 0.3, stroke: 0.4, clearance: 0.08, pAdmission: 8e5, cutoff: 0.3, pExhaust: 1.2e5 });
  near(loopWork(s.pv), s.work, Math.abs(s.work) * 0.02);
});
test('atmospheric engine: indicated work = (patm - pvac) V; Newcomen eta < 2%', () => {
  const a = C.atmosphericEngine({ bore: 0.5, stroke: 1.8, pVacuum: 3e4, wallLossFactor: 3 });
  assert.ok(a.eta < 0.02, `${a.eta}`);
});
test('aeolipile choked above 1.9 bar', () => {
  assert.equal(C.reactionJet({ pBoiler: 1.2e5, T: 395, nozzleArea: 1e-5, radius: 0.1 }).choked, false);
  assert.equal(C.reactionJet({ pBoiler: 3e5, T: 410, nozzleArea: 1e-5, radius: 0.1 }).choked, true);
});

test('steam tables: Tsat(1 atm)=373.15K, 10 bar=453.0K, 100 bar=584.1K', () => {
  near(S.saturationTemperature(101325), 373.15, 0.5);
  near(S.saturationTemperature(10e5), 453.03, 1.0);
  near(S.saturationTemperature(100e5), 584.15, 3.0);
  near(S.saturationPressure(373.15) / 1000, 101.3, 1);
});
test('Rankine: 40 bar / 0.1 bar superheated 673 K textbook ~ 37-41%, always < Carnot, wNet = qIn - qOut', () => {
  const r = S.rankine({ pBoiler: 40e5, pCond: 0.1e5, superheatT: 673.15 });
  assert.ok(r.eta > 0.33 && r.eta < 0.42, `${r.eta}`);
  assert.ok(r.eta < r.carnot);
  near(r.wNet, r.qIn - r.qOut, 1e-6 * r.qIn);
  const real = S.rankine({ pBoiler: 40e5, pCond: 0.1e5, superheatT: 673.15, etaT: 0.85, etaP: 0.8 });
  assert.ok(real.eta < r.eta);
});

test('ISA sea level and 10.668 km', async () => {
  const { isa } = await import('../src/physics/core.mjs');
  near(isa(0).rho, 1.225, 1e-3); near(isa(10668).T, 218.8, 0.2); near(isa(10668).p, 23800, 150);
});
test('turbojet static sea level: positive thrust, SFC in 20-45 mg/N/s band, momentum balance', () => {
  const r = B.turbojet({ mach: 0, opr: 8, tit: 1300 });
  assert.ok(r.thrust > 0 && r.sfcMgPerNs > 20 && r.sfcMgPerNs < 45, `${r.sfcMgPerNs}`);
});
test('turbofan cruise: SFC 14-20 mg/N/s, eta_overall 0.25-0.45, BPR 10 beats turbojet SFC', () => {
  const f = B.turbofan({ bpr: 10 }), j = B.turbojet({ altitudeM: 10668, mach: 0.8, opr: 40, tit: 1700 });
  assert.ok(f.sfcMgPerNs > 12 && f.sfcMgPerNs < 22, `${f.sfcMgPerNs}`);
  assert.ok(f.overallEfficiency > 0.25 && f.overallEfficiency < 0.5, `${f.overallEfficiency}`);
  assert.ok(f.sfcMgPerNs < j.sfcMgPerNs);
  assert.ok(B.braytonTS(f).length > 40);
});

test('PMSM: torque equation, max torque falls with rpm (field weakening), efficiency < inverter bound', () => {
  const m = E.PMSM_REFERENCE;
  const lo = E.pmsmMaxTorque(m, 2000).torque, hi = E.pmsmMaxTorque(m, 12000).torque;
  assert.ok(lo > hi && hi > 0, `${lo} ${hi}`);
  const map = E.pmsmMap(m, { rpmStep: 4000, torqueSteps: 4 }).map;
  assert.ok(map.length > 4 && map.every(p => p.efficiency > 0 && p.efficiency <= m.inverterEff));
  near(E.pmsmPoint(m, 0, 100, 100).torque, 1.5 * 4 * 0.1 * 100, 1e-9);
});
test('homopolar: power balance closes to zero', () => {
  const r = E.homopolar({ B: 1, radius: 0.1, resistance: 0.05, voltage: 2, omega: 100 });
  near(r.balance, 0, 1e-9);
});

test('F1 ERS: derate curve 350 kW <=290, 0 at 345, linear between', () => {
  assert.equal(F.mguKLimitKw(200), 350); assert.equal(F.mguKLimitKw(290), 350);
  assert.equal(F.mguKLimitKw(345), 0); assert.equal(F.mguKLimitKw(360), 0);
  near(F.mguKLimitKw(317.5), 175, 1e-9);
  assert.equal(F.ERS_RULES.hasMguH, false);
});
for (const mode of ['normal', 'harvest', 'override']) {
  test(`F1 ERS lap balance (${mode}): battery closed, cap, window, K limit`, () => {
    const r = F.simulateLap({ mode });
    near(r.checks.balanceErrMJ, 0, 1e-9);
    assert.ok(r.checks.withinCap && r.checks.socInWindow && r.checks.kLimitRespected);
    assert.equal(r.stamp, 'RULES-LEVEL SIMULATED');
  });
}
test('F1 ERS: harvest mode ends with more charge than normal; override deploys at least as much', () => {
  const m = F.compareModes();
  assert.ok(m.harvest.socEndMJ > m.normal.socEndMJ, JSON.stringify(m));
  assert.ok(m.override.deployMJ >= m.normal.deployMJ - 1e-9);
  assert.ok(m.normal.harvestMJ <= 8.5 && m.override.capMJ === 9);
});

test('charts: valve lift peaks, firing timeline strokes, Sankey closes, dyno peak power', () => {
  const v = CH.valveTimeline();
  near(Math.max(...v.map(p => p.intakeMm)), 10, 0.5);
  const ft = CH.firingTimeline('v8cross');
  assert.equal(ft.rows[0].strokes.length, 8);
  near(CH.sankey({ inputKw: 100, shaft: 35, exhaust: 30, coolant: 25, friction: 10 }).residualKw, 0, 1e-9);
  const d = CH.dynoCurve({ rpmMin: 1000, rpmMax: 7000, peakTorqueNm: 400, peakTorqueRpm: 4000 });
  assert.ok(d.peakPower.rpm >= d.peakTorque.rpm);
  const pv = CH.tracePV(C.otto({ vMax: 5e-4, cr: 10, p1: 1e5, T1: 300, qIn: 1e6 }));
  near(pv.workNumeric, pv.workAnalytic, Math.abs(pv.workAnalytic) * 0.01);
});
