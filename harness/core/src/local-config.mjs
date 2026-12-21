import {existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';

// Shared by the plugin runtimes and the unbuilt local Web client.
export const DEFAULT_VOICE_FRONTEND = Object.freeze({
  provider: 'amphionlive-1',
  websocketUrl: 'ws://127.0.0.1:8765',
  voice: 'serena',
  apiKeyEnv: 'AMPHIONLIVE_LOCAL_API_KEY',
});

const LEGACY_NAME = 'livecode';
const LEGACY_ENV_PREFIX = 'LIVECODE_';
const PREFIX = 'AMPHIONLIVE_';
const WEB_KEY = 'AMPHIONLIVE_WEB_API_KEY';
const LEGACY_WEB_KEY = 'LIVECODE_AMPHIONLIVE_API_KEY';

/** The current setting name for a legacy alias or a custom variable. */
export function canonicalEnvName(/** @type {string} */ name) {
  if (name === LEGACY_WEB_KEY) return WEB_KEY;
  return name.startsWith(LEGACY_ENV_PREFIX) ? PREFIX + name.slice(LEGACY_ENV_PREFIX.length) : name;
}

/** Within one source the new name takes precedence. Unrelated names are used as given. */
export function amphionLiveEnvNames(/** @type {string} */ name) {
  const current = canonicalEnvName(name);
  if (current === WEB_KEY) return [WEB_KEY, LEGACY_WEB_KEY];
  if (current.startsWith(PREFIX)) return [current, LEGACY_ENV_PREFIX + current.slice(PREFIX.length)];
  return [current];
}

export function amphionLiveEnv(/** @type {string} */ name, env = process.env) {
  for (const candidate of amphionLiveEnvNames(name)) {
    if (env[candidate] !== undefined) return env[candidate];
  }
  return undefined;
}

/** User configuration directories in discovery order. */
export function configDirectories(home = homedir(), env = process.env) {
  const standard = join(home, '.config');
  const root = env.XDG_CONFIG_HOME ? resolve(home, env.XDG_CONFIG_HOME) : standard;
  return [...new Set([join(root, 'amphionlive'), join(root, LEGACY_NAME), join(standard, LEGACY_NAME)])];
}

/** Prefer the new file, then look for an existing file in a previous directory. */
export function userSettingsFile(/** @type {string} */ basename, home = homedir(), env = process.env) {
  const candidates = configDirectories(home, env).map(directory => join(directory, basename));
  return candidates.find(candidate => existsSync(candidate)) ?? candidates[0];
}

export function explicitConfigPath(cwd = process.cwd(), env = process.env) {
  const path = amphionLiveEnv('AMPHIONLIVE_CONFIG', env);
  return path ? resolve(cwd, path) : undefined;
}

/** Where a host keeps its own session state; keep using state from existing installs. */
export function hostDataDirectory(/** @type {string} */ parent) {
  const current = join(parent, 'amphionlive');
  const legacy = join(parent, LEGACY_NAME);
  return !existsSync(current) && existsSync(legacy) ? legacy : current;
}

export function projectSettingsFiles(cwd = process.cwd()) {
  return [join(cwd, '.amphionlive.json'), join(cwd, `.${LEGACY_NAME}.json`)];
}
