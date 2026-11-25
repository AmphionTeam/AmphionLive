/*
 * 本机配置: the local control API behind serve.mjs. A browser page cannot write files or run commands, so the page
 * served at /app/ asks this module, which only the person at this computer can reach:
 *
 *   GET  /control/session                   -> {ok, configPath, platform}            checks the token
 *   GET  /control/config                    -> {ok, path, exists, frontend, apiKey: {env, set}, invalid?}
 *   PUT  /control/config {frontend|null, apiKey?}  writes ~/.config/livecode/config.json (and the key to .env)
 *   GET  /control/models                    -> {ok, targets: [{id, label, url, probed, reachable, ready, status, latencyMs}]}
 *   GET  /control/hosts                     -> {ok, hosts: [{id, name, installed, version, plugin, configurable, manual}]}
 *   POST /control/hosts/pi/configure        -> pi install npm:@amphionteam/livecode-pi
 *   POST /control/hosts/claude/configure    -> npm install -g @amphionteam/livecode-claude + CLAUDE_CODE_PLUGIN_DIRS
 *   POST /control/hosts/dsh/configure       -> merges livecode-dsh into the DSH profile (DSH quit), pnpm install, Electron
 *   POST /control/hosts/codex/configure     -> links this checkout's Codex plugin with pnpm (add/link --global), codex plugin add
 *   GET  /control/updates                   -> {ok, repo, packages: [{host, package, installed, latest, update}]}
 *   POST /control/hosts/<pi|claude|dsh>/update  updates the published LiveCode package of that host to the newest version
 *
 * Every host (Pi, Claude Code, Codex CLI, DSH) reads the same user config at each voice start
 * (docs/reference/configuration.md), so a setting saved here applies to all of them.
 *
 * Security: serve.mjs listens on 127.0.0.1 only. On top of that every /control/ request must name this server in
 * Host (a DNS-rebinding page names its own host), carry no foreign Origin, and send the per-launch token from the
 * startup URL (#control=<token>) in the X-LiveCode-Control header, which a cross-origin page cannot add without a
 * CORS preflight this server never answers. Commands run with execFile, fixed arguments and timeouts, never a shell.
 * Nothing here logs request bodies; the API key is written to .env and never sent back.
 */
