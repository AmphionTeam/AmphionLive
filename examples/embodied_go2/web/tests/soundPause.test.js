import test from 'node:test';
import assert from 'node:assert/strict';
import {SoundPause, VoiceDrive} from '../src/go2VoiceDrive.js';

const quiet = new Int16Array(1280);
const sound = Int16Array.from(quiet, (_, i) => (i % 2 ? 1200 : -1200));

test('local sound can only hold a current job, not cancel, authorize or rearm it', () => {
  const acks = [];
  const motion = {version: 1};
  const api = {
    state: () => ({clock: {valid: true}, pose: [0, 0, 0], motion: {status: 'position'}}),
    StopMove() {
      motion.version++;
    },
    avoid: {SwitchSet() {}},
  };
  const drive = new VoiceDrive(
    api,
    motion,
    () => 3,
    x => acks.push(x)
  );
  const detector = new SoundPause();
  const feed = frame => detector.feed(frame, drive);
  for (const f of [quiet, quiet, quiet, sound, sound]) assert.equal(feed(f), false);
  drive.seq = 5;
  drive.job = {until: 11, goal: [0, 0, -1.57], level: 1};
  for (const f of [sound, sound, quiet, quiet, quiet, sound, quiet, quiet, quiet])
    assert.equal(feed(f), false);
  assert.equal(feed(sound), false);
  assert.equal(feed(sound), true);
  assert.equal(acks.length, 1);
  assert.equal(acks[0].phase, 'holding');
  assert.equal(acks[0].seq, 5);
  assert.equal(drive.job, null);
  assert.deepEqual(drive.held.goal, [0, 0, -1.57]);
  assert.equal(drive.held.remaining, 8);
  for (const f of [quiet, quiet, quiet, sound, sound]) assert.equal(feed(f), false);
  drive.apply({seq: 6, action: {op: 'stop'}});
  assert.equal(drive.job, null);
  assert.equal(drive.held, null);
  assert.equal(acks.at(-1).phase, 'stopped');
  drive.job = {until: 11};
  motion.version++;
  for (const f of [quiet, quiet, quiet, sound, sound]) assert.equal(feed(f), false);
  assert.equal(acks.length, 2);
});

function setup() {
  const detector = new SoundPause();
  const drive = {
    job: null,
    pauseOnSound() {
      this.job = null;
      return true;
    },
  };
  const feed = (level, windows = 1, dc = 0) =>
    detector.feed(
      Int16Array.from({length: 320 * windows}, (_, i) => dc + (i % 2 ? level : -level)),
      drive
    );
  return {drive, feed};
}

test('can pause immediately after job starts but never on a short peak or DC shift', () => {
  const {drive, feed} = setup();
  feed(0, 12);
  drive.job = {};
  assert.equal(feed(0, 5, 2000), false);
  assert.equal(feed(2500, 4), false);
  assert.equal(feed(0, 1), false);
  assert.equal(feed(1200, 4), false);
  assert.equal(feed(1200), true);
});

test('learn steady background before motion and keep response to louder speech levels', () => {
  const {drive, feed} = setup();
  feed(700, 40);
  drive.job = {};
  assert.equal(feed(700, 6), false);
  assert.equal(feed(0, 12), false);
  assert.equal(feed(800, 12), false);
  assert.equal(feed(1800, 5), true);
});

test('no stale onset on a replacement command or speech already in progress', () => {
  const {drive, feed} = setup();
  feed(0, 12);
  feed(2300, 3);
  drive.job = {};
  assert.equal(feed(2300, 8), false);
  feed(0, 12);
  feed(2300, 4);
  drive.job = {};
  assert.equal(feed(2300, 5), false);
  feed(0, 12);
  assert.equal(feed(1100, 5), true);
});

test('short microphone blocks preserve every sample and brake before the next wire packet', async () => {
  const {VoicePackets} = await import('../src/go2VoiceDrive.js');
  const {readFile} = await import('node:fs/promises');
  const {runInNewContext} = await import('node:vm');
  const wire = new VoicePackets(),
    packets = [],
    onset = new SoundPause();
  const drive = {
    job: null,
    pauseOnSound() {
      this.job = null;
      return true;
    },
  };
  let Frames,
    blocks = 0,
    heldAt;
  runInNewContext(await readFile(new URL('../src/go2Frames.js', import.meta.url), 'utf8'), {
    AudioWorkletProcessor: class {
      port = {
        postMessage: b => {
          const block = new Int16Array(b);
          assert.equal(block.length, 320);
          blocks++;
          if (onset.feed(block, drive)) heldAt = blocks;
          const packet = wire.push(block);
          if (packet) packets.push(packet);
        },
      };
    },
    registerProcessor: (_, ctor) => {
      Frames = ctor;
    },
  });
  const node = new Frames({processorOptions: {shortBlocks: true}});
  const expected = [];
  for (let i = 0; i < 50; i++) {
    if (i === 30) drive.job = {};
    const input = Float32Array.from({length: 128}, (_, j) => (i < 30 ? 0 : ((j % 2 ? 1 : -1) * i) / 100));
    for (const x of input) expected.push(Math.round(x * 32768));
    node.process([[input]]);
  }
  assert.equal(heldAt, 17);
  assert.equal(blocks, 20);
  assert.equal(packets.length, 5);
  assert.ok(packets.every(p => p.length === 1280));
  assert.deepEqual(
    packets.flatMap(p => Array.from(p)),
    expected
  );
  assert.equal(wire.push(sound), sound);
  assert.throws(() => wire.push(new Int16Array(100)), /分包/);
});

test('late stop or arrival reports cannot contradict an active motion', async () => {
  const {staleMotionReply} = await import('../src/go2VoiceDrive.js');
  const drive = {job: {until: 12}};
  for (const text of ['已停下。', '好，已经停止', '到位了！', '已到位']) {
    assert.ok(staleMotionReply(text, drive));
    assert.equal(staleMotionReply(text, {job: null}), false);
  }
  for (const text of ['好，向右转。', '好，停下。', '要不要停下？', '没到位', '已']) {
    assert.equal(staleMotionReply(text, drive), false);
  }
  assert.deepEqual(drive.job, {until: 12});
});
