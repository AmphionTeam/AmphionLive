#!/usr/bin/env node
/*
 * Run the browser client against your own model server, without the account gateway.
 *
 *   node serve.mjs [--port 8790] [--model ws://127.0.0.1:8765]
 *   then open http://localhost:8790/app/   (localhost counts as a secure context, so the microphone works)
 *
 * Serves this directory at /app/ (and the repo's demos/service-calls stores at /demo/service-calls, for the 服务电话
 * tab), answers GET /auth/methods with {local: true} (the app then skips sign-in and
 * connects without a credential), forwards GET /healthz and every WebSocket to the model server, and answers any
 * other /auth/* call with 404, which hides the views that need an account (keys, memories, remote delegation).
 * Depends on nothing but Node.
 */
import {createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import {createServer, request as httpRequest} from 'node:http';
import {connect} from 'node:net';
import {extname, join, normalize} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
// The 服务电话 tab's stores, from the repo's demos/ (absent in a copy of this directory alone: the tab stays hidden).
const SERVICE_CALLS = join(ROOT, '../../../demos/service-calls/scenarios.json');
const PCM_PROTOCOL = 'livecode.pcm.v1';
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8',
};

function option(name, fallback) {
  const at = process.argv.indexOf(name);
  return at > 0 && process.argv[at + 1] ? process.argv[at + 1] : fallback;
}

const port = Number(option('--port', process.env.PORT ?? '8790'));
const model = new URL(option('--model', process.env.AMPHIONLIVE_MODEL_URL ?? 'ws://127.0.0.1:8765'));
const modelPort = Number(model.port || (model.protocol === 'wss:' ? 443 : 80));
if (model.protocol !== 'ws:') {
  console.error('--model must be a ws:// address (put a TLS model server behind its own proxy)');
  process.exit(2);
}

function json(response, status, body) {
  response.writeHead(status, {'content-type': 'application/json', 'cache-control': 'no-store'});
  response.end(JSON.stringify(body));
}

async function serveFile(response, pathname) {
  const relative = decodeURIComponent(pathname.slice('/app/'.length)) || 'index.html';
  const file = normalize(join(ROOT, relative));
  if (!file.startsWith(ROOT) || relative.split('/').some(part => part.startsWith('.'))) return json(response, 404, {});
  const info = await stat(file).catch(() => undefined);
  const path = info?.isDirectory() ? join(file, 'index.html') : file;
  if (!info || (info.isDirectory() && !(await stat(path).catch(() => undefined)))) return json(response, 404, {});
  response.writeHead(200, {'content-type': TYPES[extname(path)] ?? 'application/octet-stream', 'cache-control': 'no-cache'});
  createReadStream(path).pipe(response);
}

const server = createServer((request, response) => {
  const {pathname} = new URL(request.url, 'http://localhost');
  if (request.method === 'GET' && pathname === '/auth/methods') return json(response, 200, {local: true});
  if (request.method === 'GET' && pathname === '/demo/service-calls') {
    return void stat(SERVICE_CALLS).then(() => {
      response.writeHead(200, {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache'});
      createReadStream(SERVICE_CALLS).pipe(response);
    }, () => json(response, 404, {ok: false, error: 'not_found'}));
  }
  if (pathname.startsWith('/auth/') || pathname.startsWith('/admin/')) return json(response, 404, {ok: false, error: 'not_found'});
  if (pathname === '/healthz') {
    const upstream = httpRequest({host: model.hostname, port: modelPort, path: '/healthz', timeout: 5000}, reply => {
      response.writeHead(reply.statusCode ?? 502, {'content-type': 'text/plain', 'cache-control': 'no-store'});
      reply.pipe(response);
    });
    upstream.on('error', () => json(response, 503, {ok: false, error: 'upstream_unavailable'}));
    upstream.on('timeout', () => upstream.destroy());
    return upstream.end();
  }
  if (pathname === '/' || pathname === '/app') {
    response.writeHead(302, {location: '/app/'});
    return response.end();
  }
  if (pathname.startsWith('/app/') && request.method === 'GET') return void serveFile(response, pathname);
  json(response, 404, {});
});

// A WebSocket goes to the model server byte for byte; only the request line, Host and the subprotocol change.
// The model server speaks raw PCM and picks no subprotocol, and a browser that offered some fails a handshake
// that names none, so the answer names livecode.pcm.v1 when the client offered it (client.js: PCM framing).
server.on('upgrade', (request, socket, head) => {
  const offered = String(request.headers['sec-websocket-protocol'] ?? '').split(',').map(p => p.trim());
  const upstream = connect(modelPort, model.hostname, () => {
    const lines = [`GET ${model.pathname || '/'} HTTP/1.1`];
    for (let i = 0; i < request.rawHeaders.length; i += 2) {
      const name = request.rawHeaders[i];
      if (name.toLowerCase() === 'sec-websocket-protocol') continue;
      lines.push(`${name}: ${name.toLowerCase() === 'host' ? model.host : request.rawHeaders[i + 1]}`);
    }
    upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head.length) upstream.write(head);
    let pending = Buffer.alloc(0);
    const answer = chunk => {
      pending = Buffer.concat([pending, chunk]);
      const end = pending.indexOf('\r\n\r\n');
      if (end < 0) return;
      upstream.off('data', answer);
      let headers = pending.subarray(0, end).toString('latin1');
      if (offered.includes(PCM_PROTOCOL) && headers.startsWith('HTTP/1.1 101'))
        headers += `\r\nSec-WebSocket-Protocol: ${PCM_PROTOCOL}`;
      socket.write(Buffer.concat([Buffer.from(headers, 'latin1'), pending.subarray(end)]));
      upstream.pipe(socket);
    };
    upstream.on('data', answer);
    socket.pipe(upstream);
  });
  const close = () => {
    socket.destroy();
    upstream.destroy();
  };
  upstream.on('error', close);
  socket.on('error', close);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`AmphionLive web client: http://localhost:${port}/app/  (model ${model.href})`);
});
