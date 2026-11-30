#!/usr/bin/env node
/*
 * Run the browser client against your own model server, without the account gateway.
 *
 *   amphionlive [--port 8790] [--model ws://127.0.0.1:8765] [--open]
 *   then open http://localhost:8790/app/   (localhost counts as a secure context, so the microphone works)
 *   The startup line also prints http://localhost:8790/app/#control=<token>: that link opens 本机配置 (control.mjs),
 *   which edits ~/.config/livecode/config.json and installs the LiveCode plugin into Pi and Claude Code.
 *   --open opens that link in the default browser.
 *
 * Serves this directory at /app/ (and the repo's demos/service-calls stores at /demo/service-calls, for the service-call
 * workspace; the starters and the folders added as workspaces at /demo/workspaces, bundled-workspaces.mjs; the model
 * server's prompt files at /demo/prompt-template, for the Configuration tab), answers GET /auth/methods with {local: true} (the app then skips sign-in and
 * connects without a credential), forwards GET /healthz and every WebSocket to the model server, and answers any
 * other /auth/* call with 404, which hides the views that need an account (keys, memories, remote delegation).
 * /control/* is the local control API (control.mjs), guarded by Host, Origin and a per-launch token.
 * Depends on nothing but Node; saving settings in 本机配置 also needs the built @amphionlive/provider-realtime.
 */
import {execFile} from 'node:child_process';
import {createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import {createServer, request as httpRequest} from 'node:http';
import {connect} from 'node:net';
import {dirname, extname, join, normalize} from 'node:path';
import {fileURLToPath} from 'node:url';
import {openBundledWorkspaces} from './bundled-workspaces.mjs';
import {createControl} from './control.mjs';
import {servingPrompts} from './serving-prompts.mjs';
import {resolveLanguage} from './i18n.js';

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(`Usage: amphionlive [options]

Start the AmphionLive web client and print its local URL.

  --port <port>    Local web port (default: 8790)
  --model <url>    Model WebSocket URL (default: ws://127.0.0.1:8765)
  --open           Open the Local setup link in your browser
  -h, --help       Show this help`);
  process.exit(0);
}

// The terminal lines below follow LIVECODE_LANGUAGE, else the shell's locale (the page has its own switch).
const ZH = resolveLanguage(process.env.LIVECODE_LANGUAGE,
  [process.env.LC_ALL, process.env.LC_MESSAGES, process.env.LANG].filter(tag => tag && tag !== 'C' && tag !== 'POSIX')) === 'zh-CN';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
// The 服务电话 tab's stores, from the repo's demos/ (absent in a copy of this directory alone: the tab stays hidden).
const SERVICE_CALLS = join(ROOT, '../../../demos/service-calls/scenarios.json');
const PCM_PROTOCOL = 'livecode.pcm.v1';
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2',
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

const control = createControl({port: () => server.address()?.port ?? port, modelUrl: model.href});
// Starters, and the folders added as workspaces (kept beside the LiveCode config; adding one needs the control token).
const bundledWorkspaces = await openBundledWorkspaces({store: join(dirname(control.configPath), 'workspaces.json'),
  authorize: request => control.gate(request), port: () => server.address()?.port ?? port});
const prompts = await servingPrompts(option('--contract', 'frontend_contract_v5_1.json'));

const server = createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const {pathname} = url;
  if (bundledWorkspaces && /^\/(?:demo|control)\/workspaces(?:\/|$)/.test(pathname))
    return void bundledWorkspaces(request, response, url);
  if (request.method === 'GET' && pathname === '/demo/prompt-template')
    return prompts ? json(response, 200, prompts) : json(response, 404, {ok: false, error: 'not_found'});
  if (request.method === 'GET' && pathname === '/auth/methods') return json(response, 200, {local: true, control: true});
  if (pathname.startsWith('/control/')) return void control.handle(request, response, pathname);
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

/** The default browser, without a shell: the URL is one argument. */
function openBrowser(url) {
  const [file, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : ['xdg-open', [url]];
  execFile(file, args, {timeout: 10_000}, error => {
    if (error) console.log(ZH ? '没能打开浏览器：请自己打开上面的本机配置链接。' : 'Could not open a browser; open the Local setup link above yourself.');
  });
}

server.listen(port, '127.0.0.1', () => {
  const at = server.address().port;
  const controlUrl = `http://localhost:${at}/app/#control=${control.token}`;
  console.log(`AmphionLive web client: http://localhost:${at}/app/  (model ${model.href})\n` +
    `${ZH ? '本机配置（仅本次启动有效，请勿分享）' : 'Local setup (this launch only, keep it private)'}: ${controlUrl}`);
  if (process.argv.includes('--open')) openBrowser(controlUrl);
});
