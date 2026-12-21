/*
 * 本机配置: the local control API behind serve.mjs. A browser page cannot write files or run commands, so the page
 * served at /app/ asks this module, which only the person at this computer can reach:
 *
 *   GET  /control/session                   -> {ok, configPath, platform}            checks the token
 *   GET  /control/config                    -> {ok, path, exists, frontend, apiKey: {env, set}, invalid?}
 *   PUT  /control/config {frontend|null, apiKey?, language?}  writes ~/.config/amphionlive/config.json (and the key to .env;
 *                                           apiKey null removes it)
 *   GET, PUT /control/desktop-model        Desktop bridge registration. Key is write-only.
 *   PUT  /control/web-model {websocketUrl, apiKey?|null}  the AmphionLive server this page uses (private local settings).
 *                                           Local setup can also update the terminal hosts and their .env.
 *   POST /control/frontend {use: amphionlive|openai|chatgpt, settings?, apiKey?}  the terminal hosts' voice front end
 *   GET  /control/models                    -> {ok, targets: [{id, label, url, probed, reachable, ready, status, latencyMs}]}
 *   GET  /control/hosts                     -> {ok, hosts: [{id, name, installed, version, plugin, configurable, manual}]}
 *   POST /control/hosts/pi/configure        -> pi install npm:@amphionteam/amphionlive-pi
 *   POST /control/hosts/claude/configure    -> npm install -g @amphionteam/amphionlive-claude + CLAUDE_CODE_PLUGIN_DIRS
 *   POST /control/hosts/dsh/configure       -> merges amphionlive-dsh into the DSH profile (DSH quit), pnpm install, Electron
 *   POST /control/hosts/codex/configure     -> links this checkout's Codex plugin with pnpm (add/link --global), codex plugin add
 *   GET  /control/updates                   -> {ok, repo, packages: [{host, package, installed, latest, update}]}
 *   POST /control/hosts/<pi|claude|dsh>/update  updates the published AmphionLive package of that host to the newest version
 *   POST /control/hosts/pi/launch {folder?, signIn?, approveHere?} opens Pi in a new terminal window in that folder
 *                                           (else the home folder) with AMPHIONLIVE_AUTOSTART=start, so voice is on as Pi
 *                                           starts; with signIn, `login start`: Pi signs in to the account first and
 *                                           opens the page to approve its code, unless this page approves it
 *                                           (approveHere: it is signed in to that account)
 *   POST /control/audio-file {path}         -> {ok, type, size, data (base64)}: an audio file on this computer, named
 *                                           by its path (pasted into a call: its voice sample), at most 25 MB
 *   GET  /control/login                     -> {pending: {user_code, client_name, server, expires} | null,
 *                                               account: {server, saved, user} | null}: a /live login waiting for its code
 *                                               to be approved (login-pending.json), and who this computer is
 *                                               signed in as (account.json; never its token)
 *
 * GET /control/hosts also gives each host `details`: [{label, value}] for its row, read from the host's own settings
 * (the model Pi, Claude Code, Codex CLI and DSH run on) and the shared voice settings. Secrets are never read out.
 *
 * Every host (Pi, Claude Code, Codex CLI, DSH) reads the same user config at each voice start
 * (docs/reference/configuration.md), so a setting saved here applies to all of them.
 *
 * Security: serve.mjs listens on 127.0.0.1 only. /control/ checks Host and Origin and requires the per-launch
 * X-AmphionLive-Control token. The standalone host can allow a same-origin JSON PUT to save just the Web connection.
 * Commands run with execFile, fixed arguments and timeouts, never a shell;
 * the one exception is Launch, which writes a small script (every value single-quoted) for the terminal to run.
 * Nothing here logs request bodies or sends the saved key back.
 */
