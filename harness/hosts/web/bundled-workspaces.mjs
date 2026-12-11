// Publish the shipped examples on a separate loopback origin, using only the checked-in starter files, and the
// person's own folders added as workspaces, read live from disk on the same origin. With `copies` (serve.mjs:
// ~/AmphionLive), a build starter (the blank project) is a working copy there instead, made from the starter the first
// time: live like a folder, built in by the agent here, and put back to the starter by a reset.
//
//   GET    /demo/workspaces                    {preview_port, read_only: true, workspaces: [starters],
//                                              local: [folders], can_add}
//   GET    /demo/workspaces/<name>/version     a folder's {version, page_version, nav: null}; starters never change
//   GET    /demo/workspaces/<name>/files       {version, files: [{path, kind, size?}]}
//   GET    /demo/workspaces/<name>/file?path=  one text file
//   POST   /control/workspaces                 {title, what, interact, path, tools} adds a folder
//   PUT    /control/workspaces/<name>          the same fields, replacing the folder's
//   DELETE /control/workspaces/<name>          forgets the folder; its files stay where they are
//   POST   /control/workspaces/<name>/reset    a build starter's copy back to the starter; the copy as it was goes to
//                                              <copies>/.reset/<name>-<time> (the newest five are kept)
//
// Folders are this computer's: every request for one must name the server in Host (127.0.0.1 or localhost and its
// port), so a DNS-rebinding page cannot read them, and only `authorize` (serve.mjs: the Local setup token) lets a
// page add, change or forget one. Nothing outside a folder is ever served, symbolic links included.
import {createHash, randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {copyFile, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {homedir} from 'node:os';
import {basename, dirname, extname, join, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {requestLanguageHeader} from './control.mjs';
import {matchLanguage, messages} from './i18n.js';
import API_TEXT from './locales/control-api.js';
import {STARTER_SCENES} from './starter-scenes.js';
const seeds = fileURLToPath(new URL('../../../demos/workspaces/', import.meta.url));
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};
// A folder can hold anything a page loads; text files also show on the Source tab.
const folderTypes = {
  ...types, '.htm': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.csv': 'text/csv; charset=utf-8', '.xml': 'text/xml; charset=utf-8', '.yaml': 'text/plain; charset=utf-8',
  '.yml': 'text/plain; charset=utf-8', '.toml': 'text/plain; charset=utf-8', '.py': 'text/plain; charset=utf-8',
  '.ts': 'text/plain; charset=utf-8', '.tsx': 'text/plain; charset=utf-8', '.jsx': 'text/plain; charset=utf-8',
};
const TEXT = new Set(['.html', '.htm', '.css', '.js', '.mjs', '.json', '.md', '.txt', '.csv', '.xml', '.yaml', '.yml',
  '.toml', '.py', '.ts', '.tsx', '.jsx', '.svg']);
const IMAGE = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico']);
const SKIP = new Set(['node_modules', '__pycache__']);
const LIMITS = {files: 4000, depth: 8, text: 512 * 1024, tools: 12, params: 16, choices: 30};
// Tool names the call already uses: the contract's, the page's own (app-tools.js) and a site's page tools.
const RESERVED = new Set(['delegate', 'memory', 'open_view', 'get_settings', 'change_setting',
  'read_help', 'show_page', 'read_page', 'search_site']);
const TOOL_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const TYPES = ['string', 'number', 'integer', 'boolean'];

const tables = {en: messages(API_TEXT, 'en'), 'zh-CN': messages(API_TEXT, 'zh-CN')};

// What a preview reloads through after a reset: what the old page kept in this origin's storage goes too.
const RESET_PAGE = `<!doctype html><meta charset="utf-8"><title>Reset</title><script>
try { localStorage.clear(); sessionStorage.clear(); } catch {}
const next = new URLSearchParams(location.search).get('next') || '/';
location.replace(next.startsWith('/') && !next.startsWith('//') ? next : '/');
</script>`;

function send(response, status, data, type = 'application/json; charset=utf-8') {
  response.writeHead(status, {'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff'});
  response.end(data);
}

/** A starter's text files, or with `all` everything its page loads too (images, fonts). */
async function listFiles(root, relative = '', all = false) {
  const files = [];
  for (const entry of await readdir(join(root, relative), {withFileTypes: true})) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const file = relative + entry.name;
    if (entry.isDirectory()) files.push(...await listFiles(root, file + '/', all));
    else if (entry.isFile() && (all ? folderTypes[extname(file).toLowerCase()] : types[extname(file)])) files.push(file);
  }
  return files;
}

/** A folder's files, newest state each time: no dot files, no node_modules, no links out, within the limits. */
async function walk(root, relative = '', depth = 0, out = []) {
  if (depth > LIMITS.depth || out.length >= LIMITS.files) return out;
  const entries = await readdir(join(root, relative), {withFileTypes: true}).catch(() => []);
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (out.length >= LIMITS.files) break;
    if (entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
    const path = relative + entry.name;
    if (entry.isDirectory()) await walk(root, path + '/', depth + 1, out);
    else if (entry.isFile()) {
      const info = await stat(join(root, path)).catch(() => undefined);
      if (info) out.push({path, size: info.size, mtime: Math.round(info.mtimeMs)});
    }
  }
  return out;
}

const kindOf = path => TEXT.has(extname(path).toLowerCase()) ? 'text' : IMAGE.has(extname(path).toLowerCase()) ? 'image' : 'other';
const versionOf = files => createHash('sha1').update(files.map(f => `${f.path}:${f.size}:${f.mtime}`).join('\n')).digest('hex').slice(0, 16);

class Invalid extends Error {
  constructor(status, code, message) {
    super(message);
    Object.assign(this, {status, code});
  }
}

/** A workspace's tools as the voice model gets them: {name, description, parameters} with a plain JSON schema. */
export function cleanTools(tools, t = tables.en) {
  if (tools === undefined || tools === null) return [];
  if (!Array.isArray(tools) || tools.length > LIMITS.tools) throw new Invalid(400, 'bad_tools', t('ws.tooManyTools', {max: LIMITS.tools}));
  const seen = new Set();
  return tools.map(tool => {
    const name = String(tool?.name ?? '').trim();
    if (!TOOL_NAME.test(name)) throw new Invalid(400, 'bad_tools', t('ws.toolName', {name: name || '?'}));
    if (RESERVED.has(name) || seen.has(name)) throw new Invalid(400, 'bad_tools', t('ws.toolTaken', {name}));
    seen.add(name);
    const description = String(tool.description ?? '').trim();
    if (!description || description.length > 1000) throw new Invalid(400, 'bad_tools', t('ws.toolDescription', {name}));
    const given = tool.parameters?.properties ?? {};
    if (typeof given !== 'object' || Array.isArray(given) || Object.keys(given).length > LIMITS.params)
      throw new Invalid(400, 'bad_tools', t('ws.tooManyParams', {name, max: LIMITS.params}));
    const properties = {};
    for (const [param, spec] of Object.entries(given)) {
      if (!TOOL_NAME.test(param)) throw new Invalid(400, 'bad_tools', t('ws.paramName', {name, param}));
      const type = TYPES.includes(spec?.type) ? spec.type : undefined;
      if (!type) throw new Invalid(400, 'bad_tools', t('ws.paramType', {name, param}));
      const text = String(spec.description ?? '').trim().slice(0, 300);
      const choices = type === 'string' && Array.isArray(spec.enum)
        ? [...new Set(spec.enum.map(value => String(value).trim()).filter(Boolean))].slice(0, LIMITS.choices) : [];
      properties[param] = {type, ...(text ? {description: text} : {}), ...(choices.length ? {enum: choices} : {})};
    }
    const required = (Array.isArray(tool.parameters?.required) ? tool.parameters.required : []).filter(param => param in properties);
    return {name, description, parameters: {type: 'object', properties, ...(required.length ? {required} : {})}};
  });
}

/** The folders added as workspaces, kept in one JSON file (mode 600) beside the AmphionLive config. */
class FolderStore {
  constructor(path, taken, home) {
    Object.assign(this, {path, taken, home, folders: undefined});
  }

  async load() {
    if (this.folders) return this.folders;
    const saved = JSON.parse(await readFile(this.path, 'utf8').catch(() => '{}') || '{}');
    this.folders = Array.isArray(saved.workspaces) ? saved.workspaces.filter(w => typeof w?.name === 'string' && typeof w.path === 'string') : [];
    return this.folders;
  }

  async save() {
    await mkdir(dirname(this.path), {recursive: true});
    const temporary = `${this.path}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify({version: 1, workspaces: this.folders}, null, 2)}\n`, {mode: 0o600});
    await rename(temporary, this.path);
  }

  async find(name) {
    return (await this.load()).find(folder => folder.name === name);
  }

  /** The fields a page sends, checked: a title, what it is, what to do there, a real folder, the tools. */
  async clean(body, t, current) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Invalid(400, 'bad_body', t('api.badBody'));
    // A folder may go without a name: it is Untitled, as the page sends it in its language.
    const title = String(body.title ?? '').trim() || 'Untitled';
    if (title.length > 80) throw new Invalid(400, 'bad_title', t('ws.title'));
    const what = String(body.what ?? '').trim().slice(0, 800);
    const interact = String(body.interact ?? '').trim().slice(0, 800);
    const raw = String(body.path ?? '').trim();
    const wanted = raw === '~' ? this.home : raw.startsWith('~/') ? join(this.home, raw.slice(2)) : raw;
    if (!wanted.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(wanted)) throw new Invalid(400, 'bad_folder', t('api.folderAbsolute'));
    const path = await realpath(wanted).catch(() => undefined);
    if (!path || !(await stat(path).catch(() => undefined))?.isDirectory()) throw new Invalid(400, 'bad_folder', t('api.folderMissing', {folder: wanted}));
    if (path === sep || path === await realpath(this.home).catch(() => this.home)) throw new Invalid(400, 'bad_folder', t('ws.folderTooWide'));
    const twin = (await this.load()).find(folder => folder.path === path && folder.name !== current?.name);
    if (twin) throw new Invalid(409, 'duplicate', t('ws.folderAdded', {title: twin.title}));
    return {title, what, interact, path, tools: cleanTools(body.tools, t)};
  }

  /** A name for links and the preview path: the title's letters, else the folder's, made unique. */
  async freshName(title, path) {
    const slug = text => text.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().toLowerCase().replace(/[\s_]+/g, '-')
      .replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
    const base = slug(title) || slug(basename(path)) || 'folder';
    const used = new Set([...this.taken, ...(await this.load()).map(folder => folder.name)]);
    let name = base;
    for (let n = 2; used.has(name); n++) name = `${base}-${n}`;
    return name;
  }

  async add(body, t) {
    const fields = await this.clean(body, t);
    const now = Math.round(Date.now() / 1000);
    const folder = {name: await this.freshName(fields.title, fields.path), ...fields, created: now, updated: now};
    this.folders.push(folder);
    await this.save();
    return folder;
  }

  async update(name, body, t) {
    const folder = await this.find(name);
    if (!folder) throw new Invalid(404, 'not_found', t('api.notFound'));
    Object.assign(folder, await this.clean(body, t, folder), {updated: Math.round(Date.now() / 1000)});
    await this.save();
    return folder;
  }

  async remove(name, t) {
    if (!(await this.find(name))) throw new Invalid(404, 'not_found', t('api.notFound'));
    this.folders = this.folders.filter(folder => folder.name !== name);
    await this.save();
  }
}

