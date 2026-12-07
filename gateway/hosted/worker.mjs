import {existsSync, mkdirSync, readFileSync, writeFileSync, symlinkSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {personaConfig} from './policy.mjs';

const config = JSON.parse(readFileSync(existsSync('/run/livecode/bootstrap.json')
  ? '/run/livecode/bootstrap.json' : '/run/livecode.json', 'utf8'));
// LiveCode's part of the agent's system prompt: agent-policy.json, the file 设置 → 我的系统提示词 shows.
const policy = JSON.parse(readFileSync(new URL('./agent-policy.json', import.meta.url), 'utf8'));
const profile = '/tmp/dsh/profiles/livecode-hosted';
// A supervisor that mounts the per-user store at /run/livecode/sessions says so;
// otherwise (older supervisor) sessions stay on the tmpfs, as before.
const sessionRoot = config.sessions === true ? '/run/livecode/sessions/dsh' : '/tmp/dsh/sessions';
mkdirSync(profile, {recursive: true, mode: 0o700});
symlinkSync('/opt/livecode/node_modules', `${profile}/node_modules`);
writeFileSync(`${profile}/package.json`, JSON.stringify({name: 'livecode-hosted-profile',
  private: true, dsh: {profile: {bundles: ['@deepseek-ai/dsh-base']}}}));
// JSON is valid YAML; the profile contains references to scoped credentials only.
writeFileSync(`${profile}/cordis.patch.yml`, JSON.stringify([
  ...['hmr', 'credentials', 'authorization', 'deepseek-account', 'llm-deepseek-account',
    'session-title-llm', 'session-log-deepseek'].map(id => ({id, disabled: true})),
  {id: 'llm-pi-ai', config: {providers: {'livecode-hosted': {
    api: 'openai-completions', baseURL: config.model_url, apiKeyEnv: 'LIVECODE_HOSTED_MODEL_TOKEN',
    models: [{id: config.model, input: ['text'], reasoning: false,
      contextWindow: 65536, maxTokens: 8192}],
  }}}},
  // Conversation memory survives container reclaim: with a supervisor that mounts the
  // per-user store, DSH keeps session logs outside the tmpfs and the export ZIP.
  {id: 'session-persistence-jsonl', config: {root: sessionRoot}},
  // The base default reserves 65536 headroom tokens, which leaves a 64K window no
  // pressure budget, so DSH would only compact after a provider overflow error.
  // Compact proactively at 49152 tokens (min(0.8 W, W - output - headroom)).
  {id: 'compaction-basic', config: {headroomTokens: 8192, maxTokens: 4096}},
  {id: 'web-search-deepseek', config: {apiKeyEnv: 'LIVECODE_HOSTED_MODEL_TOKEN',
    baseURL: `${config.model_url}/search`, model: 'deepseek-v4-flash', maxUses: 2}},
  {id: 'system-prompt', config: personaConfig(policy, new Date())},
  // Isolation: the agent stays in workspace-write for the whole call. No approval ever reaches the phone
  // ('never' rejects every ask), and the danger-full-access preset is gone, so neither a phone tap nor a
  // session mode switch can lift the sandbox. The writable root is pinned to /workspace instead of the boot cwd
  // (a prewarmed container boots in /tmp).
  {id: 'sandbox-policy', config: {mode: 'workspace-write', workspaceRoot: '/workspace'}},
  {id: 'approval', config: {policy: 'never'}},
  {id: 'permission', config: {presets: {'workspace-write': {sandbox: 'workspace-write', approval: 'never'}},
    defaultPreset: 'workspace-write'}},
  {insert: [{id: 'livecode-hosted', name: '/opt/livecode/bridge.mjs'}]},
]), {mode: 0o600});
const child = spawn(process.execPath, ['/opt/livecode/node_modules/@deepseek-ai/dsh/lib/bin.js',
  '--profile', 'livecode-hosted'], {cwd: config.pool ? '/tmp' : '/workspace', stdio: 'inherit', env: {...process.env,
    DSH_HOME: '/tmp/dsh', DSH_TELEMETRY_DISABLED: '1', LIVECODE_SESSION_ROOT: sessionRoot,
    LIVECODE_SESSION_MAX_BYTES: String(config.session_max_bytes || 0),
    LIVECODE_HOSTED_MODEL_TOKEN: config.model_token}});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal));
child.once('exit', code => process.exit(code ?? 1));
