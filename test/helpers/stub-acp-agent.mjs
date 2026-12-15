// Minimal ACP agent over stdio NDJSON, used behind the real FFrameStudio bridge in the live test.
// On session/prompt it echoes the received context length, streams two chunks, and probes permission + fs denial.
import readline from 'node:readline';
const out = o => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
let sid = 0, awaiting = new Map(), ask = 1000;
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', line => {
  const m = JSON.parse(line);
  if (m.method === undefined && awaiting.has(m.id)) { awaiting.get(m.id)(m); awaiting.delete(m.id); return; }
  if (m.method === 'initialize') return out({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  if (m.method === 'session/new') return out({ id: m.id, result: { sessionId: `live-${++sid}` } });
  if (m.method === 'session/prompt') {
    const text = m.params.prompt.map(p => p.text).join('');
    const probe = (method, params) => new Promise(res => { const id = ask++; awaiting.set(id, res); out({ id, method, params }); });
    Promise.all([
      probe('session/request_permission', { sessionId: m.params.sessionId, toolCall: { title: 'write' }, options: [{ optionId: 'a', kind: 'allow_once' }] }),
      probe('fs/read_text_file', { sessionId: m.params.sessionId, path: '/etc/hosts' }),
    ]).then(([perm, fs]) => {
      const chunk = t => out({ method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: t } } } });
      chunk(`ctx=${text.length};`); chunk(`perm=${perm.result?.outcome?.outcome};fs=${fs.error?.code}`);
      out({ id: m.id, result: { stopReason: 'end_turn' } });
    });
  }
});
