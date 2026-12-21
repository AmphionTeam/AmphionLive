/**
 * Host-side voice frontend configuration, built-in model presets (including the
 * hosted AmphionLive-1.0 service on FourHz), invite redemption,
 * and server connectivity probes shared by `/live config` and DSH Settings.
 */
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {hostname} from 'node:os';
import {dirname, join} from 'node:path';
import {AMPHIONLIVE_VOICES as CODEX_VOICES} from '@amphionlive/core';
import {
  DEFAULT_VOICE_FRONTEND,
  amphionLiveEnv,
  canonicalEnvName,
} from '@amphionlive/core/local-config';
import {
  amphionLiveConfigPath,
  frontendEnvironment,
  isProjectConfigPath,
  loadAmphionLiveConfig,
  projectConfigTrusted,
  projectEndpointFields,
  recommendedConfigPath,
  saveAmphionLiveConfig,
  setEnvVariable,
  userConfigPath,
  validateAmphionLiveConfig,
  type AmphionLiveConfig,
  type AmphionLiveFrontendConfig,
} from '@amphionlive/provider-realtime/config';
import type {
  AmphionLiveConfigPatch,
  AmphionLiveConfigSnapshot,
  AmphionLiveInviteRequest,
  AmphionLiveInviteResult,
  AmphionLiveProbeResult,
  AmphionLiveVoicePresetId,
} from './voice-protocol.js';

export const AMPHIONLIVE_HOSTED_APP_URL = 'https://amphionlive.github.io/';
export const AMPHIONLIVE_HOSTED_WS_URL = 'wss://live.fourhz.ai/api/preview/voice';
export const AMPHIONLIVE_LOCAL_WS_URL = DEFAULT_VOICE_FRONTEND.websocketUrl;
export const QWEN_DEFAULT_WS_URL = 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime';

/** Reference voices accepted by AmphionLive-1.0 (`model_serving/amphionlive1/server.py`). */
export const AMPHIONLIVE_1_VOICES = ['serena', 'vivian', 'sohee', 'ono_anna', 'ryan'] as const;

/** GA voices accepted by OpenAI Realtime & Azure OpenAI Realtime. */
export const OPENAI_REALTIME_VOICES = [
  'marin',
  'alloy',
  'ash',
  'ballad',
  'coral',
  'echo',
  'sage',
  'shimmer',
  'verse',
] as const;

/** Common voices accepted by DashScope Qwen Audio Realtime. */
export const QWEN_REALTIME_VOICES = ['longanqian', 'Cherry', 'Serena', 'Ethan', 'Chelsie'] as const;

/** Returns the voice choices that match the active frontend provider and protocol. */
export function voicesForFrontend(provider: string, protocol?: string): readonly string[] {
  if (AMPHIONLIVE_PROVIDERS.has(provider)) return AMPHIONLIVE_1_VOICES;
  if (provider === 'codex') return CODEX_VOICES;
  if (protocol === 'qwen-audio-realtime') return QWEN_REALTIME_VOICES;
  return OPENAI_REALTIME_VOICES;
}

const DEFAULT_API_KEY_ENV = 'AMPHIONLIVE_REALTIME_API_KEY';
export const AMPHIONLIVE_HOSTED_API_KEY_ENV = 'AMPHIONLIVE_HOSTED_API_KEY';
const AMPHIONLIVE_PROVIDERS = new Set(['amphionlive-1', 'amphionlive-1-qa']);

/** Built-in voice model presets selectable from `/live model`, `/live config`, and DSH Settings. */
export interface VoiceModelPreset {
  readonly id: Exclude<AmphionLiveVoicePresetId, 'custom'>;
  readonly aliases: readonly string[];
  readonly label: string;
  readonly description: string;
  readonly frontend?: AmphionLiveFrontendConfig;
}

