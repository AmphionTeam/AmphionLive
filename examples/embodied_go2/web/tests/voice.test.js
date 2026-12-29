import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import loadMujoco from 'mujoco-js';
import {computeGo2Targets, Go2Controller, GO2_ACTUATORS} from '../assets/robots/go2/controller.js';
import {
  generatePinholeDirections,
  rayRangeToOpticalDepth,
  RobotSensorSuite,
} from '../src/utils/RobotSensorSuite.js';
import {VoiceDrive, prepareVoiceClock} from '../src/go2VoiceDrive.js';
import {createServices} from '../src/go2UI.js';
import {keyboardController as keys} from '../src/utils/KeyboardControl.js';

const forward = {op: 'move', direction: 'forward', axis: 0, sign: 1, pace: 0};
const right = {op: 'move', direction: 'right', axis: 2, sign: -1, pace: 0};

test('voice controller preempts, changes speed, cancels and times out on MuJoCo WASM', async () => {
  const mujoco = await loadMujoco();
  mujoco.FS.mkdir('/go2');
  mujoco.FS.mkdir('/go2/assets');
  const root = new URL('../assets/robots/go2/', import.meta.url);
  const files = JSON.parse(await readFile(new URL('index.json', root)));
  for (const file of files) mujoco.FS.writeFile(`/go2/${file}`, await readFile(new URL(file, root)));
  mujoco.FS.writeFile(
    '/go2/scene.xml',
    '<mujoco><include file="go2.xml"/><option timestep="0.002"/><worldbody><geom type="plane" size="0 0 .1" group="3"/><geom type="box" pos="3 0 1" size=".05 3 3" group="3"/></worldbody></mujoco>'
  );
  const model = mujoco.MjModel.loadFromXML('/go2/scene.xml');
  const data = new mujoco.MjData(model);
  let wallTime = 0;
  const controller = new Go2Controller(() => wallTime);
  await controller.initialize(model, data, mujoco);
  const robot = JSON.parse(await readFile(new URL('robot.json', root)));
  const suite = new RobotSensorSuite(mujoco);
  suite.configure(robot, model, data);

  keys.customController = controller;
  const demo = {sensorSuite: suite, params: {paused: false}, rt: {valid: true, metrics: {valid: true}}};
  const api = createServices(demo);
  const feedback = [];
  const v = new VoiceDrive(
    api,
    controller.motion,
    () => wallTime,
    x => feedback.push(x)
  );
  const command = (seq, action) => v.apply({seq, action});
  const advance = async seconds => {
    for (let i = 0; i < Math.round(seconds / 0.002); i++) {
      if (i % 20 === 0) v.tick();
      await controller.step({}, model, data, mujoco);
      mujoco.mj_step(model, data);
      wallTime += 0.002;
    }
  };
  await advance(1);
  const start = api.state().pose[0];
  command(1, forward);
  await advance(1.6);
  assert.ok(api.state().pose[0] - start > 0.04);
  command(2, {op: 'speed', pace: -1});
  assert.equal(controller.twist.linearX, 0.12);
  command(3, {op: 'hold'});
  assert.equal(controller.twist.linearX, 0);
  command(4, right);
  const yaw = api.state().pose[2];
  await advance(1.8);
  assert.ok(api.state().pose[2] < yaw - 0.05);
  command(5, {op: 'stop'});
  command(4, right);
  await advance(1.2);
  assert.equal(controller.twist.angularZ, 0);
  assert.equal(v.job, null);
  assert.equal(feedback.at(-1).phase, 'stopped');
  command(6, {...forward, amount: 0.3});
  const target = api.state().motion.goal;
  command(7, {op: 'speed', pace: -1});
  assert.deepEqual(api.state().motion.goal, target);
  v.close();
  assert.equal(controller.motion.active, false);
  command(8, {...forward, seconds: 0.2});
  await advance(0.5);
  assert.equal(feedback.at(-1).phase, 'timeout');
  command(9, forward);
  api.StopMove();
  assert.throws(() => v.tick());
  assert.equal(controller.motion.active, false);
  suite.configure(null, null, null);
  await controller.dispose();
  data.delete();
  model.delete();
});

test('voice startup separates policy load overrun from real-time execution', async () => {
  const events = [];
  const demo = {
    rt: {valid: false},
    restartClock() {
      events.push('reset');
      this.rt = null;
    },
  };
  const api = {
    StopMove() {
      events.push('stop');
    },
  };
  const paint = async () => {
    demo.rt = {valid: true};
  };
  assert.ok(await prepareVoiceClock(demo, api, () => true, paint));
  assert.ok(await prepareVoiceClock(demo, api, () => true, paint));
  assert.equal(await prepareVoiceClock(demo, api, () => false, paint), false);
  assert.deepEqual(events, ['stop', 'reset', 'stop']);
  demo.rt.valid = false;
  await assert.rejects(
    prepareVoiceClock(
      demo,
      api,
      () => true,
      async () => {}
    ),
    /时钟/
  );
});

test('microphone worklet emits complete 80 ms PCM16 frames with clipping', async () => {
  const {runInNewContext} = await import('node:vm');
  const packets = [];
  let Frames;
  runInNewContext(await readFile(new URL('../src/go2Frames.js', import.meta.url), 'utf8'), {
    AudioWorkletProcessor: class {
      port = {postMessage: b => packets.push(new Int16Array(b))};
    },
    registerProcessor: (name, ctor) => {
      assert.equal(name, 'frames');
      Frames = ctor;
    },
  });
  const node = new Frames();
  for (let i = 0; i < 21; i++) node.process([[new Float32Array(128).fill(i < 10 ? 1 : -1)]]);
  assert.equal(packets.length, 2);
  assert.equal(packets[0].length, 1280);
  assert.equal(packets[0][1279], 32767);
  assert.equal(packets[1][0], -32768);
});
