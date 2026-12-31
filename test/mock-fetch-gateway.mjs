// Local-only mock gateway that asks DSH to call web_fetch on a public page.
// It verifies the free-search fetch provider path after the bench profile was
// switched to fetchProvider: fs-quality-fetch.
import http from 'node:http';

const PORT = Number(process.argv[2] || 18768);
let n = 0;

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && /\/models\/?$/.test(u.pathname)) {
      send(res, 200, { object: 'list', data: [{ id: 'mock-fetch-model', object: 'model' }] });
      return;
    }
    if (req.method !== 'POST' || !/\/chat\/completions\/?$/.test(u.pathname)) {
      send(res, 404, { error: { message: 'mock-fetch: unknown route' } });
      return;
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    n += 1;
    const toolResults = (body.messages || []).filter((m) => m.role === 'tool').length;
    console.log(JSON.stringify({ n, toolResults, stream: body.stream, model: body.model }));
    if (toolResults === 0) {
      send(res, 200, {
        id: 'fetch-mock-1', object: 'chat.completion', model: body.model,
        choices: [{
          index: 0, finish_reason: 'tool_calls',
          message: {
            role: 'assistant', content: '',
            tool_calls: [{
              id: 'call_fetch_1', type: 'function', function: {
                name: 'web_fetch', arguments: JSON.stringify({ url: 'https://example.com' }),
              },
            }],
          },
        }],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      });
      return;
    }
    send(res, 200, {
      id: 'fetch-mock-2', object: 'chat.completion', model: body.model,
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '网页抓取自测完成。' } }],
      usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
    });
  } catch (error) {
    console.error(error?.stack || error);
    try { send(res, 500, { error: { message: String(error) } }); } catch { /* ignore */ }
  }
});
server.listen(PORT, '127.0.0.1', () => console.log(`MOCK_FETCH_READY http://127.0.0.1:${PORT}/v1`));