export const VOICE_MODEL_PRESETS: readonly VoiceModelPreset[] = [
  {
    id: 'amphionlive',
    aliases: ['amphionlive', 'amphionlive-1', 'amphionlive-hosted', 'hosted', 'fourhz', '9b'],
    label: 'AmphionLive-1.0 (FourHz)',
    description: 'Hosted full-duplex voice model at wss://live.fourhz.ai/api/preview/voice',
    frontend: {
      provider: 'amphionlive-1',
      websocketUrl: AMPHIONLIVE_HOSTED_WS_URL,
      apiKeyEnv: AMPHIONLIVE_HOSTED_API_KEY_ENV,
    },
  },
  {
    id: 'codex',
    aliases: ['codex', 'gpt-live', 'gpt', 'chatgpt'],
    label: 'GPT Live (ChatGPT / Codex login)',
    description: 'ChatGPT voice login (gpt-live-1-codex)',
  },
  {
    id: 'amphionlive-local',
    aliases: ['amphionlive-local', 'local', 'default'],
    label: 'AmphionLive-1.0 (Local)',
    description: 'Self-hosted full-duplex server at ws://127.0.0.1:8765',
    frontend: {...DEFAULT_VOICE_FRONTEND},
  },
  {
    id: 'openai',
    aliases: ['openai', 'openai-realtime'],
    label: 'OpenAI Realtime API',
    description: 'OpenAI Realtime API (WebRTC / WebSocket)',
    frontend: {
      provider: 'openai-realtime',
      protocol: 'openai-realtime',
      transport: 'webrtc',
    },
  },
  {
    id: 'qwen',
    aliases: ['qwen', 'qwen-audio-realtime', 'dashscope'],
    label: 'Qwen Audio Realtime',
    description: 'Alibaba DashScope Qwen Realtime API',
    frontend: {
      provider: 'openai-realtime',
      protocol: 'qwen-audio-realtime',
      transport: 'websocket',
      websocketUrl: QWEN_DEFAULT_WS_URL,
      apiKeyEnv: 'DASHSCOPE_API_KEY',
    },
  },
  {
    id: 'azure',
    aliases: ['azure', 'azure-openai', 'azure-openai-realtime'],
    label: 'Azure OpenAI Realtime',
    description: 'Azure OpenAI Realtime endpoint',
    frontend: {
      provider: 'openai-realtime',
      protocol: 'azure-openai-realtime',
      transport: 'websocket',
      apiKeyEnv: 'AZURE_OPENAI_API_KEY',
    },
  },
];

export const EDITABLE_CONFIG_FIELDS = [
  'provider',
  'model',
  'voice',
  'protocol',
  'transport',
  'websocketUrl',
  'baseUrl',
  'promptLanguage',
  'apiKeyEnv',
  'authHeader',
  'apiKey',
] as const;

export type EditableConfigField = (typeof EDITABLE_CONFIG_FIELDS)[number];

export function findVoicePreset(name: string): VoiceModelPreset | undefined {
  const normalized = name.trim().toLowerCase();
  if (!normalized) return undefined;
  return VOICE_MODEL_PRESETS.find(
    preset => preset.id === normalized || preset.aliases.includes(normalized)
  );
}

export function findEditableConfigField(name: string): EditableConfigField | undefined {
  const normalized = name.trim().toLowerCase();
  return EDITABLE_CONFIG_FIELDS.find(field => field.toLowerCase() === normalized);
}

/** Infers the matching built-in preset from a saved `frontend` config block. */
export function detectVoicePreset(
  frontend: AmphionLiveFrontendConfig | undefined
): AmphionLiveVoicePresetId {
  if (!frontend) return 'amphionlive-local';
  if (frontend.provider === 'codex') return 'codex';
  const provider = frontend.provider ?? 'openai-realtime';
  if (AMPHIONLIVE_PROVIDERS.has(provider)) {
    const url = frontend.websocketUrl?.trim() ?? '';
    if (
      url === AMPHIONLIVE_HOSTED_WS_URL ||
      /^wss:\/\/live\.fourhz\.(?:ai|cn)(?:\/|$)/i.test(url)
    ) {
      return 'amphionlive';
    }
    if (
      url === AMPHIONLIVE_LOCAL_WS_URL ||
      /^ws:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/i.test(url)
    ) {
      return 'amphionlive-local';
    }
    return 'custom';
  }
  if (provider === 'openai-realtime') {
    if (frontend.protocol === 'qwen-audio-realtime') return 'qwen';
    if (frontend.protocol === 'azure-openai-realtime') return 'azure';
    if (!frontend.protocol || frontend.protocol === 'openai-realtime') return 'openai';
  }
  return 'custom';
}

/** Resolves the active config path to read or edit (user config by default, matching Pi/Claude). */
export function resolveEditableConfigPath(explicitPath?: string): string {
  return explicitPath ?? amphionLiveConfigPath() ?? recommendedConfigPath();
}

