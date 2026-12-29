// Run from repo/tests. Same policy, controller and WASM as the browser, no rendering.
import {readFile} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import loadMujoco from 'mujoco-js';
import {Go2Controller} from '../assets/robots/go2/controller.js';
import {RobotSensorSuite} from '../src/utils/RobotSensorSuite.js';
import {VoiceDrive, SoundPause} from '../src/go2VoiceDrive.js';
import {createServices} from '../src/go2UI.js';
import {keyboardController as keys} from '../src/utils/KeyboardControl.js';
import {Realtime} from '../src/go2Motion.js';
const emit = x => process.stdout.write(JSON.stringify(x) + '\n');
const clock = () => performance.now() / 1000;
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
const controller = new Go2Controller(clock);
await controller.initialize(model, data, mujoco);
const robot = JSON.parse(await readFile(new URL('robot.json', root)));
const suite = new RobotSensorSuite(mujoco);
suite.configure(robot, model, data);

keys.customController = controller;
const demo = {sensorSuite: suite, params: {paused: false}, rt: {valid: true, metrics: {valid: true}}};
const api = createServices(demo);
// Node fetch doesn't read file: URLs. Read the released local JSON and
// ONNX unchanged, then restore the normal fetch implementation.
const fetchOrig = globalThis.fetch;
globalThis.fetch = async url =>
  url.protocol === 'file:' ? new Response(await readFile(url)) : fetchOrig(url);
await controller.policyCommand({action: 'load', id: 'moe_rough'}, model);
globalThis.fetch = fetchOrig;
const physics = async () => {
  await controller.step({}, model, data, mujoco);
  if (!controller.policy.status.loaded) throw Error(controller.policy.status.error);
  mujoco.mj_step(model, data);
};
for (let i = 0; i < 500; i++) await physics();
let mode = '',
  since = 0,
  seen = false,
  quiet = 0,
  nextTick = 0,
  stepping = false;
function snapshot() {
  return {
    pose: api.state().pose,
    speed: Math.hypot(data.qvel[0], data.qvel[1]),
    yawRate: data.qvel[5],
    rtf: demo.rt.metrics.rtf,
    peak: demo.rt.peak,
  };
}
const drive = new VoiceDrive(api, controller.motion, clock, (ack, label) => {
  mode = ack.phase;
  since = clock();
  seen = false;
  quiet = 0;
  emit({type: 'report', ack, label, ...snapshot()});
});
demo.rt = new Realtime(data.time, clock());
const incoming = [];
const onset = new SoundPause();
const timer = setInterval(async () => {
  if (stepping) return;
  stepping = true;
  try {
    const lag = demo.rt.observe(data.time, clock());
    if (!demo.rt.valid) {
      emit({type: 'overrun', ...snapshot()});
      process.exit(2);
    }
    while (incoming.length) {
      const msg = incoming.shift();
      if (msg.type === 'pcm' && process.env.SOUND_PAUSE === '1') {
        const b = Buffer.from(msg.data, 'base64');
        onset.feed(new Int16Array(b.buffer, b.byteOffset, b.length / 2), drive);
      } else drive.apply(msg);
    }
    if (clock() >= nextTick) {
      drive.tick();
      nextTick = clock() + 0.04;
    }
    for (let i = 0; i < Math.min(25, Math.floor(lag / 0.002)); i++) await physics();
    if (mode && !seen) {
      const dx = Math.hypot(data.qvel[0], data.qvel[1]),
        z = Math.abs(data.qvel[5]);
      const moving = mode === 'moving';
      if (moving ? (drive.job?.axis === 2 ? z > 0.1 : dx > 0.07) : dx < 0.035 && z < 0.06) {
        if (!quiet) quiet = clock();
        if (clock() - quiet >= (moving ? 0.04 : 0.12)) {
          seen = true;
          emit({
            type: moving ? 'motion' : 'rest',
            mode,
            seq: drive.seq,
            elapsed: clock() - since,
            ...snapshot(),
          });
        }
      } else quiet = 0;
    }
  } finally {
    stepping = false;
  }
}, 4);
const input = createInterface({input: process.stdin});
input.on('line', s => incoming.push(JSON.parse(s)));
input.on('close', () => {
  clearInterval(timer);
  drive.close();
  process.exit(0);
});
emit({type: 'ready', ...snapshot()});
