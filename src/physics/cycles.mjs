// Thermodynamic cycle solvers. Every closed-cycle solver returns the same shape:
//   { kind, m, pv:[{V,P,T}], ts:[{s,T}], qIn, qOut, work, eta, mep, states, ... }   (J, Pa, m^3, K)
// pv is a closed polyline; |loopWork(pv) - work| is asserted in tests (numeric vs analytic).
import { R_AIR, clamp, loopWork, assertPositive } from './core.mjs';

const gasProps = (gamma, R = R_AIR) => ({ R, gamma, cv: R / (gamma - 1), cp: gamma * R / (gamma - 1) });

/** Sample a polytropic arc p V^n = const from (V1,P1) to V2, n steps, ideal gas mass m. */
function polytropic(V1, P1, V2, n, m, R, steps = 48) {
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const V = V1 + (V2 - V1) * i / steps, P = P1 * (V1 / V) ** n;
    out.push({ V, P, T: P * V / (m * R) });
  }
  return out;
}
const segment = (a, b, m, R, steps = 12) => Array.from({ length: steps + 1 }, (_, i) => {
  const V = a.V + (b.V - a.V) * i / steps, P = a.P + (b.P - a.P) * i / steps;
  return { V, P, T: P * V / (m * R) };
});
const state = (V, P, m, R) => ({ V, P, T: P * V / (m * R) });
function sOf(pv, gas, ref, m) {
  // Specific entropy relative to the first state (J/kgK).
  return pv.map(p => ({ s: gas.cv * Math.log(p.T / ref.T) + gas.R * Math.log((p.V / m) / (ref.V / m)), T: p.T, V: p.V, P: p.P }));
}
const join = (...arcs) => arcs.flatMap((a, i) => (i === 0 ? a : a.slice(1)));

function finish(kind, pv, gas, m, qIn, qOut, extra = {}) {
  const work = qIn - qOut;
  const Vs = Math.max(...pv.map(p => p.V)) - Math.min(...pv.map(p => p.V));
  return { kind, m, gas, pv, ts: sOf(pv, gas, pv[0], m), qIn, qOut, work, eta: work / qIn, mep: work / Vs, ...extra };
}

/** Ideal Otto. vMax = V at BDC (m^3), cr compression ratio, qIn per kg of charge. */
export function otto({ vMax, cr, p1, T1, qIn, gamma = 1.35 }) {
  [vMax, cr, p1, T1, qIn].forEach((v, i) => assertPositive(['vMax', 'cr', 'p1', 'T1', 'qIn'][i], v));
  const g = gasProps(gamma), m = p1 * vMax / (g.R * T1), V2 = vMax / cr;
  const T2 = T1 * cr ** (gamma - 1), T3 = T2 + qIn / g.cv, T4 = T3 / cr ** (gamma - 1);
  const s1 = state(vMax, p1, m, g.R), s2 = state(V2, p1 * cr ** gamma, m, g.R);
  const s3 = state(V2, s2.P * T3 / T2, m, g.R), s4 = state(vMax, s3.P / cr ** gamma, m, g.R);
  const pv = join(polytropic(vMax, p1, V2, gamma, m, g.R), segment(s2, s3, m, g.R), polytropic(V2, s3.P, vMax, gamma, m, g.R), segment(s4, s1, m, g.R));
  const qOut = m * g.cv * (T4 - T1);
  return finish('otto', pv, g, m, m * qIn, qOut, { states: [s1, s2, s3, s4], etaClosed: 1 - cr ** (1 - gamma), cr });
}

/** Ideal Diesel: heat added at constant pressure. */
export function diesel({ vMax, cr, p1, T1, qIn, gamma = 1.35 }) {
  const g = gasProps(gamma), m = p1 * vMax / (g.R * T1), V2 = vMax / cr;
  const T2 = T1 * cr ** (gamma - 1), P2 = p1 * cr ** gamma, T3 = T2 + qIn / g.cp, rc = T3 / T2, V3 = V2 * rc;
  const T4 = T3 * (V3 / vMax) ** (gamma - 1);
  const s1 = state(vMax, p1, m, g.R), s2 = state(V2, P2, m, g.R), s3 = state(V3, P2, m, g.R), s4 = state(vMax, P2 * (V3 / vMax) ** gamma, m, g.R);
  const pv = join(polytropic(vMax, p1, V2, gamma, m, g.R), segment(s2, s3, m, g.R), polytropic(V3, P2, vMax, gamma, m, g.R), segment(s4, s1, m, g.R));
  return finish('diesel', pv, g, m, m * qIn, m * g.cv * (T4 - T1), {
    states: [s1, s2, s3, s4], cutoff: rc, cr,
    etaClosed: 1 - (1 / cr ** (gamma - 1)) * (rc ** gamma - 1) / (gamma * (rc - 1)),
  });
}

