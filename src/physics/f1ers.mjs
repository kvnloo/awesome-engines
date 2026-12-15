// FIA 2026 F1 power unit ERS solver. RULES-LEVEL SIMULATED: public regulation limits + a synthetic lap, not team data.
//
// Reconciled sources (FIA 2026 PU Technical Regulations, issues 3/7/8; F1.com 2026 guide):
//   - MGU-K 350 kW peak, full only up to 290 km/h, ramping to ~0 near 345 km/h.
//   - ES usable window 4 MJ. No MGU-H.
//   - ERS-K harvest cap: 8.5 MJ/lap base (issue 8 / F1.com). The older 9 MJ figure (issue 3) equals the 8.5 base
//     plus the 0.5 MJ extra available in override/boost-recharge mode. Some circuits are capped lower (7-8 MJ,
//     April 2026 refinements) so the cap is a parameter.
export const RULES_STAMP = 'RULES-LEVEL SIMULATED';
export const ERS_RULES = Object.freeze({
  mguKPeakKw: 350, derateStartKmh: 290, derateZeroKmh: 345, esUsableMJ: 4, harvestCapMJ: 8.5, overrideExtraMJ: 0.5,
  aprilRefinedHarvestKw: 250, hasMguH: false, icePowerKw: 400, stamp: RULES_STAMP,
});

/** Speed-dependent MGU-K power ceiling (kW). 350 to 290 km/h, linear to 0 at 345 km/h. */
export function mguKLimitKw(vKmh, rules = ERS_RULES) {
  if (vKmh <= rules.derateStartKmh) return rules.mguKPeakKw;
  if (vKmh >= rules.derateZeroKmh) return 0;
  return rules.mguKPeakKw * (rules.derateZeroKmh - vKmh) / (rules.derateZeroKmh - rules.derateStartKmh);
}

/**
 * Synthetic representative lap: [{ name, dist (m), vStart, vEnd (km/h), throttle 0..1, brake 0..1 }].
 * Chosen to cover braking-heavy, flat-out and corner phases; not any real circuit.
 */
export const SYNTHETIC_LAP = Object.freeze([
  { name: 'main straight', dist: 1100, v0: 180, v1: 335, throttle: 1, brake: 0 },
  { name: 'T1 brake', dist: 160, v0: 335, v1: 90, throttle: 0, brake: 1 },
  { name: 'T1-T3 sweeps', dist: 500, v0: 90, v1: 180, throttle: 0.8, brake: 0 },
  { name: 'back straight', dist: 1200, v0: 180, v1: 345, throttle: 1, brake: 0 },
  { name: 'hairpin brake', dist: 140, v0: 345, v1: 70, throttle: 0, brake: 1 },
  { name: 'infield', dist: 900, v0: 70, v1: 150, throttle: 0.7, brake: 0 },
  { name: 'chicane brake', dist: 120, v0: 250, v1: 95, throttle: 0, brake: 1 },
  { name: 'exit run', dist: 700, v0: 95, v1: 180, throttle: 0.9, brake: 0 },
]);

const MASS = 768, CDA = 0.95, CRR = 0.012, RHO = 1.2, HARVEST_BRAKE_FRAC = 1; // car+driver kg

/**
 * Integrate one lap. mode: 'harvest' (deploy gated, extra recharge) | 'override' (full deploy, +0.5 MJ allowance) | 'normal'.
 * Returns { samples, totals, checks }. Energy balance is closed at the battery: soc0 + harvest - deploy = soc1.
 */