/** Removes one variable from a `.env` file while preserving all other lines. */
export function unsetEnvVariable(path: string, name: string): void {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(`Invalid environment variable name: ${name}`);
  }
  if (!existsSync(path)) return;
  const existing = readFileSync(path, 'utf8');
  const pattern = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`);
  const kept = existing.split('\n').filter(line => !pattern.test(line));
  while (kept.length > 0 && !kept[kept.length - 1].trim()) kept.pop();
  const content = kept.length > 0 ? `${kept.join('\n')}\n` : '';
  writeFileSync(path, content, {encoding: 'utf8', mode: 0o600});
  chmodSync(path, 0o600);
}

function readConfigOrEmpty(path: string): AmphionLiveConfig {
  return existsSync(path) ? loadAmphionLiveConfig(path) : {};
}

/**
 * Reads the config for Settings. A `frontend` that no longer validates (for example a provider id
 * from an older release) is reported instead of thrown, with the rest of the file kept, so the
 * person can replace it by choosing a voice model. Anything else wrong with the file still throws.
 */
function readEditableConfig(path: string): {config: AmphionLiveConfig; frontendError?: string} {
  try {
    return {config: readConfigOrEmpty(path)};
  } catch (error) {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      throw error;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !('frontend' in raw)) throw error;
    const rest: Record<string, unknown> = {...raw};
    delete rest.frontend;
    try {
      validateAmphionLiveConfig(rest);
    } catch {
      throw error;
    }
    return {config: rest, frontendError: error instanceof Error ? error.message : String(error)};
  }
}

function setOptionalString<K extends keyof AmphionLiveFrontendConfig>(
  target: AmphionLiveFrontendConfig,
  key: K,
  value: string | null | undefined
): void {
  if (value === undefined) return;
  if (value === null || !value.trim()) {
    delete target[key];
  } else {
    target[key] = value.trim() as AmphionLiveFrontendConfig[K];
  }
}

export interface ReadVoiceConfigOptions {
  readonly configPath?: string;
  readonly voiceActive: boolean;
  readonly loginPending?: {readonly code: string; readonly url: string} | null;
}

/** Builds a secret-free configuration snapshot safe to return to the DSH browser client. */
export async function readVoiceConfigSnapshot(
  options: ReadVoiceConfigOptions
): Promise<AmphionLiveConfigSnapshot> {
  const path = resolveEditableConfigPath(options.configPath);
  const {config, frontendError} = readEditableConfig(path);
  const frontend: AmphionLiveFrontendConfig = config.frontend ?? {...DEFAULT_VOICE_FRONTEND};
  const preset = detectVoicePreset(frontend);
  const apiKeyEnv = canonicalEnvName(frontend?.apiKeyEnv ?? DEFAULT_API_KEY_ENV);
  const env = frontendEnvironment(path);
  const key = amphionLiveEnv(apiKeyEnv, env);

  const core = await import('@amphionlive/core');
  const userPath = options.configPath ?? userConfigPath();
  const savedAccount = await core.loadAccount(core.accountPath(userPath)).catch(() => undefined);

  let account: AmphionLiveConfigSnapshot['account'] = null;
  if (savedAccount) {
    account = {
      server: savedAccount.server,
      displayName: savedAccount.user?.display_name ?? savedAccount.user?.id ?? null,
    };
  }

  return {
    preset,
    configPath: path,
    voiceActive: options.voiceActive,
    provider: frontend.provider ?? 'openai-realtime',
    ...(frontend?.model ? {model: frontend.model} : {}),
    ...(frontend?.voice ? {voice: frontend.voice} : {}),
    ...(frontend?.protocol ? {protocol: frontend.protocol} : {}),
    ...(frontend?.transport ? {transport: frontend.transport} : {}),
    ...(frontend?.websocketUrl ? {websocketUrl: frontend.websocketUrl} : {}),
    ...(frontend?.baseUrl ? {baseUrl: frontend.baseUrl} : {}),
    ...(frontend?.promptLanguage ? {promptLanguage: frontend.promptLanguage} : {}),
    apiKeyEnv,
    ...(frontend?.authHeader ? {authHeader: frontend.authHeader} : {}),
    hasApiKey: Boolean(key?.trim()),
    account,
    loginPending: options.loginPending ?? null,
    voices: [...AMPHIONLIVE_1_VOICES],
    hostedAppUrl: AMPHIONLIVE_HOSTED_APP_URL,
    hostedWebsocketUrl: AMPHIONLIVE_HOSTED_WS_URL,
    ...(frontendError ? {configError: frontendError} : {}),
  };
}

export interface SaveVoiceConfigOptions extends ReadVoiceConfigOptions {
  readonly patch: AmphionLiveConfigPatch;
}

/** Applies a preset or field patch to the user's config and sibling `.env` file. */
export async function saveVoiceConfigPatch(
  options: SaveVoiceConfigOptions
): Promise<{snapshot: AmphionLiveConfigSnapshot; projectWarning?: string}> {
  if (options.voiceActive) {
    throw new Error('Stop AmphionLive voice before changing the voice model configuration.');
  }
  const path = resolveEditableConfigPath(options.configPath);
  const {config, frontendError} = readEditableConfig(path);
  const {patch} = options;

  // A replacement provider must not inherit the local default's endpoint or key.
  let nextFrontend: AmphionLiveFrontendConfig = {
    ...(frontendError ? {} : config.frontend ?? DEFAULT_VOICE_FRONTEND),
  };

  if (patch.preset === 'codex') {
    nextFrontend = {provider: 'codex'};
  } else if (patch.preset && patch.preset !== 'custom') {
    const preset = findVoicePreset(patch.preset);
    if (!preset) throw new Error(`Unknown voice model preset: ${patch.preset}`);
    const prev = nextFrontend;
    nextFrontend = {...preset.frontend};
    // Preserve voice/promptLanguage when staying within the AmphionLive-1.0 family,
    // while keeping each preset's own apiKeyEnv so hosted SKs never leak to other endpoints.
    if (
      prev &&
      AMPHIONLIVE_PROVIDERS.has(prev.provider ?? '') &&
      AMPHIONLIVE_PROVIDERS.has(nextFrontend.provider ?? '')
    ) {
      if (prev.voice) nextFrontend.voice = prev.voice;
      if (prev.promptLanguage) nextFrontend.promptLanguage = prev.promptLanguage;
    }
  }

  const hasFrontendFieldUpdate =
    patch.provider !== undefined ||
    patch.model !== undefined ||
    patch.voice !== undefined ||
    patch.protocol !== undefined ||
    patch.transport !== undefined ||
    patch.websocketUrl !== undefined ||
    patch.baseUrl !== undefined ||
    patch.promptLanguage !== undefined ||
    patch.apiKeyEnv !== undefined ||
    patch.authHeader !== undefined;

  // An unusable frontend is only dropped when this patch chooses a new model (a preset or a provider).
  if (frontendError && (!patch.preset || patch.preset === 'custom') && !patch.provider?.trim()) {
    throw new Error(frontendError);
  }

  if (hasFrontendFieldUpdate) {
    if (patch.provider === 'codex') {
      nextFrontend = {provider: 'codex'};
    } else {
      setOptionalString(nextFrontend, 'provider', patch.provider);
      setOptionalString(nextFrontend, 'model', patch.model);
      setOptionalString(nextFrontend, 'voice', patch.voice);
      setOptionalString(
        nextFrontend,
        'protocol',
        patch.protocol as AmphionLiveFrontendConfig['protocol'] | null | undefined
      );
      setOptionalString(
        nextFrontend,
        'transport',
        patch.transport as AmphionLiveFrontendConfig['transport'] | null | undefined
      );
      setOptionalString(nextFrontend, 'websocketUrl', patch.websocketUrl);
      setOptionalString(nextFrontend, 'baseUrl', patch.baseUrl);
      setOptionalString(
        nextFrontend,
        'promptLanguage',
        patch.promptLanguage as AmphionLiveFrontendConfig['promptLanguage'] | null | undefined
      );
      setOptionalString(nextFrontend, 'apiKeyEnv', patch.apiKeyEnv);
      setOptionalString(
        nextFrontend,
        'authHeader',
        patch.authHeader as AmphionLiveFrontendConfig['authHeader'] | null | undefined
      );
      // Clean fields that do not apply to AmphionLive-1.0 when switching provider directly.
      if (AMPHIONLIVE_PROVIDERS.has(nextFrontend.provider ?? '')) {
        delete nextFrontend.protocol;
        delete nextFrontend.transport;
        delete nextFrontend.baseUrl;
        delete nextFrontend.authHeader;
        if (!nextFrontend.websocketUrl) nextFrontend.websocketUrl = AMPHIONLIVE_HOSTED_WS_URL;
        if (
          frontendError &&
          patch.apiKeyEnv === undefined &&
          detectVoicePreset(nextFrontend) === 'amphionlive'
        ) {
          nextFrontend.apiKeyEnv = AMPHIONLIVE_HOSTED_API_KEY_ENV;
        }
      }
    }
  }

  const nextConfig: AmphionLiveConfig = {...config};
  if (Object.keys(nextFrontend).length > 0) {
    nextConfig.frontend = nextFrontend;
  } else {
    delete nextConfig.frontend;
  }

  saveAmphionLiveConfig(nextConfig, path);

  if (patch.apiKey !== undefined) {
    const keyName = canonicalEnvName(nextConfig.frontend?.apiKeyEnv ?? DEFAULT_API_KEY_ENV);
    const envPath = join(dirname(path), '.env');
    if (patch.apiKey === null || !patch.apiKey.trim()) {
      unsetEnvVariable(envPath, keyName);
      delete process.env[keyName];
    } else {
      const value = patch.apiKey.trim();
      setEnvVariable(envPath, keyName, value);
      process.env[keyName] = value;
    }
  }

  let projectWarning: string | undefined;
  if (
    isProjectConfigPath(path) &&
    !projectConfigTrusted() &&
    projectEndpointFields(nextConfig).length > 0
  ) {
    projectWarning = `Endpoint fields in project config ${path} are ignored unless AMPHIONLIVE_TRUST_PROJECT_CONFIG=1; move them to ${userConfigPath()}.`;
  }

  const snapshot = await readVoiceConfigSnapshot(options);
  return {snapshot, ...(projectWarning ? {projectWarning} : {})};
}

function checkWritableDestination(file: string): void {
  if (existsSync(file)) {
    if (!statSync(file).isFile()) throw new Error(`Expected a regular file at ${file}`);
    accessSync(file, constants.R_OK | constants.W_OK);
    return;
  }
  // The save functions create missing parent directories recursively.
  let parent = dirname(file);
  while (!existsSync(parent) && dirname(parent) !== parent) parent = dirname(parent);
  if (!statSync(parent).isDirectory()) throw new Error(`Expected a directory at ${parent}`);
  accessSync(parent, constants.W_OK | constants.X_OK);
}

/**
 * Redeems an AmphionLive invite code against the configured gateway (defaulting
 * to `wss://live.fourhz.ai/api/preview/voice`), creates a personal SK (or saves
 * the account refresh token when returned), stores it privately beside the user
 * config, and selects the hosted `amphionlive-1` frontend.
 */
