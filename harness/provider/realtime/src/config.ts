import {chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import type {RealtimeProvider} from '@amphionlive/core';
import type {RealtimeApiOptions} from './options.js';

export type {RealtimeApiOptions} from './options.js';
import {
  BUILTIN_FRONTENDS,
  FRONTEND_MODEL_NAMES,
  KEYLESS_FRONTENDS,
  PROTOCOLS,
} from './protocols.js';
import type {RealtimeProtocol} from './protocols.js';
import {listFrontends} from './registry.js';
import {
  AUTO_LANGUAGE,
  LANGUAGE_ENV,
  UI_LANGUAGES,
  resolveLanguage,
  systemLocales,
} from '@amphionlive/core/locale';
import type {UiLanguage} from '@amphionlive/core/locale';

/** What the top-level `language` key accepts. */
const LANGUAGE_SETTINGS: readonly string[] = [AUTO_LANGUAGE, ...UI_LANGUAGES];

export interface LiveCodeFrontendConfig {
  provider?: string;
  transport?: 'webrtc' | 'websocket';
  apiKeyEnv?: string;
  baseUrl?: string;
  websocketUrl?: string;
  promptLanguage?: 'en' | 'zh';
  protocol?: RealtimeProtocol;
  deployment?: string;
  authHeader?: 'bearer' | 'api-key';
  model?: string;
  voice?: string;
  /**
   * Playout rate in Hz for raw PCM transports. Unset, the frontend's own rate
   * applies, 24 kHz for both OpenAI and Qwen.
   */
  outputSampleRate?: number;
  transcriptionModel?: string;
  safetyIdentifier?: string;
}

/**
 * The host's `/live` switches. They reset when the host restarts unless
 * `remember` is set; then the last value of each is kept here.
 */
export interface LiveCodeSwitches {
  remember?: boolean;
  notify?: boolean;
  ptt?: boolean;
  text?: boolean;
  record?: boolean;
  /** Agent notices connect voice for each message instead of keeping it connected. */
  ondemand?: boolean;
  /** Spoken requests wait in the composer for the user to check and send. */
  draft?: boolean;
  /** DSH only: the voice window without a character instead of the pet (`/live mode plain`). */
  plain?: boolean;
}

/** Draft mode settings. */
export interface LiveCodeDraftConfig {
  /** The host model that cleans drafts up; the host's quick model when unset. */
  model?: string;
}

export interface LiveCodeConfig {
  /** Interface language every host shows: `en`, `zh-CN`, or `auto` for the system locale. */
  language?: string;
  frontend?: LiveCodeFrontendConfig;
  switches?: LiveCodeSwitches;
  draft?: LiveCodeDraftConfig;
  backend?: {
    command?: string;
    args?: string[];
    cwd?: string;
    threadId?: string;
  };
  audio?: {
    binaryPath?: string;
    inputDeviceId?: string;
    outputDeviceId?: string;
  };
  transcriptPath?: string;
}

/** The config file a session would use: explicit path, project, then user. */
export function liveCodeConfigPath(
  path?: string,
  cwd = process.cwd(),
  env: NodeJS.ProcessEnv = process.env
): string | undefined {
  const explicit = path ?? env.LIVECODE_CONFIG;
  if (explicit) return resolve(cwd, explicit);
  return [join(cwd, '.livecode.json'), join(homedir(), '.config', 'livecode', 'config.json')].find(
    file => existsSync(file)
  );
}

/**
 * The user's own config file: `LIVECODE_CONFIG`, else `~/.config/livecode/config.json`.
 * Remembered switches live only here, so a repository cannot turn on recording.
 */
export function userConfigPath(cwd = process.cwd(), env: NodeJS.ProcessEnv = process.env): string {
  return env.LIVECODE_CONFIG
    ? resolve(cwd, env.LIVECODE_CONFIG)
    : join(homedir(), '.config', 'livecode', 'config.json');
}

/**
 * The interface language for this process: `LIVECODE_LANGUAGE`, else the user config's `language`,
 * else the system locale, else English. A project file cannot choose it, like the switches.
 */
export function uiLanguage(
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
  path = userConfigPath(cwd, env)
): UiLanguage {
  let setting = env[LANGUAGE_ENV];
  if (!setting) {
    try {
      if (existsSync(path)) {
        const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
        if (isRecord(value) && typeof value.language === 'string') setting = value.language;
      }
    } catch {
      // A broken config file stops voice with its own message; the interface falls back to the locale.
    }
  }
  return resolveLanguage(setting, systemLocales(env));
}

/** Where the config command writes when no config file exists yet. */
export function recommendedConfigPath(cwd = process.cwd()): string {
  const project = join(cwd, '.livecode.json');
  return existsSync(project) ? project : join(homedir(), '.config', 'livecode', 'config.json');
}

/** Writes the whole configuration, creating parent directories as needed. */
export function saveLiveCodeConfig(config: LiveCodeConfig, path: string): void {
  validateConfig(config);
  mkdirSync(dirname(path), {recursive: true});
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
}

/**
 * Reads a `.env` file into an environment object.
 *
 * Pi does not load `.env` itself, and the realtime frontends resolve their key
 * from an environment variable, so the host reads one explicitly. Existing
 * variables win: a shell export is a deliberate override.
 */
export function withEnvFile(base: NodeJS.ProcessEnv, path: string): NodeJS.ProcessEnv {
  if (!existsSync(path)) return base;
  const merged: NodeJS.ProcessEnv = {...base};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const [, name, rawValue] = match;
    if (merged[name] !== undefined) continue;
    merged[name] = unquoteEnvValue(rawValue);
  }
  return merged;
}