/** Dual (Seiliger): fraction xv of heat at constant volume, remainder at constant pressure. */
export function dual({ vMax, cr, p1, T1, qIn, xv = 0.5, gamma = 1.35 }) {
  const g = gasProps(gamma), m = p1 * vMax / (g.R * T1), V2 = vMax / cr;
  const T2 = T1 * cr ** (gamma - 1), P2 = p1 * cr ** gamma;
  const T3 = T2 + xv * qIn / g.cv, P3 = P2 * T3 / T2, T4 = T3 + (1 - xv) * qIn / g.cp, V4 = V2 * T4 / T3;
  const T5 = T4 * (V4 / vMax) ** (gamma - 1);
  const s1 = state(vMax, p1, m, g.R), s2 = state(V2, P2, m, g.R), s3 = state(V2, P3, m, g.R), s4 = state(V4, P3, m, g.R);
  const s5 = state(vMax, P3 * (V4 / vMax) ** gamma, m, g.R);
  const pv = join(polytropic(vMax, p1, V2, gamma, m, g.R), segment(s2, s3, m, g.R), segment(s3, s4, m, g.R), polytropic(V4, P3, vMax, gamma, m, g.R), segment(s5, s1, m, g.R));
  const alpha = P3 / P2, beta = V4 / V2;
  return finish('dual', pv, g, m, m * qIn, m * g.cv * (T5 - T1), {
    states: [s1, s2, s3, s4, s5], cr, pressureRatio: alpha, cutoff: beta,
    etaClosed: 1 - (1 / cr ** (gamma - 1)) * (alpha * beta ** gamma - 1) / ((alpha - 1) + gamma * alpha * (beta - 1)),
  });
}

/** Ideal Atkinson: compression ratio rc, longer expansion ratio re > rc; expands to <= p1 then isobaric return. */
export function atkinson({ vMax, rc, re, p1, T1, qIn, gamma = 1.35 }) {
  if (!(re >= rc)) throw new RangeError('expansion ratio must be >= compression ratio');
  const g = gasProps(gamma), m = p1 * vMax / (g.R * T1), V2 = vMax / rc, V4 = V2 * re;
  const T2 = T1 * rc ** (gamma - 1), P2 = p1 * rc ** gamma, T3 = T2 + qIn / g.cv, P3 = P2 * T3 / T2;
  let P4 = P3 * (V2 / V4) ** gamma, vEnd = V4;
  if (P4 < p1) { vEnd = V2 * (P3 / p1) ** (1 / gamma); P4 = p1; } // cannot expand below ambient usefully
  const T4 = P4 * vEnd / (m * g.R);
  const s1 = state(vMax, p1, m, g.R), s2 = state(V2, P2, m, g.R), s3 = state(V2, P3, m, g.R), s4 = state(vEnd, P4, m, g.R), s5 = state(vEnd, p1, m, g.R);
  const s6 = state(vMax, p1, m, g.R);
  const tail = vEnd > vMax ? [segment(s4, s5, m, g.R), segment(s5, s6, m, g.R)] : [segment(s4, s5, m, g.R), segment(s5, s1, m, g.R)];
  const pv = join(polytropic(vMax, p1, V2, gamma, m, g.R), segment(s2, s3, m, g.R), polytropic(V2, P3, vEnd, gamma, m, g.R), ...tail);
  const T5 = p1 * vEnd / (m * g.R);
  const qOut = m * (g.cv * (T4 - T5) + g.cp * (T5 - T1));
  return finish('atkinson', pv, g, m, m * qIn, qOut, { states: [s1, s2, s3, s4, s5], rc, re, etaClosed: 1 - (gamma * (T5 - T1) / (T3 - T2) + (T4 - T5) / (T3 - T2)) });
}

/**
 * Two-stroke scavenging envelope. Perfect mixing: eta_sc = 1 - exp(-L). Perfect displacement: eta_sc = min(L,1).
 * L = delivery ratio. Trapping efficiency = eta_sc / L (fraction of delivered charge retained).
 */