import {execFile} from 'node:child_process';
import {createRequire} from 'node:module';
import {randomBytes, timingSafeEqual} from 'node:crypto';
import {constants} from 'node:fs';
import {access, chmod, copyFile, lstat, mkdir, readFile, readdir, realpath, rename, stat, unlink, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename, delimiter, dirname, extname, isAbsolute, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {AsyncLocalStorage} from 'node:async_hooks';
import {
  DEFAULT_VOICE_FRONTEND, amphionLiveEnv, amphionLiveEnvNames, canonicalEnvName,
  configDirectories, explicitConfigPath, userSettingsFile,
} from '../../core/src/local-config.mjs';
import {matchLanguage, messages} from './i18n.js';
import API_TEXT from './locales/control-api.js';

export const CONTROL_HEADER = 'x-amphionlive-control';
const LEGACY_CONTROL_HEADER = 'x-livecode-control';
const AUDIO_TYPES = {'.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac', '.webm': 'audio/webm'};
const AUDIO_MAX_BYTES = 25 * 1024 * 1024;
/** The page's language (i18n.js); messages for that request are in it, English without one. */
export const LANGUAGE_HEADER = 'x-amphionlive-language';
const LEGACY_LANGUAGE_HEADER = 'x-livecode-language';
export function requestLanguageHeader(request) {
  return request.headers[LANGUAGE_HEADER] ?? request.headers[LEGACY_LANGUAGE_HEADER];
}
const requestLanguage = new AsyncLocalStorage();
const TEXT = {en: messages(API_TEXT, 'en'), 'zh-CN': messages(API_TEXT, 'zh-CN')};
const t = (key, params) => TEXT[requestLanguage.getStore() ?? 'en'](key, params);
/** What the page gets in place of a secret, and may send back to mean "keep the saved one". */
export const MASK = '••••••';
const BODY_LIMIT = 64 * 1024;
const KEYLESS = ['amphionlive-1', 'amphionlive-1-qa'];
// The page's AmphionLive server keeps its key under a name of its own, so an OpenAI Realtime key for the hosts
// (AMPHIONLIVE_REALTIME_API_KEY, their default) never takes its place.
const AMPHIONLIVE_KEY_ENV = 'AMPHIONLIVE_WEB_API_KEY';
const SECRET_PARAM = /token|key|secret|sig|auth|pass|credential/i;
const PI_PACKAGE = 'npm:@amphionteam/amphionlive-pi';
const CLAUDE_PACKAGE = '@amphionteam/amphionlive-claude';
const BLOCK_START = '# >>> AmphionLive (AmphionLive 本机配置) >>>';
const BLOCK_END = '# <<< AmphionLive <<<';
const DSH_NAME = 'amphionlive-dsh';
const DSH_PACKAGE = '@amphionteam/amphionlive-dsh';
const DSH_SPEC = `npm:${DSH_PACKAGE}@^1.0.0`;
/** Our dependency entry at any version range: the one-click install writes DSH_SPEC, an update raises the range. */
const isDshSpec = spec => typeof spec === 'string' && spec.startsWith(`npm:${DSH_PACKAGE}@`);
/** The DSH desktop app: "DeepSeek Harness" on macOS, its lower-case executable on Linux. */
const DSH_PROCESS = /DeepSeek Harness|deepseek-harness/i;
const CODEX_PLUGIN = 'amphionlive-codex@amphionlive';
/** The checkout this file belongs to (harness/hosts/web -> repository root). */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** The validator and .env helpers the hosts themselves use; absent until `pnpm build` has made dist/. */
let shared;
function sharedConfig() {
  shared ??= import('@amphionlive/provider-realtime/config')
    .then(config => typeof config.validateAmphionLiveConfig === 'function' ? config : undefined)
    .catch(() => undefined);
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
export async function writeAtomic(path, text, mode, {followLinks = true} = {}) {
  let target = path;
  const info = await lstat(path).catch(() => undefined);
  if (info?.isSymbolicLink()) {
    if (!followLinks) throw new ControlError(409, 'private_file', 'Check Desktop settings file permissions.');
    target = await realpath(path);
  }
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
 * options: {port: number | () => number, modelUrl, pageModel?, webModelEdit?, token?, home?, env?, cwd?, platform?, repoRoot?, timeoutMs?,
 *   installTimeoutMs?}. pageModel: () => Promise<{url, key, source}>, the model server serve.mjs talks to now (modelUrl
 *   is the fixed one otherwise).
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
  const explicit = explicitConfigPath(cwd, env);
  const configPath = explicit ?? userSettingsFile('config.json', home, env);
  const configDirs = configDirectories(home, env);
  const envPath = join(configDirs[0], '.env');
  const envFiles = [...new Set([configDirs[0], dirname(configPath), ...configDirs.slice(1)])]
    .map(directory => join(directory, '.env'));
  // The AmphionLive server this page talks to, kept apart from the hosts' front end (config.json allows no other
  // section), so the hosts can use OpenAI Realtime or ChatGPT voice while the page keeps AmphionLive.
  const webModelPath = explicit ? join(dirname(explicit), 'web.json') : userSettingsFile('web.json', home, env);
  const browserModelPath = join(dirname(webModelPath), '.web-connection.json');
  const desktopPath = join(explicit ? dirname(explicit) : configDirs[0], '.desktop-connection.json');
  const languagePath = join(dirname(desktopPath), '.desktop-language.json');
  const desktopDefault = () => {
    const model = env.AMPHIONLIVE_DESKTOP_MODEL;
    const endpoint = env.AMPHIONLIVE_DESKTOP_ENDPOINT;
    if (!['AmphionLive-VoiceControl-9B', 'AmphionLive-1.0'].includes(model) || typeof endpoint !== 'string' ||
        !/^ws:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/v1\/voice-control$/.test(endpoint) || !URL.canParse(endpoint))
      return {ok: true, configured: false};
    return {ok: true, configured: true, model, endpoint, temporary: true};
  };
  let busy = false;

  const controlToken = request => request.headers[CONTROL_HEADER] ?? request.headers[LEGACY_CONTROL_HEADER];

  // ------------------------------------------------------------ request gate

  function refuse(request, webOnly = false) {
    const host = String(request.headers.host ?? '').toLowerCase();
    if (host !== `127.0.0.1:${port()}` && host !== `localhost:${port()}`)
      return [403, 'bad_host', t('api.badHost')];
    const origin = request.headers.origin;
    if (origin !== undefined && origin !== `http://${host}`) return [403, 'bad_origin', t('api.badOrigin')];
    if (!['GET', 'HEAD'].includes(request.method) && origin === undefined)
      return [403, 'bad_origin', t('api.noOrigin')];
    const site = request.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin' && site !== 'none') return [403, 'bad_origin', t('api.badOrigin')];
    if (!webOnly && !sameToken(controlToken(request), token))
      return [401, 'bad_token', t('api.badToken')];
    if (['PUT', 'POST'].includes(request.method) && !String(request.headers['content-type'] ?? '').startsWith('application/json'))
      return [415, 'bad_type', t('api.badType')];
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
          fail(new ControlError(413, 'too_large', t('api.tooLarge')));
          request.destroy();
        } else chunks.push(chunk);
      });
      request.on('end', () => {
        if (!size) return done({});
        try {
          done(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          fail(new ControlError(400, 'bad_json', t('api.badJson')));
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

  function run(file, args, timeout = timeoutMs, extraEnv = {}, directory = home) {
    return new Promise(done => {
      execFile(file, args, {env: {...env, NO_COLOR: '1', CI: '1', GIT_TERMINAL_PROMPT: '0', ...extraEnv}, cwd: directory, timeout, maxBuffer: 4 * 1024 * 1024,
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
      return {exists: true, config: {}, invalid: `Cannot read the AmphionLive configuration (JSON): ${configPath}`};
    }
    const lib = await sharedConfig();
    try {
      lib?.validateAmphionLiveConfig(config);
    } catch (error) {
      return {exists: true, config: {}, invalid: error.message};
    }
    return {exists: true, config};
  }

  async function envFileValue(name, files) {
    const names = amphionLiveEnvNames(name);
    for (const file of files) {
      const text = await readFile(file, 'utf8').catch(() => '');
      const settings = new Map();
      for (const line of text.split('\n')) {
        const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
        if (match && names.includes(match[1]) && !settings.has(match[1]))
          settings.set(match[1], match[2].trim());
      }
      for (const alias of names) {
        const value = settings.get(alias);
        if (value !== undefined)
          return /^(["']).*\1$/.test(value) ? value.slice(1, -1) : value.replace(/\s+#.*$/, '').trim();
      }
    }
  }

  /** The shell takes precedence over saved values, including credentials in the old config directory. */
  async function envValue(name) {
    if (!name) return '';
    return amphionLiveEnv(name, env)?.trim() ?? await envFileValue(name, envFiles) ?? '';
  }

  async function readWebModel() {
    const settings = await readJson(webModelPath);
    return settings?.browserConnection === true ? (await readJson(browserModelPath))?.model : settings?.model;
  }

  /**
   * The AmphionLive front end saved here, which the page follows too when serve.mjs has no --model: its address and
   * key (a hosted server such as FourHz takes one). Undefined for none, or another kind of front end.
   */
  async function savedModel() {
    const web = await readWebModel();
    if (typeof web?.websocketUrl === 'string') {
      const key = typeof web.apiKey === 'string' ? web.apiKey : await envValue(web.apiKeyEnv ?? AMPHIONLIVE_KEY_ENV);
      return {url: web.websocketUrl, key, source: 'web.json'};
    }
    const {config} = await readConfig();
    const frontend = config.frontend;
    if (!frontend?.websocketUrl || !KEYLESS.includes(frontend.provider ?? '')) return undefined;
    return {url: frontend.websocketUrl, key: await envValue(frontend.apiKeyEnv ?? 'AMPHIONLIVE_REALTIME_API_KEY'),
      source: 'config.json frontend.websocketUrl'};
  }

  async function keyState(frontend) {
    const name = canonicalEnvName(frontend?.apiKeyEnv ?? 'AMPHIONLIVE_REALTIME_API_KEY');
    const set = Boolean(await envValue(name));
    return {env: name, set, needed: Boolean(frontend) && !KEYLESS.includes(frontend.provider ?? '')};
  }

  // The Web control API uses null for the ChatGPT login card.
  function hostFrontend(config) {
    return config.frontend?.provider === 'codex' ? null : config.frontend ?? DEFAULT_VOICE_FRONTEND;
  }

  async function configView() {
    const lib = await sharedConfig();
    const {exists, config, invalid} = await readConfig();
    const active = hostFrontend(config);
    const frontend = active
      ? Object.fromEntries(Object.entries(active).map(([k, v]) =>
        [k, k === 'websocketUrl' || k === 'baseUrl' ? maskUrl(v) : v]))
      : null;
    const codexLogin = await stat(join(env.CODEX_HOME || join(home, '.codex'), 'auth.json')).then(() => true, () => false);
    return {ok: true, path: configPath, exists, editable: Boolean(lib) && !invalid, built: Boolean(lib),
      ...(invalid ? {invalid} : {}), frontend, apiKey: await keyState(active), language: config.language ?? 'auto',
      codexLogin, other: Object.keys(config).filter(key => key !== 'frontend' && key !== 'language')};
  }

  /** A key as the .env holds it: one line, no quotes (the hosts' reader would keep them). */
  function checkKey(value) {
    if (/[\r\n"']/.test(value)) throw new ControlError(400, 'invalid', t('api.keyNewline'));
  }

  /** Sets a variable in the private .env file, replacing an earlier line of it. */
  async function setEnvValue(path, name, value) {
    checkKey(value);
    await removeEnvVariable(path, name);
    const text = await readFile(path, 'utf8').catch(() => '');
    await mkdir(dirname(path), {recursive: true, mode: 0o700});
    await writeAtomic(path, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${name}=${value}\n`, 0o600);
  }

  async function clearEnvValue(name) {
    const aliases = amphionLiveEnvNames(name);
    // An explicit empty entry keeps a saved legacy key from being used with a new endpoint.
    if (await envFileValue(name, envFiles.slice(1))) {
      await setEnvValue(envPath, aliases[0], '');
    } else {
      for (const alias of aliases) await removeEnvVariable(envPath, alias);
    }
  }

  // Desktop is its own protocol. Never copy a web/plugin key to the Desktop
  // transport or an existing Desktop key to a different endpoint or model.
  function desktopRegistration(value) {
    if (!value || !['AmphionLive-VoiceControl-9B', 'AmphionLive-1.0'].includes(value.model)
        || typeof value.endpoint !== 'string' || typeof value.apiKey !== 'string'
        || !/^[!-~]{24,256}$/.test(value.apiKey)) return null;
    const match = /^ws:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/v1\/voice-control$/.exec(value.endpoint);
    if (!match || Number(match[1]) > 65535) return null;
    return {model: value.model, endpoint: value.endpoint, apiKey: value.apiKey};
  }

  async function desktopFile(path) {
    const info = await lstat(path).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (info && (!info.isFile() || info.size > 4096 || (platform !== 'win32' &&
        ((info.mode & 0o077) !== 0 || info.uid !== process.getuid()))))
      throw new ControlError(409, 'private_file', 'Check Desktop settings file permissions.');
    return info;
  }

  async function desktopModel(body, save = false) {
    const info = await desktopFile(desktopPath);
    const prior = info && desktopRegistration(await readJson(desktopPath));
    let registration = prior;
    if (save) {
      if (body?.reset === true && Object.keys(body).length === 1) {
        if (info) await unlink(desktopPath);
        return desktopDefault();
      }
      if (!body || Object.keys(body).some(key => !['model', 'endpoint', 'apiKey'].includes(key)))
        throw new ControlError(400, 'bad_body', t('api.badBody'));
      const keep = prior && body.model === prior.model && body.endpoint === prior.endpoint && body.apiKey === undefined;
      registration = desktopRegistration({...body, apiKey: keep ? prior.apiKey : body.apiKey});
      if (!registration) throw new ControlError(400, 'invalid', 'Check the local Desktop model, endpoint and connection key.');
      await writeAtomic(desktopPath, JSON.stringify(registration) + '\n', 0o600, {followLinks: false});
    }
    return registration ? {ok: true, configured: true, model: registration.model, endpoint: registration.endpoint}
      : desktopDefault();
  }

  async function writeWebModel(url, webKey) {
    if (webKey === undefined) {
      const model = {websocketUrl: url, apiKeyEnv: AMPHIONLIVE_KEY_ENV};
      return writeAtomic(webModelPath, `${JSON.stringify({model}, null, 2)}\n`, 0o600);
    }
    // Keep the endpoint and key in one atomic record. The local app excludes dotfiles from its static files.
    const model = {websocketUrl: url, apiKeyEnv: '', ...(webKey ? {apiKey: webKey} : {})};
    await writeAtomic(browserModelPath, `${JSON.stringify({model}, null, 2)}\n`, 0o600);
    if ((await readJson(webModelPath))?.browserConnection !== true)
      await writeAtomic(webModelPath, '{"browserConnection":true}\n', 0o600);
  }

  /**
   * The page's AmphionLive server ({url, keyEnv}): web.json, written the first time from the hosts' AmphionLive front
   * end, its key moved to its own name. Undefined when neither names one.
   */
  async function keepWebModel() {
    const saved = await readWebModel();
    if (typeof saved?.websocketUrl === 'string') {
      const webKey = typeof saved.apiKey === 'string' ? saved.apiKey : undefined;
      return {url: saved.websocketUrl, keyEnv: webKey ? AMPHIONLIVE_KEY_ENV : saved.apiKeyEnv ?? AMPHIONLIVE_KEY_ENV, webKey};
    }
    const {config} = await readConfig();
    const frontend = config.frontend;
    if (!frontend?.websocketUrl || !KEYLESS.includes(frontend.provider ?? '')) return undefined;
    const oldEnv = frontend.apiKeyEnv ?? 'AMPHIONLIVE_REALTIME_API_KEY';
    const key = await envValue(oldEnv);
    if (key && oldEnv !== AMPHIONLIVE_KEY_ENV) {
      await setEnvValue(envPath, AMPHIONLIVE_KEY_ENV, key);
      await removeEnvVariable(envPath, oldEnv);
      if (config.frontend) await writeConfigFile({...config, frontend: {...frontend, apiKeyEnv: AMPHIONLIVE_KEY_ENV}});
    }
    await writeWebModel(frontend.websocketUrl);
    return {url: frontend.websocketUrl, keyEnv: AMPHIONLIVE_KEY_ENV};
  }

  async function writeConfigFile(config) {
    await writeAtomic(configPath, `${JSON.stringify(config, null, 2)}\n`, 0o600);
  }

  async function saveWebModel(body, webOnly) {
    if (options.webModelEdit === false) throw new ControlError(409, 'fixed_model', t('api.fixedWebModel'));
    const current = await savedModel();
    const input = typeof body?.websocketUrl === 'string' ? body.websocketUrl.trim() : '';
    const address = maskUrl(current?.url) === input ? current.url : input;
    const target = URL.parse(address);
    if (!/^wss?:\/\/\S+$/.test(address) || !target || target.username || target.password || target.hash || address.includes(MASK))
      throw new ControlError(400, 'invalid', t('api.badUrl'));
    const url = address;
    const sameEndpoint = URL.parse(current?.url ?? '')?.href === target.href;
    const typed = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    const apiKey = typed || (sameEndpoint && body.apiKey !== null ? current.key : '');
    if (apiKey) checkKey(apiKey);
    if (webOnly) {
      if (!sameEndpoint || typed || body.apiKey === null) await writeWebModel(url, apiKey);
      return {ok: true, model: {url: maskUrl(url), key: Boolean(apiKey)}};
    }
    await keepWebModel();
    if (apiKey) await setEnvValue(envPath, AMPHIONLIVE_KEY_ENV, apiKey);
    else await clearEnvValue(AMPHIONLIVE_KEY_ENV);
    const browserConnection = (await readJson(webModelPath))?.browserConnection === true;
    await writeWebModel(url, browserConnection ? apiKey : undefined);
    const {config, invalid} = await readConfig();
    if (!invalid && KEYLESS.includes(hostFrontend(config)?.provider ?? ''))
      await writeConfigFile({...config, frontend: {...hostFrontend(config), websocketUrl: url, apiKeyEnv: AMPHIONLIVE_KEY_ENV}});
    return {ok: true, model: {url: maskUrl(url), key: Boolean(await envValue(AMPHIONLIVE_KEY_ENV))}};
  }

  /**
   * POST /control/frontend: the voice front end the terminal hosts use. amphionlive: the page's own server, delegating
   * (a coding host always does; voice Q&A is this page's), with the hosts' voice and prompt language ('' for the
   * server's); openai: OpenAI Realtime (baseUrl, model, voice; its key in AMPHIONLIVE_REALTIME_API_KEY); chatgpt: ChatGPT
   * voice with the Codex CLI sign-in. The page keeps AmphionLive
   * either way, and a setting left out keeps its saved value.
   */
  async function useFrontend(body) {
    const lib = await sharedConfig();
    if (!lib) throw new ControlError(503, 'not_built', t('api.notBuilt'));
    const use = body?.use;
    if (!['amphionlive', 'openai', 'chatgpt'].includes(use)) throw new ControlError(400, 'bad_body', t('api.badBody'));
    const page = await keepWebModel();
    const current = await readConfig();
    if (current.invalid)
      throw new ControlError(409, 'invalid_existing', t('api.invalidExisting', {reason: current.invalid}));
    const before = current.config.frontend ?? {};
    const next = {...current.config};
    const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    if (apiKey) checkKey(apiKey);
    const settings = body.settings && typeof body.settings === 'object' ? body.settings : {};
    if (use === 'amphionlive') {
      if (!page) throw new ControlError(409, 'no_model', t('api.noPageModel'));
      const own = KEYLESS.includes(before.provider ?? '');
      const frontend = {provider: 'amphionlive-1', websocketUrl: page.url, apiKeyEnv: page.keyEnv};
      for (const key of ['voice', 'promptLanguage']) {
        const value = typeof settings[key] === 'string' ? settings[key].trim() : undefined;
        if (value) frontend[key] = value;
        else if (value === undefined && own && before[key]) frontend[key] = before[key];
      }
      next.frontend = frontend;
    } else if (use === 'openai') {
      const frontend = {provider: 'openai-realtime'};
      for (const key of ['baseUrl', 'model', 'voice']) {
        const value = typeof settings[key] === 'string' ? settings[key].trim() : '';
        if (value) frontend[key] = value;
        else if (before.provider === 'openai-realtime' && before[key]) frontend[key] = before[key];
      }
      if (!apiKey && !(await envValue('AMPHIONLIVE_REALTIME_API_KEY')))
        throw new ControlError(400, 'key_required', t('api.openaiKeyRequired'));
      next.frontend = frontend;
    } else next.frontend = {provider: 'codex'};
    try {
      lib.validateAmphionLiveConfig(next);
      if (next.frontend) lib.resolveFrontendConfig(next, {}, {}, false);
    } catch (error) {
      throw new ControlError(400, 'invalid', error.message);
    }
    if (use === 'amphionlive' && page.webKey) await setEnvValue(envPath, AMPHIONLIVE_KEY_ENV, page.webKey);
    await writeConfigFile(next);
    if (apiKey) await setEnvValue(envPath, 'AMPHIONLIVE_REALTIME_API_KEY', apiKey);
    return configView();
  }

  async function saveConfig(body) {
    const lib = await sharedConfig();
    if (!lib) throw new ControlError(503, 'not_built', t('api.notBuilt'));
    const current = await readConfig();
    if (current.invalid)
      throw new ControlError(409, 'invalid_existing', t('api.invalidExisting', {reason: current.invalid}));
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new ControlError(400, 'bad_body', t('api.badBody'));
    const next = {...current.config};
    if (body.frontend === null) next.frontend = {provider: 'codex'};
    else if (body.frontend !== undefined) {
      if (typeof body.frontend !== 'object' || Array.isArray(body.frontend)) throw new ControlError(400, 'bad_body', t('api.frontendObject'));
      const saved = current.config.frontend ?? {};
      const frontend = {};
      for (const [key, raw] of Object.entries(body.frontend)) {
        if (raw === null || raw === '') continue;
        let value = typeof raw === 'string' ? raw.trim() : raw;
        if (key === 'websocketUrl' || key === 'baseUrl') value = unmaskUrl(value, saved[key]);
        if (typeof value === 'string' && value.includes(MASK))
          throw new ControlError(400, 'masked_value', t('api.maskedValue', {key}));
        if (value !== '') frontend[key] = value;
      }
      next.frontend = frontend;
    }
    if (body.language === 'auto' || body.language === null) delete next.language;
    else if (body.language !== undefined) next.language = body.language;
    try {
      lib.validateAmphionLiveConfig(next);
      if (next.frontend) lib.resolveFrontendConfig(next, {}, {}, false);
    } catch (error) {
      throw new ControlError(400, 'invalid', error.message);
    }
    let apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    if (apiKey === MASK) apiKey = '';
    if (apiKey && /[\r\n]/.test(apiKey)) throw new ControlError(400, 'invalid', t('api.keyNewline'));
    await writeAtomic(configPath, `${JSON.stringify(next, null, 2)}\n`, 0o600);
    const keyName = canonicalEnvName(next.frontend?.apiKeyEnv ?? 'AMPHIONLIVE_REALTIME_API_KEY');
    if (apiKey) lib.setEnvVariable(envPath, keyName, apiKey);
    else if (body.apiKey === null) await clearEnvValue(keyName);
    return configView();
  }

  /** Drops a variable (the saved key) from the private .env file, keeping the other lines. */
  async function removeEnvVariable(path, name) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return;
    const text = await readFile(path, 'utf8').catch(() => undefined);
    if (text === undefined) return;
    const kept = text.split('\n').filter(line => !new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`).test(line));
    await writeAtomic(path, kept.join('\n'), 0o600);
  }

  // ------------------------------------------------------------ model serving

  async function probe(url, key) {
    let target;
    try {
      target = new URL('/healthz', url);
    } catch {
      return {probed: false, reachable: false, ready: false, error: t('api.badUrl')};
    }
    if (target.protocol === 'ws:') target.protocol = 'http:';
    else if (target.protocol === 'wss:') target.protocol = 'https:';
    if (!['http:', 'https:'].includes(target.protocol)) return {probed: false, reachable: false, ready: false, error: t('api.badUrl')};
    const started = performance.now();
    try {
      const response = await fetch(target, {redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(4000),
        headers: key ? {authorization: `Bearer ${key}`} : {}});
      await response.arrayBuffer().catch(() => undefined);
      const latencyMs = Math.round(performance.now() - started);
      return {probed: true, reachable: true, ready: response.status === 200, status: response.status, latencyMs};
    } catch (error) {
      return {probed: true, reachable: false, ready: false, latencyMs: null,
        error: error?.name === 'TimeoutError' ? t('api.timeout4s') : t('api.unreachable')};
    }
  }

  async function models() {
    const {config} = await readConfig();
    const frontend = hostFrontend(config);
    const targets = [];
    const page = options.pageModel ? await options.pageModel()
      : options.modelUrl ? {url: options.modelUrl, source: 'serve.mjs --model'} : undefined;
    if (page) targets.push({id: 'web', label: t('api.webModel'), source: page.source, url: page.url, key: page.key});
    if (!frontend) {
      targets.push({id: 'frontend', label: t('api.pluginModel'), source: t('api.noFrontend'), url: null,
        note: t('api.chatgptNote')});
    } else if (KEYLESS.includes(frontend.provider ?? '')) {
      if (frontend.websocketUrl && frontend.websocketUrl !== page?.url)
        targets.push({id: 'frontend', label: t('api.pluginModel'), source: 'config.json frontend.websocketUrl', url: frontend.websocketUrl,
          key: await envValue(frontend.apiKeyEnv ?? 'AMPHIONLIVE_REALTIME_API_KEY')});
      else if (frontend.websocketUrl) targets[0].source += t('api.alsoPlugin');
      else targets.push({id: 'frontend', label: t('api.pluginModel'), source: 'config.json', url: null, note: t('api.amphionLiveNeedsUrl')});
    } else {
      targets.push({id: 'frontend', label: t('api.pluginModel'), source: t('api.configProtocol', {protocol: frontend.protocol ?? 'openai-realtime'}),
        url: frontend.websocketUrl ?? frontend.baseUrl ?? null, note: t('api.cloudNote')});
    }
    return {ok: true, targets: await Promise.all(targets.map(async ({key, ...target}) => {
      const masked = {...target, url: target.url ? maskUrl(target.url) : null};
      if (!target.url || target.note) return {...masked, probed: false};
      return {...masked, ...(await probe(target.url, key))};
    }))};
  }

  // ------------------------------------------------------------ hosts

  async function piStatus() {
    const bin = await which('pi');
    const status = {id: 'pi', name: 'Pi', installed: Boolean(bin), binary: bin ?? null, version: await version(bin),
      plugin: {installed: false, version: null, source: null}, configurable: false,
      manual: [`pi install ${PI_PACKAGE}`, t('api.piManualRestart')]};
    if (!bin) return {...status, reason: t('api.notOnPath', {name: 'pi'})};
    const list = await run(bin, ['list']);
    if (!list.ok) return {...status, reason: t('api.piListFailed')};
    const lines = list.stdout.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const source = /^ {2}(\S.*)$/.exec(lines[i])?.[1]?.trim();
      if (!source) continue;
      const path = /^ {4}(\S.*)$/.exec(lines[i + 1] ?? '')?.[1]?.trim();
      const manifest = path ? await readJson(join(path, 'package.json')) : undefined;
      const named = /amphionlive-pi|host-pi|adapter-pi/.test(manifest?.name ?? '');
      if (named || /amphionlive-pi|hosts\/pi|adapter-pi/.test(source)) {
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
    const alias = /--plugin-dir[^\n]*(?:amphionlive|livecode)/i.test(rest);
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
        t('api.claudeManualProfile'), `export CLAUDE_CODE_PLUGIN_DIRS="$(npm root -g)/${CLAUDE_PACKAGE}"`]};
    if (!bin) return {...status, reason: t('api.notOnPath', {name: 'claude'})};
    if (!npm) return {...status, reason: t('api.notOnPath', {name: 'npm'})};
    if (pkg.redacted) return {...status, reason: t('api.npmRedacted')};
    if (!profile.file) return {...status, reason: t('api.unsupportedShell', {shell: basename(String(env.SHELL ?? '')) || t('api.unknown')})};
    if (profile.foreign) return {...status, reason: t('api.foreignProfile', {file: profile.file})};
    status.configurable = !(pkg.installed && configured);
    return status;
  }

  // ------------------------------------------------------------ DSH

  /**
   * The DSH home: $DSH_HOME, else ~/.dsh, as DSH resolves it (and harness/hosts/dsh/src/dsh-home.ts). An app built
   * on DSH may set its own; run this page with that DSH_HOME to install into its profile.
   */
  function dshHome() {
    const configured = env.DSH_HOME;
    const value = configured !== undefined && configured.trim() ? configured : join(home, '.dsh');
    if (value === '~') return home;
    if (value.startsWith('~/') || value.startsWith('~\\')) return join(home, value.slice(2));
    return resolve(cwd, value);
  }

  /** A folder as a command word: ~/... where that needs no quoting, else quoted in full. */
  function shellPath(file) {
    const under = file.startsWith(`${home}/`) ? file.slice(home.length + 1) : null;
    return under !== null && /^[\w./-]+$/.test(under) ? `~/${under}` : quoteForShell(file);
  }

  function dshProfileDir() {
    return join(dshHome(), 'profiles', 'desktop');
  }

  /** true, false, or null when the process list cannot be read. */
  async function dshRunning() {
    const ps = await which('ps');
    if (!ps) return null;
    const result = await run(ps, ['-axo', 'command=']);
    if (!result.ok) return null;
    return result.stdout.split('\n').some(line => DSH_PROCESS.test(line));
  }

  /** The Electron installer next to the installed amphionlive-dsh, and whether its runtime is already there. */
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
      manual: [t('api.dshManualQuit'), t('api.dshManualEdit', {name: DSH_NAME, spec: DSH_SPEC, file: manifestPath.startsWith(`${home}/`) ? `~${manifestPath.slice(home.length)}` : manifestPath}),
        `pnpm --dir ${shellPath(profileDir)} install`, t('api.dshManualReopen')]};
    if (!manifest) return {...status, reason: t('api.dshNoProfile')};
    if (handMade) return {...status, reason: t('api.dshHandMade', {name: DSH_NAME, spec: dependency})};
    if (status.plugin.installed && status.plugin.configured && status.plugin.electron) return status;
    if (!(await which('pnpm'))) return {...status, reason: t('api.notOnPath', {name: 'pnpm'})};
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
    const commands = Boolean(await which('amphionlive-codex-host')) && Boolean(await which('amphionlive-codex-hook'));
    const status = {id: 'codex', name: 'Codex CLI', installed: Boolean(bin), binary: bin ?? null,
      version: await version(bin, text => text.trim().split('\n')[0].split(/\s+/).pop()),
      plugin: {installed: false, version: null, source: null, configured: false, commands, route: 'source'},
      configurable: false,
      manual: [t('api.codexManualSource'),
        'pnpm --dir harness/hosts/codex-cli link --global', t('api.codexManualPnpm11'), 'pnpm add --global ./harness/hosts/codex-cli', 'amphionlive-codex install',
        t('api.codexManualHooks')]};
    if (!bin) return {...status, reason: t('api.notOnPath', {name: 'codex'})};
    // Only AmphionLive's marketplace: listing every one also asks Codex's online catalog, which can hang for seconds.
    const list = await run(bin, ['plugin', 'list', '-m', CODEX_PLUGIN.split('@')[1]]);
    const row = list.stdout.split('\n').find(line => line.trim().startsWith(`${CODEX_PLUGIN} `) || line.trim().startsWith(`${CODEX_PLUGIN}\t`));
    if (row) {
      const [, state, ver] = /^\S+\s+(.+?)\s{2,}(\S+)(?:\s{2,}|$)/.exec(row.trim()) ?? [];
      status.plugin = {...status.plugin, installed: /installed/i.test(state ?? row) && !/not installed/i.test(state ?? row),
        version: ver ?? null, source: CODEX_PLUGIN, configured: /enabled/i.test(state ?? '') && !/disabled/i.test(state ?? '')};
    }
    if (status.plugin.installed && status.plugin.configured && commands) return status;
    if (!built) return {...status, reason: t('api.codexNotBuilt')};
    if (!(await which('pnpm'))) return {...status, reason: t('api.notOnPath', {name: 'pnpm'})};
    status.configurable = true;
    return status;
  }

  /** The model a host's coding agent runs on, from its own settings: {model, provider?, effort?, file}. */
  async function hostModel(id) {
    const shown = file => file.startsWith(home) ? `~${file.slice(home.length)}` : file;
    if (id === 'pi') {
      const file = join(env.PI_CODING_AGENT_DIR || join(home, '.pi', 'agent'), 'settings.json');
      const settings = await readJson(file);
      return {model: settings?.defaultModel ?? null, provider: settings?.defaultProvider ?? null, file: shown(file)};
    }
    if (id === 'claude') {
      const file = join(env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'settings.json');
      return {model: (await readJson(file))?.model ?? null, file: shown(file)};
    }
    if (id === 'codex') {
      const file = join(env.CODEX_HOME || join(home, '.codex'), 'config.toml');
      const text = await readFile(file, 'utf8').catch(() => '');
      // Top-level keys only: everything before the first [table].
      const top = text.split(/^\s*\[/m)[0];
      const key = name => new RegExp(`^\\s*${name}\\s*=\\s*"([^"]*)"`, 'm').exec(top)?.[1] ?? null;
      return {model: key('model'), provider: key('model_provider'), effort: key('model_reasoning_effort'), file: shown(file)};
    }
    if (id === 'dsh') {
      const file = join(dshHome(), 'cordis.patch.yml');
      const text = await readFile(file, 'utf8').catch(() => '');
      // The agent-default-model entry: its model (and provider) lines, up to the next "- id:" entry.
      const block = /-\s*id:\s*agent-default-model\b([\s\S]*?)(?:\n\s*-\s*id:|$)/.exec(text)?.[1] ?? '';
      const field = name => new RegExp(`^\\s*${name}:\\s*["']?([^"'\\n#]+?)["']?\\s*$`, 'm').exec(block)?.[1] ?? null;
      return {model: field('model'), provider: field('provider'), file: shown(file)};
    }
    return {model: null, file: null};
  }

  /** The voice model every host reads (the shared frontend), as one line. */
  async function voiceLine() {
    const {config} = await readConfig();
    const frontend = hostFrontend(config);
    if (!frontend) return t('api.voiceChatgpt');
    const where = frontend.websocketUrl ?? frontend.baseUrl;
    return [frontend.provider ?? 'openai-realtime', frontend.model, where ? maskUrl(where) : null].filter(Boolean).join(' · ');
  }

  /** A host row's details: what runs, which AmphionLive plugin, which model does the work, which voice model listens. */
  async function withDetails(status, voice) {
    const shown = file => file && file.startsWith(home) ? `~${file.slice(home.length)}` : file;
    const model = await hostModel(status.id);
    const rows = [];
    if (status.binary) rows.push({label: t('api.detailProgram'), value: shown(status.binary), mono: true});
    if (status.version) rows.push({label: t('api.detailVersion'), value: status.version});
    if (status.plugin?.installed) {
      rows.push({label: 'AmphionLive', value: [status.plugin.version, status.plugin.route === 'npm' ? t('api.detailPublished')
        : status.plugin.route === 'source' ? t('api.detailSource') : null].filter(Boolean).join(' · ') || t('api.detailInstalled')});
      if (status.plugin.source) rows.push({label: t('api.detailPluginFrom'), value: shown(status.plugin.source), mono: true});
    }
    rows.push({label: t('api.detailModel'), value: model.model
      ? [model.model, model.provider && t('api.detailProvider', {provider: model.provider}), model.effort && t('api.detailEffort', {effort: model.effort})]
        .filter(Boolean).join(' · ')
      : t('api.detailModelDefault', {name: status.name})});
    if (model.file) rows.push({label: t('api.detailModelFile'), value: model.file, mono: true});
    rows.push({label: t('api.detailVoice'), value: voice});
    if (status.id === 'dsh') rows.push({label: t('api.detailProfile'), value: shown(dshProfileDir()), mono: true});
    return {...status, details: rows, launchable: status.id === 'pi' && status.installed && Boolean(status.plugin?.installed)};
  }

  async function hosts() {
    const voice = await voiceLine();
    const all = await Promise.all([piStatus(), claudeStatus(), dshStatus(), codexStatus()]);
    return {ok: true, hosts: await Promise.all(all.map(status => withDetails(status, voice)))};
  }

  /** A folder to launch in: the one asked for (absolute, or ~/...), else the home folder. */
  async function launchFolder(asked) {
    const raw = typeof asked === 'string' ? asked.trim() : '';
    const wanted = !raw ? home : raw === '~' ? home : raw.startsWith('~/') ? join(home, raw.slice(2)) : raw;
    if (!wanted.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(wanted)) throw new ControlError(400, 'bad_folder', t('api.folderAbsolute'));
    const real = await realpath(wanted).catch(() => undefined);
    const info = real ? await stat(real).catch(() => undefined) : undefined;
    if (!info?.isDirectory()) throw new ControlError(400, 'bad_folder', t('api.folderMissing', {folder: wanted}));
    return real;
  }

  const singleQuoted = value => `'${String(value).replace(/'/g, `'\\''`)}'`;

  /**
   * Pi in a new terminal window, in `folder`, with voice on as it starts (AMPHIONLIVE_AUTOSTART, the Pi extension). With
   * `signIn` it signs in to the account first (`/live login start`), opening the page to approve the code unless
   * `approveHere` (this page approves it).
   */
  async function launchPi(body) {
    const status = await piStatus();
    if (!status.installed) throw new ControlError(409, 'not_installed', status.reason ?? t('api.piNotFound'));
    if (!status.plugin.installed) throw new ControlError(409, 'not_configured', t('api.launchNeedsPlugin'));
    const folder = await launchFolder(body?.folder);
    const settings = [['AMPHIONLIVE_AUTOSTART', body?.signIn === true ? "'login start'" : 'start']];
    if (body?.signIn === true && body?.approveHere === true) settings.push(['AMPHIONLIVE_LOGIN_BROWSER', '0']);
    const exports = settings.map(([name, value]) => `${name}=${value}`).join(' ');
    // The Web launcher can also start a Pi package installed before the settings were renamed.
    const compatibleExports = settings.flatMap(([name, value]) =>
      amphionLiveEnvNames(name).map(alias => `${alias}=${value}`)).join(' ');
    const command = `cd ${singleQuoted(folder)} && ${exports} pi`;
    const dir = join(dirname(configPath), 'launch');
    await mkdir(dir, {recursive: true, mode: 0o700});
    // Scripts from earlier launches have done their job: keep the folder small.
    for (const name of await readdir(dir).catch(() => [])) {
      const file = join(dir, name);
      const info = await stat(file).catch(() => undefined);
      if (info && Date.now() - info.mtimeMs > 86_400_000) await unlink(file).catch(() => undefined);
    }
    const shell = /\/(?:zsh|bash)$/.test(String(env.SHELL ?? '')) ? env.SHELL : '/bin/sh';
    const script = join(dir, `pi-${Date.now()}.command`);
    await writeFile(script, `#!${shell}${shell === '/bin/sh' ? '' : ' -l'}\ncd ${singleQuoted(folder)} || exit 1\n`
      + `export ${compatibleExports}\nexec ${singleQuoted(status.binary)}\n`, {mode: 0o700});
    let opened;
    if (platform === 'darwin') opened = await run('/usr/bin/open', ['-a', 'Terminal', script]);
    else if (platform === 'linux') {
      const terminal = await which('x-terminal-emulator') ?? await which('gnome-terminal') ?? await which('konsole') ?? await which('xterm');
      if (terminal) opened = await run(terminal, basename(terminal) === 'gnome-terminal' ? ['--', script] : ['-e', script]);
    }
    if (!opened) throw new ControlError(501, 'unsupported', t('api.launchUnsupported'), {command});
    if (!opened.ok) throw new ControlError(502, 'command_failed', t('api.launchFailed'), {command, output: tail(opened.stderr || opened.stdout)});
    return {ok: true, folder, command, message: t('api.launched', {name: 'Pi', folder})};
  }

  /**
   * The system's own folder picker, on this computer (a page cannot learn a folder's path): macOS asks in the app in
   * front, else on its own; Linux through zenity or kdialog; Windows through PowerShell. {path}, or {cancelled}.
   */
  async function pickFolder() {
    const prompt = t('api.pickFolder').replace(/["\\]/g, '');
    const quietly = 10 * 60 * 1000; // as long as it takes to pick
    let result;
    if (platform === 'darwin') {
      const choose = `POSIX path of (choose folder with prompt "${prompt}")`;
      result = await run('/usr/bin/osascript', ['-e', `tell application (path to frontmost application as text) to ${choose}`], quietly);
      // Not allowed to ask in the app in front (Automation): ask on its own; the dialog may open behind.
      if (!result.ok && !/-128\b/.test(result.stderr)) result = await run('/usr/bin/osascript', ['-e', choose], quietly);
    } else if (platform === 'linux') {
      const zenity = await which('zenity');
      const kdialog = zenity ? undefined : await which('kdialog');
      if (zenity) result = await run(zenity, ['--file-selection', '--directory', `--title=${prompt}`], quietly);
      else if (kdialog) result = await run(kdialog, ['--getexistingdirectory', home, '--title', prompt], quietly);
    } else if (platform === 'win32') {
      result = await run('powershell', ['-NoProfile', '-Command', 'Add-Type -AssemblyName System.Windows.Forms; '
        + '$d = New-Object System.Windows.Forms.FolderBrowserDialog; if ($d.ShowDialog() -eq "OK") { $d.SelectedPath }'], quietly);
    }
    if (!result) throw new ControlError(501, 'unsupported', t('api.pickFolderUnsupported'));
    const path = result.stdout.trim().replace(/(.)[\\/]$/, '$1');
    return result.ok && path ? {ok: true, path} : {ok: true, cancelled: true};
  }

  /** A sign-in waiting for its code to be approved, and who this computer is signed in as (never the token). */
  async function login() {
    const read = async name => {
      try {
        return JSON.parse(await readFile(join(dirname(configPath), name), 'utf8'));
      } catch {
        return undefined;
      }
    };
    const pending = await read('login-pending.json');
    const account = await read('account.json');
    const waiting = pending && typeof pending.user_code === 'string' && Number(pending.expires) > Date.now();
    return {ok: true,
      pending: waiting ? {user_code: pending.user_code, client_name: String(pending.client_name ?? ''),
        server: String(pending.server ?? ''), expires: Number(pending.expires)} : null,
      account: account && typeof account.server === 'string'
        ? {server: account.server, saved: Number(account.saved) || 0, user: account.user && typeof account.user === 'object'
          ? {id: account.user.id, display_name: account.user.display_name} : null} : null};
  }

  function installFailure(result, command) {
    const output = `${result.stdout}\n${result.stderr}`;
    const auth = /E401|E403|ENEEDAUTH|E404|401 Unauthorized|404 Not Found/i.test(output);
    return new ControlError(502, result.code === 'timeout' ? 'timeout' : 'command_failed',
      result.code === 'timeout' ? t('api.commandTimeout', {command}) : t('api.commandFailed', {command}),
      {hint: auth ? t('api.npmrcHint') : undefined, output: tail(output)});
  }

  async function configurePi() {
    const status = await piStatus();
    if (!status.installed) throw new ControlError(409, 'not_installed', status.reason ?? t('api.piNotFound'));
    if (status.plugin.installed) return {ok: true, changes: [], message: t('api.piAlready', {source: status.plugin.source}), host: status};
    const result = await run(status.binary, ['install', PI_PACKAGE], installTimeoutMs);
    if (!result.ok) throw installFailure(result, `pi install ${PI_PACKAGE}`);
    const after = await piStatus();
    return {ok: true, changes: [t('api.ran', {command: `pi install ${PI_PACKAGE}`})], message: t('api.piDone'),
      output: tail(result.stdout || result.stderr), host: after};
  }

  async function configureClaude() {
    const status = await claudeStatus();
    if (!status.configurable && !(status.plugin.installed && status.plugin.configured))
      throw new ControlError(409, 'not_configurable', status.reason ?? t('api.cannotConfigure', {name: 'Claude Code'}));
    const npm = await which('npm');
    const changes = [];
    let output = '';
    let pkg = await claudePackage(npm);
    if (!pkg.installed) {
      const result = await run(npm, ['install', '-g', CLAUDE_PACKAGE], installTimeoutMs);
      if (!result.ok) throw installFailure(result, `npm install -g ${CLAUDE_PACKAGE}`);
      output = tail(result.stdout || result.stderr);
      changes.push(t('api.ran', {command: `npm install -g ${CLAUDE_PACKAGE}`}));
      pkg = await claudePackage(npm);
      if (!pkg.installed) throw new ControlError(502, 'command_failed', t('api.claudeMissingAfter', {path: `${pkg.dir ?? CLAUDE_PACKAGE}/.claude-plugin/plugin.json`}));
    }
    const profile = await profileState(profilePath());
    if (profile.foreign) throw new ControlError(409, 'not_configurable', status.reason);
    if (profile.ours !== pkg.dir) {
      const block = `${BLOCK_START}\n# ${t('api.profileComment')}\nexport CLAUDE_CODE_PLUGIN_DIRS=${quoteForShell(pkg.dir)}\n${BLOCK_END}`;
      const text = profile.block ? profile.text.replace(profile.block, block)
        : `${profile.text}${profile.text && !profile.text.endsWith('\n') ? '\n' : ''}\n${block}\n`;
      const mode = await stat(profile.file).then(info => info.mode & 0o777, () => 0o644);
      await writeAtomic(profile.file, text, mode);
      changes.push(t('api.wroteProfile', {file: profile.file, line: `export CLAUDE_CODE_PLUGIN_DIRS="${pkg.dir}"`}));
    }
    return {ok: true, changes, output,
      message: changes.length ? t('api.claudeDone') : t('api.claudeAlready'),
      host: await claudeStatus()};
  }

  function stamp() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  }

  async function requireDshQuit() {
    const running = await dshRunning();
    if (running) throw new ControlError(409, 'dsh_running', t('api.dshRunning'));
    if (running === null) throw new ControlError(409, 'dsh_unknown', t('api.dshUnknown'));
  }

  /** Downloads Electron's runtime for the pet once; amphionlive-dsh 0.1.0 does not do it itself. */
  async function dshElectronInstall(profileDir) {
    const electron = await dshElectron(profileDir);
    if (electron.present) return undefined;
    if (!electron.installer) throw new ControlError(502, 'command_failed', t('api.electronNoInstaller'));
    const result = await run(process.execPath, [electron.installer], installTimeoutMs);
    if (!result.ok || !(await dshElectron(profileDir)).present) {
      const failure = installFailure(result, t('api.electronDownload'));
      failure.message = t('api.electronFailed');
      throw failure;
    }
    return t('api.electronDone');
  }

  async function configureDsh() {
    const status = await dshStatus();
    if (!status.configurable) {
      if (status.plugin.installed && status.plugin.configured && status.plugin.electron)
        return {ok: true, changes: [], message: t('api.dshAlready'), host: status};
      throw new ControlError(409, 'not_configurable', status.reason ?? t('api.cannotConfigure', {name: 'DSH'}));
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
      const backup = `${manifestPath}.bak-amphionlive-${stamp()}`;
      if (needsEdit) {
        if (bundles !== undefined && !Array.isArray(bundles))
          throw new ControlError(409, 'not_configurable', t('api.dshBundles'));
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
        changes.push(t('api.dshAdded', {file: manifestPath, name: DSH_NAME, backup: basename(backup)}));
      }
      const result = await run(await which('pnpm'), ['--dir', profileDir, 'install'], installTimeoutMs);
      if (!result.ok) {
        if (needsEdit) await writeAtomic(manifestPath, original, await stat(manifestPath).then(info => info.mode & 0o777, () => 0o644));
        const failure = installFailure(result, `pnpm --dir ${profileDir} install`);
        if (needsEdit) failure.message += ` ${t('api.dshRestored')}`;
        throw failure;
      }
      output = tail(result.stdout || result.stderr);
      changes.push(t('api.ran', {command: `pnpm --dir ${profileDir} install`}));
    }
    try {
      const electron = await dshElectronInstall(profileDir);
      if (electron) changes.push(electron);
    } catch (error) {
      if (error instanceof ControlError) error.extra = {...error.extra, changes};
      throw error;
    }
    return {ok: true, changes, output, message: t('api.dshDone'),
      host: await dshStatus()};
  }

  async function codexVoiceSetup() {
    const {config, invalid} = await readConfig();
    if (invalid) return {state: 'settings'};
    const frontend = hostFrontend(config);
    if (!frontend) {
      const login = join(env.CODEX_HOME || join(home, '.codex'), 'auth.json');
      return {state: await stat(login).then(() => 'firstCall', () => 'voiceLogin')};
    }
    if (!KEYLESS.includes(frontend.provider ?? '')) {
      return {state: (await keyState(frontend)).set ? 'firstCall' : 'key'};
    }
    if (!frontend.websocketUrl) return {state: 'settings'};
    const key = await envValue(frontend.apiKeyEnv ?? 'AMPHIONLIVE_REALTIME_API_KEY');
    const result = await probe(frontend.websocketUrl, key);
    return {state: result.ready ? 'healthy' : [401, 403].includes(result.status) ? 'key' : 'unreachable'};
  }

  async function checkCodex(body) {
    const args = [join(codexPaths().dir, 'doctor.mjs'), '--json'];
    if (body.test === true) args.push('--test');
    if (body.model !== undefined) {
      if (body.test !== true || typeof body.model !== 'string' || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(body.model))
        throw new ControlError(400, 'invalid_model', t('api.invalidModel'));
      args.push('--model', body.model);
    }
    const result = await run(process.execPath, args, body.test === true ? 125000 : 32000, {}, cwd);
    if (!result.ok) throw installFailure(result, 'amphionlive-codex doctor');
    return {ok: true, ...JSON.parse(result.stdout), cwd, testedModel: body.model ?? null, voice: await codexVoiceSetup()};
  }

  async function configureCodex() {
    const status = await codexStatus();
    if (!status.configurable) {
      if (status.plugin.installed && status.plugin.configured && status.plugin.commands)
        return {ok: true, changes: [], message: t('api.codexAlready'), host: status};
      throw new ControlError(409, 'not_configurable', status.reason ?? t('api.cannotConfigure', {name: 'Codex CLI'}));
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
        if (/PNPM_HOME|pnpm setup|global bin/i.test(`${linked.stdout}\n${linked.stderr}`)) failure.extra.hint = t('api.pnpmSetupHint');
        throw failure;
      }
      outputs.push(linked.stdout || linked.stderr);
      changes.push(t('api.codexLinked', {command: `pnpm ${args.join(' ')}`}));
    }
    const added = await run(status.binary, ['plugin', 'marketplace', 'add', paths.plugin]);
    if (!added.ok) throw installFailure(added, 'codex plugin marketplace add');
    const plugin = await run(status.binary, ['plugin', 'add', CODEX_PLUGIN]);
    if (!plugin.ok) throw installFailure(plugin, `codex plugin add ${CODEX_PLUGIN}`);
    outputs.push(added.stdout || added.stderr, plugin.stdout || plugin.stderr);
    changes.push(t('api.codexAdded', {plugin: CODEX_PLUGIN}));
    const after = await codexStatus();
    const message = after.plugin.commands
      ? t('api.codexDone')
      : t('api.codexNoPath');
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
    if (!npm) return {latest: null, error: t('api.notOnPath', {name: 'npm'})};
    const result = await run(npm, ['view', name, 'version']);
    const output = `${result.stdout}\n${result.stderr}`;
    if (!result.ok) {
      return {latest: null, error: /E401|E403|ENEEDAUTH|E404|401 Unauthorized|404 Not Found/i.test(output)
        ? t('api.latestUnknownAuth', {hint: t('api.npmrcHint')}) : t('api.latestUnknownView')};
    }
    return {latest: result.stdout.trim().split('\n').pop() || null};
  }

  async function repoState() {
    const git = await which('git');
    if (!git) return {head: null, error: t('api.notOnPath', {name: 'git'})};
    const at = args => run(git, ['-C', repoRoot, ...args]);
    const head = await at(['rev-parse', 'HEAD']);
    if (!head.ok) return {head: null, error: t('api.notGit')};
    const branch = (await at(['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim() || null;
    const remote = await at(['ls-remote', 'origin', 'refs/heads/main']);
    const sha = remote.ok ? remote.stdout.trim().split(/\s+/)[0] || null : null;
    const state = {path: repoRoot, head: head.stdout.trim().slice(0, 7), branch, remote: sha?.slice(0, 7) ?? null};
    if (!sha) return {...state, behind: null, error: t('api.noRemote')};
    const known = (await at(['cat-file', '-e', `${sha}^{commit}`])).ok;
    const contains = known && (await at(['merge-base', '--is-ancestor', sha, 'HEAD'])).ok;
    return {...state, behind: !contains};
  }

  async function updates() {
    const npm = await which('npm');
    const [pi, claude, dsh, repo] = await Promise.all([piStatus(), claudeStatus(), dshStatus(), repoState()]);
    const candidates = [
      pi.plugin.installed && pi.plugin.route === 'npm' && {host: 'pi', name: 'Pi', package: '@amphionteam/amphionlive-pi', installed: pi.plugin.version},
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
      throw new ControlError(502, 'not_updated', t('api.notUpdated', {command, name, after, latest}),
        {output: tail(`${result.stdout}\n${result.stderr}`)});
  }

  async function updateHost(id) {
    const npm = await which('npm');
    if (id === 'pi') {
      const status = await piStatus();
      if (!status.plugin.installed || status.plugin.route !== 'npm') throw new ControlError(409, 'not_configurable', t('api.noPublished', {name: 'Pi'}));
      const {latest} = await latestVersion(npm, '@amphionteam/amphionlive-pi');
      const result = await run(status.binary, ['update', PI_PACKAGE], installTimeoutMs);
      if (!result.ok) throw installFailure(result, `pi update ${PI_PACKAGE}`);
      checkUpdated('Pi', latest, (await piStatus()).plugin.version, result, `pi update ${PI_PACKAGE}`);
      return {ok: true, changes: [t('api.ran', {command: `pi update ${PI_PACKAGE}`})], output: tail(result.stdout || result.stderr),
        message: t('api.updatedRestart', {name: 'Pi'})};
    }
    if (id === 'claude') {
      const status = await claudeStatus();
      if (!status.plugin.installed) throw new ControlError(409, 'not_configurable', t('api.claudeNoPlugin'));
      const {latest} = await latestVersion(npm, CLAUDE_PACKAGE);
      const result = await run(npm, ['install', '-g', `${CLAUDE_PACKAGE}@latest`], installTimeoutMs);
      if (!result.ok) throw installFailure(result, `npm install -g ${CLAUDE_PACKAGE}@latest`);
      checkUpdated('Claude Code', latest, (await claudePackage(npm)).version, result, `npm install -g ${CLAUDE_PACKAGE}@latest`);
      return {ok: true, changes: [t('api.ran', {command: `npm install -g ${CLAUDE_PACKAGE}@latest`})], output: tail(result.stdout || result.stderr),
        message: t('api.updatedRestart', {name: 'Claude Code'})};
    }
    const status = await dshStatus();
    if (!status.plugin.installed || status.plugin.route !== 'npm') throw new ControlError(409, 'not_configurable', t('api.noPublished', {name: 'DSH'}));
    await requireDshQuit();
    // `pnpm update` stays inside the profile's range (^0.1.0 never reaches 0.2.0), so name the newest version's range.
    const {latest, error} = await latestVersion(npm, DSH_PACKAGE);
    if (!latest || !/^\d+\.\d+\.\d+[\w.+-]*$/.test(latest)) throw new ControlError(502, 'command_failed', error ?? t('api.latestUnknown'));
    const profileDir = dshProfileDir();
    const spec = `${DSH_NAME}@npm:${DSH_PACKAGE}@^${latest}`;
    const command = `pnpm --dir ${profileDir} add ${spec}`;
    const result = await run(await which('pnpm'), ['--dir', profileDir, 'add', spec], installTimeoutMs);
    if (!result.ok) throw installFailure(result, command);
    checkUpdated('DSH', latest, (await dshStatus()).plugin.version, result, command);
    const changes = [t('api.ran', {command})];
    try {
      const electron = await dshElectronInstall(profileDir);
      if (electron) changes.push(electron);
    } catch (failure) {
      if (failure instanceof ControlError) failure.extra = {...failure.extra, changes};
      throw failure;
    }
    return {ok: true, changes, output: tail(result.stdout || result.stderr),
      message: t('api.dshUpdated')};
  }

  /** An audio file on this computer, named by its path: a path pasted into a call gives the page its voice sample. */
  async function audioFile(body) {
    const raw = String(body?.path ?? '').trim();
    const path = raw.startsWith('~/') ? join(home, raw.slice(2)) : raw;
    const type = AUDIO_TYPES[extname(path).toLowerCase()];
    if (!isAbsolute(path) || !type) throw new ControlError(400, 'not_audio', t('api.notAudio'));
    const info = await stat(resolve(path)).catch(() => undefined);
    if (!info?.isFile()) throw new ControlError(404, 'audio_missing', t('api.audioMissing'));
    if (info.size > AUDIO_MAX_BYTES) throw new ControlError(413, 'audio_too_large', t('api.audioTooLarge'));
    return {ok: true, type, size: info.size, data: (await readFile(resolve(path))).toString('base64')};
  }

  async function exclusive(task) {
    if (busy) throw new ControlError(409, 'busy', t('api.busy'));
    busy = true;
    try {
      return await task();
    } finally {
      busy = false;
    }
  }

  // ------------------------------------------------------------ routes

  async function route(request, pathname, webOnly) {
    const {method} = request;
    if (pathname === '/control/desktop-model' && method === 'GET') return desktopModel();
    if (pathname === '/control/desktop-language' && method === 'GET') {
      const lang = await desktopFile(languagePath) && (await readJson(languagePath))?.language;
      return {ok: true, language: ['en', 'zh-CN'].includes(lang) ? lang : null};
    }
    if (pathname === '/control/desktop-language' && method === 'PUT')
      return exclusive(async () => {
        const body = await readBody(request);
        if (!['en', 'zh-CN'].includes(body?.language) || Object.keys(body).length !== 1)
          throw new ControlError(400, 'bad_body', t('api.badBody'));
        await desktopFile(languagePath);
        await writeAtomic(languagePath, JSON.stringify({language: body.language}) + '\n', 0o600, {followLinks: false});
        return {ok: true, language: body.language};
      });
    if (pathname === '/control/desktop-model' && method === 'PUT')
      return exclusive(async () => desktopModel(await readBody(request), true));
    if (pathname === '/control/session' && method === 'GET') return {ok: true, configPath, platform};
    if (pathname === '/control/config' && method === 'GET') return configView();
    if (pathname === '/control/config' && method === 'PUT') return exclusive(async () => saveConfig(await readBody(request)));
    if (pathname === '/control/web-model' && method === 'PUT')
      return exclusive(async () => saveWebModel(await readBody(request), webOnly));
    if (pathname === '/control/frontend' && method === 'POST') return exclusive(async () => useFrontend(await readBody(request)));
    if (pathname === '/control/models' && method === 'GET') return models();
    if (pathname === '/control/hosts' && method === 'GET') return hosts();
    if (pathname === '/control/hosts/pi/configure' && method === 'POST') return exclusive(configurePi);
    if (pathname === '/control/hosts/claude/configure' && method === 'POST') return exclusive(configureClaude);
    if (pathname === '/control/hosts/dsh/configure' && method === 'POST') return exclusive(configureDsh);
    if (pathname === '/control/hosts/codex/check' && method === 'POST') return exclusive(async () => checkCodex(await readBody(request)));
    if (pathname === '/control/hosts/codex/configure' && method === 'POST') return exclusive(configureCodex);
    if (pathname === '/control/updates' && method === 'GET') return updates();
    if (pathname === '/control/hosts/pi/launch' && method === 'POST') return launchPi(await readBody(request));
    if (pathname === '/control/login' && method === 'GET') return login();
    if (pathname === '/control/pick-folder' && method === 'POST') return pickFolder();
    if (pathname === '/control/audio-file' && method === 'POST') return audioFile(await readBody(request));
    const update = /^\/control\/hosts\/(pi|claude|dsh)\/update$/.exec(pathname);
    if (update && method === 'POST') return exclusive(() => updateHost(update[1]));
    throw new ControlError(404, 'not_found', t('api.notFound'));
  }

  function handle(request, response, pathname) {
    const header = requestLanguageHeader(request) ??
      String(request.headers['accept-language'] ?? '').split(',')[0];
    return requestLanguage.run(matchLanguage(header) ?? 'en', () => answer(request, response, pathname));
  }

  async function answer(request, response, pathname) {
    const webOnly = options.webModelEdit === true && pathname === '/control/web-model' && request.method === 'PUT'
      && controlToken(request) === undefined;
    const refused = refuse(request, webOnly);
    if (refused) {
      request.resume();
      return send(response, refused[0], {ok: false, error: refused[1], message: refused[2]});
    }
    try {
      send(response, 200, await route(request, pathname, webOnly));
    } catch (error) {
      if (error instanceof ControlError)
        return send(response, error.status, {ok: false, error: error.code, message: error.message, ...error.extra});
      console.error(`control ${request.method} ${pathname}: ${redact(error?.message ?? error)}`);
      send(response, 500, {ok: false, error: 'internal', message: t('api.internal')});
    }
  }

  /** For another module's /control/ routes: undefined when the request may pass, else [status, code, message]. */
  function gate(request) {
    return refuse(request);
  }

  return {token, configPath, handle, gate, savedModel};
}