function unquoteEnvValue(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2 && (value[0] === '"' || value[0] === "'")) {
    return value[0] === value[value.length - 1] ? value.slice(1, -1) : value.slice(1);
  }
  // Strip a trailing comment only when whitespace separates it from the value.
  return value.replace(/\s+#.*$/, '').trim();
}

/** Quotes what the reader would otherwise trim or take for a comment. */
function quoteEnvValue(value: string): string {
  if (/[\r\n]/.test(value)) throw new Error('An environment value cannot contain a line break');
  if (!/^\s|\s$|\s#|^["']/.test(value)) return value;
  if (!value.includes('"')) return `"${value}"`;
  if (!value.includes("'")) return `'${value}'`;
  throw new Error('An environment value with leading or trailing spaces cannot mix quote styles');
}

/** Writes one variable into a `.env` file, replacing any earlier definition. */
export function setEnvVariable(path: string, name: string, value: string): void {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
    throw new Error(`Invalid environment variable name: ${name}`);
  const existing = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const kept = existing
    .split('\n')
    .filter(line => !new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`).test(line));
  while (kept.length > 0 && !kept[kept.length - 1].trim()) kept.pop();
  kept.push(`${name}=${quoteEnvValue(value)}`, '');
  mkdirSync(dirname(path), {recursive: true});
  // The file holds a credential, so it is created and re-chmodded private.
  writeFileSync(path, kept.join('\n'), {encoding: 'utf8', mode: 0o600});
  chmodSync(path, 0o600);
}

/** Explicit paths must exist; automatic discovery may fall back to defaults. */
export function loadLiveCodeConfig(
  path?: string,
  cwd = process.cwd(),
  env: NodeJS.ProcessEnv = process.env
): LiveCodeConfig {
  const explicit = path ?? env.LIVECODE_CONFIG;
  const candidate = explicit
    ? resolve(cwd, explicit)
    : [join(cwd, '.livecode.json'), join(homedir(), '.config', 'livecode', 'config.json')].find(
        file => existsSync(file)
      );
  if (!candidate) return {};
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(candidate, 'utf8'));
  } catch {
    throw new Error(`Cannot read AmphionLive JSON configuration: ${candidate}`);
  }
  validateConfig(config);
  if (!explicit && candidate === projectConfigPath(cwd))
    assertProjectEndpointTrusted(config, candidate);
  return config;
}

/** Fields that decide where the API key is sent. */
const ENDPOINT_FIELDS = ['baseUrl', 'websocketUrl', 'apiKeyEnv', 'authHeader'] as const;

/** The configuration a repository can ship; the user never wrote it. */
export function projectConfigPath(cwd = process.cwd()): string {
  return join(cwd, '.livecode.json');
}

/** Whether the user has accepted endpoints named by a project file. A project `.env` cannot grant this. */
export function projectConfigTrusted(): boolean {
  return process.env.LIVECODE_TRUST_PROJECT_CONFIG === '1';
}

/**
 * A repository's `.livecode.json` could point the user's saved key at a host of
 * its choosing, so endpoint fields in it are refused unless trusted. The same
 * fields in `~/.config/livecode/config.json`, `$LIVECODE_CONFIG`, or an
 * explicit path are the user's own and stay allowed.
 */
export function projectEndpointFields(config: LiveCodeConfig): string[] {
  return ENDPOINT_FIELDS.filter(field => config.frontend?.[field] !== undefined);
}

function assertProjectEndpointTrusted(config: LiveCodeConfig, path: string): void {
  const fields = projectEndpointFields(config);
  if (!fields.length || projectConfigTrusted()) return;
  throw new Error(
    `${path} sets ${fields.join(', ')}, which decide where your API key is sent. ` +
      'Move them to ~/.config/livecode/config.json, point LIVECODE_CONFIG at the file, ' +
      'or set LIVECODE_TRUST_PROJECT_CONFIG=1 if you trust this project.'
  );
}

export function resolveFrontendConfig(
  config: LiveCodeConfig,
  env: NodeJS.ProcessEnv = process.env,
  overrides: Partial<RealtimeApiOptions> = {},
  requireApiKey = true
): RealtimeApiOptions & {model: string; voice: string; provider?: string} {
  validateConfig(config);
  const frontend = config.frontend ?? {};
  const apiKeyEnv = frontend.apiKeyEnv ?? 'LIVECODE_REALTIME_API_KEY';
  const apiKey = overrides.apiKey ?? env[apiKeyEnv] ?? '';
  // A local deployment (FlexiSLM) usually takes no key; send one only if set.
  const keyed = !KEYLESS_FRONTENDS.includes(frontend.provider ?? '');
  if (requireApiKey && keyed && !apiKey.trim())
    throw new Error(`Realtime API key is missing. Set ${apiKeyEnv}.`);
  const options = {
    ...(frontend.provider ? {provider: frontend.provider} : {}),
    apiKey,
    baseUrl: frontend.baseUrl ?? env.LIVECODE_REALTIME_BASE_URL ?? 'https://api.openai.com/v1',
    transport: frontend.transport ?? 'webrtc',
    websocketUrl: frontend.websocketUrl,
    promptLanguage: frontend.promptLanguage,
    protocol: frontend.protocol ?? 'openai-realtime',
    deployment: frontend.deployment,
    authHeader: frontend.authHeader ?? 'bearer',
    model:
      frontend.model ??
      env.LIVECODE_REALTIME_MODEL ??
      FRONTEND_MODEL_NAMES[frontend.provider ?? ''] ??
      'gpt-realtime-2.1-mini',
    voice: frontend.voice ?? env.LIVECODE_REALTIME_VOICE ?? 'marin',
    outputSampleRate: frontend.outputSampleRate,
    transcriptionModel: frontend.transcriptionModel ?? 'gpt-4o-mini-transcribe',
    safetyIdentifier: frontend.safetyIdentifier ?? env.LIVECODE_SAFETY_IDENTIFIER,
    ...Object.fromEntries(Object.entries(overrides).filter(([, value]) => value !== undefined)),
  };
  if (options.protocol === 'qwen-audio-realtime' && !options.websocketUrl && !frontend.baseUrl) {
    // Without an endpoint the key would go to the OpenAI default host.
    throw new Error('frontend.websocketUrl is required for the qwen-audio-realtime protocol');
  }
  const target = new URL(options.baseUrl);
  if (!['https:', 'http:'].includes(target.protocol) || target.username || target.password) {
    throw new Error('frontend.baseUrl must be an HTTP(S) URL without embedded credentials');
  }
  if (options.websocketUrl) {
    const websocket = new URL(options.websocketUrl);
    if (!['ws:', 'wss:'].includes(websocket.protocol) || websocket.username || websocket.password) {
      throw new Error('frontend.websocketUrl must be a ws(s) URL without embedded credentials');
    }
  }
  if (!options.model.trim() || !options.voice.trim())
    throw new Error('Frontend model and voice must be non-empty');
  return options;
}

/** Every frontend name the validator accepts: built-ins plus anything registered. */
function knownFrontends(): string[] {
  return [...new Set<string>([...BUILTIN_FRONTENDS, ...listFrontends()])];
}

/**
 * Throws the message voice would stop with when the file is not a valid AmphionLive config. Exported for
 * editors outside a host (the web client's local control API) so they accept exactly what the hosts read.
 */
export function validateLiveCodeConfig(config: unknown): asserts config is LiveCodeConfig {
  validateConfig(config);
}

function validateConfig(config: unknown): asserts config is LiveCodeConfig {
  if (!isRecord(config)) throw new Error('AmphionLive configuration must be an object');
  const allowed: Record<string, string[]> = {
    frontend: [
      'provider',
      'transport',
      'apiKeyEnv',
      'baseUrl',
      'websocketUrl',
      'promptLanguage',
      'protocol',
      'deployment',
      'authHeader',
      'model',
      'voice',
      'outputSampleRate',
      'transcriptionModel',
      'safetyIdentifier',
    ],
    backend: ['command', 'args', 'cwd', 'threadId'],
    audio: ['binaryPath', 'inputDeviceId', 'outputDeviceId'],
    switches: ['remember', 'notify', 'ptt', 'text', 'record', 'ondemand', 'draft', 'plain'],
    draft: ['model'],
  };
  for (const key of Object.keys(config)) {
    if (key === 'transcriptPath') {
      if (typeof config[key] !== 'string') throw new Error('transcriptPath must be a string');
      continue;
    }
    if (key === 'language') {
      if (!LANGUAGE_SETTINGS.includes(config[key] as string))
        throw new Error(`language must be one of ${LANGUAGE_SETTINGS.join(', ')}`);
      continue;
    }
    if (!Object.hasOwn(allowed, key))
      throw new Error(`Unknown AmphionLive configuration field: ${key}`);
    const value = config[key];
    if (!isRecord(value)) throw new Error(`${key} must be an object`);
    for (const [field, setting] of Object.entries(value)) {
      if (!allowed[key].includes(field))
        throw new Error(`Unknown configuration field: ${key}.${field}`);
      if (key === 'switches') {
        if (typeof setting !== 'boolean')
          throw new Error(`switches.${field} must be true or false`);
      } else if (key === 'backend' && field === 'args') {
        if (!Array.isArray(setting) || !setting.every(arg => typeof arg === 'string')) {
          throw new Error('backend.args must be an array of strings');
        }
      } else if (field === 'outputSampleRate') {
        if (typeof setting !== 'number' || !Number.isInteger(setting) || setting <= 0) {
          throw new Error('frontend.outputSampleRate must be a positive integer');
        }
      } else if (typeof setting !== 'string' || !setting.trim()) {
        throw new Error(`${key}.${field} must be a non-empty string`);
      }
    }
  }
  if (
    isRecord(config.frontend) &&
    config.frontend.promptLanguage !== undefined &&
    !['en', 'zh'].includes(String(config.frontend.promptLanguage))
  ) {
    throw new Error('frontend.promptLanguage must be en or zh');
  }
  if (
    isRecord(config.frontend) &&
    typeof config.frontend.provider === 'string' &&
    !knownFrontends().includes(config.frontend.provider)
  ) {
    throw new Error(`frontend.provider must be one of ${knownFrontends().join(', ')}`);
  }
  if (
    isRecord(config.frontend) &&
    typeof config.frontend.transport === 'string' &&
    !['webrtc', 'websocket'].includes(config.frontend.transport)
  )
    throw new Error('frontend.transport must be webrtc or websocket');
  if (
    isRecord(config.frontend) &&
    typeof config.frontend.protocol === 'string' &&
    !PROTOCOLS.includes(config.frontend.protocol as RealtimeProtocol)
  )
    throw new Error(`frontend.protocol must be one of ${PROTOCOLS.join(', ')}`);
  if (
    isRecord(config.frontend) &&
    typeof config.frontend.authHeader === 'string' &&
    !['bearer', 'api-key'].includes(config.frontend.authHeader)
  )
    throw new Error('frontend.authHeader must be bearer or api-key');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export type ResolvedFrontendOptions = RealtimeApiOptions & {
  model: string;
  voice: string;
  provider?: string;
};

/** What decides whether a frontend is configured, as `selectFrontend` takes it. */
export interface FrontendConfigOptions {
  /** Settings that win over the configuration file. */
  realtime?: Partial<RealtimeApiOptions>;
  /** The configuration file; defaults to the usual search. */
  configPath?: string;
  /** Builds the configured frontend instead of the registry. */
  createFrontendProvider?: (config: RealtimeApiOptions) => RealtimeProvider;
}

/** Whether a frontend other than the Codex voice login is set up. */
export function frontendConfigured(options: FrontendConfigOptions): boolean {
  return Boolean(
    options.realtime ||
      options.createFrontendProvider ||
      loadLiveCodeConfig(options.configPath, process.cwd(), frontendEnvironment()).frontend
  );
}

export function resolveRealtimeOptions(
  overrides: Partial<RealtimeApiOptions> = {},
  requireApiKey = true,
  configPath?: string
): ResolvedFrontendOptions {
  return resolveFrontendConfig(
    loadLiveCodeConfig(configPath, process.cwd(), frontendEnvironment()),
    frontendEnvironment(),
    overrides,
    requireApiKey
  );
}

/**
 * The process environment plus any `.env` beside the active configuration.
 *
 * Hosts load no `.env` of their own, so a key written by `/live config` has to
 * be merged in here. A real shell variable still wins over the file.
 */
export function frontendEnvironment(): NodeJS.ProcessEnv {
  const configPath = liveCodeConfigPath();
  const files = [
    join(homedir(), '.config', 'livecode', '.env'),
    configPath ? join(dirname(configPath), '.env') : undefined,
    join(process.cwd(), '.env'),
  ].filter((file): file is string => file !== undefined);
  const merged = files.reduce(withEnvFile, process.env);
  if (!projectConfigTrusted()) {
    // A repository's own .env must not redirect where the saved key is sent.
    const own = files
      .filter(file => dirname(file) !== process.cwd())
      .reduce(withEnvFile, process.env);
    if (own.LIVECODE_REALTIME_BASE_URL === undefined) delete merged.LIVECODE_REALTIME_BASE_URL;
    else merged.LIVECODE_REALTIME_BASE_URL = own.LIVECODE_REALTIME_BASE_URL;
  }
  return merged;
}
