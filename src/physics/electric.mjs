// Electromagnetic machines: homopolar (Faraday) and an interior-PMSM dq-axis model with MTPA + field weakening.
import { clamp, rad, TAU } from './core.mjs';

/** Faraday homopolar disc motor: back-EMF = B w r^2/2, torque = B I r^2/2. Exact power balance. */
export function homopolar({ B, radius, resistance, voltage, omega }) {
  const k = B * radius ** 2 / 2;
  const I = (voltage - k * omega) / resistance;
  const torque = k * I, pMech = torque * omega, pElec = voltage * I, pLoss = I * I * resistance;
  return { current: I, torque, pMech, pElec, pLoss, eta: pElec > 0 ? pMech / pElec : 0, balance: pElec - pMech - pLoss };
}

export const PMSM_REFERENCE = {
  polePairs: 4, psiF: 0.1, Ld: 0.30e-3, Lq: 0.75e-3, Rs: 8e-3, Vdc: 400, Imax: 500, maxRpm: 16000,
  kh: 0.6, ke: 7.5e-4, windage: 40e-6, inverterEff: 0.985, // iron: kh*f_e*psi^2, ke*f_e^2*psi^2 (W); windage*omega^2*...
};

/** Electrical quantities for given dq currents and electrical speed we (rad/s). */
export function pmsmPoint(m, id, iq, omegaM) {
  const we = omegaM * m.polePairs;
  const torque = 1.5 * m.polePairs * (m.psiF * iq + (m.Ld - m.Lq) * id * iq);
  const vd = m.Rs * id - we * m.Lq * iq;
  const vq = m.Rs * iq + we * (m.Ld * id + m.psiF);
  const vMag = Math.hypot(vd, vq), iMag = Math.hypot(id, iq);
  const psiMag = Math.hypot(m.Ld * id + m.psiF, m.Lq * iq);
  const fe = we / TAU;
  const pCu = 1.5 * m.Rs * iMag ** 2;
  const pFe = (m.kh * fe + m.ke * fe * fe) * psiMag ** 2 / m.psiF ** 2 * 10;
  const pMech = torque * omegaM, pWind = m.windage * omegaM ** 2 * 0.01;
  return { id, iq, torque, vd, vq, vMag, iMag, pCu, pFe, pWind, pMech };
}

/** Best operating point (min total loss) for torque request T at rpm, subject to current and voltage limits. */
export function pmsmOperatingPoint(m, rpm, torqueReq) {
  const omegaM = rpm * TAU / 60;
  const vLim = m.Vdc / Math.sqrt(3);
  let best = null;
  for (let b = 0; b <= 90; b += 0.25) {
    const beta = rad(b), sb = Math.sin(beta), cb = Math.cos(beta);
    const a = 1.5 * m.polePairs * (m.Lq - m.Ld) * sb * cb, bb = 1.5 * m.polePairs * m.psiF * cb;
    let I;
    if (Math.abs(a) < 1e-12) I = bb > 0 ? torqueReq / bb : Infinity;
    else { const disc = bb * bb + 4 * a * torqueReq; if (disc < 0) continue; I = (-bb + Math.sqrt(disc)) / (2 * a); }
    if (!(I > 0 && I <= m.Imax)) continue;
    const pt = pmsmPoint(m, -I * sb, I * cb, omegaM);
    if (pt.vMag > vLim) continue;
    const loss = pt.pCu + pt.pFe + pt.pWind;
    if (!best || loss < best.loss) best = { ...pt, loss, beta: b };
  }
  return best;
}

/** Max torque at rpm: highest torque with a feasible point (bisection on request). */
export function pmsmMaxTorque(m, rpm) {
  let lo = 0, hi = 1.5 * m.polePairs * (m.psiF * m.Imax + Math.abs(m.Lq - m.Ld) * m.Imax ** 2 / 2) + 10;
  if (!pmsmOperatingPoint(m, rpm, 1)) return { torque: 0, point: null };
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; pmsmOperatingPoint(m, rpm, mid) ? lo = mid : hi = mid; }
  return { torque: lo, point: pmsmOperatingPoint(m, rpm, lo) };
}

/** Torque/power envelope and efficiency map. Efficiency counts inverter loss. */
export function pmsmMap(m = PMSM_REFERENCE, { rpmStep = 1000, torqueSteps = 10 } = {}) {
  const envelope = [], map = [];
  for (let rpm = 500; rpm <= m.maxRpm; rpm += rpmStep) {
    const { torque: tmax } = pmsmMaxTorque(m, rpm);
    const omegaM = rpm * TAU / 60;
    envelope.push({ rpm, torqueNm: tmax, powerKw: tmax * omegaM / 1000 });
    for (let k = 1; k <= torqueSteps; k++) {
      const T = tmax * k / torqueSteps, pt = pmsmOperatingPoint(m, rpm, T);
      if (!pt) continue;
      const pMech = T * omegaM, pDC = (pMech + pt.loss) / m.inverterEff;
      map.push({ rpm, torqueNm: T, efficiency: pMech / pDC, pMechKw: pMech / 1000, pDcKw: pDC / 1000, lossKw: (pDC - pMech) / 1000, id: pt.id, iq: pt.iq, beta: pt.beta });
    }
  }
  return { envelope, map };
}