export const scavenging = L => ({
  deliveryRatio: L,
  perfectMixing: { scavenge: 1 - Math.exp(-L), trapping: (1 - Math.exp(-L)) / L },
  perfectDisplacement: { scavenge: Math.min(L, 1), trapping: Math.min(L, 1) / L },
});
export function twoStroke({ vSwept, vClear, portClose = 0.3, deliveryRatio = 1.1, p1, T1, qIn, gamma = 1.35, model = 'perfectMixing' }) {
  const sc = scavenging(deliveryRatio)[model];
  const vTrapped = vClear + (1 - portClose) * vSwept; // effective charge volume at port closure
  const crEff = vTrapped / vClear;
  const core = otto({ vMax: vTrapped, cr: crEff, p1, T1, qIn: qIn * sc.scavenge, gamma });
  const charge = sc.scavenge;
  return { ...core, kind: 'twostroke', crEff, geometricCr: (vSwept + vClear) / vClear, scavenging: { ...sc, model }, envelope: scavenging(deliveryRatio),
    fuelShortCircuit: 1 - sc.trapping, residualFraction: 1 - charge };
}

/** Lenoir non-compression gas engine: intake to cutoff, ignite at constant volume, expand, exhaust. */
export function lenoir({ vSwept, cutoff = 0.5, p1, T1, qIn, gamma = 1.35 }) {
  const g = gasProps(gamma), Va = cutoff * vSwept, m = p1 * Va / (g.R * T1);
  const T2 = T1 + qIn / g.cv, P2 = p1 * T2 / T1, Pe = P2 * (Va / vSwept) ** gamma;
  const sa = state(Va, p1, m, g.R), sb = state(Va, P2, m, g.R), sc = state(vSwept, Pe, m, g.R), sd = state(vSwept, p1, m, g.R);
  const s0 = state(0.02 * vSwept, p1, m, g.R);
  const pv = join(segment(s0, sa, m, g.R), segment(sa, sb, m, g.R), polytropic(Va, P2, vSwept, gamma, m, g.R), segment(sc, sd, m, g.R), segment(sd, s0, m, g.R));
  const expansion = m * g.cv * (T2 - T2 * (Va / vSwept) ** (gamma - 1));
  const work = expansion + p1 * (Va - vSwept); // intake at p1 to cutoff, exhaust stroke at p1
  // Heat in = m qIn; blowdown at constant volume rejects the rest, so qOut = qIn - work.
  return { ...finish('lenoir', pv, g, m, m * qIn, m * qIn - work), cutoff };
}

/** Schmidt isothermal Stirling analysis (alpha type). Volumes m^3, temperatures K, phase angle alpha rad. */
export function stirling({ vSweptE, vSweptC, vDeadE, vDeadC, vReg, Te, Tc, alpha = Math.PI / 2, pMean, steps = 720 }) {
  const Tr = (Te - Tc) / Math.log(Te / Tc);
  const R = R_AIR;
  const Ve = th => vDeadE + 0.5 * vSweptE * (1 + Math.cos(th));
  const Vc = th => vDeadC + 0.5 * vSweptC * (1 + Math.cos(th - alpha));
  const denom = th => Ve(th) / Te + vReg / Tr + Vc(th) / Tc;
  // Mean pressure fixes total mass: pMean = mean of p(theta) over the cycle.
  let inv = 0;
  for (let i = 0; i < steps; i++) inv += 1 / denom(TAU_(i / steps));
  const M = pMean * steps / inv / R;
  const P = th => M * R / denom(th);
  const pv = [], vpts = [];
  let We = 0, Wc = 0;
  for (let i = 0; i <= steps; i++) {
    const th = TAU_(i / steps), V = Ve(th) + Vc(th) + vReg;
    pv.push({ V, P: P(th), T: V * P(th) / (M * R), Ve: Ve(th), Vc: Vc(th), theta: th });
    if (i < steps) {
      const th2 = TAU_((i + 1) / steps), thm = 0.5 * (th + th2);
      We += P(thm) * (Ve(th2) - Ve(th)); Wc += P(thm) * (Vc(th2) - Vc(th));
      vpts.push(V);
    }
  }
  const work = We + Wc;
  const out = { kind: 'stirling', m: M, pv, work, workExpansion: We, workCompression: Wc, qIn: We, qOut: -Wc, eta: work / We, carnot: 1 - Tc / Te, Tregen: Tr, mep: work / (Math.max(...pv.map(p => p.V)) - Math.min(...pv.map(p => p.V))), gas: gasProps(1.4) };
  // T-s: expansion space at Te, compression space at Tc, regenerator ramps between: standard 4-leg ideal-cycle picture.
  out.ts = [{ s: 0, T: Tc }, { s: 1, T: Tc }, { s: 1, T: Te }, { s: 2, T: Te }, { s: 2, T: Tc }, { s: 0, T: Tc }];
  return out;
}
const TAU_ = f => 2 * Math.PI * f;