export function simulateLap({ mode = 'normal', soc0MJ = 2, lap = SYNTHETIC_LAP, rules = ERS_RULES, dtM = 10 } = {}) {
  const cap = rules.harvestCapMJ + (mode === 'override' || mode === 'harvest' ? rules.overrideExtraMJ : 0);
  let soc = soc0MJ * 1e6, harvest = 0, deploy = 0, t = 0, dist = 0;
  const samples = [];
  const deployFrac = mode === 'harvest' ? 0.35 : 1;
  for (const seg of lap) {
    const steps = Math.max(1, Math.round(seg.dist / dtM));
    for (let i = 0; i < steps; i++) {
      const f = (i + 0.5) / steps;
      const v = (seg.v0 + (seg.v1 - seg.v0) * f) / 3.6;
      const vKmh = v * 3.6, ds = seg.dist / steps, dt = ds / Math.max(v, 1);
      const limit = mguKLimitKw(vKmh, rules) * 1e3;
      let pK = 0; // + deploy, - harvest (W at the shaft)
      if (seg.brake > 0) {
        pK = -rules.mguKPeakKw * 1e3 * seg.brake; // regen is capped by peak K power; SoC and the lap cap clamp it below
      } else if (seg.throttle > 0) {
        const deployMax = limit * seg.throttle * deployFrac;
        if (mode === 'harvest' && vKmh > 200) pK = -Math.min(rules.aprilRefinedHarvestKw * 1e3, limit) * 0.4; // lift & recharge on straights
        else pK = deployMax;
      }
      // Battery limits: cannot deploy past empty, cannot harvest past full or the lap cap.
      const eMax = rules.esUsableMJ * 1e6;
      let eStep = pK * dt;
      if (eStep > 0) eStep = Math.min(eStep, soc);
      else eStep = -Math.min(-eStep, eMax - soc, Math.max(0, cap * 1e6 - harvest));
      pK = eStep / dt;
      soc -= eStep;
      if (eStep > 0) deploy += eStep; else harvest -= eStep;
      t += dt; dist += ds;
      samples.push({ t, dist, vKmh, pKkW: pK / 1e3, limitKw: limit / 1e3, socMJ: soc / 1e6, harvestMJ: harvest / 1e6, deployMJ: deploy / 1e6, segment: seg.name });
    }
  }
  const totals = { lapTimeS: t, distanceM: dist, harvestMJ: harvest / 1e6, deployMJ: deploy / 1e6, socStartMJ: soc0MJ, socEndMJ: soc / 1e6, capMJ: cap, peakKw: Math.max(...samples.map(s => s.pKkW)), minKw: Math.min(...samples.map(s => s.pKkW)) };
  const checks = {
    balanceErrMJ: totals.socStartMJ + totals.harvestMJ - totals.deployMJ - totals.socEndMJ,
    withinCap: totals.harvestMJ <= cap + 1e-9, socInWindow: samples.every(s => s.socMJ >= -1e-9 && s.socMJ <= rules.esUsableMJ + 1e-9),
    kLimitRespected: samples.every(s => Math.abs(s.pKkW) <= rules.mguKPeakKw + 1e-9 && (s.pKkW <= 0 || s.pKkW <= s.limitKw + 1e-9)),
  };
  return { stamp: RULES_STAMP, mode, rules, samples, totals, checks };
}

/** Steady-state lap-balance across modes; each starting at 2 MJ SoC. */
export const compareModes = () => Object.fromEntries(['normal', 'harvest', 'override'].map(m => [m, simulateLap({ mode: m }).totals]));

/**
 * Live physics state at (speed, throttle, SoC). Used by the UI panel and the Hermes context.
 * Returns the instantaneous MGU-K ceiling, deploy power, ICE share and ES energy remaining.
 */
export function ersState({ vKmh, throttle = 1, socMJ = 2, mode = 'normal', rules = ERS_RULES }) {
  const limit = mguKLimitKw(vKmh, rules);
  const deploy = socMJ > 0 ? limit * throttle * (mode === 'harvest' ? 0.35 : 1) : 0;
  return { stamp: RULES_STAMP, limitKw: limit, deployKw: deploy, iceKw: rules.icePowerKw * throttle, totalKw: rules.icePowerKw * throttle + deploy,
    socMJ, derated: vKmh > rules.derateStartKmh, mguH: rules.hasMguH, mode };
}
