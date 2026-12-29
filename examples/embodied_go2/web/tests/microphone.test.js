import test from 'node:test';
import assert from 'node:assert/strict';
import {bridgeName, openXVF3800} from '../src/go2Microphone.js';

const d = (deviceId, label = bridgeName, kind = 'audioinput') => ({deviceId, label, kind});
function media(list, opts = {}) {
  const calls = [],
    stopped = [];
  return {
    calls,
    stopped,
    async enumerateDevices() {
      return list[calls.length] || list[0];
    },
    async getUserMedia(c) {
      calls.push(c);
      if (opts.reject) throw opts.reject;
      const id = c.audio.deviceId?.exact || 'default';
      const track = {
        label: opts.label || bridgeName,
        readyState: 'live',
        getSettings: () => ({deviceId: opts.id || id}),
        stop: () => stopped.push(id),
      };
      return {getTracks: () => [track], getAudioTracks: () => [track]};
    },
  };
}
test('use the hardware input only, even when default and output are named alike', async () => {
  const m = media([
    [d('default'), d('a', 'MacBook'), d('s', bridgeName, 'audiooutput'), d('b', bridgeName + ' (2886:0056)')],
  ]);
  assert.ok(await openXVF3800(m));
  assert.deepEqual(
    m.calls.map(c => c.audio.deviceId),
    [{exact: 'b'}]
  );
});
test('stop permission stream before capture, including on failure', async () => {
  for (const present of [true, false]) {
    const m = media([[d('', '')], present ? [d('b')] : [d('a', 'MacBook')]]);
    if (present) assert.ok(await openXVF3800(m));
    else await assert.rejects(openXVF3800(m), /找不到/);
    assert.deepEqual(m.stopped, ['default']);
    assert.equal(m.calls.length, present ? 2 : 1);
  }
});
test('no fallback when ambiguous, unplugged, denied or substituted', async () => {
  for (const list of [[], [d('1'), d('2')], [d('a', 'MacBook')], [d('default')]]) {
    const m = media([list]);
    await assert.rejects(openXVF3800(m));
    assert.equal(m.calls.length, 0);
  }
  for (const opts of [{id: 'other'}, {label: 'other'}]) {
    const m = media([[d('b')]], opts);
    await assert.rejects(openXVF3800(m), /不符/);
    assert.deepEqual(m.stopped, ['b']);
  }
  await assert.rejects(openXVF3800(media([[d('', '')]], {reject: Error('denied')})), /denied/);
});
test('late permission and device responses cannot reopen a closed session', async () => {
  for (const entry of [d('', ''), d('b')]) {
    const m = media([[entry]]);
    assert.equal(await openXVF3800(m, () => !m.calls.length), null);
    assert.equal(m.stopped.length, 1);
  }
});

test('default microphone accepts a laptop input and releases stale streams', async () => {
  const {openMicrophone} = await import('../src/go2Microphone.js');
  let stopped = false;
  const stream = {
    getTracks: () => [
      {
        stop() {
          stopped = true;
        },
      },
    ],
  };
  const devices = {
    async getUserMedia({audio, video}) {
      assert.equal(audio.deviceId, undefined);
      assert.equal(video, false);
      return stream;
    },
  };
  assert.equal(await openMicrophone(devices, 'default', () => true), stream);
  assert.equal(stopped, false);
  assert.equal(await openMicrophone(devices, 'default', () => false), null);
  assert.equal(stopped, true);
});
