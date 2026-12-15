// Gas-turbine propulsion: turbojet and separate-exhaust high-bypass turbofan (design-point cycle analysis).
import { isa } from './core.mjs';

const CPA = 1004.5, CPH = 1148, GA = 1.4, GH = 1.333, RA = 287.05, LHV = 43e6;

function core({ altitudeM, mach, opr, tit, etaC, etaT, etaB, etaN, etaR, bpr, fanPr, etaF, pressureLossB, etaMech }) {
  const amb = isa(altitudeM), V0 = mach * amb.a;
  const T02 = amb.T * (1 + (GA - 1) / 2 * mach ** 2);
  const p02 = amb.p * (1 + etaR * (GA - 1) / 2 * mach ** 2) ** (GA / (GA - 1));
  // Fan (bypass stream and core stream share the fan-pressure-ratio only when bpr > 0).
  const T013 = bpr > 0 ? T02 * (1 + (fanPr ** ((GA - 1) / GA) - 1) / etaF) : T02;
  const p013 = p02 * (bpr > 0 ? fanPr : 1);
  const pcRatio = bpr > 0 ? opr / fanPr : opr;
  const T03 = T013 * (1 + (pcRatio ** ((GA - 1) / GA) - 1) / etaC);
  const wC = CPA * (T03 - T013), wF = bpr > 0 ? (1 + bpr) * CPA * (T013 - T02) : 0; // fan lifts core + bypass flow, per kg core flow
  // Fuel-air ratio: energy balance on burner.
  const f = (CPH * tit - CPA * T03) / (etaB * LHV - CPH * tit);
  const p04 = opr * p02 * (1 - pressureLossB);
  const wT = (wC + wF) / etaMech / (1 + f);
  const T05 = tit - wT / CPH;
  const p05 = p04 * (1 - (tit - T05) / (etaT * tit)) ** (GH / (GH - 1));
  // Core nozzle expansion to ambient (stop at choking: report pressure thrust).
  const expandNozzle = (p0, T0, cp, g) => {
    const crit = (2 / (g + 1)) ** (g / (g - 1));
    const pe = Math.max(amb.p, p0 * crit);
    const Te = T0 * (1 - etaN * (1 - (pe / p0) ** ((g - 1) / g)));
    const ve = Math.sqrt(Math.max(0, 2 * cp * (T0 - Te)));
    const Rg = cp * (g - 1) / g;
    return { ve, pe, Te, areaPerMdot: Rg * Te / (pe * ve) };
  };
  const hot = expandNozzle(p05, T05, CPH, GH);
  let cold = null;
  if (bpr > 0) cold = expandNozzle(p013, T013, CPA, GA);
  const mdotCore = 1; // per kg/s core flow
  const mdotFuel = f * mdotCore;
  const thrustCore = (1 + f) * hot.ve - V0 + (hot.pe - amb.p) * hot.areaPerMdot * (1 + f);
  const thrustBypass = cold ? bpr * (cold.ve - V0 + (cold.pe - amb.p) * cold.areaPerMdot) : 0;
  const thrust = thrustCore + thrustBypass; // N per kg/s core flow
  const kinetic = 0.5 * ((1 + f) * hot.ve ** 2 + (cold ? bpr * cold.ve ** 2 : 0) - (1 + bpr) * V0 ** 2);
  const fuelPower = mdotFuel * etaB * LHV;
  return { amb, V0, T02, p02, p013, p03: opr * p02, p04, p05, tit, T013, T03, T05, f, thrust, thrustCore, thrustBypass, hot, cold, kinetic, fuelPower, mdotFuel,
    specificThrust: thrust / (1 + bpr), sfc: mdotFuel / thrust, bpr, wC, wF, wT };
}

const withEfficiencies = (r, mach) => {
  const V0 = r.V0, Pthrust = r.thrust * V0;
  return { ...r, thermalEfficiency: r.kinetic / r.fuelPower, propulsiveEfficiency: Pthrust / Math.max(1e-9, r.kinetic * 1),
    overallEfficiency: Pthrust / r.fuelPower, mach };
};

export function turbojet({ altitudeM = 0, mach = 0, opr = 4, tit = 1100, etaC = 0.78, etaT = 0.85, etaB = 0.97, etaN = 0.95, etaR = 0.95, pressureLossB = 0.05, etaMech = 0.99 } = {}) {
  const r = core({ altitudeM, mach, opr, tit, etaC, etaT, etaB, etaN, etaR, bpr: 0, fanPr: 1, etaF: 1, pressureLossB, etaMech });
  return { kind: 'turbojet', ...withEfficiencies(r, mach), sfcMgPerNs: r.sfc * 1e6 };
}

export function turbofan({ altitudeM = 10668, mach = 0.8, opr = 40, tit = 1700, bpr = 10, fanPr = 1.5, etaF = 0.9, etaC = 0.88, etaT = 0.9, etaB = 0.995, etaN = 0.98, etaR = 0.98, pressureLossB = 0.05, etaMech = 0.99 } = {}) {
  const r = core({ altitudeM, mach, opr, tit, etaC, etaT, etaB, etaN, etaR, bpr, fanPr, etaF, pressureLossB, etaMech });
  return { kind: 'turbofan', ...withEfficiencies(r, mach), sfcMgPerNs: r.sfc * 1e6 };
}

/** Thrust and SFC across throttle (TIT) for chart export; mass flow scales thrust. */
export function thrustLapse(kind, params, mdotCore, titRange) {
  const fn = kind === 'turbofan' ? turbofan : turbojet;
  return titRange.map(tit => { const r = fn({ ...params, tit }); return { tit, thrustN: r.thrust * mdotCore, sfcMgPerNs: r.sfcMgPerNs, fuelKgS: r.mdotFuel * mdotCore }; });
}

/** T-s path of the core flow (specific entropy relative to station 2), for chart export. */
export function braytonTS(r, n = 16) {
  const sRel = (T, p, cp, g) => cp * Math.log(T / r.T02) - cp * (g - 1) / g * Math.log(p / r.p02);
  const leg = (a, b, cp, g) => Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n, T = a.T * (b.T / a.T) ** t, p = a.p * (b.p / a.p) ** t;
    return { T, p, s: sRel(T, p, cp, g) };
  });
  const st3 = { T: r.T03, p: r.p03 }, st4 = { T: r.tit, p: r.p04 }, st5 = { T: r.T05, p: r.p05 }, st9 = { T: r.hot.Te, p: r.hot.pe };
  return [...leg({ T: r.T02, p: r.p02 }, st3, CPA, GA), ...leg(st3, st4, CPH, GH).slice(1), ...leg(st4, st5, CPH, GH).slice(1), ...leg(st5, st9, CPH, GH).slice(1)];
}