/**
 * Indicator diagram for a reciprocating steam engine with cutoff and polytropic expansion (n ~ 1.13 saturated).
 * Volumes from bore/stroke, clearance fraction c of swept volume. Pressures in Pa. doubleActing doubles work per rev.
 */
export function steamIndicator({ bore, stroke, clearance = 0.08, pAdmission, cutoff, pExhaust, n = 1.13, compressionFrac = 0 }) {
  const A = Math.PI / 4 * bore ** 2, Vs = A * stroke, Vc = clearance * Vs;
  const V1 = Vc + cutoff * Vs, V2 = Vc + Vs;
  const pEnd = pAdmission * (V1 / V2) ** n;
  const pv = [{ V: Vc, P: pAdmission, T: 0 }, { V: V1, P: pAdmission, T: 0 }];
  for (let i = 1; i <= 40; i++) { const V = V1 + (V2 - V1) * i / 40; pv.push({ V, P: pAdmission * (V1 / V) ** n, T: 0 }); }
  pv.push({ V: V2, P: pExhaust, T: 0 }, { V: Vc, P: pExhaust, T: 0 });
  const wAdmit = pAdmission * (V1 - Vc);
  const wExp = pAdmission * V1 * ((1 - (V1 / V2) ** (n - 1)) / (n - 1));
  const wExh = -pExhaust * Vs;
  const work = wAdmit + wExp + wExh;
  return { kind: 'steam-indicator', pv, work, mep: work / Vs, Vs, Vc, pEnd, cutoff, admittedSteamVolume: V1 - Vc + 0, wAdmit, wExp, wExh };
}

/** Atmospheric (Newcomen/Watt) engine: steam fills cylinder at ~1 bar; condensation drops cylinder pressure to pVac. */
export function atmosphericEngine({ bore, stroke, pAtm = 101325, pVacuum, steamPressure = 110000, wallLossFactor }) {
  const A = Math.PI / 4 * bore ** 2, V = A * stroke;
  const work = (pAtm - pVacuum) * V;
  const Ts = 373.15 + (steamPressure - 101325) * 0.0003;
  const rho = steamPressure / (461.5 * Ts), mSteam = rho * V * wallLossFactor;
  const hfg = 2257e3;
  const qIn = mSteam * hfg;
  const pv = [{ V: 0, P: steamPressure, T: 0 }, { V, P: steamPressure, T: 0 }, { V, P: pVacuum, T: 0 }, { V: 0, P: pVacuum, T: 0 }];
  return { kind: 'atmospheric', pv, work, qIn, eta: work / qIn, mep: pAtm - pVacuum, mSteam, wallLossFactor, Vs: V };
}

/** Reaction steam jet (aeolipile): isentropic nozzle from boiler pressure to ambient; thrust and torque at nozzle radius. */
export function reactionJet({ pBoiler, T, pAmbient = 101325, nozzleArea, nozzles = 2, radius, gamma = 1.3, R = 461.5 }) {
  const crit = (2 / (gamma + 1)) ** (gamma / (gamma - 1));
  const choked = pAmbient / pBoiler < crit;
  const pe = choked ? pBoiler * crit : pAmbient;
  const Te = T * (pe / pBoiler) ** ((gamma - 1) / gamma);
  const ve = Math.sqrt(2 * gamma * R / (gamma - 1) * (T - Te));
  const rhoe = pe / (R * Te);
  const mdot = rhoe * ve * nozzleArea * nozzles;
  const thrust = mdot * ve + (pe - pAmbient) * nozzleArea * nozzles;
  const torque = thrust / nozzles * radius * nozzles;
  const heatPower = mdot * (WATER_CP * (T - 373.15) + 2257e3 + 4186 * 80);
  return { kind: 'reaction-jet', choked, exitVelocity: ve, massFlow: mdot, thrust, torque, jetPower: 0.5 * mdot * ve * ve, heatPower, eta: 0.5 * mdot * ve * ve / heatPower };
}
const WATER_CP = 2030;

/** Savery pump: vacuum lift limited by (p_atm - p_sat)/rho g, plus steam-pressure push lift. */
export function saveryLift({ steamGauge, condensedT = 313.15, pAtm = 101325, rho = 1000 }) {
  const ps = 10 ** (8.07131 - 1730.63 / (233.426 + condensedT - 273.15)) * 133.322;
  return { suctionLiftM: (pAtm - ps) / (rho * 9.80665), pushLiftM: steamGauge / (rho * 9.80665) };
}
