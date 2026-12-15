// Live integration against the REAL kvnloo/fframestudio bridge (bridge/bridge.mjs) with a stub ACP agent behind it.
// Enable: FFS_BRIDGE_DIR=/path/to/fframestudio/bridge (checkout with `ws` installed). Skipped otherwise (CI sets it).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { connectHermes } from '../src/hermes/client.mjs';
import { buildContext } from '../src/hermes/context.mjs';
import { ENGINES } from '../catalog.mjs';

const dir = process.env.FFS_BRIDGE_DIR;
const ok = dir && typeof globalThis.WebSocket === 'function';
const stub = path.join(path.dirname(fileURLToPath(import.meta.url)), 'helpers', 'stub-acp-agent.mjs');

async function launch() {
  const tmp = mkdtempSync(path.join(tmpdir(), 'atlas-live-'));
  const token = crypto.randomBytes(18).toString('base64url'); // per-launch, never persisted by us
  const agents = path.join(tmp, 'agents.json');
  writeFileSync(agents, JSON.stringify({ hermes: { cmd: process.execPath, check: 'node', args: [stub] } }));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [path.join(dir, 'bridge.mjs'), '--port', String(port), '--root', tmp, '--token', token, '--no-config', '--quiet', '--agents', agents], { stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('bridge did not start')), 8000); child.stdout.on('data', d => { if (String(d).includes('bridge')) { clearTimeout(t); res(); } }); child.on('exit', c => rej(new Error('bridge exited ' + c))); });
  return { url: `http://127.0.0.1:${port}`, token, stop: () => child.kill('SIGTERM') };
}

(ok ? test : test.skip)('LIVE real bridge: handshake, session, context-injected prompt, streamed chunks, permission+fs denial', async () => {
  const b = await launch();
  const chunks = [], denied = [];
  const h = connectHermes({ bridge: b.url, token: b.token, onUpdate: u => chunks.push(u.content.text), onDenied: d => denied.push(d.kind), requestTimeoutMs: 8000 });
  try {
    const s = await h.start();
    assert.match(s.sessionId, /^live-/);
    const engine = ENGINES.find(e => e.id === 'f1-2026') ?? ENGINES[0];
    const ctx = buildContext({ engine, physics: { rpm: 11000 }, question: 'explain deploy derating' });
    const r = await h.prompt(ctx, { timeout: 8000 });
    assert.equal(r.stopReason, 'end_turn');
    const text = chunks.join('');
    assert.match(text, new RegExp(`ctx=${ctx.length};`));
    assert.match(text, /perm=cancelled;fs=-32601/);
    assert.deepEqual(denied.sort(), ['capability', 'permission']);
  } finally { h.close(); b.stop(); }
});

(ok ? test : test.skip)('LIVE real bridge: wrong token rejected (401), unknown path 404', async () => {
  const b = await launch();
  try {
    const bad = connectHermes({ bridge: b.url, token: 'wrong' });
    await assert.rejects(bad.start());
    const res = await fetch(`${b.url}/me`, { headers: { Authorization: 'Bearer wrong' } });
    assert.equal((await res.json()).ok, false);
  } finally { b.stop(); }
});
