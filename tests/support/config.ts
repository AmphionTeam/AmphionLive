import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, beforeEach, vi} from 'vitest';

/**
 * Points LIVECODE_CONFIG at an empty configuration for every test in the file,
 * so a developer's own frontend settings never pick a session's frontend.
 */
export function isolateLiveCodeConfig(): void {
  let directory: string | undefined;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'livecode-no-config-'));
    writeFileSync(join(directory, 'config.json'), '{}');
    vi.stubEnv('LIVECODE_CONFIG', join(directory, 'config.json'));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    if (directory) rmSync(directory, {recursive: true, force: true});
    directory = undefined;
  });
}
