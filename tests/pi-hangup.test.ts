import {expect, it, vi} from 'vitest';
import {createAmphionLiveExtension} from '../harness/hosts/pi/src/extension.js';
import {createPiFake} from './support/pi-host.js';
import {isolateAmphionLiveConfig} from './support/config.js';
import {FakeAudioEngine, FakeProvider} from './support/testkit/index.js';

isolateAmphionLiveConfig('codex');

it.each(['\x03', '\x1b[99;5u'])('hangs up on Ctrl+C only during a call (%j)', async chord => {
  const host = createPiFake();
  const audio = new FakeAudioEngine();
  const remove = vi.fn();
  host.ui.onTerminalInput.mockReturnValue(remove);
  createAmphionLiveExtension({
    createAudioEngine: () => audio,
    createProvider: () => new FakeProvider(),
  })(host.pi as never);
  await host.emit('session_start');
  const key = host.ui.onTerminalInput.mock.calls[0][0];
  expect(key(chord)).toBeUndefined();
  try {
    await host.commands.get('live').handler('start', host.context);
    expect(audio.openDevicesCalls).toBe(1);
    expect(key('c')).toBeUndefined();
    expect(key(chord)).toEqual({consume: true});
    await vi.waitFor(() => expect(audio.closed).toBe(true));
    expect(key(chord)).toBeUndefined();
    expect(host.context.abort).not.toHaveBeenCalled();
  } finally {
    await host.emit('session_shutdown');
  }
  expect(remove).toHaveBeenCalled();
});
