// Local-only mock gateway to exercise the adapter's time guard: it always
// asks for a (cheap) pwsh tool call while tools are available, and returns a
// final text once the adapter removes tools near the deadline.
import http from 'node:http';

const PORT = Number(process.argv[2] || 18770);
let n = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && /\/models\/?$/.test(u.pathname)) {
      send(res, 200, { object: 'list', data: [{ id: 'mock-timer-model', object: 'model' }] });
      return;
    }
    if (req.method !== 'POST' || !/\/chat\/completions\/?$/.test(u.pathname)) {
      send(res, 404, { error: { message: 'timer-mock: unknown route' } });
      return;
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    n += 1;
    const toolsPresent = Array.isArray(body.tools) && body.tools.length > 0;
    const tail = Array.isArray(body.messages) && body.messages.length
      ? JSON.stringify(body.messages[body.messages.length - 1]).slice(-500) : '';
    console.log(JSON.stringify({ n, toolsPresent, hasTimer: tail.includes('Harness Bench timer'), hasAlmostUp: tail.includes('TIME ALMOST UP') }));
    if (!toolsPresent) {
      send(res, 200, {
        id: 'timer-final-' + n, object: 'chat.completion', model: body.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '定时器自测最终答案：42' } }],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      });
      return;
    }
    await sleep(350);
    send(res, 200, {
      id: 'timer-tool-' + n, object: 'chat.completion', model: body.model,
      choices: [{
        index: 0, finish_reason: 'tool_calls',
        message: {
          role: 'assistant', content: '',
          tool_calls: [{
            id: 'call_timer_' + n, type: 'function', function: {
              name: 'pwsh', arguments: JSON.stringify({ command: 'Write-Output tick', description: 'Print a tick for timer test' }),
            },
          }],
        },
      }],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    });
  } catch (error) {
    console.error(error?.stack || error);
    try { send(res, 500, { error: { message: String(error) } }); } catch { /* ignore */ }
  }
});
server.listen(PORT, '127.0.0.1', () => console.log(`TIMER_MOCK_READY http://127.0.0.1:${PORT}/v1`));
