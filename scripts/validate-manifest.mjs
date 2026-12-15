// Usage: node scripts/validate-manifest.mjs models/manifest.json  (exit 1 on any contract violation)
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { validateManifest } from '../src/streaming/manifest.mjs';

const file = process.argv[2];
if (!file) { console.error('usage: validate-manifest.mjs <manifest.json>'); process.exit(2); }
const m = JSON.parse(readFileSync(file, 'utf8'));
const { ok, errors } = validateManifest(m);
const missing = [];
if (ok) for (const e of Object.values(m.engines)) {
  const rel = [e.assembly.lod2, e.assembly.lod1, ...Object.values(e.parts ?? {}).map(p => p.lod0)].filter(Boolean);
  for (const r of rel) if (!existsSync(path.join(path.dirname(file), r))) missing.push(r);
}
if (!ok || missing.length) { for (const e of errors) console.error(e); for (const r of missing) console.error(`missing file: ${r}`); process.exit(1); }
console.log(`manifest ok: ${Object.keys(m.engines).length} engines`);
