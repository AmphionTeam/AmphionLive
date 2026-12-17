import {homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {afterEach, expect, it, vi} from 'vitest';
import {desktopDataDir, dshHome} from '../harness/hosts/dsh/src/dsh-home.js';
import {recordingDir} from '../harness/hosts/dsh/src/recording.js';
import {defaultExportDir} from '../harness/hosts/dsh/src/export.js';

afterEach(() => vi.unstubAllEnvs());

it('follows DSH_HOME as DSH resolves it, and treats a blank one as unset', () => {
  expect(dshHome({})).toBe(join(homedir(), '.dsh'));
  expect(dshHome({DSH_HOME: '  '})).toBe(join(homedir(), '.dsh'));
  expect(dshHome({DSH_HOME: '~/.other-dsh-app'})).toBe(join(homedir(), '.other-dsh-app'));
  expect(dshHome({DSH_HOME: '/srv/dsh/'})).toBe(resolve('/srv/dsh'));
  expect(desktopDataDir({DSH_HOME: '/srv/dsh'})).toBe(resolve('/srv/dsh/amphionlive-desktop'));
});

it('puts recordings and exports under DSH_HOME unless their own directory is set', () => {
  vi.stubEnv('AMPHIONLIVE_RECORD_DIR', '');
  vi.stubEnv('AMPHIONLIVE_EXPORT_DIR', '');
  vi.stubEnv('DSH_HOME', '/srv/work-home');
  expect(recordingDir()).toBe(resolve('/srv/work-home/amphionlive-recordings'));
  expect(defaultExportDir()).toBe(resolve('/srv/work-home/amphionlive-exports'));
  vi.stubEnv('DSH_HOME', '');
  expect(recordingDir()).toBe(join(homedir(), '.dsh', 'amphionlive-recordings'));
  expect(defaultExportDir()).toBe(join(homedir(), '.dsh', 'amphionlive-exports'));
});
