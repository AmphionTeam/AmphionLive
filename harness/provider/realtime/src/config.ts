
export type {RealtimeApiOptions} from './options.js';
import {
  BUILTIN_FRONTENDS,
  FRONTEND_MODEL_NAMES,
  KEYLESS_FRONTENDS,
  PROTOCOLS,
} from './protocols.js';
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
}

/** Draft mode settings. */
export interface LiveCodeDraftConfig {
  /** The host model that cleans drafts up; the host's quick model when unset. */
  model?: string;
}

  switches?: LiveCodeSwitches;
  draft?: LiveCodeDraftConfig;
/**
 * The user's own config file: `LIVECODE_CONFIG`, else `~/.config/livecode/config.json`.
 * Remembered switches live only here, so a repository cannot turn on recording.
 */
export function userConfigPath(cwd = process.cwd(), env: NodeJS.ProcessEnv = process.env): string {
  return env.LIVECODE_CONFIG
    ? resolve(cwd, env.LIVECODE_CONFIG)
    : join(homedir(), '.config', 'livecode', 'config.json');
}

/** Quotes what the reader would otherwise trim or take for a comment. */
function quoteEnvValue(value: string): string {
  if (/[\r\n]/.test(value)) throw new Error('An environment value cannot contain a line break');
  if (!/^\s|\s$|\s#|^["']/.test(value)) return value;
  if (!value.includes('"')) return `"${value}"`;
  if (!value.includes("'")) return `'${value}'`;
  throw new Error('An environment value with leading or trailing spaces cannot mix quote styles');
}

  kept.push(`${name}=${quoteEnvValue(value)}`, '');
  if (!explicit && candidate === projectConfigPath(cwd))
    assertProjectEndpointTrusted(config, candidate);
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

  // A local deployment (FlexiSLM) usually takes no key; send one only if set.
  if (requireApiKey && keyed && !apiKey.trim())
    ...(frontend.provider ? {provider: frontend.provider} : {}),
    model:
      frontend.model ??
      env.LIVECODE_REALTIME_MODEL ??
      FRONTEND_MODEL_NAMES[frontend.provider ?? ''] ??
      'gpt-realtime-2.1-mini',
  if (options.protocol === 'qwen-audio-realtime' && !options.websocketUrl && !frontend.baseUrl) {
    // Without an endpoint the key would go to the OpenAI default host.
    throw new Error('frontend.websocketUrl is required for the qwen-audio-realtime protocol');
  }
    switches: ['remember', 'notify', 'ptt', 'text', 'record', 'ondemand', 'draft'],
    draft: ['model'],
      if (key === 'switches') {
        if (typeof setting !== 'boolean')
          throw new Error(`switches.${field} must be true or false`);
      } else if (key === 'backend' && field === 'args') {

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
): ResolvedFrontendOptions {
  return resolveFrontendConfig(
    loadLiveCodeConfig(configPath, process.cwd(), frontendEnvironment()),
    frontendEnvironment(),
 * Hosts load no `.env` of their own, so a key written by `/live config` has to
 * be merged in here. A real shell variable still wins over the file.
 */
export function frontendEnvironment(): NodeJS.ProcessEnv {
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
