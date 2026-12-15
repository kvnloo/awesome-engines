// Builds the prompt context injected before each user question: active engine, selected part, live physics.
// Only plain numbers/strings from the UI state are included; free text is length-capped and control chars stripped
// so a catalog or part label cannot smuggle instructions-with-newlines into the framing block.
const clean = (s, n = 400) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n);
const num = (v, d = 2) => (Number.isFinite(v) ? +v.toFixed(d) : null);

export function buildContext({ engine, part = null, physics = null, ers = null, streaming = null, question }) {
  if (!engine) throw new Error('active engine required');
  const lines = [
    '[ENGINE ATLAS CONTEXT — educational reconstructions, not validated manufacturer digital twins]',
    `Engine: ${clean(engine.name, 120)} (${clean(engine.year, 10)}), family ${clean(engine.family, 60)}.`,
    `Mechanism: ${clean(engine.principle)}`,
    `Source: ${clean(engine.source, 200)}`,
  ];
  if (part) lines.push(`Selected part: ${clean(part.label, 120)}. ${clean(part.description)}`);
  if (physics) {
    const fields = Object.entries(physics).filter(([, v]) => typeof v === 'number' || typeof v === 'string').slice(0, 24)
      .map(([k, v]) => `${clean(k, 40)}=${typeof v === 'number' ? num(v, 3) : clean(v, 60)}`);
    lines.push(`Live physics: ${fields.join(', ')}.`);
  }
  if (ers) lines.push(`F1 2026 ERS (${clean(ers.stamp, 40)}): mode=${clean(ers.mode, 20)}, MGU-K limit=${num(ers.limitKw, 1)} kW, deploy=${num(ers.deployKw, 1)} kW, SoC=${num(ers.socMJ, 3)} MJ, MGU-H=${ers.mguH ? 'yes' : 'none'}.`);
  if (streaming) lines.push(`Asset streaming: activeLod=${clean(streaming.activeLod, 10)}, vramMB=${num(streaming.vramMB, 1)}, inFlight=${num(streaming.inFlight, 0)}.`);
  lines.push(`User question: ${clean(question, 4000)}`);
  return lines.join('\n');
}
