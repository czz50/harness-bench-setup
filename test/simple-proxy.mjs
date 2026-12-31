// Minimal local HTTP forward proxy used only for the adapter self-test.
// It tunnels CONNECT and forwards absolute-form HTTP requests. No TLS
// interception here; the real runner uses its own temporary CA.
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.argv[2] || 18767);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOG = path.join(HERE, 'proxy-log.txt');
fs.writeFileSync(LOG, '');

function log(msg) {
  console.log(msg);
  try { fs.appendFileSync(LOG, `${msg}\n`, 'utf8'); } catch { /* ignore */ }
}

const server = http.createServer((req, res) => {
  try {
    const target = new URL(req.url);
    log(`HTTP ${req.method} ${target.href}`);
    const upstream = http.request({
      hostname: target.hostname,
      port: target.port || 80,
      path: target.pathname + target.search,
      method: req.method,
      headers: req.headers,
    }, (upRes) => {
      res.writeHead(upRes.statusCode || 502, upRes.headers);
      upRes.pipe(res);
    });
    upstream.on('error', (error) => { log(`HTTP-ERROR ${error.message}`); res.writeHead(502); res.end(String(error)); });
    req.pipe(upstream);
  } catch (error) {
    log(`HTTP-BAD ${error.message}`);
    res.writeHead(400); res.end('bad proxy request');
  }
});

server.on('connect', (req, clientSocket, head) => {
  const [host, portText] = (req.url || '').split(':');
  const port = Number(portText || 443);
  log(`CONNECT ${host}:${port}`);
  const upstream = net.connect(port, host, () => {
    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head && head.length) upstream.write(head);
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });
  upstream.on('error', (error) => { log(`CONNECT-ERROR ${host}:${port} ${error.message}`); clientSocket.destroy(); });
  clientSocket.on('error', () => { upstream.destroy(); });
});
server.listen(PORT, '127.0.0.1', () => log(`PROXY_READY http://127.0.0.1:${PORT}`));
