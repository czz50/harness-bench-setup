// Local-only smoke gateway: returns a final answer immediately and logs each
// chat request so adapter/prompt checks never consume the official benchmark.
import http from 'node:http';
import fs from 'node:fs';

const PORT = Number(process.argv[2] || 18791);
const LOG = process.argv[3] || 'mock-final-gateway.log';
let n = 0;
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url || '/', 'http://127.0.0.1');
  if (req.method === 'GET' && /\/models\/?$/.test(u.pathname)) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-final-model', object: 'model' }] }));
    return;
  }
  if (req.method !== 'POST' || !/\/chat\/completions\/?$/.test(u.pathname)) {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'mock-final: unknown route' } }));
    return;
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  n += 1;
  const toolNames = Array.isArray(body.tools) ? body.tools.map((t) => t && t.function && t.function.name).filter(Boolean) : [];
  const last = Array.isArray(body.messages) && body.messages.length ? JSON.stringify(body.messages[body.messages.length - 1]) : '';
  fs.appendFileSync(LOG, JSON.stringify({
    n,
    model: body.model,
    stream: body.stream,
    tools: toolNames,
    tool_choice: body.tool_choice || null,
    max_tokens: body.max_tokens || null,
    has_time_context: last.includes('Harness Bench time context'),
    has_final_context: last.includes('FINAL CONTEXT'),
    has_evidence_note: last.includes('PARTIAL or MEMORY_ONLY'),
    system_has_evidence_tiers: Array.isArray(body.messages) && body.messages.some((m) => m.role === 'system' && JSON.stringify(m.content).includes('证据分层、记忆兜底与提交前自检')),
  }) + '\n');
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({
    id: `mock-final-${n}`, object: 'chat.completion', model: body.model,
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'MOCK_FINAL_OK' } }],
    usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
  }));
});
server.listen(PORT, '127.0.0.1', () => console.log(`MOCK_FINAL_READY http://127.0.0.1:${PORT}/v1`));
