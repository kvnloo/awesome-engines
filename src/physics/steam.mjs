// Water/steam properties from an Antoine saturation curve plus Watson latent heat and ideal-gas superheat.
// Accuracy vs IAPWS-IF97 is checked in test/steam.test.mjs (saturation T within 1 K, h_fg within 3%).
import { clamp } from './core.mjs';

const MMHG = 133.322368;
const ANTOINE = [
  { tMax: 100, A: 8.07131, B: 1730.63, C: 233.426 },
  { tMax: 374, A: 8.14019, B: 1810.94, C: 244.485 },
];
export const WATER = { Tc: 647.096, Pc: 22.064e6, cpLiquid: 4186, cpVapor: 2030, Rv: 461.5, vf: 0.001, T0: 273.15 };

/** Saturation pressure (Pa) at temperature T (K), 274..647 K. */
export function saturationPressure(T) {
  const C = clamp(T - 273.15, 1, 373.9);
  const c = ANTOINE.find(a => C <= a.tMax) ?? ANTOINE[1];
  return MMHG * 10 ** (c.A - c.B / (c.C + C));
}
/** Saturation temperature (K) at pressure p (Pa), by bisection of the monotone Antoine curve. */
export function saturationTemperature(p) {
  if (!(p > 600 && p < WATER.Pc)) throw new RangeError(`pressure ${p} Pa outside 0.6 kPa..22 MPa`);
  let lo = 274, hi = 646;
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; saturationPressure(mid) < p ? lo = mid : hi = mid; }
  return (lo + hi) / 2;
}
const hfg = T => 2257e3 * ((WATER.Tc - T) / (WATER.Tc - 373.15)) ** 0.38;
export const hLiquid = T => WATER.cpLiquid * (T - WATER.T0);
export const sLiquid = T => WATER.cpLiquid * Math.log(T / WATER.T0);
export const hVaporSat = T => hLiquid(T) + hfg(T);
export const sVaporSat = T => sLiquid(T) + hfg(T) / T;
/** Superheated steam at (p, T) with T >= Tsat. cp is held constant (low-pressure approximation). */
export function superheated(p, T) {
  const Ts = saturationTemperature(p);
  if (T < Ts - 1e-9) throw new RangeError('temperature below saturation');
  return { h: hVaporSat(Ts) + WATER.cpVapor * (T - Ts), s: sVaporSat(Ts) + WATER.cpVapor * Math.log(T / Ts), T, p };
}
/** Isentropic expansion from (h,s) at pressure pBack. Returns end state with quality or superheat. */
export function isentropicTo(s, pBack) {
  const Ts = saturationTemperature(pBack);
  const sg = sVaporSat(Ts);
  if (s >= sg) {
    const T = Ts * Math.exp((s - sg) / WATER.cpVapor);
    return { T, p: pBack, x: 1, h: hVaporSat(Ts) + WATER.cpVapor * (T - Ts), s };
  }
  const x = (s - sLiquid(Ts)) / (hfg(Ts) / Ts);
  return { T: Ts, p: pBack, x, h: hLiquid(Ts) + x * hfg(Ts), s };
}
export const vaporDensitySat = T => saturationPressure(T) / (WATER.Rv * T);

/** Saturation dome for T-s charts: [{T, sf, sg}] sampled between Tmin and Tmax (K). */
export function saturationDome(Tmin = 300, Tmax = 640, n = 60) {
  return Array.from({ length: n }, (_, i) => {
    const T = Tmin + (Tmax - Tmin) * i / (n - 1);
    return { T, sf: sLiquid(T), sg: sVaporSat(T) };
  });
}

/**
 * Rankine cycle. pBoiler, pCond in Pa; superheatT (K) or null for saturated steam.
 * etaT, etaP are isentropic efficiencies. Per kg of steam, J.
 */
export function rankine({ pBoiler, pCond, superheatT = null, etaT = 1, etaP = 1 }) {
  const Tc = saturationTemperature(pCond), Tb = saturationTemperature(pBoiler);
  const h1 = hLiquid(Tc), s1 = sLiquid(Tc);
  const wPump = WATER.vf * (pBoiler - pCond) / etaP;
  const h2 = h1 + wPump;
  const T2 = Tc + wPump / WATER.cpLiquid;
  const st3 = superheatT == null ? { h: hVaporSat(Tb), s: sVaporSat(Tb), T: Tb } : superheated(pBoiler, superheatT);
  const end = isentropicTo(st3.s, pCond);
  const h4 = st3.h - etaT * (st3.h - end.h);
  const wTurbine = st3.h - h4;
  const qIn = st3.h - h2, qOut = h4 - h1;
  const x4 = h4 >= hVaporSat(Tc) ? 1 : (h4 - hLiquid(Tc)) / hfg(Tc);
  return {
    states: [{ id: 1, T: Tc, h: h1, s: s1 }, { id: 2, T: T2, h: h2, s: s1 }, { id: 3, T: st3.T, h: st3.h, s: st3.s }, { id: '4s', ...end }, { id: 4, T: Tc, h: h4, x: x4 }],
    wTurbine, wPump, wNet: wTurbine - wPump, qIn, qOut, eta: (wTurbine - wPump) / qIn,
    carnot: 1 - Tc / (superheatT ?? Tb), Tsat: { boiler: Tb, condenser: Tc },
  };
}