export async function redeemAmphionLiveInvite(
  request: AmphionLiveInviteRequest,
  options: ReadVoiceConfigOptions & {readonly fetchImpl?: typeof fetch}
): Promise<AmphionLiveInviteResult> {
  if (options.voiceActive) {
    throw new Error('Stop AmphionLive voice before activating an AmphionLive invite code.');
  }
  const code = request.code.trim().toUpperCase();
  if (!code) throw new Error('Invite code is required.');
  const path = resolveEditableConfigPath(options.configPath);
  const userPath = options.configPath ?? userConfigPath();
  readEditableConfig(path);
  const displayName = request.displayName?.trim() || hostname() || 'DSH User';
  const websocketUrl = request.websocketUrl?.trim() || AMPHIONLIVE_HOSTED_WS_URL;
  const core = await import('@amphionlive/core');
  const origin = core.gatewayOrigin(websocketUrl);
  const fetchImpl = options.fetchImpl ?? fetch;

  // The server decides whether redemption returns an account or a personal key.
  // Check both possible destinations before spending the single-use code.
  for (const file of [path, join(dirname(path), '.env'), core.accountPath(userPath)]) {
    checkWritableDestination(file);
  }

  const redeemResponse = await fetchImpl(`${origin}/auth/invite/redeem`, {
    method: 'POST',
    headers: {'content-type': 'application/json', accept: 'application/json'},
    body: JSON.stringify({code, display_name: displayName, client: 'web'}),
  });
  const redeemData = (await redeemResponse.json().catch(() => ({}))) as Record<string, unknown>;
  if (!redeemResponse.ok) {
    const err =
      typeof redeemData.message === 'string'
        ? redeemData.message
        : typeof redeemData.error === 'string'
          ? redeemData.error
          : `HTTP ${redeemResponse.status}`;
    throw new Error(`Invite redemption failed (${err}).`);
  }

  const accessToken =
    typeof redeemData.access_token === 'string'
      ? redeemData.access_token
      : typeof redeemData.token === 'string'
        ? redeemData.token
        : undefined;
  const refreshToken =
    typeof redeemData.refresh_token === 'string' ? redeemData.refresh_token : undefined;
  const userObj =
    redeemData.user && typeof redeemData.user === 'object'
      ? (redeemData.user as {id?: string; display_name?: string; name?: string})
      : undefined;
  const resolvedName = userObj?.display_name ?? userObj?.name ?? displayName;

  let credentialKind: 'account' | 'key';
  let apiKeyToSave: string | undefined;

  if (refreshToken) {
    await core.saveAccount(core.accountPath(userPath), {
      server: origin,
      refresh_token: refreshToken,
      user: {
        ...(userObj?.id ? {id: userObj.id} : {}),
        display_name: resolvedName,
      },
      saved: Date.now(),
    });
    credentialKind = 'account';
  } else if (accessToken) {
    const keyResponse = await fetchImpl(`${origin}/auth/keys`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({name: `DSH · ${hostname()}`, expires_days: 365}),
    });
    const keyData = (await keyResponse.json().catch(() => ({}))) as Record<string, unknown>;
    if (!keyResponse.ok || typeof keyData.key !== 'string' || !keyData.key.trim()) {
      const err =
        typeof keyData.message === 'string'
          ? keyData.message
          : typeof keyData.error === 'string'
            ? keyData.error
            : `HTTP ${keyResponse.status}`;
      throw new Error(`Invite redeemed, but creating a personal API key failed (${err}).`);
    }
    apiKeyToSave = keyData.key.trim();
    credentialKind = 'key';
  } else {
    throw new Error('Server did not return an access or refresh token.');
  }

  const saved = await saveVoiceConfigPatch({
    ...options,
    configPath: path,
    patch: {
      provider: 'amphionlive-1',
      websocketUrl,
      ...(apiKeyToSave
        ? {
            apiKeyEnv: AMPHIONLIVE_HOSTED_API_KEY_ENV,
            apiKey: apiKeyToSave,
          }
        : {}),
    },
  });

  return {
    server: origin,
    displayName: resolvedName,
    credentialKind,
    config: saved.snapshot,
  };
}