/**
 * options: {store, authorize, port, home}. `store`: the JSON file for added folders (none: starters only).
 * `authorize(request)`: undefined to let a change through, else [status, code, message]. `port()`: this server's
 * port, which a folder request must name in Host.
 */
export async function openBundledWorkspaces(options = {}) {
  const manifest = await readFile(join(seeds, 'workspaces.json'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (!manifest) return undefined; // The web directory can also be copied alone.
  const catalog = JSON.parse(manifest);
  const workspaces = STARTER_SCENES.map(name => catalog.find(entry => entry.name === name));
  if (workspaces.includes(undefined)) throw new Error('The bundled workspace catalog is missing a starter.');
  const entries = new Map(await Promise.all(workspaces.map(async workspace => {
    const root = await realpath(join(seeds, workspace.name));
    return [workspace.name, {root, files: new Set(await listFiles(root)), assets: new Set(await listFiles(root, '', true))}];
  })));
  const home = options.home ?? homedir();
  const store = options.store ? new FolderStore(options.store, catalog.map(entry => entry.name), home) : undefined;
  // A root starter (workspaces.json `root`: a whole site, fourhz.ai) is the preview origin itself: a path not under
  // another workspace's name is one of its files.
  const rootName = workspaces.find(workspace => workspace.root)?.name;
  // A build starter (no pages, not a game: the blank project) has a working copy in `copies`, for this computer only.
  const copyNames = new Set(options.copies
    ? workspaces.filter(w => !w.kind && !w.root && !(Array.isArray(w.pages) && w.pages.length)).map(w => w.name) : []);
  const callProjects = new Map(); // Only published projects are routable, never listed in the scene picker.

  async function callFolder(name) {
    const folder = callProjects.get(name);
    if (!folder) return undefined;
    // A generated symlink must not turn the whole project into a different document root.
    return (await realpath(folder.path).catch(() => undefined)) === folder.path ? folder : undefined;
  }

  const copyFailed = new Set(); // said once on the console

  /**
   * A build starter's working copy, made from the starter when it is missing or empty: {name, path}. When it cannot be
   * made (no room, no rights, a file in its place), undefined: the starter is shown read-only, as without copies.
   */
  async function copyOf(name) {
    if (!copyNames.has(name)) return undefined;
    const path = join(options.copies, name);
    try {
      const present = await readdir(path).catch(error => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      });
      if (!present?.some(file => !file.startsWith('.'))) await seed(name, path);
      return {name, path};
    } catch (error) {
      if (!copyFailed.has(name)) console.error(`The ${name} project's working copy at ${path} could not be made: ${error.message}`);
      copyFailed.add(name);
      return undefined;
    }
  }

  async function seed(name, path) {
    const {root, assets} = entries.get(name);
    for (const file of assets) {
      await mkdir(dirname(join(path, file)), {recursive: true});
      await copyFile(join(root, file), join(path, file));
    }
  }

  /** The starter's files back in the copy; the copy as it was goes to .reset/ beside it, where the newest five stay. */
  async function resetCopy(name) {
    const path = join(options.copies, name);
    const kept = join(options.copies, '.reset');
    await mkdir(kept, {recursive: true});
    const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
    let aside = join(kept, `${name}-${stamp}`);
    for (let n = 2; await stat(aside).catch(() => undefined); n++) aside = join(kept, `${name}-${stamp}-${n}`);
    await rename(path, aside).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    await seed(name, path);
    const older = (await readdir(kept)).filter(file => file.startsWith(`${name}-`)).sort().slice(0, -5);
    await Promise.all(older.map(file => rm(join(kept, file), {recursive: true, force: true})));
  }

  /** One of a starter's files: its text files (the Source tab), or with `list` = its assets what the preview loads. */
  async function serve(response, entry, file, contentType, head = false, list = entry?.files) {
    if (!list?.has(file)) return send(response, 404, '{}');
    const resolved = await realpath(join(entry.root, file)).catch(() => undefined);
    if (!resolved?.startsWith(entry.root + sep)) return send(response, 404, '{}');
    const contents = await readFile(resolved).catch(() => undefined);
    if (!contents) return send(response, 404, '{}');
    send(response, 200, head ? undefined : contents, contentType);
  }

  /** A file inside a folder, never outside it: no dot or node_modules part, a real path under the folder's. */
  async function folderFile(folder, file) {
    if (!file || file.split('/').some(part => !part || part === '..' || part.startsWith('.') || SKIP.has(part))) return undefined;
    const root = await realpath(folder.path).catch(() => undefined);
    const resolved = root ? await realpath(join(root, file)).catch(() => undefined) : undefined;
    if (!resolved?.startsWith(root + sep)) return undefined;
    const info = await stat(resolved).catch(() => undefined);
    if (info?.isDirectory()) return folderFile(folder, `${file.replace(/\/$/, '')}/index.html`);
    return info?.isFile() ? {resolved, info} : undefined;
  }

  const sameHost = (request, port) => [`127.0.0.1:${port}`, `localhost:${port}`].includes(String(request.headers.host ?? '').toLowerCase());

  const preview = createServer(async (request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return send(response, 405, '{}');
    const {pathname} = new URL(request.url, 'http://localhost');
    if (pathname === '/__reset') return send(response, 200, RESET_PAGE, 'text/html; charset=utf-8');
    let [, name, ...parts] = pathname.split('/');
    // A build starter's working copy is shown like a folder: live, from disk, to this computer only.
    const copy = entries.has(name) && sameHost(request, previewPort) ? await copyOf(name) : undefined;
    const folder = copy ?? (entries.has(name) ? undefined : await callFolder(name) ?? await store?.find(name));
    // A sandboxed generated page has an opaque origin, including when it imports its own JS modules.
    if (folder && callProjects.has(name)) {
      response.setHeader('Access-Control-Allow-Origin', '*');
      response.setHeader('Referrer-Policy', 'no-referrer');
      response.setHeader('Content-Security-Policy', 'sandbox allow-scripts allow-forms allow-downloads');
    }
    if (!entries.has(name) && !folder && rootName) [name, parts] = [rootName, pathname.split('/').slice(1)];
    if (!entries.has(name) && !folder) return send(response, 404, '{}');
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
    if (file.endsWith('/')) file += 'index.html'; // a site's route: its folder's page
    if (!folder) {
      return void serve(response, entries.get(name), file, folderTypes[extname(file).toLowerCase()] ?? 'application/octet-stream',
        request.method === 'HEAD', entries.get(name).assets);
    }
    if (!sameHost(request, previewPort)) return send(response, 403, '{}');
    const found = await folderFile(folder, file);
    if (!found) return send(response, 404, '{}');
    const type = folderTypes[extname(found.resolved).toLowerCase()] ?? 'application/octet-stream';
    if (request.method === 'HEAD') return send(response, 200, undefined, type);
    send(response, 200, await readFile(found.resolved).catch(() => ''), type);
  });
  await once(preview.listen(0, '127.0.0.1'), 'listening');
  const previewPort = preview.address().port;

  /** What the page shows of a folder: its card, where it is, its tools, whether it has a page to preview. */
  async function described(folder) {
    const page = Boolean(await folderFile(folder, 'index.html'));
    return {name: folder.name, title: folder.title, what: folder.what, interact: folder.interact, path: folder.path,
      tools: folder.tools ?? [], kind: 'local', has_page: page};
  }

  async function control(request, response, url, t) {
    const refused = options.authorize?.(request) ?? (options.authorize ? undefined : [403, 'forbidden', t('api.badToken')]);
    if (refused) {
      request.resume();
      return send(response, refused[0], JSON.stringify({ok: false, error: refused[1], message: refused[2]}));
    }
    const [, reset] = /^\/control\/workspaces\/([\w-]+)\/reset$/.exec(url.pathname) ?? [];
    if (reset) {
      request.resume();
      if (request.method !== 'POST') return send(response, 405, JSON.stringify({ok: false, error: 'method', message: t('api.notFound')}));
      if (!copyNames.has(reset)) return send(response, 404, JSON.stringify({ok: false, error: 'not_found', message: t('api.notFound')}));
      try {
        await resetCopy(reset);
      } catch (error) {
        return send(response, 500, JSON.stringify({ok: false, error: 'reset_failed', message: error.message}));
      }
      return send(response, 200, JSON.stringify({ok: true}));
    }
    if (!store) return send(response, 404, JSON.stringify({ok: false, error: 'not_found', message: t('api.notFound')}));
    const [, name] = /^\/control\/workspaces(?:\/([\w-]+))?$/.exec(url.pathname) ?? [];
    try {
      if (request.method === 'DELETE' && name) {
        await store.remove(name, t);
        return send(response, 200, JSON.stringify({ok: true}));
      }
      if (!['POST', 'PUT'].includes(request.method) || (request.method === 'PUT') !== Boolean(name)) {
        request.resume();
        return send(response, 405, JSON.stringify({ok: false, error: 'method', message: t('api.notFound')}));
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 128 * 1024) throw new Invalid(413, 'too_large', t('api.tooLarge'));
        chunks.push(chunk);
      }
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
      } catch {
        throw new Invalid(400, 'bad_json', t('api.badJson'));
      }
      const folder = name ? await store.update(name, body, t) : await store.add(body, t);
      send(response, 200, JSON.stringify({ok: true, workspace: await described(folder)}));
    } catch (error) {
      if (!(error instanceof Invalid)) throw error;
      send(response, error.status, JSON.stringify({ok: false, error: error.code, message: error.message}));
    }
  }

  const handle = async function handleWorkspaceRequest(request, response, url) {
    const t = tables[matchLanguage(requestLanguageHeader(request)) ?? 'en'];
    if (url.pathname === '/control/workspaces' || url.pathname.startsWith('/control/workspaces/'))
      return control(request, response, url, t);
    if (request.method !== 'GET') return send(response, 405, '{}');
    const here = Boolean(options.port) && sameHost(request, options.port());
    if (url.pathname === '/demo/workspaces') {
      const local = store && here ? await Promise.all((await store.load()).map(described)) : [];
      // A build starter with a working copy here is live: the agent here builds in it, and Local setup resets it.
      const shown = await Promise.all(workspaces.map(async w => (here && await copyOf(w.name) ? {...w, live: true} : w)));
      return send(response, 200, JSON.stringify({preview_port: previewPort, read_only: true, workspaces: shown, local,
        can_add: Boolean(store && options.authorize)}));
    }
    const [, name, action] = /^\/demo\/workspaces\/([\w-]+)\/(files|file|version|preview)$/.exec(url.pathname) ?? [];
    if (action === 'preview') {
      const folder = here && await callFolder(name);
      const preview = folder && await folder.inspect();
      return send(response, preview ? 200 : 404, JSON.stringify(preview || {}));
    }
    const entry = entries.get(name);
    const copy = entry && here ? await copyOf(name) : undefined;
    if (entry && !copy) {
      if (action === 'version') return send(response, 200, JSON.stringify({version: 'starter', page_version: 'starter', nav: null}));
      if (action === 'files') {
        const files = [...entry.files].map(path => ({path, kind: 'text'}));
        return send(response, 200, JSON.stringify({version: 'starter', files}));
      }
      return void serve(response, entry, url.searchParams.get('path') ?? '', 'text/plain; charset=utf-8');
    }
    const folder = copy ?? (name ? await callFolder(name) ?? await store?.find(name) : undefined);
    if (!folder || !here) return send(response, 404, '{}');
    if (action === 'version' || action === 'files') {
      const files = await walk(folder.path);
      const version = versionOf(files);
      if (action === 'version') return send(response, 200, JSON.stringify({version, page_version: version, nav: null}));
      return send(response, 200, JSON.stringify({version, files: files.map(({path, size}) => ({path, size, kind: kindOf(path)}))}));
    }
    const found = await folderFile(folder, url.searchParams.get('path') ?? '');
    if (!found || kindOf(found.resolved) !== 'text') return send(response, 404, '{}');
    if (found.info.size > LIMITS.text) return send(response, 413, JSON.stringify({ok: false, error: 'too_large'}));
    send(response, 200, await readFile(found.resolved, 'utf8').catch(() => ''), 'text/plain; charset=utf-8');
  };
  /** Where the agent here works for a build starter: its working copy (serve.mjs folderOf); undefined for the rest. */
  handle.folderOf = async name => (await copyOf(name))?.path;
  if (options.copies) handle.createCallProject = async () => {
    await mkdir(options.copies, {recursive: true});
    const root = await realpath(options.copies);
    const name = `blank-${randomUUID()}`;
    const path = join(root, 'Call Projects', name);
    // Only a web deliverable creates this directory. Ordinary tasks keep their usual cwd.
    const folder = {name, path, inspect};
    async function inspect() {
      if (await realpath(path).catch(() => undefined) !== path || !(await stat(path).catch(() => undefined))?.isDirectory()) return;
      const pending = {workspace: name, entry: '', revision: ''};
      let entry = 'index.html';
      const manifest = await folderFile(folder, 'preview.json');
      if (manifest) {
        if (manifest.info.size > 4096) return pending;
        try {
          entry = JSON.parse(await readFile(manifest.resolved, 'utf8')).entry;
        } catch {
          return pending;
        }
      }
      if (typeof entry !== 'string' || !/\.html?$/i.test(entry) || /[\\?#%]/.test(entry)) return pending;
      const file = await folderFile(folder, entry);
      if (!file?.info.size || !/\.html?$/i.test(file.resolved)) return pending;
      return {workspace: name, entry, revision: versionOf(await walk(path))};
    }
    return {
      path, inspect,
      publish() { callProjects.set(name, folder); },
      close() { callProjects.delete(name); },
    };
  };
  return handle;
}
