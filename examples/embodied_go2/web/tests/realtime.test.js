import test from 'node:test';
import assert from 'node:assert/strict';
import {Go2Controller} from '../assets/robots/go2/controller.js';
import {Realtime} from '../src/go2Motion.js';

test('Go2 command limits and one second expiry measured from last valid input', () => {
  let t = 0;
  const c = new Go2Controller(() => t);
  const m = c.motion;
  for (const v of [
    [3.8, 1, 4],
    [-2.5, -1, -4],
  ]) {
    assert.equal(m.submit('Move', v, false), 0);
    assert.deepEqual(Object.values(c.twist), v);
  }
  t = 0.3;
  for (const v of [[3.81, 0, 0], [-2.501, 0, 0], [0, -1.1, 0], [0, 0, 4.01], [0, 0, NaN], [true, 0, 0], []])
    assert.throws(() => m.submit('Move', v, false));
  t = 0.999;
  m.update();
  assert.equal(c.twist.linearX, -2.5);
  t = 1;
  m.update();
  assert.equal(c.twist.linearX, 0);
  assert.equal(m.status, 'expired');
  assert.equal(c.setTwist({linearX: 3.8}), true);
  assert.equal(c.setTwist({linearX: 3.9}), false);
  t = 2;
  m.update();
  assert.equal(c.twist.linearX, 0);
});
test('Go2 avoidance requires both gates, body goals rotate and obstacle interrupts', () => {
  const c = new Go2Controller(() => 1);
  c.baseBody = 0;
  c.data = {qpos: [1, 2], xmat: [0, -1, 0, 1, 0, 0, 0, 0, 1]};
  const m = c.motion;
  const move = v => m.submit('Move', v, true);
  const delta = v => m.submit('MoveToIncrementPosition', v, true);
  assert.throws(() => move([0, 0, 0]));
  m.set('enabled', true);
  assert.throws(() => move([0, 0, 0]));
  m.set('api', true);
  assert.throws(() => m.submit('Move', [1, 0, 0], false));
  assert.equal(move([1.5, -1, 1.57]), 0);
  assert.throws(() => move([-1.51, 0, 0]));
  assert.throws(() => move([0, 0, 1.58]));
  assert.throws(() => delta([0, 2.01, 0]));
  assert.throws(() => delta([2.01, 0, 0]));
  assert.throws(() => delta([0, 0, -1.58]));
  delta([2, -2, 1.57]);
  assert.deepEqual(m.goal.slice(0, 2), [3, 4]);
  m.scan = () => ({ranges: [0.27], angleMin: 0, angleIncrement: 0.01});
  delta([0.5, 0, 0]);
  m.update();
  assert.equal(m.status, 'obstacle');
  assert.equal(c.twist.linearX, 0);
  m.submit('MoveToAbsolutePosition', [1, 2, Math.PI / 2], true);
  m.update();
  assert.equal(m.status, 'reached');
});
test('RUABench clock catches up without changing epoch and latches invalid runs', () => {
  const r = new Realtime(2, 0);
  r.observe(2, 0.28);
  assert.equal(r.metrics.status, 'warning');
  r.observe(2.3, 0.3);
  assert.equal(r.metrics.status, 'running');
  r.observe(2.31, 0.6);
  r.observe(2.59, 0.86);
  assert.equal(r.valid, false);
  r.observe(3, 1);
  assert.equal(r.valid, false);
  const h = new Realtime(0, 0);
  h.observe(0, 0.501);
  assert.equal(h.valid, false);
});
