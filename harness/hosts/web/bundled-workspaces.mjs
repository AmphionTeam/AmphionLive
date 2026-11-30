// Publish the shipped examples on a separate loopback origin, using only the checked-in starter files.
import {once} from 'node:events';
import {readdir, readFile, realpath} from 'node:fs/promises';
import {createServer} from 'node:http';
import {extname, join, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const names = ['amphionteam', 'robot-yard', 'blank'];
const seeds = fileURLToPath(new URL('../../../demos/workspaces/', import.meta.url));
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function send(response, status, data, type = 'application/json; charset=utf-8') {
  response.writeHead(status, {'content-type': type, 'cache-control': 'no-store'});
  response.end(data);
}

async function listFiles(root, relative = '') {
  const files = [];
  for (const entry of await readdir(join(root, relative), {withFileTypes: true})) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const file = relative + entry.name;
    if (entry.isDirectory()) files.push(...await listFiles(root, file + '/'));
    else if (entry.isFile() && types[extname(file)]) files.push(file);
  }
  return files;
}

export async function openBundledWorkspaces() {
  const manifest = await readFile(join(seeds, 'workspaces.json'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (!manifest) return undefined; // The web directory can also be copied alone.
  const catalog = JSON.parse(manifest);
  const workspaces = names.map(name => catalog.find(entry => entry.name === name));
  if (workspaces.includes(undefined)) throw new Error('The bundled workspace catalog is missing a starter.');
  const entries = new Map(await Promise.all(workspaces.map(async workspace => {
    const root = await realpath(join(seeds, workspace.name));
    return [workspace.name, {root, files: new Set(await listFiles(root))}];
  })));

  async function serve(response, entry, file, contentType, head = false) {
    if (!entry?.files.has(file)) return send(response, 404, '{}');
    const resolved = await realpath(join(entry.root, file)).catch(() => undefined);
    if (!resolved?.startsWith(entry.root + sep)) return send(response, 404, '{}');
    const contents = await readFile(resolved).catch(() => undefined);
    if (!contents) return send(response, 404, '{}');
    send(response, 200, head ? undefined : contents, contentType);
  }

  const preview = createServer((request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return send(response, 405, '{}');
    const {pathname} = new URL(request.url, 'http://localhost');
    const [, name, ...parts] = pathname.split('/');
    if (!entries.has(name)) return send(response, 404, '{}');
    if (!parts.length) {
      response.writeHead(302, {location: `/${name}/`});
      return response.end();
    }
    let file;
    try {
      file = decodeURIComponent(parts.join('/')) || 'index.html';
    } catch {
      return send(response, 400, '{}');
    }
    void serve(response, entries.get(name), file, types[extname(file)], request.method === 'HEAD');
  });
  await once(preview.listen(0, '127.0.0.1'), 'listening');
  const previewPort = preview.address().port;

  return function handleWorkspaceRequest(request, response, url) {
    if (request.method !== 'GET') return send(response, 405, '{}');
    if (url.pathname === '/demo/workspaces') {
      return send(response, 200, JSON.stringify({preview_port: previewPort, read_only: true, workspaces}));
    }
    const [, name, action] = /^\/demo\/workspaces\/([\w-]+)\/(files|file)$/.exec(url.pathname) ?? [];
    const entry = entries.get(name);
    if (!entry) return send(response, 404, '{}');
    if (action === 'files') {
      const files = [...entry.files].map(path => ({path, kind: 'text'}));
      return send(response, 200, JSON.stringify({version: 'starter', files}));
    }
    return void serve(response, entry, url.searchParams.get('path') ?? '', 'text/plain; charset=utf-8');
  };
}
