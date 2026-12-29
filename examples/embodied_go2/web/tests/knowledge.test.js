import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveVoice} from '../src/go2VoiceContext.js';
import {VoiceDrive} from '../src/go2VoiceDrive.js';

const rad = d => (Math.PI * d) / 180;
const pose = d => [0, 0, rad(d)];
const right = {op: 'move', direction: 'right', axis: 2, sign: -1, amount: 1.57, pace: 0};
const prev = {...right, start: pose(0)};
const adjust = {op: 'relative', scope: 'any', angle: rad(30), distance: 0.2};
test('measured yaw, relative adjustments, total target, wrap and overshoot', () => {
  const now = pose(-40);
  assert.equal(resolveVoice(adjust, prev, now).amount, rad(30));
  assert.equal(resolveVoice({...adjust, reverse: true}, prev, now).sign, 1);
  const total = deg => ({op: 'total', scope: 'turn', angle: rad(deg)});
  assert.ok(Math.abs(resolveVoice(total(60), prev, now).amount - rad(20)) < 1e-7);
  assert.equal(resolveVoice(total(30), prev, now).op, 'confirming');
  assert.ok(
    Math.abs(resolveVoice(total(60), {...prev, start: pose(-160)}, pose(160)).amount - rad(20)) < 1e-7
  );
  assert.throws(() => resolveVoice(adjust, null, now));
  assert.throws(() => resolveVoice({op: 'repeat'}, prev, now));
  assert.equal(resolveVoice({op: 'repeat'}, {...prev, completed: true}, now).amount, 1.57);
  assert.equal(resolveVoice(adjust, {axis: 0, sign: 1}, now).amount, 0.2);
  assert.equal(
    resolveVoice({...adjust, op: 'side_hint', sign: -1}, {axis: 1, sign: 1}, now).direction,
    'strafe_right'
  );
});
test('pause speed edit does not restart, resume preserves goal, late or cancelled intent cannot move', () => {
  let now = 0,
    pos = pose(0),
    goal = null,
    status = 'idle',
    seq = 0;
  const v = [0, 0, 0, 0, 0, 0],
    motion = {version: 0, c: {data: {qvel: v}}};
  const api = {
    state: () => ({pose: pos, motion: {goal, status}, clock: {valid: true}}),
    StopMove() {
      status = 'idle';
      motion.version++;
    },
    avoid: {
      SwitchSet() {},
      UseRemoteCommandFromApi() {},
      MoveToIncrementPosition(x, y, a) {
        goal = [x, y, pos[2] + a];
        status = 'position';
      },
      MoveToAbsolutePosition(...g) {
        goal = g;
        status = 'position';
      },
    },
  };
  const reports = [];
  const d = new VoiceDrive(
    api,
    motion,
    () => now,
    x => reports.push(x.phase)
  );
  const act = action => d.apply({seq: ++seq, action});
  act(right);
  pos = pose(-40);
  act({op: 'hold'});
  act({op: 'speed', pace: -1});
  assert.equal(d.job, null);
  assert.equal(d.held.level, 0);
  act({op: 'resume'});
  assert.equal(goal[2], -1.57);
  v[5] = -0.2;
  act(adjust);
  assert.equal(d.job, null);
  pos = pose(-42);
  v[5] = 0;
  d.tick();
  now += 0.1;
  d.tick();
  assert.ok(Math.abs(goal[2] - rad(-72)) < 1e-7);
  act({op: 'stop'});
  act(adjust);
  assert.equal(d.job, null);
  pos = pose(0);
  act(right);
  pos = pose(-40);
  act({op: 'total', angle: rad(30)});
  assert.equal(reports.at(-1), 'confirming');
  act({op: 'confirm'});
  assert.ok(Math.abs(goal[2] - rad(-30)) < 1e-7);
  status = 'reached';
  d.tick();
  act(adjust);
  assert.ok(d.job);
  status = 'obstacle';
  d.tick();
  act(adjust);
  assert.equal(d.job, null);
  act(right);
  v[5] = 0.2;
  act(adjust);
  act({op: 'stop'});
  now += 1;
  d.tick();
  assert.equal(d.job, null);
  assert.equal(d.pending, null);
});
