#!/usr/bin/env node
/*
 * Run the browser client against your own model server, without the account gateway.
 *
 *   amphionlive [--port 8790] [--model ws://127.0.0.1:8765] [--no-open]
 *   then open http://localhost:8790/app/   (localhost counts as a secure context, so the microphone works)
 *   The startup line also prints http://localhost:8790/app/#control=<token>: that link opens 本机配置 (control.mjs),
 *   which edits the shared voice config and sets up AmphionLive in Pi, DSH, Codex CLI and Claude Code.
 *   The default browser opens that link unless --no-open (--open, the old opt-in, is still accepted). Launched while
 *   AmphionLive already serves the port, it opens that server's page instead.
 *
 * Serves this directory at /app/ (and the repo's demos/service-calls stores at /demo/service-calls, for the service-call
 * workspace; the starters and the folders added as workspaces at /demo/workspaces, bundled-workspaces.mjs; the model
 * server's prompt files at /demo/prompt-template, for the Configuration tab), answers GET /auth/methods with {local: true} (the app then skips sign-in and
 * connects without a credential), forwards GET /healthz and every WebSocket to the model server, and answers any
 * other /auth/* call with 404, which hides the views that need an account (keys, memories, remote delegation).
 * The model server is --model when given; otherwise the AmphionLive front end saved in 本机配置, with its key (a hosted
 * server such as FourHz takes an SK from its API page), which this server sends on the page's
 * behalf: the key never reaches the browser.
 * /control/* is the local control API (control.mjs), guarded by Host, Origin and a per-launch token; under it,
 * /control/agents runs the voice model's delegated tasks in Pi or Codex CLI on this computer (local-agents.mjs).
 * Depends on nothing but Node; saving settings in 本机配置 also needs the built @amphionlive/provider-realtime.
 */
import {execFile} from 'node:child_process';
import {createReadStream} from 'node:fs';
import {readFile, stat} from 'node:fs/promises';
import {createServer, request as httpRequest} from 'node:http';
import {homedir} from 'node:os';
import {request as httpsRequest} from 'node:https';
import {connect} from 'node:net';
import {connect as tlsConnect} from 'node:tls';
import {dirname, extname, join, normalize} from 'node:path';
import {fileURLToPath} from 'node:url';
import {amphionLiveEnv} from '../../core/src/local-config.mjs';
import {openBundledWorkspaces} from './bundled-workspaces.mjs';
import {createControl, maskUrl} from './control.mjs';
import {createLocalAgents} from './local-agents.mjs';
import {PROMPT_PROFILES, servingPrompts} from './serving-prompts.mjs';
import {resolveLanguage} from './i18n.js';

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(`Usage: amphionlive [options]

Start the AmphionLive web client, print its local URL and open its Local setup link in your browser.
If AmphionLive already runs on the port, open that page instead.

  --port <port>    Local web port (default: 8790)
  --model <url>    Model WebSocket URL (default: the AmphionLive front end saved in Local setup, else
                   ws://127.0.0.1:8765); its key, if it takes one, in AMPHIONLIVE_MODEL_KEY
  --prompt-profile <auto|training|reproduction|9b_reproduction|9b_deployment>
                   Prompt preview for the model server (use training for 1.7B / 4B, default: auto)
                   For private 1.1 models select 1.1-0.6b, 1.1-1.7b, 1.1-4b or 1.1-9b
  --dsh            Select local DSH for delegation in the authenticated tab at launch
  --no-open        Do not open a browser
  -h, --help       Show this help`);
  process.exit(0);
}

