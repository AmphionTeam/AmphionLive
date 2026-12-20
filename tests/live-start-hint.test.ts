import {expect, it, vi} from 'vitest';
import {createAmphionLiveExtension} from '../harness/hosts/pi/src/extension.js';
import {createPiFake} from './support/pi-host.js';
import {isolateAmphionLiveConfig} from './support/config.js';
import {FakeAudioEngine, FakeProvider} from './support/testkit/index.js';

isolateAmphionLiveConfig('codex');

it('tells how to mute, hang up and change settings on the first start only', async () => {
  vi.stubEnv('AMPHIONLIVE_LANGUAGE', 'en');
  const host = createPiFake();
  createAmphionLiveExtension({
    createAudioEngine: () => new FakeAudioEngine(),
    createProvider: () => new FakeProvider(),
  })(host.pi as never);
  await host.emit('session_start');
  const hint =
    'AmphionLive is listening. Ctrl+Shift+M mutes, Ctrl+Shift+L hangs up, /live setup changes settings.';
  const hints = () =>
    host.ui.notify.mock.calls.filter(([message]: [string]) => message === hint).length;
  try {
    const live = host.commands.get('live').handler;
    await live('start', host.context);
    expect(hints()).toBe(1);
    await live('stop', host.context);
    await live('start', host.context);
    expect(hints()).toBe(1);
  } finally {
    await host.emit('session_shutdown');
  }
});
