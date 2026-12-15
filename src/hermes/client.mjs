// ACP JSON-RPC client for the FFrameStudio bridge (/acp WebSocket, `fframestudio.<token>` subprotocol).
// Protocol parity source: kvnloo/fframestudio bridge/bridge.mjs. Token lives only in this closure; it is never
// written to storage, URL, or logs. Agent permission, filesystem and terminal requests fail closed.
export const CLIENT_INFO = Object.freeze({ name: 'engine-atlas', title: 'Engine Atlas', version: '2.0.0' });
export const PROTOCOL_VERSION = 1;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function bridgeUrls(bridge) {
  const u = new URL(bridge);
  if (u.protocol !== 'http:' || !LOOPBACK.has(u.hostname)) throw new Error('Hermes bridge must use a local loopback URL');
  const base = bridge.replace(/\/$/, '');
  return { http: base, ws: `${base.replace(/^http/, 'ws')}/acp?agent=hermes` };
}

/**
 * @param {object} o
 * @param {string} o.bridge   loopback http URL
 * @param {string} o.token    per-launch bridge token (memory only)
 * @param {(u:object)=>void} [o.onUpdate]  session/update payloads (`params.update`)
 * @param {(s:string)=>void} [o.onStatus]  bridge stderr + connection status
 * @param {(m:{kind:string,method?:string})=>void} [o.onDenied] fired when a privileged agent request is refused
 * @param {Function} [o.WebSocketImpl] / [o.fetchImpl] injectable for tests
 */
export function connectHermes({ bridge = 'http://127.0.0.1:7878', token, onUpdate = () => {}, onStatus = () => {}, onDenied = () => {},
  WebSocketImpl = globalThis.WebSocket, fetchImpl = globalThis.fetch, requestTimeoutMs = 30000 } = {}) {
  const { http, ws: wsUrl } = bridgeUrls(bridge);
  if (typeof token !== 'string' || !token.length) throw new Error('A local bridge token is required');
  if (!WebSocketImpl) throw new Error('WebSocket unavailable in this runtime (Node >= 22 or a browser)');
  const ws = new WebSocketImpl(wsUrl, [`fframestudio.${token}`]);
  let nextId = 1, sessionId = null, closed = false;
  const pending = new Map();
  const OPEN = 1;
  const send = o => { if (ws.readyState !== OPEN) throw new Error('Bridge not connected'); ws.send(JSON.stringify({ jsonrpc: '2.0', ...o })); };
  const request = (method, params, timeout = requestTimeoutMs) => new Promise((resolve, reject) => {
    const id = nextId++;
    const t = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, timeout);
    pending.set(id, { resolve, reject, t });
    try { send({ id, method, params }); } catch (e) { clearTimeout(t); pending.delete(id); reject(e); }
  });
  const open = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('Bridge connection failed')), { once: true });
    ws.addEventListener('close', () => reject(new Error('Bridge refused or closed connection')), { once: true });
  });
  open.catch(() => {}); // surfaced via start(); avoid unhandled rejection when never started

  ws.addEventListener('message', event => {
    let m; try { m = JSON.parse(event.data); } catch { return; }
    if (m.id !== undefined && pending.has(m.id) && !m.method) {
      const p = pending.get(m.id); pending.delete(m.id); clearTimeout(p.t);
      m.error ? p.reject(new Error(m.error.message || 'ACP error')) : p.resolve(m.result);
      return;
    }
    if (m.id !== undefined && m.method) { // agent -> client request: deny
      if (m.method === 'session/request_permission') { onDenied({ kind: 'permission', method: m.method }); send({ id: m.id, result: { outcome: { outcome: 'cancelled' } } }); }
      else { onDenied({ kind: 'capability', method: m.method }); send({ id: m.id, error: { code: -32601, message: 'Engine Atlas does not grant agent files or terminals' } }); }
      return;
    }
    if (m.method === 'session/update') onUpdate(m.params?.update);
    else if (m.method === '_fframestudio/stderr') onStatus(m.params?.text || '');
  });
  ws.addEventListener('close', () => {
    closed = true;
    for (const p of pending.values()) { clearTimeout(p.t); p.reject(new Error('Hermes disconnected')); }
    pending.clear(); onStatus('Disconnected from local Hermes');
  });

  async function start() {
    await open;
    await request('initialize', { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: CLIENT_INFO });
    const res = await fetchImpl(`${http}/me`, { headers: { Authorization: `Bearer ${token}` } });
    const me = await res.json().catch(() => ({}));
    if (!me.ok) throw new Error('Local bridge rejected credentials');
    const session = await request('session/new', { cwd: me.root, mcpServers: [] });
    sessionId = session.sessionId;
    return session;
  }
  return {
    start,
    prompt: (text, { timeout = 120000 } = {}) => {
      if (!sessionId) throw new Error('Hermes session not initialized');
      return request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }, timeout);
    },
    cancel: () => sessionId && send({ method: 'session/cancel', params: { sessionId } }),
    close: () => ws.close(),
    get closed() { return closed; },
    get sessionId() { return sessionId; },
  };
}
