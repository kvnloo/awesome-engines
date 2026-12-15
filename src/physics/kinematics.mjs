// Exact planar kinematics per engine family. Angles in radians, lengths in metres unless noted.
import { TAU, rad, deg, mod, clamp, assertPositive } from './core.mjs';

/** Offset-free slider-crank. Crank pin at r(sin t, cos t); wrist pin on the cylinder axis. */
export function sliderCrank(theta, radius, rodLength) {
  if (!(radius > 0 && rodLength > radius)) throw new RangeError('rod length must exceed crank radius');
  const s = radius * Math.sin(theta);
  const y = radius * Math.cos(theta) + Math.sqrt(rodLength ** 2 - s ** 2);
  return { x: s, pinY: radius * Math.cos(theta), wristY: y, displacement: radius + rodLength - y };
}

/** Closed-form piston position (from TDC), velocity and acceleration at constant crank speed omega (rad/s). */
export function pistonMotion(theta, radius, rodLength, omega = 1) {
  const sn = Math.sin(theta), cs = Math.cos(theta);
  const s = Math.sqrt(rodLength ** 2 - (radius * sn) ** 2);
  const dy = -radius * sn - radius ** 2 * sn * cs / s;
  const d2y = -radius * cs - radius ** 2 * ((cs * cs - sn * sn) / s + radius ** 2 * (sn * cs) ** 2 / s ** 3);
  return {
    displacement: radius + rodLength - (radius * cs + s),
    velocity: -dy * omega, // positive = moving away from TDC
    acceleration: -d2y * omega ** 2,
  };
}

const range = n => Array.from({ length: n }, (_, i) => i);

/** Real firing orders (cylinder numbers, 1-based) for even-fire reference layouts. */
export const FIRING_ORDERS = {
  inline1: [1],
  inline2: [1, 2],
  inline4: [1, 3, 4, 2],
  inline6: [1, 5, 3, 6, 2, 4],
  boxer2: [1, 2],
  boxer4: [1, 4, 2, 3],
  v6: [1, 4, 2, 5, 3, 6], // 60 deg Cologne-style even fire
  v6f1: [1, 4, 2, 5, 3, 6], // schematic order for the 90 deg F1 V6 (public sources do not publish one)
  v8cross: [1, 8, 4, 3, 6, 5, 7, 2], // cross-plane (GM / Ford style)
  v8flat: [1, 5, 4, 8, 6, 3, 7, 2], // flat-plane
  radial7: [1, 3, 5, 7, 2, 4, 6],
  radial9: [1, 3, 5, 7, 9, 2, 4, 6, 8],
};

/**
 * Layout registry. pin = crank-pin angle (deg) of each cylinder; bank = cylinder axis angle from vertical (deg);
 * fireOrder gives cylinder numbers in firing sequence. Even-fire: k-th in order fires at k * 720 / n.
 */
export const LAYOUTS = {
  inline1: { cylinders: 1, pins: [0], banks: [0] },
  inline2: { cylinders: 2, pins: [0, 360], banks: [0, 0] },
  inline4: { cylinders: 4, pins: [0, 180, 180, 0], banks: [0, 0, 0, 0] },
  inline6: { cylinders: 6, pins: [0, 120, 240, 240, 120, 0], banks: Array(6).fill(0) },
  boxer2: { cylinders: 2, pins: [0, 180], banks: [-90, 90] },
  boxer4: { cylinders: 4, pins: [0, 180, 180, 0], banks: [-90, 90, -90, 90] },
  v6: { cylinders: 6, pins: [0, 120, 240, 0, 120, 240], banks: [-30, -30, -30, 30, 30, 30] },
  v6f1: { cylinders: 6, pins: [0, 120, 240, 0, 120, 240], banks: [-45, -45, -45, 45, 45, 45] },
  v8cross: { cylinders: 8, pins: [0, 90, 270, 180, 180, 270, 90, 0], banks: [-45, -45, -45, -45, 45, 45, 45, 45] },
  v8flat: { cylinders: 8, pins: [0, 180, 0, 180, 180, 0, 180, 0], banks: [-45, -45, -45, -45, 45, 45, 45, 45] },
};

/** Firing angle (deg in 0..720 of the cycle, firing TDC) for every cylinder of an even-fire layout. */
export function firingSchedule(layoutId) {
  const order = FIRING_ORDERS[layoutId];
  if (!order) throw new RangeError(`unknown firing order ${layoutId}`);
  const n = order.length;
  return order.map((cyl, k) => ({ cylinder: cyl, fireDeg: k * 720 / n })).sort((a, b) => a.cylinder - b.cylinder);
}

