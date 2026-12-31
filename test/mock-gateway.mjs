// Local-only mock of the runner's non-streaming model gateway. Not used for
// any real benchmark run. It verifies the adapter's non-stream bridge and
// produces one tool call so the whole DSH tool loop is exercised.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.argv[2] || 18765);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOGDIR = path.join(HERE, 'logs');
fs.mkdirSync(LOGDIR, { recursive: true });
let n = 0;

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && /\/models\/?$/.test(u.pathname)) {
      console.log('MODELS GET');
      send(res, 200, { object: 'list', data: [{ id: 'mock-model', object: 'model', created: 0, owned_by: 'mock' }] });
      return;
    }
    if (req.method !== 'POST' || !/\/chat\/completions\/?$/.test(u.pathname)) {
      send(res, 404, { error: { message: 'mock: unknown route' } });
      return;
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = JSON.parse(raw);
    n += 1;
    fs.writeFileSync(path.join(LOGDIR, `request-${Date.now()}-${n}.json`), raw, 'utf8');

    const toolNames = Array.isArray(body.tools) ? body.tools.map((t) => t?.function?.name).filter(Boolean) : [];
    const messageRoles = Array.isArray(body.messages) ? body.messages.map((m) => m.role) : [];
    console.log(JSON.stringify({
      n, stream: body.stream, model: body.model, keys: Object.keys(body),
      messageCount: body.messages?.length, roles: messageRoles.slice(-6), toolCount: toolNames.length,
      hasWebSearch: toolNames.includes('web_search'), toolNames: toolNames.slice(0, 80),
    }));
    if (body.stream !== false) {
      send(res, 400, { error: { message: 'mock: expected stream:false' } });
      return;
    }
    const toolResultCount = Array.isArray(body.messages) ? body.messages.filter((m) => m.role === 'tool').length : 0;
    if (toolResultCount === 0) {
      send(res, 200, {
        id: 'chatcmpl-mock-1', object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: body.model,
        choices: [{
          index: 0,
          message: {
            role: 'assistant',
            content: '',
            reasoning_content: '先用搜索工具查资料。',
            tool_calls: [{ id: 'call_mock_1', type: 'function', function: { name: 'web_search', arguments: JSON.stringify({ queries: ['DeepSeek Harness'] }) } }],
          },
          finish_reason: 'tool_calls',
        }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      });
      return;
    }
    if (toolResultCount === 1) {
      send(res, 200, {
        id: 'chatcmpl-mock-2', object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: body.model,
        choices: [{
          index: 0,
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{
              id: 'call_mock_2', type: 'function',
              function: { name: 'write', arguments: JSON.stringify({ file_path: 'answer.md', content: '# Mock output\n\nThis file was written by a test tool call.\n' }) },
            }],
          },
          finish_reason: 'tool_calls',
        }],
        usage: { prompt_tokens: 120, completion_tokens: 20, total_tokens: 140 },
      });
      return;
    }
    send(res, 200, {
      id: 'chatcmpl-mock-2', object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: body.model,
      choices: [{
        index: 0,
        message: { role: 'assistant', content: '## 模拟答案\n\n这是本地 mock 网关的测试结果。', reasoning_content: '整理答案。' },
        finish_reason: 'stop',
      }],
      usage: { prompt_tokens: 200, completion_tokens: 30, total_tokens: 230 },
    });
  } catch (error) {
    console.error('mock error', error?.stack || error);
    try { send(res, 500, { error: { message: String(error) } }); } catch { /* ignore */ }
  }
});
server.listen(PORT, '127.0.0.1', () => console.log(`MOCK_READY http://127.0.0.1:${PORT}/v1`));
