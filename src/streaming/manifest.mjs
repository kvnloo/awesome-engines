// Manifest validator for @director's Blender-exported GLBs and Cycles DZI pyramids.
// Schema lives in models/manifest.schema.json; this is a dependency-free validator that enforces the same contract.

const ID = /^[a-z0-9][a-z0-9-]*$/;
const REL = /^(?!\/)(?!.*\.\.)[\w./-]+$/; // relative, no traversal

export function validateManifest(m) {
  const errors = [];
  const err = (path, msg) => errors.push(`${path}: ${msg}`);
  const obj = (v, p) => (v && typeof v === 'object' && !Array.isArray(v)) || (err(p, 'must be an object'), false);
  if (!obj(m, '$')) return { ok: false, errors };
  if (m.schemaVersion !== 1) err('$.schemaVersion', 'must be 1');
  if (!(m.engines && typeof m.engines === 'object')) { err('$.engines', 'required'); return { ok: false, errors }; }
  for (const [id, e] of Object.entries(m.engines)) {
    const p = `$.engines.${id}`;
    if (!ID.test(id)) err(p, 'id must be lowercase kebab-case');
    if (!obj(e, p)) continue;
    const a = e.assembly;
    if (!obj(a, `${p}.assembly`)) continue;
    if (!a.lod2) err(`${p}.assembly.lod2`, 'required: the instant coarse mesh');
    for (const l of ['lod2', 'lod1']) if (a[l] !== undefined && !REL.test(a[l])) err(`${p}.assembly.${l}`, 'must be a safe relative path');
    if (a.lod2 && !/\.glb$/.test(a.lod2)) err(`${p}.assembly.lod2`, 'must be .glb');
    if (a.lod1 && !/\.glb$/.test(a.lod1)) err(`${p}.assembly.lod1`, 'must be .glb');
    for (const l of ['lod2', 'lod1']) if (a.budgets?.[l] !== undefined && !(a.budgets[l] > 0)) err(`${p}.assembly.budgets.${l}`, 'must be > 0 (bytes)');
    for (const [pid, part] of Object.entries(e.parts ?? {})) {
      const pp = `${p}.parts.${pid}`;
      if (!ID.test(pid)) err(pp, 'part id must be kebab-case');
      if (!part?.lod0 || !REL.test(part.lod0) || !/\.glb$/.test(part.lod0)) err(`${pp}.lod0`, 'required safe relative .glb');
    }
    for (const [pl, d] of Object.entries(e.plates ?? {})) {
      const dp = `${p}.plates.${pl}`;
      if (!ID.test(pl)) err(dp, 'plate id must be kebab-case');
      if (!d || !(Number.isInteger(d.width) && d.width > 0 && Number.isInteger(d.height) && d.height > 0)) { err(dp, 'width/height must be positive integers'); continue; }
      if (![256, 512].includes(d.tileSize)) err(`${dp}.tileSize`, 'must be 256 or 512');
      if (d.format !== 'webp') err(`${dp}.format`, 'must be webp');
      if (!d.base || !REL.test(d.base)) err(`${dp}.base`, 'safe relative base dir required');
      if (d.maxLevel !== Math.ceil(Math.log2(Math.max(d.width, d.height)))) err(`${dp}.maxLevel`, `must equal ceil(log2(max(w,h))) = ${Math.ceil(Math.log2(Math.max(d.width, d.height)))}`);
    }
  }
  return { ok: errors.length === 0, errors };
}

/** DZI pyramid math. Level L has size ceil(dim / 2^(maxLevel-L)); tiles are tileSize square (edge tiles smaller). */
export function levelSize(plate, level) {
  const s = 2 ** (plate.maxLevel - level);
  return { width: Math.ceil(plate.width / s), height: Math.ceil(plate.height / s) };
}
export function tileCount(plate, level) {
  const { width, height } = levelSize(plate, level);
  return { cols: Math.ceil(width / plate.tileSize), rows: Math.ceil(height / plate.tileSize) };
}
export const totalTiles = plate => {
  let n = 0; for (let l = 0; l <= plate.maxLevel; l++) { const { cols, rows } = tileCount(plate, l); n += cols * rows; } return n;
};
/** Pyramid level whose resolution best matches the on-screen scale (px of plate per screen px), clamped. */
export const levelForScale = (plate, imagePxPerScreenPx) => Math.max(0, Math.min(plate.maxLevel, plate.maxLevel - Math.floor(Math.log2(Math.max(1e-6, imagePxPerScreenPx)))));

/** Tiles intersecting a viewport rect {x,y,w,h} in level-space pixels. Returns [{x,y,url}] sorted centre-out. */
export function visibleTiles(plate, level, rect, baseUrl = '') {
  const { cols, rows } = tileCount(plate, level), ts = plate.tileSize;
  const x0 = Math.max(0, Math.floor(rect.x / ts)), x1 = Math.min(cols - 1, Math.floor((rect.x + rect.w - 1) / ts));
  const y0 = Math.max(0, Math.floor(rect.y / ts)), y1 = Math.min(rows - 1, Math.floor((rect.y + rect.h - 1) / ts));
  const cx = (rect.x + rect.w / 2) / ts, cy = (rect.y + rect.h / 2) / ts, out = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) out.push({ x, y, url: `${baseUrl}${plate.base}/${level}/${x}_${y}.${plate.format}`, d: Math.hypot(x + 0.5 - cx, y + 0.5 - cy) });
  return out.sort((a, b) => a.d - b.d).map(({ d, ...t }) => t);
}