// The terminal lines below follow AMPHIONLIVE_LANGUAGE, else the shell's locale (the page has its own switch).
const ZH = resolveLanguage(amphionLiveEnv('AMPHIONLIVE_LANGUAGE'),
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
// Desktop uses the standard web host. Send its launch link only down its
// private pipe and exit on EOF, including if the desktop parent crashes.
const desktopParent = process.argv.includes('--desktop-portal');
if (desktopParent) {
  if (process.stdout.isTTY || process.stdin.isTTY || !process.argv.includes('--no-open')) process.exit(2);
  process.stdin.on('end', () => process.exit(0)).resume();
}
const promptProfile = option('--prompt-profile', 'auto');
if (!PROMPT_PROFILES.includes(promptProfile)) {
  console.error('--prompt-profile must be one of ' + PROMPT_PROFILES.join(', '));
  process.exit(2);
}
const DEFAULT_MODEL = 'ws://127.0.0.1:8765';
const fixedModel = option('--model', process.env.AMPHIONLIVE_MODEL_URL);
if (fixedModel && !/^wss?:\/\//.test(fixedModel)) {
  console.error('--model must be a ws:// or wss:// address');
  process.exit(2);
}

/**
 * The model server the page talks to now, read again for every connection so a save in 本机配置 applies at once:
 * --model; else the AmphionLive front end saved there; else a model server on this computer.
 */
async function pageModel() {
  if (fixedModel) return {url: fixedModel, key: process.env.AMPHIONLIVE_MODEL_KEY?.trim() ?? '', source: 'serve.mjs --model'};
  const saved = await control.savedModel().catch(() => undefined);
  if (saved && /^wss?:\/\//.test(saved.url)) return saved;
  return {url: DEFAULT_MODEL, key: '', source: 'serve.mjs'};
}

/** Where to reach a model server's address over TCP. */
function endpoint(url) {
  const secure = url.protocol === 'wss:' || url.protocol === 'https:';
  return {secure, host: url.hostname, port: Number(url.port || (secure ? 443 : 80))};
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
  const extension = extname(path);
  response.writeHead(200, {'content-type': TYPES[extension] ?? 'application/octet-stream', 'cache-control': 'no-cache',
    ...(extension === '.html' ? {'x-frame-options': 'SAMEORIGIN'} : {})});
  createReadStream(path).pipe(response);
}

const control = createControl({port: () => server.address()?.port ?? port, modelUrl: fixedModel, pageModel,
  webModelEdit: !fixedModel});
// Starters, and the folders added as workspaces (kept beside the AmphionLive config; adding one needs the control token).
// The blank project is a working copy in ~/AmphionLive/blank, where the agent here builds; resetting it needs the token.
const bundledWorkspaces = await openBundledWorkspaces({store: join(dirname(control.configPath), 'workspaces.json'),
  authorize: request => control.gate(request), port: () => server.address()?.port ?? port, copies: join(homedir(), 'AmphionLive')});
const prompts = await servingPrompts(option('--contract', 'frontend_contract_v5_1.json'), promptProfile);
// The voice model's delegated tasks, run by Pi or Codex CLI here; a call about an added folder works in that folder.
const localAgents = createLocalAgents({gate: request => control.gate(request), createCallProject: bundledWorkspaces?.createCallProject,
  // The page's agents' model and reasoning: agents.json beside the AmphionLive config (whose own fields every host checks).
  async agentSettings() {
    return JSON.parse(await readFile(join(dirname(control.configPath), 'agents.json'), 'utf8').catch(() => '{}') || '{}');
  },
  async folderOf(name) {
  const copy = await bundledWorkspaces?.folderOf(name);
  if (copy) return copy;
  const saved = JSON.parse(await readFile(join(dirname(control.configPath), 'workspaces.json'), 'utf8').catch(() => '{}') || '{}');
  return (Array.isArray(saved.workspaces) ? saved.workspaces : []).find(w => w?.name === name && typeof w.path === 'string')?.path;
}});
process.on('exit', () => localAgents.stopAll());

const server = createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const {pathname} = url;
  if (bundledWorkspaces && /^\/(?:demo|control)\/workspaces(?:\/|$)/.test(pathname))
    return void bundledWorkspaces(request, response, url);
  if (request.method === 'GET' && pathname === '/demo/prompt-template')
    return prompts ? json(response, 200, prompts) : json(response, 404, {ok: false, error: 'not_found'});
  // The page's model as the front-end card shows it: the address (masked) and whether a key goes along, never the key.
  if (request.method === 'GET' && pathname === '/auth/methods') {
    return void pageModel().then(model => json(response, 200, {local: true, control: true,
      model: {url: maskUrl(model.url), key: Boolean(model.key), source: model.source, editable: !fixedModel}}));
  }
  if (/^\/control\/agents(?:\/|$)/.test(pathname)) return void localAgents.handle(request, response, url);
  if (pathname.startsWith('/control/')) return void control.handle(request, response, pathname);
  if (request.method === 'GET' && pathname === '/demo/service-calls') {
    return void stat(SERVICE_CALLS).then(() => {
      response.writeHead(200, {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache'});
      createReadStream(SERVICE_CALLS).pipe(response);
    }, () => json(response, 404, {ok: false, error: 'not_found'}));
  }
  if (pathname.startsWith('/auth/') || pathname.startsWith('/admin/')) return json(response, 404, {ok: false, error: 'not_found'});
  if (pathname === '/healthz') {
    return void pageModel().then(({url, key}) => {
      const {secure, host, port: at} = endpoint(new URL(url));
      const upstream = (secure ? httpsRequest : httpRequest)({host, port: at, path: '/healthz', timeout: 5000,
        headers: key ? {authorization: `Bearer ${key}`} : {}}, reply => {
        response.writeHead(reply.statusCode ?? 502, {'content-type': 'text/plain', 'cache-control': 'no-store'});
        reply.pipe(response);
      });
      upstream.on('error', () => json(response, 503, {ok: false, error: 'upstream_unavailable'}));
      upstream.on('timeout', () => upstream.destroy());
      upstream.end();
    });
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
// The page's cookies stay here; with a key this server is the client, so the key goes along and the page's Origin
// does not (a hosted gateway admits only its own pages by Origin).
server.on('upgrade', async (request, socket, head) => {
  socket.on('error', () => socket.destroy());
  const offered = String(request.headers['sec-websocket-protocol'] ?? '').split(',').map(p => p.trim());
  const {url, key} = await pageModel();
  const model = new URL(url);
  const query = new URLSearchParams(model.search);
  for (const [name, value] of new URL(request.url ?? '/', 'http://page').searchParams) {
    if (!query.has(name) && name !== 'access_token' && name !== 'ticket') query.set(name, value);
  }
  const {secure, host, port: at} = endpoint(model);
  const opened = () => {
    const search = query.toString();
    const lines = [`GET ${model.pathname || '/'}${search ? `?${search}` : ''} HTTP/1.1`];
    for (let i = 0; i < request.rawHeaders.length; i += 2) {
      const name = request.rawHeaders[i];
      const lower = name.toLowerCase();
      if (['sec-websocket-protocol', 'cookie', 'authorization'].includes(lower) || (key && lower === 'origin')) continue;
      lines.push(`${name}: ${lower === 'host' ? model.host : request.rawHeaders[i + 1]}`);
    }
    if (key) lines.push(`Authorization: Bearer ${key}`);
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
  };
  const upstream = secure ? tlsConnect({host, port: at, servername: host}, opened) : connect(at, host, opened);
  const close = () => {
    socket.destroy();
    upstream.destroy();
  };
  upstream.on('error', close);
  socket.on('error', close);
});

// The browser opens unless --no-open (--open, from when opening was opt-in, changes nothing).
const OPEN = !process.argv.includes('--no-open');

/** The default browser, without a shell: the URL is one argument. `done` runs once the opener has finished. */
function openBrowser(url, done = () => {}) {
  const [file, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : ['xdg-open', [url]];
  execFile(file, args, {timeout: 10_000}, error => {
    if (error) console.log(ZH ? '没能打开浏览器：请自己打开上面的链接。' : 'Could not open a browser; open the link above yourself.');
    done();
  });
}

// Another launch on the port: open the page that launch serves (it answers /auth/methods as a local server does).
// Another program there: say so instead of a stack trace.
server.on('error', error => {
  if (error.code !== 'EADDRINUSE') throw error;
  if (desktopParent) process.exit(1);
  void portTaken();
});

async function portTaken() {
  const page = `http://localhost:${port}/app/`;
  const running = await fetch(`http://127.0.0.1:${port}/auth/methods`, {signal: AbortSignal.timeout(2000)})
    .then(response => response.ok && response.json()).then(methods => methods?.local === true).catch(() => false);
  if (running) {
    console.log(ZH ? `AmphionLive 已经在 ${page} 运行${OPEN ? '，已在浏览器中打开' : ''}。要重启它，先在它运行的终端里按 Ctrl+C。`
      : `AmphionLive is already running at ${page}${OPEN ? '; opened it in your browser' : ''}. To restart it, press Ctrl+C where it runs first.`);
    if (OPEN) openBrowser(page, () => process.exit(0));
    else process.exit(0);
    return;
  }
  console.error(ZH ? `端口 ${port} 已被占用：先关掉占用它的程序，或用 --port 换一个端口。`
    : `Port ${port} is in use by another program: stop it, or pick another port with --port.`);
  process.exit(1);
}

server.listen(port, '127.0.0.1', async () => {
  const at = server.address().port;
  const backend = process.argv.includes('--dsh') ? '&backend=dsh' : '';
  const controlUrl = `http://localhost:${at}/app/#control=${control.token}${backend}`;
  if (desktopParent) {
    process.stdout.write(JSON.stringify({port: at, control: control.token}) + '\n');
    return;
  }
  const model = await pageModel();
  console.log(`AmphionLive web client: http://localhost:${at}/app/  (model ${maskUrl(model.url)}${model.key ? ', with its key' : ''})\n` +
    `${ZH ? '本机配置（仅本次启动有效，请勿分享）' : 'Local setup (this launch only, keep it private)'}: ${controlUrl}`);
  if (OPEN) openBrowser(controlUrl);
});
