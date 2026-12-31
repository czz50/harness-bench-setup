// Local-only mock gateway to verify dsh-zhihu-reader registers and works in headless bench.
import http from 'node:http';

const PORT = Number(process.argv[2] || 18771);
let n = 0;
function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}
const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && /\/models\/?$/.test(u.pathname)) {
      send(res, 200, { object: 'list', data: [{ id: 'mock-zhihu-model', object: 'model' }] });
      return;
    }
    if (req.method !== 'POST' || !/\/chat\/completions\/?$/.test(u.pathname)) {
      send(res, 404, { error: { message: 'zhihu-mock: unknown route' } });
      return;
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    n += 1;
    const toolNames = (body.tools || []).map((t) => t.function && t.function.name);
    console.log(JSON.stringify({ n, toolCount: toolNames.length, hasZhihu: toolNames.filter((x) => x && x.startsWith('zhihu')).length }));
    if (n === 1) {
      if (!toolNames.includes('zhihu_reader_search')) {
        send(res, 200, {
          id: 'zhihu-missing', object: 'chat.completion', model: body.model,
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'zhihu_reader_search 未注册' } }],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
        });
        return;
      }
      send(res, 200, {
        id: 'zhihu-call', object: 'chat.completion', model: body.model,
        choices: [{
          index: 0, finish_reason: 'tool_calls',
          message: {
            role: 'assistant', content: '',
            tool_calls: [{
              id: 'call_zhihu_1', type: 'function', function: {
                name: 'zhihu_reader_search', arguments: JSON.stringify({ q: '王武帝', limit: 5 }),
              },
            }],
          },
        }],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      });
      return;
    }
    send(res, 200, {
      id: 'zhihu-final', object: 'chat.completion', model: body.model,
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '知乎工具自测完成。' } }],
      usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
    });
  } catch (error) {
    console.error(error?.stack || error);
    try { send(res, 500, { error: { message: String(error) } }); } catch { /* ignore */ }
  }
});
server.listen(PORT, '127.0.0.1', () => console.log(`ZHIHU_MOCK_READY http://127.0.0.1:${PORT}/v1`));
