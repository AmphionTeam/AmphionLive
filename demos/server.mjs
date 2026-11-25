#!/usr/bin/env node
/*
 * The demo front door: the web app, live previews of the demo workspaces, and a reset for each, in front of
 * an account gateway.
 *
 *   node demos/server.mjs --workspaces <dir> [--port 18864] [--preview-port 18867]
 *                         [--gateway http://127.0.0.1:18865] [--auto-approve] [--gateway-origin <origin>]
 *
 * --gateway-origin: the browser origin the gateway allows, when this server is opened at another address
 * (another port of an existing setup). Requests from this server's own pages are forwarded with that Origin.
 *
 * On --port:
 *   /app/...                           the web client (harness/hosts/web)
 *   GET  /demo/workspaces              {preview_port, auto_approve, workspaces: [{name, title}]} in demo order;
 *                                      auto_approve (--auto-approve): the app approves the demo agents' requests
 *   POST /demo/workspaces/<name>/navigate  {page, lang?}: shows that page of the workspace in its preview (the
 *                                          coding agent's navigate tool calls this; no Origin or same-origin only)
 *   GET  /demo/workspaces/<name>/version   {version, page_version, nav}: version changes whenever a file changes;
 *                                          page_version only when one changes other than by the page's own saves
 *   GET  /demo/workspaces/<name>/files     {version, files: [{path, size, kind}]}, kind text, image or other
 *   GET  /demo/workspaces/<name>/file?path=<path>   a text file's contents (up to 512 KB)
 *   POST /demo/workspaces/<name>/reset     puts the starter files back (same-origin requests only)
 *   GET  /demo/service-calls           the service-call stores the model was trained on (service-calls/scenarios.json):
 *                                      each store's instructions, tools and sample backend data, for the 服务电话 tab
 *   anything else, WebSockets included  forwarded to the gateway
 * On --preview-port, a separate origin so a workspace page never shares storage with the app:
 *   /<name>/...                        the workspace's files, uncached
 *   /...                               the `root` workspace's files (workspaces.json), for any other path
 *   PUT /<name>/<file>.json            the page saves its data into the workspace (JSON, up to 256 KB), where the
 *                                      coding agent can read and change it too
 *   /__reset?next=/<name>/             clears this origin's browser storage, then opens next
 *
 * The workspaces directory holds one folder per entry of demos/workspaces/workspaces.json, named the same;
 * missing ones are created from the starters. A reset empties the folder and copies the starter back in,
 * keeping the folder itself, because the coding agent working there holds it as its current directory.
 * agent-guidance.md is copied to <dir>/AGENTS.md, which the agents read as their instructions (Pi reads the
 * AGENTS.md of parent folders): stay inside the workspace, keep spoken answers short.
 * Both ports listen on 127.0.0.1 only, and the /demo endpoints have no sign-in of their own.
 * Depends on nothing but Node.
 */
