#!/usr/bin/env node
/*
 * Try a build-web.mjs release on this computer the way H20 serves it, in front of the mock gateway
 * (harness/hosts/web/mock_server.mjs), before anything changes on H20.
 *
 *   node harness/hosts/web/mock_server.mjs --port 18930 &
 *   node deploy/h20/try-release.mjs <release-dir> [--port 18940] [--gateway http://127.0.0.1:18930]
 *   open http://localhost:18940/app/
 *
 * As nginx on H20: /app/ from the release, /demo/workspaces, /demo/service-calls and /demo/prompt-template from its
 * JSON files, the rest to the gateway (WebSockets included). As workspace_service.py: POST /demo/session hands out a
 * bearer and a ticket per workspace, and /demo-preview/<ticket>/ shows that workspace from the mock's starters.
 */
import {createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import {createServer, request as httpRequest} from 'node:http';
import {connect} from 'node:net';
import {extname, join, normalize, resolve} from 'node:path';

const args = process.argv.slice(2);
const flag = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const release = resolve(args.find(arg => !arg.startsWith('--') && args[args.indexOf(arg) - 1]?.startsWith('--') !== true) ?? '');
const port = Number(flag('--port', '18940'));
const gateway = new URL(flag('--gateway', 'http://127.0.0.1:18930'));
const TYPES = {'.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.md': 'text/markdown; charset=utf-8'};
const STATIC = {'/demo/workspaces': 'workspaces-catalog.json', '/demo/service-calls': 'service-calls-scenarios.json',
  '/demo/prompt-template': 'prompt-template.json'};

async function file(response, path) {
  const info = await stat(path).catch(() => undefined);
  const real = info?.isDirectory() ? join(path, 'index.html') : path;
  if (!real.startsWith(release) || !(await stat(real).catch(() => undefined))?.isFile()) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {'content-type': TYPES[extname(real)] ?? 'application/octet-stream', 'cache-control': 'no-cache'});
  createReadStream(real).pipe(response);
}

/** Forwards a request to `base` (the gateway, or the mock's preview port), path rewritten; like nginx's
 * `proxy_set_header Host $host`, the page's own Host goes along, so the gateway's origin checks see the page's. */
function forward(request, response, base, path, headers = {}) {
  const upstream = httpRequest({host: base.hostname, port: base.port, path, method: request.method,
    headers: {...request.headers, ...headers}}, reply => {
    response.writeHead(reply.statusCode ?? 502, reply.headers);
    reply.pipe(response);
  });
  upstream.on('error', () => response.writeHead(502).end());
  request.pipe(upstream);
}

let previewPort; // the mock's starters, served on a port of their own
async function previewOrigin() {
  if (!previewPort) {
    const catalog = await fetch(new URL('/demo/workspaces', gateway)).then(reply => reply.json());
    previewPort = catalog.preview_port;
  }
  return new URL(`http://127.0.0.1:${previewPort}`);
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname === '/app') return response.writeHead(301, {location: '/app/'}).end();
  if (url.pathname.startsWith('/app/')) return file(response, normalize(join(release, decodeURIComponent(url.pathname.slice(5)))));
  if (request.method === 'GET' && STATIC[url.pathname]) return file(response, join(release, STATIC[url.pathname]));
  if (url.pathname === '/demo/session' && request.method === 'POST') {
    // workspace_service.py's answer: a bearer for the files, a ticket per workspace (here simply its name).
    const catalog = await fetch(new URL('/demo/workspaces', gateway)).then(reply => reply.json());
    const previews = Object.fromEntries(catalog.workspaces.map(workspace => [workspace.name, workspace.name]));
    response.writeHead(200, {'content-type': 'application/json'});
    return response.end(JSON.stringify({ok: true, manage: 'try-release', previews, expires: Date.now() / 1000 + 3600}));
  }
  if (url.pathname.startsWith('/demo-preview/')) {
    const [, , ticket, ...rest] = url.pathname.split('/');
    return forward(request, response, await previewOrigin(), `/${ticket}/${rest.join('/')}${url.search}`);
  }
  if (url.pathname.startsWith('/demo/workspaces/')) return forward(request, response, gateway, url.pathname + url.search, {authorization: ''});
  forward(request, response, gateway, url.pathname + url.search);
});

// WebSockets go to the gateway byte for byte.
server.on('upgrade', (request, socket, head) => {
  const upstream = connect(Number(gateway.port), gateway.hostname, () => {
    const lines = [`${request.method} ${request.url} HTTP/1.1`];
    for (let i = 0; i < request.rawHeaders.length; i += 2) {
      lines.push(`${request.rawHeaders[i]}: ${request.rawHeaders[i + 1]}`);
    }
    upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  const close = () => {
    socket.destroy();
    upstream.destroy();
  };
  upstream.on('error', close);
  socket.on('error', close);
});

server.listen(port, '127.0.0.1', () => console.log(`release ${release} as on H20: http://localhost:${port}/app/ (gateway ${gateway.href})`));
