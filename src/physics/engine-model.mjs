// Dispatch: catalog engine -> the right kinematics + thermodynamic solver, one uniform result for the UI, charts, tests and Hermes.
// Reference operating points are representative textbook/public values, stamped educational (see physics.mjs disclaimer).
import { TAU } from './core.mjs';
import * as K from './kinematics.mjs';
import * as C from './cycles.mjs';
import * as S from './steam.mjs';
import * as B from './brayton.mjs';
import * as E from './electric.mjs';
import * as F from './f1ers.mjs';
import { sankey } from './charts.mjs';

const CYL = { // layout registry id per catalog engine
  otto: 'inline1', lenoir: 'inline1', diesel: 'inline1', trevithick: 'inline1', twostroke: 'inline1', boxer: 'boxer2', v8: 'v8cross',
  'f1-2014': 'v6f1', 'f1-2026': 'v6f1',
};

/** Returns { id, family, solver, thermo?, kinematics?, efficiency, energyBalance, units, checks }. Never throws for a catalog engine. */
export function solveEngine(engine, { rpm = 3000 } = {}) {
  const id = engine.id, base = { id, family: engine.family, rpm, stamp: 'EDUCATIONAL' };
  const r = engine.stroke / 2000, rod = r * engine.rodRatio, vSwept = Math.PI / 4 * (engine.bore / 1000) ** 2 * engine.stroke / 1000;
  const kin = () => {
    const layout = CYL[id];
    const ser = K.pistonMotion(Math.PI / 2, r, rod, rpm * TAU / 60);
    return { layout, meanPistonSpeed: 2 * (engine.stroke / 1000) * rpm / 60, peakAccelApprox: r * (rpm * TAU / 60) ** 2 * (1 + 1 / engine.rodRatio), sampleAt90: ser,
      firing: layout && K.FIRING_ORDERS[layout] ? K.firingIntervals(layout) : null };
  };
  const closed = (kind, c, extra = {}) => ({ ...base, solver: kind, thermo: c, kinematics: kin(), efficiency: c.eta, energyBalance: { in: c.qIn, out: c.qOut, work: c.work, residual: c.qIn - c.qOut - c.work }, ...extra });

  switch (id) {
    case 'otto': return closed('otto', C.otto({ vMax: vSwept * engine.compression / (engine.compression - 1), cr: engine.compression, p1: 1e5, T1: 320, qIn: 1.4e6 }));
    case 'diesel': return closed('diesel', C.diesel({ vMax: vSwept * engine.compression / (engine.compression - 1), cr: engine.compression, p1: 1.5e5, T1: 320, qIn: 1.6e6 }));
    case 'twostroke': return closed('twostroke', C.twoStroke({ vSwept, vClear: vSwept / 8, p1: 1e5, T1: 330, qIn: 1.4e6 }));
    case 'lenoir': return closed('lenoir', C.lenoir({ vSwept, p1: 1e5, T1: 300, qIn: 1.4e6 }));
    case 'stirling': {
      const c = C.stirling({ vSweptE: vSwept, vSweptC: vSwept, vDeadE: vSwept / 4, vDeadC: vSwept / 4, vReg: vSwept / 2, Te: 900, Tc: 320, pMean: 4e6 });
      return { ...base, solver: 'stirling', thermo: c, efficiency: c.eta, energyBalance: { in: c.qIn, out: c.qOut, work: c.work, residual: c.qIn - c.qOut - c.work }, carnot: c.carnot };
    }
    case 'newcomen': case 'watt': {
      const c = C.atmosphericEngine({ bore: engine.bore / 1000, stroke: engine.stroke / 1000, pVacuum: id === 'watt' ? 2e4 : 5e4, wallLossFactor: id === 'watt' ? 1.6 : 3 });
      return { ...base, solver: 'atmospheric', thermo: c, efficiency: c.eta, energyBalance: { in: c.qIn, out: c.qIn - c.work, work: c.work, residual: 0 }, kinematics: { beam: K.beamEnds(0.2, 1) } };
    }
    case 'savery': { const l = C.saveryLift({ steamGauge: 4e5 }); return { ...base, solver: 'savery', thermo: l, efficiency: 0.005, energyBalance: { in: 1, out: 0.995, work: 0.005, residual: 0 } }; }
    case 'aeolipile': { const j = C.reactionJet({ pBoiler: 1.4e5, T: 400, nozzleArea: 3e-5, radius: 0.12 }); return { ...base, solver: 'reaction-jet', thermo: j, efficiency: j.eta, energyBalance: { in: j.heatPower, out: j.heatPower - j.jetPower, work: j.jetPower, residual: 0 } }; }
    case 'trevithick': {
      const s = C.steamIndicator({ bore: engine.bore / 1000, stroke: engine.stroke / 1000, clearance: 0.1, pAdmission: 4e5, cutoff: 0.6, pExhaust: 1.1e5 });
      const rk = S.rankine({ pBoiler: 4e5, pCond: 1.013e5 });
      return { ...base, solver: 'steam-indicator', thermo: s, rankine: rk, kinematics: kin(), efficiency: rk.eta, energyBalance: { in: rk.qIn, out: rk.qOut, work: rk.wNet, residual: rk.qIn - rk.qOut - rk.wNet } };
    }
    case 'parsons': {
      const rk = S.rankine({ pBoiler: 15e5, pCond: 0.05e5, superheatT: 623.15, etaT: 0.85, etaP: 0.8 });
      const stack = K.axialStack({ pressureRatio: 15 / 0.05 / 6, T01: 600, U: 150, phi: 0.6, psi: 1, R: 0.5, etaStage: 0.88, kind: 'turbine' });
      return { ...base, solver: 'rankine-turbine', thermo: rk, stages: stack.count, efficiency: rk.eta, energyBalance: { in: rk.qIn, out: rk.qOut, work: rk.wNet, residual: rk.qIn - rk.qOut - rk.wNet } };
    }
    case 'turbojet': { const j = B.turbojet({ mach: 0.6, opr: 8, tit: 1300 }) /* flight point: overall efficiency is zero at static */; return { ...base, solver: 'brayton-turbojet', thermo: j, ts: B.braytonTS(j), efficiency: j.overallEfficiency, energyBalance: { in: j.fuelPower, out: j.fuelPower - j.thrust * j.V0, work: j.thrust * j.V0, residual: 0 } }; }
    case 'turbofan': { const f = B.turbofan({ bpr: 10 }); return { ...base, solver: 'brayton-turbofan', thermo: f, ts: B.braytonTS(f), efficiency: f.overallEfficiency, energyBalance: { in: f.fuelPower, out: f.fuelPower - f.thrust * f.V0, work: f.thrust * f.V0, residual: 0 } }; }
    case 'faraday': { const h = E.homopolar({ B: 1, radius: 0.1, resistance: 0.05, voltage: 2, omega: 100 }); return { ...base, solver: 'homopolar', thermo: h, efficiency: h.eta, energyBalance: { in: h.pElec, out: h.pLoss, work: h.pMech, residual: h.balance } }; }
    case 'ev': {
      const op = E.pmsmOperatingPoint(E.PMSM_REFERENCE, 6000, 150), w = 6000 * TAU / 60, pm = 150 * w, pdc = (pm + op.loss) / E.PMSM_REFERENCE.inverterEff;
      return { ...base, solver: 'pmsm-dq', thermo: op, efficiency: pm / pdc, energyBalance: { in: pdc, out: pdc - pm, work: pm, residual: 0 } };
    }
    case 'wankel': {
      const g = K.wankelGeometry({ R: 0.105, e: 0.015, b: 0.08, compression: 9.4 });
      const c = C.otto({ vMax: g.vMax, cr: 9.4, p1: 1e5, T1: 320, qIn: 1.3e6 });
      return closed('otto', c, { solver: 'wankel-otto', geometry: g });
    }
    case 'radial': {
      const c = C.otto({ vMax: vSwept * 6.5 / 5.5, cr: 6.5, p1: 1e5, T1: 320, qIn: 1.3e6 });
      return closed('otto', c, { solver: 'radial-otto', kinematics: { ...kin(), layout: 'radial7', firing: K.firingIntervals('radial7') } });
    }
    case 'prius': {
      const c = C.atkinson({ vMax: 1.8e-3 / 4, rc: 13, re: 17, p1: 1e5, T1: 320, qIn: 1.4e6 });
      return closed('atkinson', c, { solver: 'atkinson-hybrid' });
    }
    case 'boxer': case 'v8': case 'f1-2014': case 'f1-2026': {
      const cr = engine.compression, n = engine.cylinderCount;
      const c = C.otto({ vMax: vSwept * cr / (cr - 1), cr, p1: id.startsWith('f1') ? 2.2e5 : 1e5, T1: 330, qIn: 1.5e6 });
      const out = closed('otto', c, { solver: 'otto-multi', kinematics: { ...kin(), cylinders: n } });
      if (id === 'f1-2026') out.ers = F.simulateLap({ mode: 'normal' });
      return out;
    }
    default: {
      const c = C.otto({ vMax: vSwept * 10 / 9, cr: 10, p1: 1e5, T1: 320, qIn: 1.4e6 });
      return closed('otto', c);
    }
  }
}

/** Energy-flow Sankey for the engine at its reference point (kW basis = input power 100). */
export function engineSankey(res) {
  const eff = Math.max(0.01, Math.min(0.9, res.efficiency)), friction = 0.06 * (1 - eff), exhaust = 0.5 * (1 - eff), coolant = 1 - eff - friction - exhaust;
  return sankey({ inputKw: 100, shaft: eff, exhaust, coolant: Math.max(0, coolant), friction });
}
