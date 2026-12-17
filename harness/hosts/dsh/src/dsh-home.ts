/**
 * The DSH home AmphionLive keeps its DSH files under: `$DSH_HOME`, else `~/.dsh`, resolved
 * the way DSH's own `@deepseek-ai/dsh-home-paths` does. Apps built on DSH may set
 * their own home, so a pet, recording or export there never lands in another app's folder.
 */
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';

export function dshHome(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.DSH_HOME;
  const home = configured !== undefined && configured.trim() ? configured : join(homedir(), '.dsh');
  if (home === '~') return homedir();
  if (home.startsWith('~/') || home.startsWith('~\\')) return join(homedir(), home.slice(2));
  return resolve(home);
}

/** The pet's own folder: its saved position and its Electron data. */
export function desktopDataDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(dshHome(env), 'amphionlive-desktop');
}
