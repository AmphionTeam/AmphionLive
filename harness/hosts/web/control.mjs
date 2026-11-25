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
import {randomBytes, timingSafeEqual} from 'node:crypto';
import {constants} from 'node:fs';
import {access, chmod, lstat, mkdir, readFile, realpath, rename, stat, unlink, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename, delimiter, dirname, join, resolve} from 'node:path';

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
 * options: {port: number | () => number, modelUrl, token?, home?, env?, cwd?, platform?, timeoutMs?, installTimeoutMs?}
 * `home` and `env` exist for tests: nothing here reads the real home folder or PATH when they are given.
 */
export function createControl(options) {
  const token = options.token ?? randomBytes(24).toString('base64url');
  const home = options.home ?? homedir();
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const platform = options.platform ?? process.platform;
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

  function run(file, args, timeout = timeoutMs) {
    return new Promise(done => {
      execFile(file, args, {env: {...env, NO_COLOR: '1', CI: '1'}, cwd: home, timeout, maxBuffer: 4 * 1024 * 1024,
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
    if (!profile.file) return {...status, reason: `一键配置只支持 zsh 和 bash，当前 shell 是 ${basename(String(env.SHELL ?? '')) || '未知'}。`};
    if (profile.foreign) return {...status, reason: `${profile.file} 里已经自己设置了 CLAUDE_CODE_PLUGIN_DIRS，为免改坏不自动修改。`};
    status.configurable = !(pkg.installed && configured);
    return status;
  }

  async function dshStatus() {
    const profileDir = join(home, '.dsh', 'profiles', 'desktop');
    const manifest = await readJson(join(profileDir, 'package.json'));
    const dependency = manifest?.dependencies?.['livecode-dsh'] ?? null;
    const bundles = manifest?.dsh?.profile?.bundles;
    const bundled = Array.isArray(bundles) && bundles.includes('livecode-dsh');
    const installed = await readJson(join(profileDir, 'node_modules', 'livecode-dsh', 'package.json'));
    return {id: 'dsh', name: 'DSH', installed: Boolean(manifest), binary: null, version: null,
      profile: manifest ? join(profileDir, 'package.json') : null,
      plugin: {installed: Boolean(installed), version: installed?.version ?? null, source: dependency, configured: Boolean(dependency) && bundled},
      configurable: false, phase2: true,
      reason: manifest ? undefined : '没有找到 DSH 的 desktop profile：先启动一次 DSH 再完全退出。',
      manual: ['完全退出 DSH', '在 ~/.dsh/profiles/desktop/package.json 的 dependencies 加 "livecode-dsh": "npm:@amphionteam/livecode-dsh@^0.1.0"，并把 "livecode-dsh" 加进 dsh.profile.bundles',
        'pnpm --dir ~/.dsh/profiles/desktop install', '重新打开 DSH']};
  }

  async function codexStatus() {
    const bin = await which('codex');
    const status = {id: 'codex', name: 'Codex CLI', installed: Boolean(bin), binary: bin ?? null,
      version: await version(bin, text => text.trim().split('\n')[0].split(/\s+/).pop()),
      plugin: {installed: false, version: null, source: null, configured: false}, configurable: false, phase2: true,
      manual: ['Codex CLI 没有发布的包，需要从源码安装（docs/get-started/from-source.md#codex-cli）：',
        'pnpm --dir harness/hosts/codex-cli link --global', 'livecode-codex install', '在 Codex CLI 的 /hooks 里启用 LiveCode 的 7 个 hook']};
    if (!bin) return {...status, reason: '没有在 PATH 里找到 codex。'};
    const list = await run(bin, ['plugin', 'list']);
    const row = list.stdout.split('\n').find(line => /^livecode-codex@/.test(line.trim()));
    if (row) {
      const [, state, ver] = /^\S+\s+(.+?)\s{2,}(\S+)\s{2,}/.exec(row.trim()) ?? [];
      status.plugin = {installed: true, version: ver ?? null, source: 'livecode-codex@livecode', configured: /enabled/.test(state ?? '')};
    }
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
