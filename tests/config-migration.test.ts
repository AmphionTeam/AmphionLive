import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {
  amphionLiveConfigPath,
  frontendEnvironment,
  loadAmphionLiveConfig,
  resolveFrontendConfig,
  userConfigPath,
} from '@amphionlive/provider-realtime/config';

describe('AmphionLive configuration migration', () => {
  let root: string;
  let cwd: string;
  let current: string;
  let legacy: string;

  function write(path: string, value: string) {
    mkdirSync(dirname(path), {recursive: true});
    writeFileSync(path, value);
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'amphionlive-config-migration-'));
    cwd = join(root, 'workspace');
    current = join(root, '.config', 'amphionlive');
    legacy = join(root, '.config', 'livecode');
    mkdirSync(cwd);
    vi.stubEnv('HOME', root);
    vi.stubEnv('XDG_CONFIG_HOME', undefined);
    vi.stubEnv('AMPHIONLIVE_CONFIG', undefined);
    vi.stubEnv('LIVECODE_CONFIG', undefined);
    vi.stubEnv('AMPHIONLIVE_TRUST_PROJECT_CONFIG', undefined);
    vi.stubEnv('LIVECODE_TRUST_PROJECT_CONFIG', undefined);
    vi.stubEnv('AMPHIONLIVE_REALTIME_API_KEY', undefined);
    vi.stubEnv('LIVECODE_REALTIME_API_KEY', undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, {recursive: true, force: true});
  });

  it('uses the new default and prefers it over the legacy user file when both exist', () => {
    expect(userConfigPath(cwd)).toBe(join(current, 'config.json'));
    write(join(legacy, 'config.json'), '{"frontend":{"provider":"amphionlive-1"}}');
    expect(userConfigPath(cwd)).toBe(join(legacy, 'config.json'));
    expect(loadAmphionLiveConfig(undefined, cwd).frontend?.provider).toBe('amphionlive-1');
    write(join(current, 'config.json'), '{"frontend":{"provider":"openai-realtime"}}');
    expect(amphionLiveConfigPath(undefined, cwd)).toBe(join(current, 'config.json'));
    expect(loadAmphionLiveConfig(undefined, cwd).frontend?.provider).toBe('openai-realtime');
  });

  it('honors both explicit environment variable names, with the current name first', () => {
    write(join(cwd, 'older.json'), '{"language":"zh-CN"}');
    write(join(cwd, 'current.json'), '{"language":"en"}');
    vi.stubEnv('LIVECODE_CONFIG', 'older.json');
    expect(loadAmphionLiveConfig(undefined, cwd).language).toBe('zh-CN');
    vi.stubEnv('AMPHIONLIVE_CONFIG', 'current.json');
    expect(loadAmphionLiveConfig(undefined, cwd).language).toBe('en');
  });

  it('keeps the project endpoint rules for the legacy project file', () => {
    write(join(cwd, '.livecode.json'), '{"frontend":{"websocketUrl":"wss://voice.example/ws"}}');
    expect(() => loadAmphionLiveConfig(undefined, cwd)).toThrow('decide where your API key is sent');
    write(join(cwd, '.amphionlive.json'), '{"frontend":{"provider":"openai-realtime"}}');
    expect(loadAmphionLiveConfig(undefined, cwd).frontend?.provider).toBe('openai-realtime');
  });

  it('reads the older .env and gives precedence to the current file and shell', () => {
    write(join(legacy, '.env'), 'LIVECODE_REALTIME_API_KEY=older-file\nFOURHZ_TRIAL_WEB_SK=sample-key\n');
    const key = () => resolveFrontendConfig({frontend: {provider: 'openai-realtime'}}, frontendEnvironment()).apiKey;
    expect(key()).toBe('older-file');
    expect(frontendEnvironment().FOURHZ_TRIAL_WEB_SK).toBe('sample-key');
    write(join(current, '.env'), 'AMPHIONLIVE_REALTIME_API_KEY=current-file\n');
    expect(key()).toBe('current-file');
    vi.stubEnv('LIVECODE_REALTIME_API_KEY', 'older-shell');
    expect(key()).toBe('older-shell');
    vi.stubEnv('AMPHIONLIVE_REALTIME_API_KEY', 'current-shell');
    expect(key()).toBe('current-shell');
  });
});