/** Crank-angle intervals between successive firings in order (deg); sums to 720. */
export const firingIntervals = layoutId => {
  const f = firingSchedule(layoutId).sort((a, b) => a.fireDeg - b.fireDeg);
  return f.map((e, i) => mod(f[(i + 1) % f.length].fireDeg - e.fireDeg, 720) || 720);
};

/**
 * Net reciprocating inertia force vector (N) on the crankcase for a multi-cylinder layout, separated into
 * orders. m = reciprocating mass per cylinder (kg). Planar; cylinder axes rotated by bank angle.
 * Cylinder i has pin phase pins[i]: its crank angle is theta - pin.
 */
export function inertiaForce(layoutId, theta, { radius, rodLength, omega, recipMass }) {
  const L = LAYOUTS[layoutId];
  if (!L) throw new RangeError(`unknown layout ${layoutId}`);
  let fx = 0, fy = 0;
  L.pins.forEach((pin, i) => {
    const a = pistonMotion(theta - rad(pin), radius, rodLength, omega).acceleration;
    const b = rad(L.banks[i]);
    // Piston accelerates away from TDC along axis (sin b, cos b); reaction on block is -m a along it.
    fx -= recipMass * a * Math.sin(b);
    fy -= recipMass * a * Math.cos(b);
  });
  return { fx, fy };
}

/** Per-cylinder piston displacement + crank angle for any registry layout. */
export function multiCylinder(layoutId, theta, radius, rodLength) {
  const L = LAYOUTS[layoutId];
  return L.pins.map((pin, i) => ({ cylinder: i + 1, bank: L.banks[i], ...sliderCrank(theta - rad(pin), radius, rodLength) }));
}

/**
 * Master-and-articulated-rod radial. Cylinder 0 carries the master rod; the others pivot on the master-rod
 * big-end flange at flangeRadius, spaced 360/n. Returns wrist-pin distance from the crank axis for each cylinder.
 */
export function radialKinematics(theta, { cylinders, radius, masterRod, linkRod, flangeRadius }) {
  const n = cylinders;
  const cx = radius * Math.sin(theta), cy = radius * Math.cos(theta);
  const s0 = cy + Math.sqrt(masterRod ** 2 - cx ** 2);
  const phi = Math.atan2(-cx, s0 - cy); // master rod direction (from pin toward wrist)
  const out = [{ cylinder: 1, wrist: s0, angle: 0 }];
  for (let i = 1; i < n; i++) {
    const beta = TAU * i / n;
    const alpha = phi + beta;
    const ax = cx + flangeRadius * Math.sin(alpha), ay = cy + flangeRadius * Math.cos(alpha);
    const ux = Math.sin(beta), uy = Math.cos(beta);
    const proj = ax * ux + ay * uy;
    const under = linkRod ** 2 - (ax * ax + ay * ay) + proj * proj;
    if (under < 0) throw new RangeError('articulated rod too short for this geometry');
    out.push({ cylinder: i + 1, wrist: proj + Math.sqrt(under), angle: beta });
  }
  return out;
}

/** Radial 4-stroke fires every other cylinder: order 1,3,5,... */
export const radialFiring = n => FIRING_ORDERS[`radial${n}`] ?? (() => {
  const o = []; for (let i = 0, c = 0; i < n; i++, c = (c + 2) % n) o.push(c + 1); return o;
})();

/** Wankel rotary: epitrochoid housing, eccentricity e, generating radius R, rotor width b (all metres). */
export function wankelGeometry({ R, e, b, compression }) {
  assertPositive('R', R); assertPositive('e', e); assertPositive('b', b);
  const displacement = 3 * Math.sqrt(3) * e * R * b; // chamber swept volume, m^3
  const vMin = displacement / (compression - 1);
  return { R, e, b, displacement, vMin, vMax: vMin + displacement, K: R / e };
}
/** Housing contour point at generating angle a (epitrochoid, 3-lobe rotor / 2-lobe housing). */
export const epitrochoidPoint = (a, { R, e }) => ({ x: R * Math.cos(a) + e * Math.cos(3 * a), y: R * Math.sin(a) + e * Math.sin(3 * a) });
/**
 * Chamber volume vs eccentric-shaft angle eps (rad). Idealised ideal-epitrochoid harmonic form with period 540 deg
 * (two volume cycles per 1080 deg rotor revolution = four 270 deg strokes).
 */
