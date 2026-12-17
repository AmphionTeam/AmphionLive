// harness/controller/src/controller.ts: recording follows the transport the session's frontend uses.
import {existsSync, mkdtempSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import type {OrchestratorOptions} from '../harness/core/src/index.js';
import {createAmphionLiveExtension} from '../harness/hosts/pi/src/extension.js';
import {createPiFake} from './support/pi-host.js';
import {isolateAmphionLiveConfig} from './support/config.js';
import {FakeAudioEngine, FakeProvider} from './support/testkit/index.js';

isolateAmphionLiveConfig();

let recordDir: string;
beforeEach(() => {
  recordDir = mkdtempSync(join(tmpdir(), 'amphionlive-pi-record-'));
});
afterEach(() => rmSync(recordDir, {recursive: true, force: true}));

it.each(['duplex-websocket', 'websocket'])(
  'says a %s voice frontend is not recorded and keeps recording on for later sessions',
  async transport => {
    vi.stubEnv('AMPHIONLIVE_LANGUAGE', 'en');
    let frontendTransport = transport;
    let options: OrchestratorOptions | undefined;
    const host = createPiFake();
    createAmphionLiveExtension({
      recordDir,
      createAudioEngine: () => new FakeAudioEngine(),
      realtime: {provider: 'openai-realtime', apiKey: 'test-key'},
      createFrontendProvider: () =>
        Object.assign(new FakeProvider(), {
          configure: () => ({transportMode: frontendTransport}),
        }) as never,
      createSession: (_harness, _provider, _audio, sessionOptions) => {
        options = sessionOptions;
        return {start: async () => {}, stop: async () => {}};
      },
    })(host.pi as never);
    await host.emit('session_start');
    const notices = () => host.ui.notify.mock.calls.map(([message]: [string]) => message);
    try {
      const live = host.commands.get('live').handler;
      await live('record on', host.context);
      await live('start', host.context);
      expect(options?.deviceSelection?.recordDir).toBeUndefined();
      expect(
        notices().some(message => message.startsWith('This voice session is not recorded'))
      ).toBe(true);
      expect(notices().some(message => message.startsWith('Recording this'))).toBe(false);
      await live('stop', host.context);
      expect(notices()).not.toContain('Nothing was recorded.');
      // The raw folder made for the session is gone.
      expect(existsSync(recordDir) ? readdirSync(recordDir) : []).toEqual([]);
      // The switch stays on: a WebRTC session records.
      frontendTransport = 'webrtc';
      await live('start', host.context);
      expect(options?.deviceSelection?.recordDir).toBeDefined();
      expect(notices().some(message => message.startsWith('Recording this'))).toBe(true);
      await live('stop', host.context);
    } finally {
      await host.emit('session_shutdown');
    }
  }
);
