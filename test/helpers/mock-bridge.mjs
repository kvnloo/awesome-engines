// Dependency-free mock of the FFrameStudio bridge: same auth/origin/host rules and JSON-RPC-over-WebSocket framing.
// Mirrors kvnloo/fframestudio bridge/bridge.mjs: /acp only, `fframestudio.<token>` subprotocol, loopback Host,
// Origin allowlist, GET /me with Bearer.
import http from 'node:http';
import crypto from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encode(text) {
  const p = Buffer.from(text), n = p.length;
  const head = n < 126 ? Buffer.from([0x81, n]) : n < 65536 ? Buffer.from([0x81, 126, n >> 8, n & 255]) : (() => { const b = Buffer.alloc(10); b[0] = 0x81; b[1] = 127; b.writeBigUInt64BE(BigInt(n), 2); return b; })();
  return Buffer.concat([head, p]);
}
function* decode(state, chunk) { // client frames are masked
  state.buf = Buffer.concat([state.buf, chunk]);
  for (;;) {
    const b = state.buf; if (b.length < 2) return;
    const op = b[0] & 15; let len = b[1] & 127, off = 2;
    if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
    else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10; }
    if (b.length < off + 4 + len) return;
    const mask = b.subarray(off, off + 4), data = Buffer.from(b.subarray(off + 4, off + 4 + len));
    for (let i = 0; i < len; i++) data[i] ^= mask[i & 3];
    state.buf = b.subarray(off + 4 + len);
    if (op === 8) { yield { close: true }; return; }
    if (op === 1) yield { text: data.toString('utf8') };
  }
}

/**
 * @param {object} o
 * @param {string} o.token
 * @param {(ctx:{rpc:(m)=>void, msg:object, send:(o)=>void, log:object[]})=>boolean|void} [o.agent] scripted agent behaviour; return true if handled
 */
export async function startMockBridge({ token = 'tok-' + crypto.randomBytes(6).toString('hex'), allowOrigins = [], root = '/tmp/atlas-root', agent } = {}) {
  const log = []; // every client->server JSON-RPC message, for contract assertions
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const hostOk = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.host ?? '');
    const auth = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    res.setHeader('content-type', 'application/json');
    res.setHeader('access-control-allow-origin', req.headers.origin ?? '*');
    res.setHeader('access-control-allow-headers', 'authorization');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (!hostOk) { res.writeHead(403); return res.end('{}'); }
    if (req.url === '/me') { res.writeHead(200); return res.end(JSON.stringify(auth === token ? { ok: true, root, features: {} } : { ok: false })); }
    res.writeHead(404); res.end('{}');
  });
  server.on('upgrade', (req, socket) => {
    const u = new URL(req.url, 'http://x');
    const protos = (req.headers['sec-websocket-protocol'] ?? '').split(',').map(s => s.trim());
    const proto = protos.find(p => p.startsWith('fframestudio.'));
    const hostOk = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.host ?? '');
    const origin = req.headers.origin;
    const originOk = !origin || /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin) || allowOrigins.includes(origin);
    const fail = code => { socket.write(`HTTP/1.1 ${code}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    if (u.pathname !== '/acp') return fail('404 Not Found');
    if (!hostOk || !originOk) return fail('403 Forbidden');
    if (!proto || proto.slice('fframestudio.'.length) !== token) return fail('401 Unauthorized');
    const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + GUID).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: ${proto}\r\n\r\n`);
    sockets.add(socket);
    const state = { buf: Buffer.alloc(0) };
    const send = o => socket.write(encode(JSON.stringify({ jsonrpc: '2.0', ...o })));
    let sid = 0;
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.on('data', chunk => {
      for (const f of decode(state, chunk)) {
        if (f.close) { socket.end(); return; }
        const msg = JSON.parse(f.text); log.push(msg);
        if (agent?.({ msg, send, log, socket })) continue;
        if (msg.method === 'initialize') send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
        else if (msg.method === 'session/new') send({ id: msg.id, result: { sessionId: `s-${++sid}` } });
        else if (msg.method === 'session/prompt') {
          const text = msg.params.prompt.map(p => p.text).join('');
          for (const part of ['Reading ', 'your ', 'engine context. ']) send({ method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: part } } } });
          send({ method: '_fframestudio/stderr', params: { text: 'agent warmed up' } });
          send({ id: msg.id, result: { stopReason: 'end_turn', echoLen: text.length } });
        } else if (msg.id !== undefined) send({ id: msg.id, error: { code: -32601, message: `method not found: ${msg.method}` } });
      }
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return { port, token, url: `http://127.0.0.1:${port}`, log, dropAll: () => sockets.forEach(s => s.destroy()), close: () => new Promise(r => { sockets.forEach(s => s.destroy()); server.close(r); }) };
}
