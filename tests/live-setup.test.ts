import {expect, it, vi} from 'vitest';
import {createAmphionLiveExtension} from '../harness/hosts/pi/src/extension.js';
import {createPiFake} from './support/pi-host.js';
import {isolateAmphionLiveConfig} from './support/config.js';
import {FakeAudioEngine, FakeProvider} from './support/testkit/index.js';

isolateAmphionLiveConfig();

async function piHost() {
  vi.stubEnv('AMPHIONLIVE_LANGUAGE', 'en');
  const host = createPiFake();
  const audio = new FakeAudioEngine();
  createAmphionLiveExtension({
    createAudioEngine: () => audio,
    createProvider: () => new FakeProvider(),
  })(host.pi as never);
  await host.emit('session_start');
  return {host, audio, live: host.commands.get('live').handler};
}

it('/live mute mutes, and again unmutes', async () => {
  const {host, audio, live} = await piHost();
  try {
    await live('start', host.context);
    await live('mute', host.context);
    await live('mute', host.context);
    expect(audio.microphoneMuted).toEqual([true, false]);
  } finally {
    await host.emit('session_shutdown');
  }
});

it('a setting picked in /live setup opens its own dialog', async () => {
  const {host, live} = await piHost();
  const titles = () => host.ui.select.mock.calls.map(([title]: [string]) => title);
  try {
    // Voice: the ChatGPT voice login's voices, dismissed.
    host.ui.custom.mockResolvedValueOnce('voice');
    host.ui.select.mockResolvedValueOnce(undefined);
    await live('setup', host.context);
    expect(titles()).toEqual(['AmphionLive voice']);

    // Developer options, then the frontend in use.
    host.ui.custom.mockResolvedValueOnce('developer');
    host.ui.select.mockResolvedValueOnce('Show the voice frontend in use');
    await live('setup', host.context);
    expect(titles()).toEqual(['AmphionLive voice', 'Developer options']);
    expect(host.ui.select.mock.calls[1][1]).toEqual([
      'Record sessions as a dataset: off',
      'Export a past session',
      'AmphionLive-1.0 mode: delegation or Q&A',
      'Show the voice frontend in use',
    ]);
    expect(host.ui.notify.mock.calls.at(-1)?.[0]).toContain('AmphionLive · Codex voice');

    // Closed without a pick: nothing more opens.
    host.ui.custom.mockResolvedValueOnce(undefined);
    await live('setup', host.context);
    expect(titles()).toHaveLength(2);
  } finally {
    await host.emit('session_shutdown');
  }
});
