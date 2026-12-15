// Shared numerics. SI units everywhere unless a name says otherwise (bar, kW, deg).
export const TAU = Math.PI * 2;
export const R_AIR = 287.05;
export const G0 = 9.80665;
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const rad = d => d * Math.PI / 180;
export const deg = r => r * 180 / Math.PI;
export const mod = (a, n) => ((a % n) + n) % n;
export const linspace = (a, b, n) => Array.from({ length: n }, (_, i) => a + (b - a) * (n === 1 ? 0 : i / (n - 1)));

/** Closed-loop line integral of P dV over points [{V, P}] (trapezoid). Positive for a clockwise (power) loop. */
export function loopWork(pts, closed = true) {
  let w = 0;
  const n = pts.length;
  for (let i = 0; i < n - 1; i++) w += 0.5 * (pts[i].P + pts[i + 1].P) * (pts[i + 1].V - pts[i].V);
  if (closed) w += 0.5 * (pts[n - 1].P + pts[0].P) * (pts[0].V - pts[n - 1].V);
  return w;
}

export function assertPositive(name, v) {
  if (!(Number.isFinite(v) && v > 0)) throw new RangeError(`${name} must be a positive finite number, got ${v}`);
  return v;
}

/** International Standard Atmosphere to 20 km. */
export function isa(altitudeM) {
  const h = clamp(altitudeM, 0, 20000);
  const T = h <= 11000 ? 288.15 - 0.0065 * h : 216.65;
  const p = h <= 11000 ? 101325 * (T / 288.15) ** 5.25588 : 22632.06 * Math.exp(-9.80665 * (h - 11000) / (287.053 * 216.65));
  return { T, p, rho: p / (287.053 * T), a: Math.sqrt(1.4 * 287.053 * T) };
}
