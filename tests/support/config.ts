import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, beforeEach, vi} from 'vitest';

/**
 * Points AMPHIONLIVE_CONFIG at an isolated configuration for every test in the file,
 * so a developer's own frontend settings never pick a session's frontend.
 */
export function isolateAmphionLiveConfig(provider?: string): void {
  let directory: string | undefined;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'amphionlive-no-config-'));
    writeFileSync(join(directory, 'config.json'), JSON.stringify(provider ? {frontend: {provider}} : {}));
    vi.stubEnv('AMPHIONLIVE_CONFIG', join(directory, 'config.json'));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    if (directory) rmSync(directory, {recursive: true, force: true});
    directory = undefined;
  });
}
