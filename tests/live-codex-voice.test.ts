import {expect, it, vi} from 'vitest';
import {createAmphionLiveExtension} from '../harness/hosts/pi/src/extension.js';
import {createPiFake} from './support/pi-host.js';
import {isolateAmphionLiveConfig} from './support/config.js';
import {FakeAudioEngine, FakeProvider} from './support/testkit/index.js';

isolateAmphionLiveConfig('codex');

it('picks a voice of the ChatGPT voice login and starts a session with it', async () => {
  vi.stubEnv('AMPHIONLIVE_LANGUAGE', 'en');
  const host = createPiFake();
  const providers: FakeProvider[] = [];
  createAmphionLiveExtension({
    createAudioEngine: () => new FakeAudioEngine(),
    createProvider: () => {
      const provider = new FakeProvider();
      providers.push(provider);
      return provider;
    },
  })(host.pi as never);
  await host.emit('session_start');
  const notices = () => host.ui.notify.mock.calls.map(([message]: [string]) => message);
  try {
    const live = host.commands.get('live').handler;
    await live('start', host.context);
    expect(providers.at(-1)?.session?.voice).toBe('cove');

    await live('voice Ember', host.context);
    expect(providers.at(-1)?.session?.voice).toBe('ember');
    expect(notices()).toContain('AmphionLive voice: ember · new session');

    await live('voice marin', host.context);
    expect(notices().at(-1)).toBe(
      'Unknown voice marin · choices: arbor, breeze, cove, ember, juniper, maple, sol, spruce, vale'
    );
    expect(providers.at(-1)?.session?.voice).toBe('ember');
  } finally {
    await host.emit('session_shutdown');
  }
});