import {execFile} from 'node:child_process';
import {createRequire} from 'node:module';
import {randomBytes, timingSafeEqual} from 'node:crypto';
import {constants} from 'node:fs';
import {access, chmod, copyFile, lstat, mkdir, readFile, realpath, rename, stat, unlink, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename, delimiter, dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const CONTROL_HEADER = 'x-livecode-control';
/** What the page gets in place of a secret, and may send back to mean "keep the saved one". */
export const MASK = '••••••';
const BODY_LIMIT = 64 * 1024;
const KEYLESS = ['amphionlive-1', 'amphionlive-1-qa'];
const SECRET_PARAM = /token|key|secret|sig|auth|pass|credential/i;
const PI_PACKAGE = 'npm:@amphionteam/livecode-pi';
const CLAUDE_PACKAGE = '@amphionteam/livecode-claude';
const BLOCK_START = '# >>> LiveCode (AmphionLive 本机配置) >>>';
const BLOCK_END = '# <<< LiveCode <<<';
const DSH_NAME = 'livecode-dsh';
const DSH_PACKAGE = '@amphionteam/livecode-dsh';
const DSH_SPEC = `npm:${DSH_PACKAGE}@^0.1.0`;
/** Our dependency entry at any version range: the one-click install writes DSH_SPEC, an update raises the range. */
const isDshSpec = spec => typeof spec === 'string' && spec.startsWith(`npm:${DSH_PACKAGE}@`);
/** The DSH desktop app: "DeepSeek Harness" on macOS, its lower-case executable on Linux. */
const DSH_PROCESS = /DeepSeek Harness|deepseek-harness/i;
const CODEX_PLUGIN = 'livecode-codex@livecode';
const PNPM_SETUP_HINT = 'pnpm 还没有全局命令目录：在终端运行 pnpm setup，新开一个终端重新启动 serve.mjs，再点一键配置。';
/** The checkout this file belongs to (harness/hosts/web -> repository root). */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const NPMRC_HINT = '包是私有的：先在 ~/.npmrc 里配置有 read:packages 权限的 GitHub token（见 docs/get-started/install.md 第 1 步）。';

/** The validator and .env helpers the hosts themselves use; absent until `pnpm build` has made dist/. */
let shared;
function sharedConfig() {
  shared ??= import('@amphionlive/provider-realtime/config').catch(() => undefined);
  return shared;
}

/** Replaces the values of query parameters that look like credentials. */
export function maskUrl(url) {
  if (typeof url !== 'string') return url;
  return url.replace(/([?&])([^=&#]+)=([^&#]*)/g, (all, sep, name, value) =>
    SECRET_PARAM.test(name) && value ? `${sep}${name}=${MASK}` : all);
}

/** Puts back the saved value of every masked query parameter. */
export function unmaskUrl(url, saved) {
  if (typeof url !== 'string' || !url.includes(MASK)) return url;
  const old = new Map();
  if (typeof saved === 'string')
    for (const [, , name, value] of saved.matchAll(/([?&])([^=&#]+)=([^&#]*)/g)) old.set(name, value);
  return url.replace(/([?&])([^=&#]+)=([^&#]*)/g, (all, sep, name, value) =>
    value === MASK && old.has(name) ? `${sep}${name}=${old.get(name)}` : all);
}

/** Hides what command output may echo back: registry tokens, GitHub tokens, Bearer values. */
export function redact(text) {
  return String(text ?? '')
    .replace(/(_authToken\s*=\s*)\S+/gi, `$1${MASK}`)
    .replace(/\bgh[opsur]_[A-Za-z0-9]{16,}\b/g, MASK)
    .replace(/(Bearer\s+)\S+/gi, `$1${MASK}`)
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, MASK);
}

function tail(text, max = 1200) {
  const clean = redact(text).trim();
  return clean.length > max ? `…${clean.slice(-max)}` : clean;
}

/** Writes through a temporary file and a rename, so a reader never sees half a file. Follows a symlinked target. */
export async function writeAtomic(path, text, mode) {
  let target = path;
  const info = await lstat(path).catch(() => undefined);
  if (info?.isSymbolicLink()) target = await realpath(path);
  await mkdir(dirname(target), {recursive: true, mode: 0o700});
  const temp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await writeFile(temp, text, {encoding: 'utf8', mode, flag: 'wx'});
    await chmod(temp, mode);
    await rename(temp, target);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

function sameToken(given, token) {
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

class ControlError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

/**
 * options: {port: number | () => number, modelUrl, token?, home?, env?, cwd?, platform?, repoRoot?, timeoutMs?, installTimeoutMs?}
 * `home` and `env` exist for tests: nothing here reads the real home folder or PATH when they are given.
 */
export function createControl(options) {
  const token = options.token ?? randomBytes(24).toString('base64url');
  const home = options.home ?? homedir();
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const platform = options.platform ?? process.platform;
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const installTimeoutMs = options.installTimeoutMs ?? 300_000;
  const port = () => (typeof options.port === 'function' ? options.port() : options.port);
  const configPath = env.LIVECODE_CONFIG ? resolve(cwd, env.LIVECODE_CONFIG) : join(home, '.config', 'livecode', 'config.json');
  const envPath = join(home, '.config', 'livecode', '.env');
  let busy = false;

  // ------------------------------------------------------------ request gate

  function refuse(request) {
    const host = String(request.headers.host ?? '').toLowerCase();
    if (host !== `127.0.0.1:${port()}` && host !== `localhost:${port()}`)
      return [403, 'bad_host', '只接受来自 localhost 的请求。'];
    const origin = request.headers.origin;
    if (origin !== undefined && origin !== `http://${host}`) return [403, 'bad_origin', '不接受其他网页的请求。'];
    if (!['GET', 'HEAD'].includes(request.method) && origin === undefined)
      return [403, 'bad_origin', '缺少 Origin。'];
    const site = request.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin' && site !== 'none') return [403, 'bad_origin', '不接受其他网页的请求。'];
    if (!sameToken(request.headers[CONTROL_HEADER], token))
      return [401, 'bad_token', '本机配置口令不对：请用启动 serve.mjs 时终端里打印的链接重新打开。'];
    if (['PUT', 'POST'].includes(request.method) && !String(request.headers['content-type'] ?? '').startsWith('application/json'))
      return [415, 'bad_type', '需要 JSON。'];
    return undefined;
  }

  function send(response, status, body) {
    response.writeHead(status, {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff'});
    response.end(JSON.stringify(body));
  }

  function readBody(request) {
    return new Promise((done, fail) => {
      let size = 0;
      const chunks = [];
      request.on('data', chunk => {
        size += chunk.length;
        if (size > BODY_LIMIT) {
          fail(new ControlError(413, 'too_large', '请求太大。'));
          request.destroy();
        } else chunks.push(chunk);
      });
      request.on('end', () => {
        if (!size) return done({});
        try {
          done(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          fail(new ControlError(400, 'bad_json', '请求不是有效的 JSON。'));
        }
      });
      request.on('error', fail);
    });
  }

  // ------------------------------------------------------------ commands

  /** The executable on PATH, found without a shell. */
  async function which(name) {
    for (const dir of String(env.PATH ?? '').split(delimiter).filter(Boolean)) {
      const file = join(dir, name);
      const ok = await access(file, constants.X_OK).then(() => stat(file)).then(info => info.isFile(), () => false);
      if (ok) return file;
    }
    return undefined;
  }

  function run(file, args, timeout = timeoutMs, extraEnv = {}) {
    return new Promise(done => {
      execFile(file, args, {env: {...env, NO_COLOR: '1', CI: '1', GIT_TERMINAL_PROMPT: '0', ...extraEnv}, cwd: home, timeout, maxBuffer: 4 * 1024 * 1024,
        windowsHide: true}, (error, stdout, stderr) => {
        done({ok: !error, code: error ? (error.killed ? 'timeout' : error.code ?? 1) : 0, stdout: String(stdout ?? ''),
          stderr: String(stderr ?? '')});
      });
    });
  }

  async function version(file, pick = text => text.trim().split('\n')[0]) {
    if (!file) return null;
    const result = await run(file, ['--version']);
    return result.ok ? pick(result.stdout || result.stderr) || null : null;
  }

  async function readJson(file) {
    try {
      return JSON.parse(await readFile(file, 'utf8'));
    } catch {
      return undefined;
    }
  }

  // ------------------------------------------------------------ config

  async function readConfig() {
    let text;
    try {
      text = await readFile(configPath, 'utf8');
    } catch {
      return {exists: false, config: {}};
    }
    let config;
    try {
      config = JSON.parse(text);
    } catch {
      return {exists: true, config: {}, invalid: `Cannot read LiveCode JSON configuration: ${configPath}`};
    }
    const lib = await sharedConfig();
    try {
      lib?.validateLiveCodeConfig(config);
    } catch (error) {
      return {exists: true, config: {}, invalid: error.message};
    }
    return {exists: true, config};
  }

  async function keyState(frontend) {
    const name = frontend?.apiKeyEnv ?? 'LIVECODE_REALTIME_API_KEY';
    const lib = await sharedConfig();
    const files = [envPath, join(dirname(configPath), '.env')];
    let set = Boolean(env[name]?.trim());
    if (!set && lib) set = Boolean(files.reduce((merged, file) => lib.withEnvFile(merged, file), {})[name]?.trim());
    return {env: name, set, needed: Boolean(frontend) && !KEYLESS.includes(frontend.provider ?? '')};
  }

  async function configView() {
    const lib = await sharedConfig();
    const {exists, config, invalid} = await readConfig();
    const frontend = config.frontend
      ? Object.fromEntries(Object.entries(config.frontend).map(([k, v]) =>
        [k, k === 'websocketUrl' || k === 'baseUrl' ? maskUrl(v) : v]))
      : null;
    return {ok: true, path: configPath, exists, editable: Boolean(lib) && !invalid, built: Boolean(lib),
      ...(invalid ? {invalid} : {}), frontend, apiKey: await keyState(config.frontend),
      other: Object.keys(config).filter(key => key !== 'frontend')};
  }

  async function saveConfig(body) {
    const lib = await sharedConfig();
    if (!lib) throw new ControlError(503, 'not_built', '保存设置需要先构建：在仓库根目录运行 pnpm install && pnpm build，再重启 serve.mjs。');
    const current = await readConfig();
    if (current.invalid)
      throw new ControlError(409, 'invalid_existing', `现有配置文件无法读取，为免覆盖你的内容，请先手动修好：${current.invalid}`);
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new ControlError(400, 'bad_body', '请求格式不对。');
    const next = {...current.config};
    if (body.frontend === null) delete next.frontend;
    else if (body.frontend !== undefined) {
      if (typeof body.frontend !== 'object' || Array.isArray(body.frontend)) throw new ControlError(400, 'bad_body', 'frontend 必须是对象。');
      const saved = current.config.frontend ?? {};
      const frontend = {};
      for (const [key, raw] of Object.entries(body.frontend)) {
        if (raw === null || raw === '') continue;
        let value = typeof raw === 'string' ? raw.trim() : raw;
        if (key === 'websocketUrl' || key === 'baseUrl') value = unmaskUrl(value, saved[key]);
        if (typeof value === 'string' && value.includes(MASK))
          throw new ControlError(400, 'masked_value', `${key} 里有隐藏的值，没法还原：请重新填写完整地址。`);
        if (value !== '') frontend[key] = value;
      }
      next.frontend = frontend;
    }
    try {
      lib.validateLiveCodeConfig(next);
      if (next.frontend) lib.resolveFrontendConfig(next, {}, {}, false);
    } catch (error) {
      throw new ControlError(400, 'invalid', error.message);
    }
    let apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    if (apiKey === MASK) apiKey = '';
    if (apiKey && /[\r\n]/.test(apiKey)) throw new ControlError(400, 'invalid', 'API Key 不能包含换行。');
    await writeAtomic(configPath, `${JSON.stringify(next, null, 2)}\n`, 0o600);
    if (apiKey) lib.setEnvVariable(envPath, next.frontend?.apiKeyEnv ?? 'LIVECODE_REALTIME_API_KEY', apiKey);
    return configView();
  }

  // ------------------------------------------------------------ model serving

  async function probe(url) {
    let target;
    try {
      target = new URL('/healthz', url);
    } catch {
      return {probed: false, reachable: false, ready: false, error: '地址无效'};
    }
    if (target.protocol === 'ws:') target.protocol = 'http:';
    else if (target.protocol === 'wss:') target.protocol = 'https:';
    if (!['http:', 'https:'].includes(target.protocol)) return {probed: false, reachable: false, ready: false, error: '地址无效'};
    const started = performance.now();
    try {
      const response = await fetch(target, {redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(4000)});
      await response.arrayBuffer().catch(() => undefined);
      const latencyMs = Math.round(performance.now() - started);
      return {probed: true, reachable: true, ready: response.status === 200, status: response.status, latencyMs};
    } catch (error) {
      return {probed: true, reachable: false, ready: false, latencyMs: null,
        error: error?.name === 'TimeoutError' ? '4 秒内没有响应' : '连不上'};
    }
  }

  async function models() {
    const {config} = await readConfig();
    const frontend = config.frontend;
    const targets = [];
    if (options.modelUrl) targets.push({id: 'web', label: '网页问答用的模型服务', source: 'serve.mjs --model', url: options.modelUrl});
    if (!frontend) {
      targets.push({id: 'frontend', label: '插件的语音模型', source: '未配置 frontend', url: null,
        note: '使用 ChatGPT 语音登录（gpt-live-1-codex），云端服务，不在这里探测。'});
    } else if (KEYLESS.includes(frontend.provider ?? '')) {
      if (frontend.websocketUrl && frontend.websocketUrl !== options.modelUrl)
        targets.push({id: 'frontend', label: '插件的语音模型', source: 'config.json frontend.websocketUrl', url: frontend.websocketUrl});
      else if (frontend.websocketUrl) targets[0].source += '，也是插件的 frontend.websocketUrl';
      else targets.push({id: 'frontend', label: '插件的语音模型', source: 'config.json', url: null, note: 'FlexiSLM 需要填写模型地址（websocketUrl）。'});
    } else {
      targets.push({id: 'frontend', label: '插件的语音模型', source: `config.json（${frontend.protocol ?? 'openai-realtime'}）`,
        url: frontend.websocketUrl ?? frontend.baseUrl ?? null, note: '云端 Realtime 接口按需连接，不在这里探测。'});
    }
    return {ok: true, targets: await Promise.all(targets.map(async target => {
      const masked = {...target, url: target.url ? maskUrl(target.url) : null};
      if (!target.url || target.note) return {...masked, probed: false};
      return {...masked, ...(await probe(target.url))};
    }))};
  }

  // ------------------------------------------------------------ hosts

  async function piStatus() {
    const bin = await which('pi');
    const status = {id: 'pi', name: 'Pi', installed: Boolean(bin), binary: bin ?? null, version: await version(bin),
      plugin: {installed: false, version: null, source: null}, configurable: false,
      manual: [`pi install ${PI_PACKAGE}`, '重启 Pi，然后输入 /live']};
    if (!bin) return {...status, reason: '没有在 PATH 里找到 pi。'};
    const list = await run(bin, ['list']);
    if (!list.ok) return {...status, reason: '运行 pi list 没有成功。'};
    const lines = list.stdout.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const source = /^ {2}(\S.*)$/.exec(lines[i])?.[1]?.trim();
      if (!source) continue;
      const path = /^ {4}(\S.*)$/.exec(lines[i + 1] ?? '')?.[1]?.trim();
      const manifest = path ? await readJson(join(path, 'package.json')) : undefined;
      const named = /livecode-pi|host-pi|adapter-pi/.test(manifest?.name ?? '');
      if (named || /livecode-pi|hosts\/pi|adapter-pi/.test(source)) {
        status.plugin = {installed: true, version: manifest?.version ?? null, source,
          route: source.startsWith('npm:') ? 'npm' : 'source'};
        break;
      }
    }
    status.configurable = !status.plugin.installed;
    return status;
  }

  function profilePath() {
    const shell = basename(String(env.SHELL ?? ''));
    if (shell === 'zsh') return join(env.ZDOTDIR || home, '.zshrc');
    if (shell === 'bash') return join(home, platform === 'darwin' ? '.bash_profile' : '.bashrc');
    return undefined;
  }

  function quoteForShell(value) {
    return `"${value.replace(/[\\"$`]/g, char => `\\${char}`)}"`;
  }

  /** Our block, someone else's CLAUDE_CODE_PLUGIN_DIRS, or nothing. */
  async function profileState(file) {
    if (!file) return {file: null, ours: null, foreign: false, text: ''};
    const text = await readFile(file, 'utf8').catch(() => '');
    const start = text.indexOf(BLOCK_START);
    const end = start >= 0 ? text.indexOf(BLOCK_END, start) : -1;
    const block = start >= 0 && end > start ? text.slice(start, end + BLOCK_END.length) : '';
    const rest = block ? text.replace(block, '') : text;
    const ours = /export CLAUDE_CODE_PLUGIN_DIRS="((?:[^"\\]|\\.)*)"/.exec(block)?.[1]?.replace(/\\(.)/g, '$1') ?? null;
    const foreign = /^\s*(export\s+)?CLAUDE_CODE_PLUGIN_DIRS=/m.test(rest);
    const alias = /--plugin-dir[^\n]*livecode/i.test(rest);
    return {file, text, block, ours, foreign, alias};
  }

  async function claudePackage(npm) {
    if (!npm) return {root: null, dir: null, installed: false, version: null};
    const root = await run(npm, ['root', '-g']);
    // npm 11 prints every UUID-looking part of its output as ***, a folder name included: that path does not exist.
    if (root.ok && root.stdout.includes('***')) return {root: null, dir: null, installed: false, version: null, redacted: true};
    const dir = root.ok ? join(root.stdout.trim(), ...CLAUDE_PACKAGE.split('/')) : null;
    const plugin = dir ? await stat(join(dir, '.claude-plugin', 'plugin.json')).then(() => true, () => false) : false;
    const manifest = plugin ? await readJson(join(dir, 'package.json')) : undefined;
    return {root: root.ok ? root.stdout.trim() : null, dir, installed: plugin, version: manifest?.version ?? null};
  }

  async function claudeStatus() {
    const bin = await which('claude');
    const npm = await which('npm');
    const pkg = await claudePackage(npm);
    const profile = await profileState(profilePath());
    const fromEnv = String(env.CLAUDE_CODE_PLUGIN_DIRS ?? '');
    const configured = Boolean(pkg.dir) && (profile.ours === pkg.dir || fromEnv.split(/[,:]/).includes(pkg.dir));
    const status = {id: 'claude', name: 'Claude Code', installed: Boolean(bin), binary: bin ?? null,
      version: await version(bin, text => text.trim().split(/\s+/)[0]),
      plugin: {installed: pkg.installed, version: pkg.version, source: pkg.dir, configured,
        profile: profile.file, handConfigured: profile.foreign || profile.alias},
      configurable: false,
      manual: [`npm install -g ${CLAUDE_PACKAGE}`, `claude --plugin-dir "$(npm root -g)/${CLAUDE_PACKAGE}"`,
        `或在 shell 配置里加：export CLAUDE_CODE_PLUGIN_DIRS="$(npm root -g)/${CLAUDE_PACKAGE}"`]};
    if (!bin) return {...status, reason: '没有在 PATH 里找到 claude。'};
    if (!npm) return {...status, reason: '没有在 PATH 里找到 npm。'};
    if (pkg.redacted) return {...status, reason: 'npm 全局目录的路径里有一段像 UUID 的名字，npm 把它显示成 ***，没法确定插件装在哪里：请按手动步骤配置。'};
    if (!profile.file) return {...status, reason: `一键配置只支持 zsh 和 bash，当前 shell 是 ${basename(String(env.SHELL ?? '')) || '未知'}。`};
    if (profile.foreign) return {...status, reason: `${profile.file} 里已经自己设置了 CLAUDE_CODE_PLUGIN_DIRS，为免改坏不自动修改。`};
    status.configurable = !(pkg.installed && configured);
    return status;
  }

  // ------------------------------------------------------------ DSH

  function dshProfileDir() {
    return join(home, '.dsh', 'profiles', 'desktop');
  }

  /** true, false, or null when the process list cannot be read. */
  async function dshRunning() {
    const ps = await which('ps');
    if (!ps) return null;
    const result = await run(ps, ['-axo', 'command=']);
    if (!result.ok) return null;
    return result.stdout.split('\n').some(line => DSH_PROCESS.test(line));
  }

  /** The Electron installer next to the installed livecode-dsh, and whether its runtime is already there. */
  async function dshElectron(profileDir) {
    try {
      // pnpm's default layout links the package from node_modules/.pnpm, where its electron sits beside it.
      const fromPlugin = createRequire(await realpath(join(profileDir, 'node_modules', DSH_NAME, 'package.json')));
      const installer = fromPlugin.resolve('electron/install.js');
      const present = await stat(join(dirname(installer), 'path.txt')).then(info => info.size > 0, () => false);
      return {installer, present};
    } catch {
      return {installer: null, present: false};
    }
  }

  async function dshStatus() {
    const profileDir = dshProfileDir();
    const manifestPath = join(profileDir, 'package.json');
    const manifest = await readJson(manifestPath);
    const dependency = manifest?.dependencies?.[DSH_NAME] ?? null;
    const bundles = manifest?.dsh?.profile?.bundles;
    const bundled = Array.isArray(bundles) && bundles.includes(DSH_NAME);
    const installed = await readJson(join(profileDir, 'node_modules', DSH_NAME, 'package.json'));
    const electron = installed ? await dshElectron(profileDir) : {installer: null, present: false};
    const handMade = Boolean(dependency) && !isDshSpec(dependency);
    const status = {id: 'dsh', name: 'DSH', installed: Boolean(manifest), binary: null, version: null,
      profile: manifest ? manifestPath : null, running: false,
      plugin: {installed: Boolean(installed), version: installed?.version ?? null, source: dependency,
        configured: Boolean(dependency) && bundled, electron: electron.present,
        route: !dependency ? null : dependency.startsWith('link:') ? 'source' : 'npm'},
      configurable: false,
      manual: ['完全退出 DSH', `在 ~/.dsh/profiles/desktop/package.json 的 dependencies 加 "${DSH_NAME}": "${DSH_SPEC}"，并把 "${DSH_NAME}" 加进 dsh.profile.bundles`,
        'pnpm --dir ~/.dsh/profiles/desktop install', '重新打开 DSH']};
    if (!manifest) return {...status, reason: '没有找到 DSH 的 desktop profile：先启动一次 DSH 再完全退出。'};
    if (handMade) return {...status, reason: `profile 里已经手动配置了 ${DSH_NAME}（${dependency}），为免改坏不自动修改。`};
    if (status.plugin.installed && status.plugin.configured && status.plugin.electron) return status;
    if (!(await which('pnpm'))) return {...status, reason: '没有在 PATH 里找到 pnpm。'};
    status.running = (await dshRunning()) ?? false;
    status.configurable = true;
    return status;
  }

  // ------------------------------------------------------------ Codex CLI

  function codexPaths() {
    const dir = join(repoRoot, 'harness', 'hosts', 'codex-cli');
    return {dir, plugin: join(dir, 'plugin'), host: join(dir, 'dist', 'src', 'host.js')};
  }

  async function codexStatus() {
    const bin = await which('codex');
    const paths = codexPaths();
    const built = await stat(paths.host).then(() => true, () => false);
    const commands = Boolean(await which('livecode-codex-host')) && Boolean(await which('livecode-codex-hook'));
    const status = {id: 'codex', name: 'Codex CLI', installed: Boolean(bin), binary: bin ?? null,
      version: await version(bin, text => text.trim().split('\n')[0].split(/\s+/).pop()),
      plugin: {installed: false, version: null, source: null, configured: false, commands, route: 'source'},
      configurable: false,
      manual: ['Codex CLI 没有发布的包，需要从源码安装（docs/get-started/from-source.md#codex-cli）：',
        'pnpm --dir harness/hosts/codex-cli link --global', 'pnpm 11 及以上改用：pnpm add --global ./harness/hosts/codex-cli', 'livecode-codex install', '在 Codex CLI 的 /hooks 里启用 LiveCode 的 7 个 hook']};
    if (!bin) return {...status, reason: '没有在 PATH 里找到 codex。'};
    const list = await run(bin, ['plugin', 'list']);
    const row = list.stdout.split('\n').find(line => line.trim().startsWith(`${CODEX_PLUGIN} `) || line.trim().startsWith(`${CODEX_PLUGIN}\t`));
    if (row) {
      const [, state, ver] = /^\S+\s+(.+?)\s{2,}(\S+)(?:\s{2,}|$)/.exec(row.trim()) ?? [];
      status.plugin = {...status.plugin, installed: /installed/i.test(state ?? row) && !/not installed/i.test(state ?? row),
        version: ver ?? null, source: CODEX_PLUGIN, configured: /enabled/i.test(state ?? '') && !/disabled/i.test(state ?? '')};
    }
    if (status.plugin.installed && status.plugin.configured && commands) return status;
    if (!built) return {...status, reason: '一键配置用这份仓库的源码：先在仓库根目录运行 pnpm install && pnpm build。'};
    if (!(await which('pnpm'))) return {...status, reason: '没有在 PATH 里找到 pnpm。'};
    status.configurable = true;
    return status;
  }

  async function hosts() {
    return {ok: true, hosts: await Promise.all([piStatus(), claudeStatus(), dshStatus(), codexStatus()])};
  }

  function installFailure(result, command) {
    const output = `${result.stdout}\n${result.stderr}`;
    const auth = /E401|E403|ENEEDAUTH|E404|401 Unauthorized|404 Not Found/i.test(output);
    return new ControlError(502, result.code === 'timeout' ? 'timeout' : 'command_failed',
      result.code === 'timeout' ? `${command} 超时了，可以在终端里手动运行。` : `${command} 没有成功。`,
      {hint: auth ? NPMRC_HINT : undefined, output: tail(output)});
  }

  async function configurePi() {
    const status = await piStatus();
    if (!status.installed) throw new ControlError(409, 'not_installed', status.reason ?? '没有找到 pi。');
    if (status.plugin.installed) return {ok: true, changes: [], message: `Pi 已经装好了 LiveCode（${status.plugin.source}）。`, host: status};
    const result = await run(status.binary, ['install', PI_PACKAGE], installTimeoutMs);
    if (!result.ok) throw installFailure(result, `pi install ${PI_PACKAGE}`);
    const after = await piStatus();
    return {ok: true, changes: [`运行了 pi install ${PI_PACKAGE}`], message: '已装好。重启 Pi 后输入 /live 开始语音。',
      output: tail(result.stdout || result.stderr), host: after};
  }

  async function configureClaude() {
    const status = await claudeStatus();
    if (!status.configurable && !(status.plugin.installed && status.plugin.configured))
      throw new ControlError(409, 'not_configurable', status.reason ?? '现在没法一键配置 Claude Code。');
    const npm = await which('npm');
    const changes = [];
    let output = '';
    let pkg = await claudePackage(npm);
    if (!pkg.installed) {
      const result = await run(npm, ['install', '-g', CLAUDE_PACKAGE], installTimeoutMs);
      if (!result.ok) throw installFailure(result, `npm install -g ${CLAUDE_PACKAGE}`);
      output = tail(result.stdout || result.stderr);
      changes.push(`运行了 npm install -g ${CLAUDE_PACKAGE}`);
      pkg = await claudePackage(npm);
      if (!pkg.installed) throw new ControlError(502, 'command_failed', `安装后没有找到 ${pkg.dir ?? CLAUDE_PACKAGE}/.claude-plugin/plugin.json。`);
    }
    const profile = await profileState(profilePath());
    if (profile.foreign) throw new ControlError(409, 'not_configurable', status.reason);
    if (profile.ours !== pkg.dir) {
      const block = `${BLOCK_START}\n# 让每次启动的 Claude Code 都加载 LiveCode 插件；删掉这三行即可撤销。\nexport CLAUDE_CODE_PLUGIN_DIRS=${quoteForShell(pkg.dir)}\n${BLOCK_END}`;
      const text = profile.block ? profile.text.replace(profile.block, block)
        : `${profile.text}${profile.text && !profile.text.endsWith('\n') ? '\n' : ''}\n${block}\n`;
      const mode = await stat(profile.file).then(info => info.mode & 0o777, () => 0o644);
      await writeAtomic(profile.file, text, mode);
      changes.push(`在 ${profile.file} 写入 export CLAUDE_CODE_PLUGIN_DIRS="${pkg.dir}"`);
    }
    return {ok: true, changes, output,
      message: changes.length ? '已配置。新开一个终端再运行 claude，然后输入 /live；已经开着的 Claude Code 要重启。' : 'Claude Code 已经配置好了。',
      host: await claudeStatus()};
  }

  function stamp() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  }

  async function requireDshQuit() {
    const running = await dshRunning();
    if (running) throw new ControlError(409, 'dsh_running', 'DSH 还开着：请先完全退出 DSH（从菜单退出，不只是关窗口），再点一次。');
    if (running === null) throw new ControlError(409, 'dsh_unknown', '没法确认 DSH 是否已退出（读不到进程列表），请按手动步骤操作。');
  }

  /** Downloads Electron's runtime for the pet once; livecode-dsh 0.1.0 does not do it itself. */
  async function dshElectronInstall(profileDir) {
    const electron = await dshElectron(profileDir);
    if (electron.present) return undefined;
    if (!electron.installer) throw new ControlError(502, 'command_failed', 'LiveCode 已装进 DSH，但没找到 Electron 的安装脚本，桌宠可能打不开。');
    const result = await run(process.execPath, [electron.installer], installTimeoutMs);
    if (!result.ok || !(await dshElectron(profileDir)).present) {
      const failure = installFailure(result, '下载 Electron 运行时');
      failure.message = `LiveCode 已装进 DSH，但 Electron 运行时（桌宠用，100 MB 以上）没下载成功；网络好的时候再点一次一键配置即可。`;
      throw failure;
    }
    return '下载了桌宠用的 Electron 运行时';
  }

  async function configureDsh() {
    const status = await dshStatus();
    if (!status.configurable) {
      if (status.plugin.installed && status.plugin.configured && status.plugin.electron)
        return {ok: true, changes: [], message: 'DSH 已经装好了 LiveCode。', host: status};
      throw new ControlError(409, 'not_configurable', status.reason ?? '现在没法一键配置 DSH。');
    }
    await requireDshQuit();
    const profileDir = dshProfileDir();
    const manifestPath = join(profileDir, 'package.json');
    const original = await readFile(manifestPath, 'utf8');
    const manifest = JSON.parse(original);
    const changes = [];
    let output = '';
    const bundles = manifest.dsh?.profile?.bundles;
    const needsEdit = !isDshSpec(manifest.dependencies?.[DSH_NAME]) || !(Array.isArray(bundles) && bundles.includes(DSH_NAME));
    if (needsEdit || !status.plugin.installed) {
      const backup = `${manifestPath}.bak-livecode-${stamp()}`;
      if (needsEdit) {
        if (bundles !== undefined && !Array.isArray(bundles))
          throw new ControlError(409, 'not_configurable', 'profile 里的 dsh.profile.bundles 不是列表，为免改坏不自动修改。');
        // A new entry takes the newest published range, so it isn't one 更新 behind from the start.
        let spec = manifest.dependencies?.[DSH_NAME];
        if (!isDshSpec(spec)) {
          const {latest} = await latestVersion(await which('npm'), DSH_PACKAGE);
          spec = latest && /^\d+\.\d+\.\d+$/.test(latest) ? `npm:${DSH_PACKAGE}@^${latest}` : DSH_SPEC;
        }
        manifest.dependencies = {...(manifest.dependencies ?? {}), [DSH_NAME]: spec};
        manifest.dsh ??= {};
        manifest.dsh.profile ??= {};
        manifest.dsh.profile.bundles = [...(bundles ?? []), ...(bundles?.includes(DSH_NAME) ? [] : [DSH_NAME])];
        await copyFile(manifestPath, backup);
        const mode = await stat(manifestPath).then(info => info.mode & 0o777, () => 0o644);
        await writeAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, mode);
        changes.push(`在 ${manifestPath} 加入 ${DSH_NAME}（原文件备份为 ${basename(backup)}）`);
      }
      const result = await run(await which('pnpm'), ['--dir', profileDir, 'install'], installTimeoutMs);
      if (!result.ok) {
        if (needsEdit) await writeAtomic(manifestPath, original, await stat(manifestPath).then(info => info.mode & 0o777, () => 0o644));
        const failure = installFailure(result, `pnpm --dir ${profileDir} install`);
        if (needsEdit) failure.message += ' profile 已还原，DSH 不受影响。';
        throw failure;
      }
      output = tail(result.stdout || result.stderr);
      changes.push(`运行了 pnpm --dir ${profileDir} install`);
    }
    try {
      const electron = await dshElectronInstall(profileDir);
      if (electron) changes.push(electron);
    } catch (error) {
      if (error instanceof ControlError) error.extra = {...error.extra, changes};
      throw error;
    }
    return {ok: true, changes, output, message: '已装好。重新打开 DSH，进入对话后输入框旁会出现麦克风按钮，也可以输入 /live。',
      host: await dshStatus()};
  }

  async function configureCodex() {
    const status = await codexStatus();
    if (!status.configurable) {
      if (status.plugin.installed && status.plugin.configured && status.plugin.commands)
        return {ok: true, changes: [], message: 'Codex CLI 已经装好了 LiveCode。', host: status};
      throw new ControlError(409, 'not_configurable', status.reason ?? '现在没法一键配置 Codex CLI。');
    }
    const paths = codexPaths();
    const pnpm = await which('pnpm');
    const changes = [];
    const outputs = [];
    if (!status.plugin.commands) {
      // pnpm 11 dropped `link --global` without a parameter; `add --global <folder>` links the folder there.
      const major = Number((await run(pnpm, ['--version'])).stdout.trim().split('.')[0]) || 0;
      const args = major >= 11 ? ['add', '--global', paths.dir] : ['--dir', paths.dir, 'link', '--global'];
      const linked = await run(pnpm, args, installTimeoutMs);
      if (!linked.ok) {
        const failure = installFailure(linked, `pnpm ${args.slice(0, 2).join(' ')}`);
        if (/PNPM_HOME|pnpm setup|global bin/i.test(`${linked.stdout}\n${linked.stderr}`)) failure.extra.hint = PNPM_SETUP_HINT;
        throw failure;
      }
      outputs.push(linked.stdout || linked.stderr);
      changes.push(`运行了 pnpm ${args.join(' ')}（livecode-codex-host、livecode-codex-hook 指向这份仓库）`);
    }
    const added = await run(status.binary, ['plugin', 'marketplace', 'add', paths.plugin]);
    if (!added.ok && !/already/i.test(`${added.stdout}\n${added.stderr}`)) throw installFailure(added, 'codex plugin marketplace add');
    const plugin = await run(status.binary, ['plugin', 'add', CODEX_PLUGIN]);
    if (!plugin.ok && !/already/i.test(`${plugin.stdout}\n${plugin.stderr}`)) throw installFailure(plugin, `codex plugin add ${CODEX_PLUGIN}`);
    outputs.push(added.stdout || added.stderr, plugin.stdout || plugin.stderr);
    changes.push(`运行了 codex plugin marketplace add 和 codex plugin add ${CODEX_PLUGIN}`);
    const after = await codexStatus();
    const message = after.plugin.commands
      ? '已注册。启动 Codex CLI，打开 /hooks 审核并启用 LiveCode 的 7 个 hook，然后输入 $live start。'
      : '已注册，但 livecode-codex-host 不在当前 PATH 里：运行 pnpm setup 并新开终端，再启动 Codex CLI；然后在 /hooks 启用 LiveCode 的 7 个 hook。';
    return {ok: true, changes, output: tail(outputs.filter(Boolean).join('\n')), message, host: after};
  }

  // ------------------------------------------------------------ updates

  /** -1, 0 or 1 for two x.y.z versions; prerelease tags compare as text. */
  function compareVersions(a, b) {
    const parse = v => String(v).replace(/^v/, '').split(/[.+-]/);
    const [x, y] = [parse(a), parse(b)];
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const [p, q] = [x[i] ?? '0', y[i] ?? '0'];
      const [m, n] = [Number(p), Number(q)];
      const diff = Number.isFinite(m) && Number.isFinite(n) ? m - n : p.localeCompare(q);
      if (diff) return Math.sign(diff);
    }
    return 0;
  }

  async function latestVersion(npm, name) {
    if (!npm) return {latest: null, error: '没有在 PATH 里找到 npm。'};
    const result = await run(npm, ['view', name, 'version']);
    const output = `${result.stdout}\n${result.stderr}`;
    if (!result.ok) {
      return {latest: null, error: /E401|E403|ENEEDAUTH|E404|401 Unauthorized|404 Not Found/i.test(output)
        ? '查不到最新版本：' + NPMRC_HINT : '查不到最新版本（npm view 没有成功）。'};
    }
    return {latest: result.stdout.trim().split('\n').pop() || null};
  }

  async function repoState() {
    const git = await which('git');
    if (!git) return {head: null, error: '没有在 PATH 里找到 git。'};
    const at = args => run(git, ['-C', repoRoot, ...args]);
    const head = await at(['rev-parse', 'HEAD']);
    if (!head.ok) return {head: null, error: '这份 serve.mjs 不在 git 仓库里。'};
    const branch = (await at(['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim() || null;
    const remote = await at(['ls-remote', 'origin', 'refs/heads/main']);
    const sha = remote.ok ? remote.stdout.trim().split(/\s+/)[0] || null : null;
    const state = {path: repoRoot, head: head.stdout.trim().slice(0, 7), branch, remote: sha?.slice(0, 7) ?? null};
    if (!sha) return {...state, behind: null, error: '连不上远程仓库，没法检查更新。'};
    const known = (await at(['cat-file', '-e', `${sha}^{commit}`])).ok;
    const contains = known && (await at(['merge-base', '--is-ancestor', sha, 'HEAD'])).ok;
    return {...state, behind: !contains};
  }

  async function updates() {
    const npm = await which('npm');
    const [pi, claude, dsh, repo] = await Promise.all([piStatus(), claudeStatus(), dshStatus(), repoState()]);
    const candidates = [
      pi.plugin.installed && pi.plugin.route === 'npm' && {host: 'pi', name: 'Pi', package: '@amphionteam/livecode-pi', installed: pi.plugin.version},
      claude.plugin.installed && {host: 'claude', name: 'Claude Code', package: CLAUDE_PACKAGE, installed: claude.plugin.version},
      dsh.plugin.installed && dsh.plugin.route === 'npm' && {host: 'dsh', name: 'DSH', package: DSH_PACKAGE, installed: dsh.plugin.version},
    ].filter(Boolean);
    const packages = await Promise.all(candidates.map(async item => {
      const {latest, error} = await latestVersion(npm, item.package);
      const update = Boolean(latest && item.installed && compareVersions(latest, item.installed) > 0);
      return {...item, latest, update, ...(error ? {error} : {})};
    }));
    return {ok: true, repo, packages, source: [pi.plugin.route === 'source' && 'Pi', dsh.plugin.route === 'source' && 'DSH',
      'Codex CLI'].filter(Boolean)};
  }

  /** A command that exits 0 can still leave the old version (a range, a release-age rule): check what is installed now. */
  function checkUpdated(name, latest, after, result, command) {
    if (latest && after && compareVersions(after, latest) < 0)
      throw new ControlError(502, 'not_updated', `${command} 运行完了，但 ${name} 装的仍是 ${after}，最新是 ${latest}。`,
        {output: tail(`${result.stdout}\n${result.stderr}`)});
  }

  async function updateHost(id) {
    const npm = await which('npm');
    if (id === 'pi') {
      const status = await piStatus();
      if (!status.plugin.installed || status.plugin.route !== 'npm') throw new ControlError(409, 'not_configurable', 'Pi 没有装发布版的 LiveCode。');
      const {latest} = await latestVersion(npm, '@amphionteam/livecode-pi');
      const result = await run(status.binary, ['update', PI_PACKAGE], installTimeoutMs);
      if (!result.ok) throw installFailure(result, `pi update ${PI_PACKAGE}`);
      checkUpdated('Pi', latest, (await piStatus()).plugin.version, result, `pi update ${PI_PACKAGE}`);
      return {ok: true, changes: [`运行了 pi update ${PI_PACKAGE}`], output: tail(result.stdout || result.stderr),
        message: '已更新。重启 Pi 后生效。'};
    }
    if (id === 'claude') {
      const status = await claudeStatus();
      if (!status.plugin.installed) throw new ControlError(409, 'not_configurable', 'Claude Code 没有装 LiveCode。');
      const {latest} = await latestVersion(npm, CLAUDE_PACKAGE);
      const result = await run(npm, ['install', '-g', `${CLAUDE_PACKAGE}@latest`], installTimeoutMs);
      if (!result.ok) throw installFailure(result, `npm install -g ${CLAUDE_PACKAGE}@latest`);
      checkUpdated('Claude Code', latest, (await claudePackage(npm)).version, result, `npm install -g ${CLAUDE_PACKAGE}@latest`);
      return {ok: true, changes: [`运行了 npm install -g ${CLAUDE_PACKAGE}@latest`], output: tail(result.stdout || result.stderr),
        message: '已更新。重启 Claude Code 后生效。'};
    }
    const status = await dshStatus();
    if (!status.plugin.installed || status.plugin.route !== 'npm') throw new ControlError(409, 'not_configurable', 'DSH 没有装发布版的 LiveCode。');
    await requireDshQuit();
    // `pnpm update` stays inside the profile's range (^0.1.0 never reaches 0.2.0), so name the newest version's range.
    const {latest, error} = await latestVersion(npm, DSH_PACKAGE);
    if (!latest || !/^\d+\.\d+\.\d+[\w.+-]*$/.test(latest)) throw new ControlError(502, 'command_failed', error ?? '查不到最新版本。');
    const profileDir = dshProfileDir();
    const spec = `${DSH_NAME}@npm:${DSH_PACKAGE}@^${latest}`;
    const command = `pnpm --dir ${profileDir} add ${spec}`;
    const result = await run(await which('pnpm'), ['--dir', profileDir, 'add', spec], installTimeoutMs);
    if (!result.ok) throw installFailure(result, command);
    checkUpdated('DSH', latest, (await dshStatus()).plugin.version, result, command);
    const changes = [`运行了 ${command}`];
    try {
      const electron = await dshElectronInstall(profileDir);
      if (electron) changes.push(electron);
    } catch (failure) {
      if (failure instanceof ControlError) failure.extra = {...failure.extra, changes};
      throw failure;
    }
    return {ok: true, changes, output: tail(result.stdout || result.stderr),
      message: '已更新。重新打开 DSH 后生效。'};
  }

  async function exclusive(task) {
    if (busy) throw new ControlError(409, 'busy', '另一个配置还在进行，请稍候。');
    busy = true;
    try {
      return await task();
    } finally {
      busy = false;
    }
  }

  // ------------------------------------------------------------ routes

  async function route(request, pathname) {
    const {method} = request;
    if (pathname === '/control/session' && method === 'GET') return {ok: true, configPath, platform};
    if (pathname === '/control/config' && method === 'GET') return configView();
    if (pathname === '/control/config' && method === 'PUT') return exclusive(async () => saveConfig(await readBody(request)));
    if (pathname === '/control/models' && method === 'GET') return models();
    if (pathname === '/control/hosts' && method === 'GET') return hosts();
    if (pathname === '/control/hosts/pi/configure' && method === 'POST') return exclusive(configurePi);
    if (pathname === '/control/hosts/claude/configure' && method === 'POST') return exclusive(configureClaude);
    if (pathname === '/control/hosts/dsh/configure' && method === 'POST') return exclusive(configureDsh);
    if (pathname === '/control/hosts/codex/configure' && method === 'POST') return exclusive(configureCodex);
    if (pathname === '/control/updates' && method === 'GET') return updates();
    const update = /^\/control\/hosts\/(pi|claude|dsh)\/update$/.exec(pathname);
    if (update && method === 'POST') return exclusive(() => updateHost(update[1]));
    throw new ControlError(404, 'not_found', '没有这个接口。');
  }

  async function handle(request, response, pathname) {
    const refused = refuse(request);
    if (refused) {
      request.resume();
      return send(response, refused[0], {ok: false, error: refused[1], message: refused[2]});
    }
    try {
      send(response, 200, await route(request, pathname));
    } catch (error) {
      if (error instanceof ControlError)
        return send(response, error.status, {ok: false, error: error.code, message: error.message, ...error.extra});
      console.error(`control ${request.method} ${pathname}: ${redact(error?.message ?? error)}`);
      send(response, 500, {ok: false, error: 'internal', message: '本机出错了，详情见终端。'});
    }
  }

  return {token, configPath, handle};
}
