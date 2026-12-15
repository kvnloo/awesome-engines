// Structured series for the chart panels: P-V, T-s, valve/firing timeline, dyno curve, Sankey.
import { TAU, rad, mod, clamp, loopWork } from './core.mjs';
import { pistonMotion, firingSchedule, LAYOUTS } from './kinematics.mjs';
import { otto } from './cycles.mjs';

/** Wired P-V trace: exports {pv, ts, work} from any cycle result so chart code never recomputes. */
export const tracePV = c => ({ pv: c.pv.map(({ V, P }) => ({ V, P })), ts: c.ts, workNumeric: loopWork(c.pv), workAnalytic: c.work });

/** Four-stroke valve lift (mm) vs crank angle over 720 deg; raised-cosine events, TDC firing at 0. */
export function valveTimeline({ intake = { open: 340, close: 590, lift: 10 }, exhaust = { open: 130, close: 380, lift: 9 }, step = 5 } = {}) {
  const lift = (a, v) => {
    const span = mod(v.close - v.open, 720), rel = mod(a - v.open, 720);
    return rel <= span ? v.lift * 0.5 * (1 - Math.cos(TAU * rel / span)) : 0;
  };
  const out = [];
  for (let a = 0; a < 720; a += step) out.push({ deg: a, intakeMm: lift(a, intake), exhaustMm: lift(a, exhaust) });
  return out;
}

/** Firing-order timeline: for every cylinder, firing angle and stroke at each crank angle. */
export function firingTimeline(layoutId, step = 30) {
  const sched = firingSchedule(layoutId), strokes = ['POWER', 'EXHAUST', 'INTAKE', 'COMPRESSION'];
  const rows = [];
  for (let a = 0; a < 720; a += step) rows.push({ deg: a, strokes: sched.map(s => ({ cylinder: s.cylinder, stroke: strokes[Math.floor(mod(a - s.fireDeg, 720) / 180)] })) });
  return { schedule: sched, rows, cylinders: LAYOUTS[layoutId]?.cylinders ?? sched.length };
}

/** Dyno: torque and power vs rpm from a torque-shape function; returns peaks. */
export function dynoCurve({ rpmMin, rpmMax, peakTorqueNm, peakTorqueRpm, step = 250, widthRpm = (rpmMax - rpmMin) * 0.55 }) {
  const pts = [];
  for (let rpm = rpmMin; rpm <= rpmMax; rpm += step) {
    const x = (rpm - peakTorqueRpm) / widthRpm;
    const T = peakTorqueNm * Math.max(0.1, 1 - 0.9 * x * x * (x < 0 ? 0.9 : 1.1));
    pts.push({ rpm, torqueNm: T, powerKw: T * rpm * TAU / 60 / 1000 });
  }
  const peakP = pts.reduce((a, b) => (b.powerKw > a.powerKw ? b : a));
  return { points: pts, peakPower: peakP, peakTorque: pts.reduce((a, b) => (b.torqueNm > a.torqueNm ? b : a)) };
}

/** Sankey: input power split into shaft / exhaust / coolant / friction. Fractions are normalised to sum 1. */
export function sankey({ inputKw, shaft, exhaust, coolant, friction }) {
  const sum = shaft + exhaust + coolant + friction;
  const f = x => x / sum * inputKw;
  const nodes = [{ id: 'in', kw: inputKw }, { id: 'shaft', kw: f(shaft) }, { id: 'exhaust', kw: f(exhaust) }, { id: 'coolant', kw: f(coolant) }, { id: 'friction', kw: f(friction) }];
  return { nodes, links: nodes.slice(1).map(n => ({ from: 'in', to: n.id, kw: n.kw })), residualKw: inputKw - nodes.slice(1).reduce((a, n) => a + n.kw, 0) };
}

/** Crank-angle sweep of piston travel, velocity, acceleration for charts. */
export function kinematicSeries({ radius, rodLength, rpm, step = 5 }) {
  const w = rpm * TAU / 60, out = [];
  for (let d = 0; d <= 720; d += step) out.push({ deg: d, ...pistonMotion(rad(d), radius, rodLength, w) });
  return out;
}

export { otto, clamp };