import {createReadStream, readFileSync} from 'node:fs';
import {cp, mkdir, readdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import {createServer, request as httpRequest} from 'node:http';
import {connect} from 'node:net';
import {extname, join, normalize, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const SEEDS = join(HERE, 'workspaces');
const APP = resolve(HERE, '../harness/hosts/web');
const SERVICE_CALLS = join(HERE, 'service-calls/scenarios.json');
const MANIFEST = JSON.parse(readFileSync(join(SEEDS, 'workspaces.json'), 'utf8'));
const NAMES = new Set(MANIFEST.map(w => w.name));
/**
 * A copied web app that needs a whole origin (absolute paths, routes like /docs/start/): workspaces.json marks it
 * `root`, and the preview port serves it at / for every path that is not another workspace's folder.
 */
const ROOT = MANIFEST.find(w => w.root)?.name;
const LOOPBACK = '127.0.0.1';
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.woff2': 'font/woff2',
};
/** Never listed or served from a workspace, and skipped when looking for changes. */
const SKIP = new Set(['.git', 'node_modules', '.DS_Store']);
const TEXT = new Set(['.html', '.htm', '.css', '.js', '.mjs', '.json', '.md', '.txt', '.csv', '.svg', '.xml', '.py', '.ts']);
const IMAGES = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico']);
const MAX_LISTED = 200;
const MAX_TEXT = 512 * 1024;
const MAX_SAVE = 256 * 1024;
const DATA_FILE = /^[\w-]+\.json$/;

function option(name, fallback) {
  const at = process.argv.indexOf(name);
  return at > 0 && process.argv[at + 1] ? process.argv[at + 1] : fallback;
}

const port = Number(option('--port', '18864'));
const previewPort = Number(option('--preview-port', '18867'));
const autoApprove = process.argv.includes('--auto-approve');
const gateway = new URL(option('--gateway', 'http://127.0.0.1:18865'));
const gatewayPort = Number(gateway.port || 80);
const gatewayOrigin = option('--gateway-origin', '');

/** The Origin to forward: the gateway's allowed one in place of this server's own, when --gateway-origin is set. */
function forwardedOrigin(request) {
  const origin = request.headers.origin;
  return gatewayOrigin && origin === `http://${request.headers.host}` ? gatewayOrigin : origin;
}
const workspacesOption = option('--workspaces', '');
if (!workspacesOption) {
  console.error('--workspaces <dir> is required: the folder that holds the live copies of the demo workspaces');
  process.exit(2);
}
const LIVE = resolve(workspacesOption);

function json(response, status, body) {
  response.writeHead(status, {'content-type': 'application/json', 'cache-control': 'no-store'});
  response.end(JSON.stringify(body));
}

/** Serves `relative` under `root`, or index.html for a folder; 404 for anything outside it or hidden. */
async function serveFile(response, root, relative, cache) {
  const parts = relative.split('/').filter(Boolean);
  if (parts.some(part => part.startsWith('.') || SKIP.has(part))) return json(response, 404, {});
  const file = normalize(join(root, ...parts));
  if (file !== root && !file.startsWith(root + '/')) return json(response, 404, {});
  const info = await stat(file).catch(() => undefined);
  const path = info?.isDirectory() ? join(file, 'index.html') : file;
  if (!info || (info.isDirectory() && !(await stat(path).catch(() => undefined)))) return json(response, 404, {});
  response.writeHead(200, {'content-type': TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream',
    'cache-control': cache});
  createReadStream(path).pipe(response);
}

/** The files under a folder (hidden ones skipped) as [{path, size, mtime}], sorted by path. */
async function listFiles(dir) {
  const files = [];
  async function walk(folder, prefix) {
    for (const entry of await readdir(folder, {withFileTypes: true}).catch(() => [])) {
      if (SKIP.has(entry.name) || entry.name.startsWith('.')) continue;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        await walk(path, `${prefix}${entry.name}/`);
      } else {
        const info = await stat(path).catch(() => undefined);
        if (info) files.push({path: `${prefix}${entry.name}`, size: info.size, mtime: info.mtimeMs});
      }
    }
  }
  await walk(dir, '');
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

/** One string that changes with any edit: the file count and the newest modification time. */
function versionOf(files) {
  return `${files.length}-${Math.round(Math.max(0, ...files.map(f => f.mtime)))}`;
}

/**
 * Pages save data into their workspace (PUT on the preview port). Their own saves must not reload them, so each
 * workspace keeps a page version that moves only when a file changes in some other way: by the agent, a person
 * or a reset. `saved` holds the modification time of each page save; `seen` the files at the last look.
 */
const saved = new Map(); // "<name>/<path>" -> mtime of the page's last save
const watched = new Map(); // name -> {seen: Map(path -> mtime), pageVersion}

function pageVersion(name, files) {
  const state = watched.get(name) ?? {seen: undefined, pageVersion: 0};
  const now = new Map(files.map(f => [f.path, f.mtime]));
  if (state.seen) {
    const paths = new Set([...state.seen.keys(), ...now.keys()]);
    const outside = [...paths].some(path => state.seen.get(path) !== now.get(path)
      && saved.get(`${name}/${path}`) !== now.get(path));
    if (outside) state.pageVersion++;
  }
  state.seen = now;
  watched.set(name, state);
  return state.pageVersion;
}

function kindOf(path) {
  const ext = extname(path).toLowerCase();
  return TEXT.has(ext) ? 'text' : IMAGES.has(ext) ? 'image' : 'other';
}

/** Empties a live workspace and copies its starter back in. */
async function reset(name) {
  const dir = join(LIVE, name);
  await mkdir(dir, {recursive: true});
  for (const entry of await readdir(dir)) await rm(join(dir, entry), {recursive: true, force: true});
  await cp(join(SEEDS, name), dir, {recursive: true});
}

async function seedMissing() {
  await mkdir(LIVE, {recursive: true});
  await cp(join(HERE, 'agent-guidance.md'), join(LIVE, 'AGENTS.md'));
  for (const {name} of MANIFEST) {
    if (!(await stat(join(LIVE, name)).catch(() => undefined))) await reset(name);
  }
}

/**
 * Where the coding agent last pointed the preview: {page, seq}, kept in a hidden file in the workspace so every
 * demo server on these workspaces sees it.
 */
const NAV_FILE = '.navigate.json';

async function readNav(name) {
  try {
    return JSON.parse(await readFile(join(LIVE, name, NAV_FILE), 'utf8'));
  } catch {
    return null;
  }
}

async function readBody(request, limit = 16 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Error('too_large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Points a workspace's preview at one of its pages: `page` is a path in it, with an optional #anchor. */
async function navigate(request, response, name) {
  if (request.headers.origin && !sameOrigin(request)) return json(response, 403, {ok: false, error: 'origin'});
  let body;
  try {
    body = JSON.parse(await readBody(request));
  } catch {
    return json(response, 400, {ok: false, error: 'not_json'});
  }
  const [pathPart, anchor] = String(body.page ?? '').trim().replace(/^\/+/, '').split('#');
  const pathOnly = pathPart.split('?')[0];
  // A folder route (the root app's /docs/start/) is its index.html.
  const path = !pathOnly ? 'index.html' : pathOnly.endsWith('/') ? `${pathOnly}index.html` : pathOnly;
  const root = join(LIVE, name);
  const file = normalize(join(root, path));
  const hidden = path.split('/').some(part => part.startsWith('.') || SKIP.has(part));
  const info = file.startsWith(root + '/') && !hidden ? await stat(file).catch(() => undefined) : undefined;
  if (!info?.isFile()) return json(response, 404, {ok: false, error: 'no_such_page', page: path});
  const lang = body.lang === 'zh' || body.lang === 'en' ? body.lang : undefined;
  const shown = name === ROOT ? `/${pathOnly}` : path; // the root app's pages are the paths its own links use
  const page = `${shown}${lang ? `?lang=${lang}` : ''}${anchor ? `#${anchor}` : ''}`;
  const seq = ((await readNav(name))?.seq ?? 0) + 1;
  await writeFile(join(root, NAV_FILE), JSON.stringify({page, seq}));
  console.log(`navigate ${name} ${page}`);
  return json(response, 200, {ok: true, page});
}

/** A browser POST from a page on this server, judged by its Origin (or Referer) host. */
function sameOrigin(request) {
  const source = request.headers.origin ?? request.headers.referer;
  if (!source) return false;
  try {
    return new URL(source).host === request.headers.host;
  } catch {
    return false;
  }
}

function forward(request, response) {
  const headers = {...request.headers};
  if (headers.origin) headers.origin = forwardedOrigin(request);
  const upstream = httpRequest({host: gateway.hostname, port: gatewayPort, method: request.method, path: request.url,
    headers}, forwarded => {
    response.writeHead(forwarded.statusCode, forwarded.headers);
    forwarded.pipe(response);
  });
  upstream.on('error', () => {
    if (response.headersSent) return response.destroy();
    json(response, 503, {ok: false, error: 'gateway_unavailable'});
  });
  request.on('aborted', () => upstream.destroy());
  request.pipe(upstream);
}

async function demoApi(request, response, pathname) {
  if (pathname === '/demo/service-calls' && request.method === 'GET') {
    response.writeHead(200, {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache'});
    return createReadStream(SERVICE_CALLS).pipe(response);
  }
  if (pathname === '/demo/workspaces' && request.method === 'GET') {
    return json(response, 200, {ok: true, preview_port: previewPort, auto_approve: autoApprove, workspaces: MANIFEST});
  }
  const match = /^\/demo\/workspaces\/([\w-]+)\/(version|files|file|reset|navigate)$/.exec(pathname);
  if (!match || !NAMES.has(match[1])) return json(response, 404, {ok: false, error: 'not_found'});
  const [, name, action] = match;
  if (action === 'version' && request.method === 'GET') {
    const files = await listFiles(join(LIVE, name));
    return json(response, 200, {ok: true, version: versionOf(files), page_version: pageVersion(name, files),
      nav: await readNav(name)});
  }
  if (action === 'files' && request.method === 'GET') {
    const files = await listFiles(join(LIVE, name));
    return json(response, 200, {ok: true, version: versionOf(files),
      files: files.slice(0, MAX_LISTED).map(({path, size}) => ({path, size, kind: kindOf(path)}))});
  }
  if (action === 'file' && request.method === 'GET') {
    const path = new URL(request.url, 'http://localhost').searchParams.get('path') ?? '';
    const root = join(LIVE, name);
    const file = normalize(join(root, path));
    const hidden = path.split('/').some(part => part.startsWith('.') || SKIP.has(part));
    if (!file.startsWith(root + '/') || hidden || kindOf(path) !== 'text') return json(response, 404, {ok: false});
    const info = await stat(file).catch(() => undefined);
    if (!info?.isFile()) return json(response, 404, {ok: false});
    if (info.size > MAX_TEXT) return json(response, 413, {ok: false, error: 'too_large'});
    response.writeHead(200, {'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store'});
    return createReadStream(file).pipe(response);
  }
  if (action === 'navigate' && request.method === 'POST') return navigate(request, response, name);
  if (action === 'reset' && request.method === 'POST') {
    if (!sameOrigin(request)) return json(response, 403, {ok: false, error: 'origin'});
    await reset(name);
    console.log(`reset ${name}`);
    return json(response, 200, {ok: true, version: versionOf(await listFiles(join(LIVE, name)))});
  }
  return json(response, 405, {ok: false, error: 'method'});
}

const app = createServer((request, response) => {
  const {pathname} = new URL(request.url, 'http://localhost');
  if (pathname === '/' || pathname === '/app') {
    response.writeHead(302, {location: '/app/', 'cache-control': 'no-store'});
    return response.end();
  }
  const handled = pathname.startsWith('/app/')
    ? request.method === 'GET' || request.method === 'HEAD'
      ? serveFile(response, APP, decodeURIComponent(pathname.slice('/app/'.length)), 'no-cache')
      : Promise.resolve(json(response, 405, {}))
    : pathname.startsWith('/demo/') ? demoApi(request, response, pathname) : undefined;
  if (!handled) return forward(request, response);
  handled.catch(error => {
    console.error(error);
    if (!response.headersSent) json(response, 500, {ok: false, error: 'internal'});
  });
});

// The gateway's WebSockets (voice sessions and agents) pass through untouched.
app.on('upgrade', (request, client, head) => {
  const upstream = connect(gatewayPort, gateway.hostname, () => {
    const lines = [`${request.method} ${request.url} HTTP/${request.httpVersion}`];
    for (let i = 0; i < request.rawHeaders.length; i += 2) {
      const name = request.rawHeaders[i];
      lines.push(`${name}: ${name.toLowerCase() === 'origin' ? forwardedOrigin(request) : request.rawHeaders[i + 1]}`);
    }
    upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head.length) upstream.write(head);
    client.pipe(upstream).pipe(client);
  });
  client.on('error', () => upstream.destroy());
  upstream.on('error', () => client.destroy());
  client.on('close', () => upstream.destroy());
  upstream.on('close', () => client.destroy());
});

const RESET_PAGE = `<!doctype html><meta charset="utf-8"><title>重置</title><script>
try { localStorage.clear(); sessionStorage.clear(); } catch {}
const next = new URLSearchParams(location.search).get('next') || '/';
location.replace(next.startsWith('/') && !next.startsWith('//') ? next : '/');
</script>`;

/** A page's save: one JSON file at the top of its workspace, written whole (temporary file, then rename). */
async function savePageData(request, response, name, file) {
  if (!DATA_FILE.test(file)) return json(response, 404, {ok: false});
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_SAVE) return json(response, 413, {ok: false, error: 'too_large'});
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    JSON.parse(text);
  } catch {
    return json(response, 400, {ok: false, error: 'not_json'});
  }
  const path = join(LIVE, name, file);
  const temporary = join(LIVE, name, `.${file}.saving`); // hidden, so never listed or served
  await writeFile(temporary, text);
  await rename(temporary, path);
  saved.set(`${name}/${file}`, (await stat(path)).mtimeMs);
  return json(response, 200, {ok: true});
}

const preview = createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost');
  if (request.method === 'PUT') {
    const [, name, file, ...more] = decodeURIComponent(url.pathname).split('/');
    if (!NAMES.has(name) || more.length) return json(response, 404, {});
    return savePageData(request, response, name, file ?? '').catch(error => {
      console.error(error);
      if (!response.headersSent) json(response, 500, {ok: false});
    });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') return json(response, 405, {});
  if (url.pathname === '/__reset') {
    response.writeHead(200, {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store'});
    return response.end(RESET_PAGE);
  }
  const [, name, ...rest] = decodeURIComponent(url.pathname).split('/');
  if (!NAMES.has(name) || name === ROOT) {
    if (!ROOT) return json(response, 404, {});
    const path = decodeURIComponent(url.pathname).slice(1);
    return serveFile(response, join(LIVE, ROOT), path.endsWith('/') || !path ? `${path}index.html` : path, 'no-store')
      .catch(() => {
        if (!response.headersSent) json(response, 500, {});
      });
  }
  if (!rest.length) {
    response.writeHead(302, {location: `/${name}/`});
    return response.end();
  }
  serveFile(response, join(LIVE, name), rest.join('/'), 'no-store').catch(() => {
    if (!response.headersSent) json(response, 500, {});
  });
});

await seedMissing();
app.listen(port, LOOPBACK, () => console.log(`AmphionLive demo: http://${LOOPBACK}:${port}/app/  (gateway ${gateway.origin})`));
preview.listen(previewPort, LOOPBACK, () => console.log(`Workspace previews: http://${LOOPBACK}:${previewPort}/<workspace>/`));