export const wankelVolume = (eps, g) => g.vMin + 0.5 * g.displacement * (1 - Math.cos(2 * eps / 3));
/** Stroke at shaft angle eps for the rotor chamber (INTAKE, COMPRESSION, POWER, EXHAUST over 1080 deg). */
export const wankelPhase = epsDeg => ['INTAKE', 'COMPRESSION', 'POWER', 'EXHAUST'][Math.floor(mod(epsDeg, 1080) / 270)];

/**
 * Watt parallel motion: pivots A=(-d/2,0), D=(d/2,0), rockers of length a, coupler c. Input: left rocker
 * angle offset dphi (rad) from the rest position. Returns the coupler midpoint, which traces a near-straight line.
 */
export function wattLinkage(dphi, { d, a, c }) {
  const tau = Math.asin((d - c) / (2 * a));
  const A = { x: -d / 2, y: 0 }, D = { x: d / 2, y: 0 };
  const phi = tau + dphi;
  const B = { x: A.x + a * Math.sin(phi), y: A.y - a * Math.cos(phi) };
  const ux = B.x - D.x, uy = B.y - D.y;
  const rho = Math.hypot(ux, uy), delta = Math.atan2(uy, ux);
  const K = (rho * rho + a * a - c * c) / (2 * a);
  if (Math.abs(K / rho) > 1) throw new RangeError('Watt linkage cannot reach this input angle');
  let psi = delta + Math.asin(K / rho); // rest branch: psi = -tau
  const alt = delta + Math.PI - Math.asin(K / rho);
  if (Math.abs(alt + tau) < Math.abs(psi + tau)) psi = alt;
  const C = { x: D.x + a * Math.sin(psi), y: D.y - a * Math.cos(psi) };
  return { B, C, mid: { x: (B.x + C.x) / 2, y: (B.y + C.y) / 2 }, psi, phi };
}

/** Walking-beam: beam of half-length lb rocking at angle psi; piston-end point rises as lb sin(psi). */
export const beamEnds = (psi, lb) => ({ piston: { x: -lb * Math.cos(psi), y: lb * Math.sin(psi) }, load: { x: lb * Math.cos(psi), y: -lb * Math.sin(psi) } });

/**
 * Axial stage velocity triangles for constant axial velocity. phi = Cx/U flow coefficient, psi = dh0/U^2 loading,
 * R = degree of reaction. Compressor sign convention (work added); angles from the axial direction, degrees.
 */
export function axialStage({ phi, psi, R }) {
  const tb1 = R / phi + psi / (2 * phi), tb2 = R / phi - psi / (2 * phi);
  const ta1 = 1 / phi - tb1, ta2 = 1 / phi - tb2;
  return {
    alpha1: deg(Math.atan(ta1)), alpha2: deg(Math.atan(ta2)), beta1: deg(Math.atan(tb1)), beta2: deg(Math.atan(tb2)),
    // Euler work coefficient reconstructed from the triangles; must equal psi.
    psiCheck: phi * (ta2 - ta1), reactionCheck: phi / 2 * (tb1 + tb2),
  };
}

/** Number of identical stages needed for overall pressure ratio. dT0 = psi U^2 / cp, polytropic via stage efficiency. */
export function axialStack({ pressureRatio, T01, U, phi, psi, R = 0.5, etaStage = 0.9, cp = 1005, gamma = 1.4, kind = 'compressor' }) {
  const dT0 = psi * U * U / cp;
  const stages = [];
  const k = gamma / (gamma - 1);
  let T = T01, pr = 1, n = 0; // pr = cumulative compression (or expansion) ratio magnitude
  while (n < 60 && pr < pressureRatio) {
    const stagePR = kind === 'compressor' ? (1 + etaStage * dT0 / T) ** k : (1 - dT0 / (etaStage * T)) ** -k;
    T += kind === 'compressor' ? dT0 : -dT0;
    pr *= stagePR;
    stages.push({ stage: ++n, T0: T, pressureRatio: pr });
  }
  return { stages, count: n, triangle: axialStage({ phi, psi, R }), dT0 };
}

export const unitCircleSweep = (n, f) => Array.from({ length: n + 1 }, (_, i) => f(TAU * i / n));
export { clamp };