/** Tests connectivity and credentials for the currently configured voice frontend. */
export async function probeVoiceFrontend(
  options: ReadVoiceConfigOptions & {readonly fetchImpl?: typeof fetch}
): Promise<AmphionLiveProbeResult> {
  const path = resolveEditableConfigPath(options.configPath);
  const config = readConfigOrEmpty(path);
  const frontend: AmphionLiveFrontendConfig = config.frontend ?? {...DEFAULT_VOICE_FRONTEND};
  const startedAt = Date.now();

  if (frontend.provider === 'codex') {
    const {readCodexCliCredential} = await import('@amphionlive/core/codex-auth');
    const credential = await readCodexCliCredential().catch(() => undefined);
    return {
      status: credential ? 'ready' : 'unauthorized',
      latencyMs: Date.now() - startedAt,
      detail: credential
        ? 'ChatGPT / Codex voice login credential found (~/.codex/auth.json).'
        : 'Not signed in to Codex CLI. Run `codex login` or switch to AmphionLive-1.0.',
    };
  }

  const provider = frontend.provider ?? 'openai-realtime';
  const apiKeyEnv = canonicalEnvName(frontend.apiKeyEnv ?? DEFAULT_API_KEY_ENV);
  const env = frontendEnvironment(path);
  let credential = amphionLiveEnv(apiKeyEnv, env)?.trim();

  if (!AMPHIONLIVE_PROVIDERS.has(provider)) {
    return {
      status: credential ? 'ready' : 'unauthorized',
      latencyMs: Date.now() - startedAt,
      detail: credential
        ? `${provider} (${frontend.protocol ?? 'openai-realtime'}) configured with ${apiKeyEnv}.`
        : `Missing API key in ${apiKeyEnv}. Enter it in Settings to use ${provider}.`,
    };
  }

  const wsUrl = frontend.websocketUrl?.trim();
  if (!wsUrl) {
    return {
      status: 'unconfigured',
      latencyMs: Date.now() - startedAt,
      detail:
        'AmphionLive-1.0 requires a WebSocket URL (for example wss://live.fourhz.ai/api/preview/voice).',
    };
  }

  const core = await import('@amphionlive/core');
  const origin = core.gatewayOrigin(wsUrl);
  if (!credential) {
    const userPath = options.configPath ?? userConfigPath();
    try {
      credential = await core.accountAccessToken(userPath, wsUrl);
    } catch (error) {
      return {
        status: 'unauthorized',
        latencyMs: Date.now() - startedAt,
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const headers: Record<string, string> = {accept: 'application/json'};
  if (credential) headers.authorization = `Bearer ${credential}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  timer.unref();
  try {
    let response = await fetchImpl(`${origin}/v1/models`, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (response.status === 404) {
      response = await fetchImpl(`${origin}/healthz`, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
    }
    const latencyMs = Date.now() - startedAt;
    if (response.status === 401 || response.status === 403) {
      return {
        status: 'unauthorized',
        latencyMs,
        detail: credential
          ? `${origin} rejected the saved key/account (HTTP ${response.status}).`
          : `${origin} requires sign-in, an invite code, or a personal SK (HTTP ${response.status}).`,
      };
    }
    if (!response.ok) {
      return {
        status: 'unavailable',
        latencyMs,
        detail: `${origin} returned HTTP ${response.status}.`,
      };
    }
    const body = (await response.json().catch(() => ({}))) as {
      data?: Array<{id?: unknown}>;
      models?: Array<{id?: unknown}>;
    };
    const rawModels = Array.isArray(body.data)
      ? body.data
      : Array.isArray(body.models)
        ? body.models
        : [];
    const models = rawModels
      .map(item => (typeof item?.id === 'string' ? item.id : undefined))
      .filter((id): id is string => Boolean(id));
    return {
      status: 'ready',
      latencyMs,
      detail: models.length
        ? `Connected to ${origin} (${models.join(', ')})`
        : `Connected to ${origin}`,
      ...(models.length ? {models} : {}),
    };
  } catch (error) {
    return {
      status: 'unavailable',
      latencyMs: Date.now() - startedAt,
      detail: `Could not reach ${origin}: ${error instanceof Error ? error.message : String(error)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Formats the current configuration into a readable `/live config` status message. */
export function formatVoiceConfigSummary(snapshot: AmphionLiveConfigSnapshot): string {
  const presetInfo = VOICE_MODEL_PRESETS.find(item => item.id === snapshot.preset);
  const title = presetInfo ? presetInfo.label : snapshot.provider;
  const authSummary =
    snapshot.provider === 'codex'
      ? 'ChatGPT / Codex login (~/.codex/auth.json)'
      : snapshot.hasApiKey
        ? `API key set (${snapshot.apiKeyEnv})`
        : snapshot.account
          ? `Signed in to ${snapshot.account.server}${snapshot.account.displayName ? ` as ${snapshot.account.displayName}` : ''}`
          : `Not signed in (no ${snapshot.apiKeyEnv})`;
  const lines = [
    `AmphionLive voice model: ${title}`,
    `Config file: ${snapshot.configPath}`,
    `Provider: ${snapshot.provider}`,
    ...(snapshot.model ? [`Model: ${snapshot.model}`] : []),
    ...(snapshot.voice ? [`Voice: ${snapshot.voice}`] : []),
    ...(snapshot.protocol ? [`Protocol: ${snapshot.protocol}`] : []),
    ...(snapshot.transport ? [`Transport: ${snapshot.transport}`] : []),
    ...(snapshot.websocketUrl ? [`WebSocket URL: ${snapshot.websocketUrl}`] : []),
    ...(snapshot.baseUrl ? [`Base URL: ${snapshot.baseUrl}`] : []),
    ...(snapshot.promptLanguage ? [`Prompt language: ${snapshot.promptLanguage}`] : []),
    `Auth: ${authSummary}`,
  ];
  return lines.join('\n');
}
