// Synthetic audio only. Run on the relay before DNS, or against the public TLS endpoint afterwards.
import {request as httpRequest} from 'node:http';
import {request as httpsRequest} from 'node:https';
import {randomBytes, randomUUID} from 'node:crypto';
import {readFile, writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';

const base = new URL(process.env.RELAY_URL || 'https://live.fourhz.ai');
const host = 'live.fourhz.ai';
const send = base.protocol === 'https:' ? httpsRequest : httpRequest;
let cookie = '';
async function api(path, {method = 'GET', body, token, preview = false} = {}) {
  return new Promise((resolve, reject) => {
    const req = send({hostname: base.hostname, port: base.port || undefined, path, method, timeout: 65000,
      headers: {host: preview ? 'preview.live.fourhz.ai' : host, origin: 'https://' + host, cookie,
        ...(body ? {'content-type': 'application/json'} : {}), ...(token ? {authorization: 'Bearer ' + token} : {})}}, res => {
      const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => {
        if (res.headers['set-cookie']) cookie = res.headers['set-cookie'].map(x => x.split(';')[0]).join('; ');
        resolve({status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8')});
      }); res.on('error', reject);
    }); req.on('timeout', () => req.destroy(new Error('HTTP timeout'))); req.on('error', reject); req.end(body);
  });
}
assert.equal((await api('/app/?embed=1&lang=en')).status, 200);
assert.equal((await api('/user/bootstrap', {method: 'POST'})).status, 204);
assert.match(cookie, /^amphion_visitor=/);
const methods = JSON.parse((await api('/auth/methods')).text);
assert.equal(methods.publicDelegation, true);
const sessionResult = await api('/demo/session', {method: 'POST', body: '{}'});
assert.equal(sessionResult.status, 200, sessionResult.text.slice(0, 200));
const session = JSON.parse(sessionResult.text);
assert.ok(session.manage && session.previews);
const catalog = await api('/demo/workspaces', {token: session.manage});
assert.equal(catalog.status, 200);
const workspaces = JSON.parse(catalog.text);
for (const name of ['robot-yard', 'fourhz', 'blank']) {
  assert.ok(session.previews[name], name + ' preview ticket missing');
  const page = await api(`/demo-preview/${session.previews[name]}/index.html`);
  assert.equal(page.status, 200, name + ' page failed');
  assert.ok(page.text.length > 100, name + ' page empty');
  assert.match(page.headers['content-security-policy'], /sandbox/);
  assert.ok(!page.headers['content-security-policy'].includes('https://live.fourhz.cn'));
  console.log('preview OK:', name);
}
const hostedResult = await api('/auth/hosted', {method: 'POST', body: '{}'});
assert.equal(hostedResult.status, 200, hostedResult.text.slice(0, 200));
const hosted = JSON.parse(hostedResult.text);
console.log('hosted agent:', hosted.state || hosted.status || hosted.hosted?.state || 'created');
await writeFile('/tmp/fourhz-relay-smoke-session.json', JSON.stringify({cookie, session, hosted}), {mode: 0o600});

const pcm = await readFile(process.argv[2]);
function frame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  let header;
  if (data.length < 126) header = Buffer.from([128 | opcode, 128 | data.length]);
  else {header = Buffer.alloc(4); header[0] = 128 | opcode; header[1] = 254; header.writeUInt16BE(data.length, 2);}
  const key = randomBytes(4), masked = Buffer.from(data);
  for (let i = 0; i < masked.length; i++) masked[i] ^= key[i % 4];
  return Buffer.concat([header, key, masked]);
}
const report = {ready: false, userText: '', replyText: '', audioBytes: 0, errors: []};
await new Promise((resolve, reject) => {
  let socket, timer, feed, offset = -16000, pending = Buffer.alloc(0), finished = false;
  const finish = error => {if (finished) return; finished = true; clearTimeout(timer); clearInterval(feed); socket?.destroy(); error ? reject(error) : resolve();};
  timer = setTimeout(() => finish(new Error('Voice timeout: ' + JSON.stringify(report))), 70000);
  const req = send({hostname: base.hostname, port: base.port || undefined,
    path: '/?usage_scene=sg-relay-smoke&usage_session=' + randomUUID(),
    headers: {host, origin: 'https://' + host, cookie, connection: 'Upgrade', upgrade: 'websocket',
      'sec-websocket-key': randomBytes(16).toString('base64'), 'sec-websocket-version': '13', 'sec-websocket-protocol': 'livecode.pcm.v1'}});
  function receive(chunk) {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 2) {
      const opcode = pending[0] & 15; let size = pending[1] & 127, start = 2;
      if (size === 126) {if (pending.length < 4) return; size = pending.readUInt16BE(2); start = 4;}
      else if (size === 127) {if (pending.length < 10) return; size = Number(pending.readBigUInt64BE(2)); start = 10;}
      if (pending.length < start + size) return;
      const payload = pending.subarray(start, start + size); pending = pending.subarray(start + size);
      if (opcode === 2) report.audioBytes += payload.length;
      if (opcode === 9) socket.write(frame(10, payload));
      if (opcode !== 1) continue;
      const value = JSON.parse(payload.toString('utf8'));
      if (value.type === 'session.ready') {
        report.ready = true;
        feed = setInterval(() => {
          const audio = Buffer.alloc(2560);
          if (offset >= 0 && offset < pcm.length) pcm.copy(audio, 0, offset, offset + 2560);
          offset += 2560; socket.write(frame(2, audio));
        }, 80);
      }
      if (value.type === 'user.text') report.userText = value.text || report.userText + (value.delta || '');
      if (value.type === 'reply.text') report.replyText += value.delta || '';
      if (value.type === 'error') report.errors.push(value.code || value.message || 'unknown');
      if (value.type === 'reply.done' && report.audioBytes && report.userText) {
        report.replyText = value.text || report.replyText;
        socket.write(frame(1, JSON.stringify({type: 'session.end'})));
        finish();
      }
    }
  }
  req.on('upgrade', (res, remote, head) => {
    socket = remote; socket.on('error', finish); socket.on('close', () => {if (!finished) finish(new Error('Voice closed early: ' + JSON.stringify(report)));});
    socket.on('data', receive);
    socket.write(frame(1, JSON.stringify({type: 'session.start', mode: 'qa', voice: 'serena', greeting: false, prompt_language: 'en'})));
    if (head.length) receive(head);
  });
  req.on('response', res => {res.resume(); finish(new Error('WebSocket HTTP ' + res.statusCode));});
  req.on('error', finish); req.end();
});
assert.equal(report.ready, true); assert.ok(report.audioBytes > 0); assert.ok(report.userText); assert.ok(report.replyText);
console.log(JSON.stringify(report));
