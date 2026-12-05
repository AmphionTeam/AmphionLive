import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import path from 'node:path';

const executable = process.platform === 'win32' ? 'amphionlive-voice.exe' : 'amphionlive-voice';
const binary = process.argv[2] ?? path.resolve('harness/audio-io/crate/target/debug', executable);
const child = spawn(binary, [], {stdio: ['pipe', 'pipe', 'inherit']});
const exit = new Promise((resolve, reject) => {
  child.once('error', reject);
  child.once('exit', (code, signal) => resolve({code, signal}));
});

let pending = Buffer.alloc(0);
let requestId = 0;
const callbacks = new Map();

child.stdout.on('data', chunk => {
  pending = Buffer.concat([pending, chunk]);
  while (pending.length >= 4 && pending.length >= 4 + pending.readUInt32BE(0)) {
    const length = pending.readUInt32BE(0);
    const response = JSON.parse(pending.subarray(4, 4 + length).toString('utf8'));
    pending = pending.subarray(4 + length);
    if (response.id === undefined) continue;
    const callback = callbacks.get(response.id);
    assert.ok(callback, `unexpected response id ${response.id}`);
    callbacks.delete(response.id);
    callback(response);
  }
});

function send(type, fields = {}) {
  const id = requestId++;
  const body = Buffer.from(JSON.stringify({type, ...fields, id}));
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  return new Promise(resolve => {
    callbacks.set(id, response => {
      assert.equal(response.id, id);
      assert.equal(response.error, undefined);
      resolve(response);
    });
    child.stdin.write(Buffer.concat([header, body]));
  });
}

await send('hello', {protocol: 3});
const inputDevices = await send('listDevices', {kind: 'input'});
const outputDevices = await send('listDevices', {kind: 'output'});
assert.ok(Array.isArray(inputDevices.devices));
assert.ok(Array.isArray(outputDevices.devices));
for (const device of [...inputDevices.devices, ...outputDevices.devices]) {
  assert.equal(typeof device.id, 'string');
  assert.equal(typeof device.name, 'string');
}
const offer = await send('offer');
assert.match(offer.sdp, /^m=audio |\r\nm=audio /m);
assert.match(offer.sdp, /\r\na=candidate:/);
await send('setAudioControls', {microphoneMuted: true, speakerSuppressed: false});
const levels = await send('inspectLevels');
assert.equal(levels.microphonePeak, 0);
assert.equal(levels.speakerPeak, 0);
await send('close');
const result = await exit;
assert.deepEqual(result, {code: 0, signal: null});
assert.equal(callbacks.size, 0);
const summarize = devices =>
  devices.length === 0 ? '(none)' : devices.map(device => device.name).join(', ');
console.log(`input devices: ${summarize(inputDevices.devices)}`);
console.log(`output devices: ${summarize(outputDevices.devices)}`);
console.log('audio engine handshake passed');
