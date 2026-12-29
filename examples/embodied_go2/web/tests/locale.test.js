import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('Go2 controls follow dev mode and an explicit language override', async () => {
  const {useChinese, t} = await import('../src/locale.js');
  assert.equal(useChinese('?dev=1&bridge=off'), true);
  assert.equal(useChinese('?lang=zh-CN'), true);
  assert.equal(useChinese('?dev=1&lang=en'), false);
  assert.equal(useChinese('?bridge=off'), false);
  assert.equal(t('Sensors'), 'Sensors');
});

test('Chinese UI labels preserve scene, policy, and joint identifiers', async ctx => {
  const restore = Object.getOwnPropertyDescriptor(globalThis, 'location');
  ctx.after(() => {
    if (restore) Object.defineProperty(globalThis, 'location', restore);
    else delete globalThis.location;
  });
  globalThis.location = {search: '?bridge=off&environment=go2_rl_stairs&dev=1'};
  const {t, displayOptions, jointLabel, sensorText} = await import('../src/locale.js?test=zh');
  const get = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
  const {environments} = get('../assets/environments/manifest.json');
  const robot = get('../assets/robots/go2/robot.json');
  const options = displayOptions(Object.fromEntries(environments.map(e => [e.label, e.id])));
  assert.deepEqual(
    Object.values(options),
    environments.map(e => e.id)
  );
  assert.equal(options['楼梯'], 'go2_rl_stairs');
  for (const label of Object.keys(options)) assert.match(label, /\p{Script=Han}/u);
  const policy = robot.policy.options[0];
  assert.equal(displayOptions({[policy.label]: policy.id})['MoE 复杂地形'], 'moe_rough');
  assert.equal(t('Load / Disable Policy'), '加载 / 停用策略');
  assert.equal(t('Running'), '运行中');
  assert.equal(t('go2_rl_stairs'), 'go2_rl_stairs');
  assert.equal(t('Custom label'), 'Custom label');
  assert.equal(jointLabel('FL_hip'), '左前髋关节');
  assert.equal(sensorText('Front RGB-D: live RGBA view'), '前置: 实时画面');
});
