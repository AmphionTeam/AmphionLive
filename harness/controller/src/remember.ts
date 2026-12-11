/**
 * Where `/live remember on` keeps the switches: the `switches` section of the user's own
 * config file. Every host reads and writes the same section, so a switch two hosts share
 * keeps one value, and a host writes the switches it has without dropping another's.
 */
import {existsSync} from 'node:fs';
import {
  loadAmphionLiveConfig,
  saveAmphionLiveConfig,
  type AmphionLiveConfig,
  type AmphionLiveSwitches,
} from '@amphionlive/provider-realtime/config';

/** The user's config as it stands; a missing file is an empty one, a broken one throws. */
export function readUserConfig(path: string): AmphionLiveConfig {
  return existsSync(path) ? loadAmphionLiveConfig(path, process.cwd(), {}) : {};
}

/** The remembered switches, or undefined while `remember` is off; a broken file throws. */
export function rememberedSwitches(path: string): AmphionLiveSwitches | undefined {
  const {switches} = readUserConfig(path);
  return switches?.remember ? switches : undefined;
}

/**
 * Writes `switches` over the remembered ones, keeping the keys another host wrote and the
 * config's other sections; `undefined` removes the whole section, as `/live remember off` does.
 */
export function saveRememberedSwitches(
  path: string,
  switches: AmphionLiveSwitches | undefined
): void {
  const config = readUserConfig(path);
  if (switches) config.switches = {...config.switches, ...switches};
  else if (config.switches) delete config.switches;
  else return;
  saveAmphionLiveConfig(config, path);
}
