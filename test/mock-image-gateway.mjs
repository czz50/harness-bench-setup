// Local-only mock gateway for checking the prompt-attached-PNG workflow:
// PowerShell downloads a tiny PNG, read_image opens it, then the next model
// request should carry an image content part back through the bridge.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.argv[2] || 18766);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOGDIR = path.join(HERE, 'logs-image');
fs.mkdirSync(LOGDIR, { recursive: true });
let n = 0;

// A 64x64 PNG: white square on a red background (generated with Pillow).
const PNG = fs.readFileSync(path.join(HERE, 'test-valid.png'));

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && (u.pathname === '/test.png' || u.pathname.endsWith('/test.png'))) {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(PNG);
      return;
    }
    if (req.method === 'GET' && /\/models\/?$/.test(u.pathname)) {
      sendJson(res, 200, { object: 'list', data: [{ id: 'mock-vision-model', object: 'model' }] });
      return;
    }
    if (req.method !== 'POST' || !/\/chat\/completions\/?$/.test(u.pathname)) {
      sendJson(res, 404, { error: { message: 'mock-image: unknown route' } });
      return;
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = JSON.parse(raw);
    n += 1;
    fs.writeFileSync(path.join(LOGDIR, `request-${n}.json`), raw, 'utf8');
    const hasImage = raw.includes('image_url') || raw.includes('data:image');
    const toolCount = (body.messages || []).filter((m) => m.role === 'tool').length;
    console.log(JSON.stringify({ n, stream: body.stream, toolCount, hasImage, model: body.model, msgCount: body.messages?.length }));
    if (body.stream !== false) { sendJson(res, 400, { error: { message: 'expected stream:false' } }); return; }

    if (toolCount === 0) {
      sendJson(res, 200, {
        id: 'img-mock-1', object: 'chat.completion', model: body.model,
        choices: [{
          index: 0,
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant', content: '',
            tool_calls: [{
              id: 'call_img_1', type: 'function', function: {
                name: 'pwsh',
                arguments: JSON.stringify({
                  command: "Invoke-WebRequest -Uri 'http://127.0.0.1:18766/test.png' -OutFile 'attached.png'",
                  description: 'Download the attached test image',
                }),
              },
            }],
          },
        }],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      });
      return;
    }
    if (toolCount === 1) {
      sendJson(res, 200, {
        id: 'img-mock-2', object: 'chat.completion', model: body.model,
        choices: [{
          index: 0,
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant', content: '',
            tool_calls: [{
              id: 'call_img_2', type: 'function', function: {
                name: 'read_image', arguments: JSON.stringify({ file_path: 'attached.png' }),
              },
            }],
          },
        }],
        usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
      });
      return;
    }
    sendJson(res, 200, {
      id: 'img-mock-3', object: 'chat.completion', model: body.model,
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '图片流程自测完成。' } }],
      usage: { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 },
    });
  } catch (error) {
    console.error('mock-image error', error?.stack || error);
    try { sendJson(res, 500, { error: { message: String(error) } }); } catch { /* ignore */ }
  }
});
server.listen(PORT, '127.0.0.1', () => console.log(`MOCK_IMAGE_READY http://127.0.0.1:${PORT}/v1`));
