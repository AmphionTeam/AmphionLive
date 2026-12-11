import {spawn, spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import http from 'node:http';
import {homedir} from 'node:os';
import path from 'node:path';
import process from 'node:process';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = path.join(root, 'harness/audio-io/crate/Cargo.toml');
const executable = process.platform === 'win32' ? 'amphionlive-voice.exe' : 'amphionlive-voice';
const requestedBinary = process.argv[2] ?? process.env.AMPHIONLIVE_AUDIO_BINARY;
const debugBinary = path.join(root, 'harness/audio-io/crate/target/debug', executable);

function resolveBinary() {
  if (requestedBinary) {
    const resolved = path.resolve(requestedBinary);
    if (!existsSync(resolved)) throw new Error(`Audio engine binary not found: ${resolved}`);
    return resolved;
  }

  console.log('Building the audio engine...');
  const env = {...process.env};
  if (process.platform === 'linux' && existsSync('/usr/bin/pkg-config')) {
    // Conda often shadows pkg-config without exposing system PulseAudio metadata.
    env.PKG_CONFIG = '/usr/bin/pkg-config';
  }
  const cargoInHome = path.join(homedir(), '.cargo', 'bin', process.platform === 'win32' ? 'cargo.exe' : 'cargo');
  const cargo = existsSync(cargoInHome) ? cargoInHome : 'cargo';
  const result = spawnSync(cargo, ['build', '--manifest-path', manifest], {
    cwd: root,
    env,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0 || !existsSync(debugBinary)) {
    throw new Error('Could not build the audio engine');
  }
  return debugBinary;
}

class SidecarClient {
  constructor(binary) {
    this.child = spawn(binary, [], {
      cwd: root,
      env: process.env,
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    this.pendingBytes = Buffer.alloc(0);
    this.nextId = 0;
    this.pendingRequests = new Map();
    this.closed = false;
    this.exit = new Promise((resolve, reject) => {
      this.child.once('error', reject);
      this.child.once('exit', (code, signal) => resolve({code, signal}));
    });
    this.child.stdout.on('data', chunk => this.handleData(chunk));
    this.child.once('error', error => this.rejectAll(error));
    this.child.once('exit', (code, signal) => {
      if (!this.closed) {
        const reason = signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`;
        this.rejectAll(new Error(`Audio engine exited with ${reason}`));
      }
    });
  }

  async start() {
    await this.send('hello', {protocol: 3});
  }

  handleData(chunk) {
    this.pendingBytes = Buffer.concat([this.pendingBytes, chunk]);
    while (
      this.pendingBytes.length >= 4 &&
      this.pendingBytes.length >= 4 + this.pendingBytes.readUInt32BE(0)
    ) {
      const length = this.pendingBytes.readUInt32BE(0);
      const message = JSON.parse(this.pendingBytes.subarray(4, 4 + length).toString('utf8'));
      this.pendingBytes = this.pendingBytes.subarray(4 + length);
      const callback = this.pendingRequests.get(message.id);
      if (!callback) continue;
      this.pendingRequests.delete(message.id);
      if (message.error) callback.reject(new Error(message.error));
      else callback.resolve(message);
    }
  }

  rejectAll(error) {
    for (const callback of this.pendingRequests.values()) callback.reject(error);
    this.pendingRequests.clear();
  }

  send(type, fields = {}) {
    if (!this.child.stdin.writable) return Promise.reject(new Error('Audio engine is not running'));
    const id = this.nextId++;
    const body = Buffer.from(JSON.stringify({type, ...fields, id}));
    const header = Buffer.alloc(4);
    header.writeUInt32BE(body.length);
    return new Promise((resolve, reject) => {
      this.pendingRequests.set(id, {resolve, reject});
      this.child.stdin.write(Buffer.concat([header, body]), error => {
        if (!error || !this.pendingRequests.delete(id)) return;
        reject(error);
      });
    });
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    try {
      if (this.child.stdin.writable) await this.send('close');
      await this.exit;
    } finally {
      if (this.child.exitCode === null) this.child.kill();
      this.rejectAll(new Error('Audio doctor stopped'));
    }
  }
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(value));
}

async function readJson(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 1_000_000) throw new Error('Request body is too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const page = String.raw`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>AmphionLive audio doctor</title>
  <style>
    :root { color-scheme: dark; font-family: ui-sans-serif, system-ui, sans-serif; }
    body { margin: 0 auto; padding: 32px 20px; max-width: 820px; background: #101417; color: #e9eef2; }
    h1 { margin-bottom: 8px; } .muted { color: #9eabb5; }
    section { background: #192126; border: 1px solid #334048; border-radius: 12px; padding: 18px; margin: 16px 0; }
    label { display: block; margin: 10px 0 4px; } select, button { font: inherit; }
    select { width: 100%; padding: 9px; background: #101417; color: inherit; border: 1px solid #53636d; border-radius: 6px; }
    button { padding: 10px 16px; margin: 10px 8px 0 0; border: 0; border-radius: 7px; cursor: pointer; background: #58a6ff; color: #07111a; font-weight: 700; }
    button.secondary { background: #3a464e; color: #e9eef2; } button:disabled { opacity: .45; cursor: default; }
    .meter { height: 15px; overflow: hidden; background: #0b0f12; border-radius: 8px; margin: 5px 0 12px; }
    .meter > div { height: 100%; width: 0; background: linear-gradient(90deg, #2bd576, #f0cb4d, #ef665b); transition: width .1s linear; }
    .checks { display: grid; grid-template-columns: 1fr auto; gap: 8px 16px; }
    .pass { color: #54dc8a; } .wait { color: #f0cb4d; } .fail { color: #ff786e; }
    code { background: #0b0f12; padding: 2px 5px; border-radius: 4px; }
  </style>
</head>
<body>
  <h1>AmphionLive audio doctor</h1>
  <p class="muted">Account-free loop test: this page sends a synthetic 700 Hz WebRTC track to the Rust sidecar, while the sidecar returns your processed microphone track.</p>

  <section>
    <h2>1. Devices</h2>
    <label for="input">Microphone</label><select id="input"></select>
    <label for="output">Speaker</label><select id="output"></select>
    <p class="muted">The tone becomes audible after Start. Begin with low system volume.</p>
    <button id="start">Start diagnostic</button><button id="stop" class="secondary" disabled>Stop</button>
    <p id="status">Ready.</p>
  </section>

  <section>
    <h2>2. Live checks</h2>
    <div class="checks">
      <span>WebRTC peer</span><strong id="peer" class="wait">waiting</strong>
      <span>Browser tone reaches sidecar decoder</span><strong id="downlink" class="wait">waiting</strong>
      <span>Sidecar microphone reaches browser</span><strong id="uplink" class="wait">waiting</strong>
    </div>
    <label>Sidecar microphone peak (after AEC/NS/AGC)</label><div class="meter"><div id="micMeter"></div></div>
    <label>Sidecar speaker peak (before suppression)</label><div class="meter"><div id="speakerMeter"></div></div>
    <label>Browser-received microphone peak</label><div class="meter"><div id="remoteMeter"></div></div>
    <label>700 Hz residual in returned microphone</label><div class="meter"><div id="residualMeter"></div></div>
  </section>

  <section>
    <h2>3. Controls and AEC check</h2>
    <button id="tone" class="secondary" disabled>Mute test tone</button>
    <button id="microphone" class="secondary" disabled>Mute microphone</button>
    <button id="speaker" class="secondary" disabled>Suppress speaker</button>
    <p class="muted">Speak and verify both microphone meters move. The tone should be audible, while its 700 Hz residual in the returned microphone should stay low. Toggle speaker suppression to compare silence. This confirms wiring; final AEC quality still requires a real conversation on external speakers.</p>
  </section>

<script>
const devices = __DEVICES__;
const input = document.querySelector('#input');
const output = document.querySelector('#output');
const startButton = document.querySelector('#start');
const stopButton = document.querySelector('#stop');
const status = document.querySelector('#status');
const controls = {
  tone: document.querySelector('#tone'), microphone: document.querySelector('#microphone'), speaker: document.querySelector('#speaker')
};
let pc;
let context;
let oscillator;
let toneGain;
let analyser;
let meterTimer;
let levelsTimer;
let microphoneMuted = false;
let speakerSuppressed = false;
let toneMuted = false;
const reported = new Set();

function report(check) {
  if (reported.has(check)) return;
  reported.add(check);
  fetch('/api/report', {
    method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({check})
  }).catch(() => {});
}
function fillSelect(select, list) {
  const defaultOption = new Option('System default', '');
  select.add(defaultOption);
  for (const device of list) select.add(new Option(device.name, device.id));
}
fillSelect(input, devices.input);
fillSelect(output, devices.output);
const query = new URLSearchParams(location.search);
if (query.has('inputIndex')) input.selectedIndex = Number(query.get('inputIndex')) + 1;
if (query.has('outputIndex')) output.selectedIndex = Number(query.get('outputIndex')) + 1;

function setCheck(id, text, kind) {
  const element = document.querySelector('#' + id);
  element.textContent = text;
  element.className = kind;
}
function meter(id, value) {
  document.querySelector('#' + id).style.width = Math.min(100, Math.max(0, value * 100)) + '%';
}
async function api(url, options) {
  const response = await fetch(url, options);
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || response.statusText);
  return value;
}
function waitForIce(peer) {
  if (peer.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Browser ICE gathering timed out')), 10000);
    peer.addEventListener('icegatheringstatechange', () => {
      if (peer.iceGatheringState === 'complete') { clearTimeout(timeout); resolve(); }
    });
  });
}
function startRemoteMeter(stream) {
  const source = context.createMediaStreamSource(stream);
  analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  const silent = context.createGain();
  silent.gain.value = 0;
  source.connect(analyser).connect(silent).connect(context.destination);
  const timeData = new Float32Array(analyser.fftSize);
  const frequencyData = new Float32Array(analyser.frequencyBinCount);
  const toneBin = Math.round(700 * analyser.fftSize / context.sampleRate);
  meterTimer = setInterval(() => {
    analyser.getFloatTimeDomainData(timeData);
    let peak = 0;
    for (const sample of timeData) peak = Math.max(peak, Math.abs(sample));
    analyser.getFloatFrequencyData(frequencyData);
    const residual = Math.pow(10, frequencyData[toneBin] / 20);
    meter('remoteMeter', peak);
    meter('residualMeter', residual * 5);
    if (peak > 0.003) {
      setCheck('uplink', 'receiving audio', 'pass');
      report('microphone audio reached browser');
    }
  }, 100);
}

startButton.addEventListener('click', async () => {
  startButton.disabled = true;
  status.textContent = 'Creating local WebRTC peer...';
  try {
    context = new AudioContext({sampleRate: 48000});
    await context.resume();
    const destination = context.createMediaStreamDestination();
    oscillator = context.createOscillator();
    oscillator.frequency.value = 700;
    toneGain = context.createGain();
    toneGain.gain.value = 0.08;
    oscillator.connect(toneGain).connect(destination);
    oscillator.start();

    pc = new RTCPeerConnection({iceServers: []});
    pc.addTrack(destination.stream.getAudioTracks()[0], destination.stream);
    pc.addEventListener('connectionstatechange', () => {
      const connected = pc.connectionState === 'connected';
      setCheck('peer', pc.connectionState, connected ? 'pass' : pc.connectionState === 'failed' ? 'fail' : 'wait');
      if (connected) report('WebRTC peer connected');
    });
    pc.addEventListener('track', event => startRemoteMeter(new MediaStream([event.track])));

    const offer = await api('/api/offer');
    await pc.setRemoteDescription({type: 'offer', sdp: offer.sdp});
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await waitForIce(pc);
    await api('/api/answer', {
      method: 'POST', headers: {'content-type': 'application/json'},
      body: JSON.stringify({sdp: pc.localDescription.sdp, inputDeviceId: input.value || undefined, outputDeviceId: output.value || undefined})
    });

    status.textContent = 'Running. Speak normally and watch the meters.';
    stopButton.disabled = false;
    for (const button of Object.values(controls)) button.disabled = false;
    levelsTimer = setInterval(async () => {
      try {
        const [levels, stats] = await Promise.all([api('/api/levels'), pc.getStats()]);
        meter('micMeter', levels.microphonePeak);
        meter('speakerMeter', levels.speakerPeak);
        if (levels.speakerPeak > 0.01) {
          setCheck('downlink', 'decoded tone', 'pass');
          report('synthetic tone reached sidecar');
        }
        for (const item of stats.values()) {
          if (item.type === 'inbound-rtp' && item.kind === 'audio' && item.packetsReceived > 0) {
            setCheck('uplink', 'receiving microphone RTP', 'pass');
            report('microphone RTP reached browser');
          }
        }
      } catch (error) {
        status.textContent = error.message;
      }
    }, 150);
  } catch (error) {
    status.textContent = 'Failed: ' + error.message;
    status.className = 'fail';
    startButton.disabled = false;
  }
});

controls.tone.addEventListener('click', () => {
  toneMuted = !toneMuted;
  toneGain.gain.setTargetAtTime(toneMuted ? 0 : 0.08, context.currentTime, 0.02);
  controls.tone.textContent = toneMuted ? 'Play test tone' : 'Mute test tone';
});
async function updateControls() {
  await api('/api/controls', {
    method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({microphoneMuted, speakerSuppressed})
  });
}
controls.microphone.addEventListener('click', async () => {
  microphoneMuted = !microphoneMuted;
  await updateControls();
  controls.microphone.textContent = microphoneMuted ? 'Unmute microphone' : 'Mute microphone';
});
controls.speaker.addEventListener('click', async () => {
  speakerSuppressed = !speakerSuppressed;
  await updateControls();
  controls.speaker.textContent = speakerSuppressed ? 'Restore speaker' : 'Suppress speaker';
});
stopButton.addEventListener('click', async () => {
  clearInterval(meterTimer); clearInterval(levelsTimer);
  if (pc) pc.close();
  if (oscillator) oscillator.stop();
  if (context) await context.close();
  status.textContent = 'Stopping...';
  try { await api('/api/close', {method: 'POST'}); } catch {}
  status.textContent = 'Stopped. You can close this page.';
  stopButton.disabled = true;
});
if (query.has('autostart')) startButton.click();
</script>
</body>
</html>`;

const binary = resolveBinary();
const engine = new SidecarClient(binary);
let server;
let closing = false;
let offerPromise;

async function shutdown() {
  if (closing) return;
  closing = true;
  if (server) await new Promise(resolve => server.close(resolve));
  await engine.close();
}

try {
  await engine.start();
  const [inputResponse, outputResponse] = await Promise.all([
    engine.send('listDevices', {kind: 'input'}),
    engine.send('listDevices', {kind: 'output'}),
  ]);
  const devices = {input: inputResponse.devices ?? [], output: outputResponse.devices ?? []};
  if (devices.input.length === 0 || devices.output.length === 0) {
    throw new Error(
      `Audio devices unavailable (inputs: ${devices.input.length}, outputs: ${devices.output.length}). ` +
      'On Linux install libpulse-dev and ensure PulseAudio or pipewire-pulse is reachable.'
    );
  }

  server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      if (request.method === 'GET' && url.pathname === '/') {
        response.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'content-security-policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'",
        });
        response.end(page.replace('__DEVICES__', JSON.stringify(devices).replaceAll('<', '\\u003c')));
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/offer') {
        offerPromise ??= engine.send('offer');
        sendJson(response, 200, await offerPromise);
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/answer') {
        const body = await readJson(request);
        await engine.send('applyAnswer', {sdp: body.sdp});
        await engine.send('openDevices', {
          inputDeviceId: body.inputDeviceId,
          outputDeviceId: body.outputDeviceId,
        });
        await engine.send('setAudioControls', {microphoneMuted: false, speakerSuppressed: false});
        sendJson(response, 200, {ok: true});
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/levels') {
        sendJson(response, 200, await engine.send('inspectLevels'));
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/controls') {
        const body = await readJson(request);
        await engine.send('setAudioControls', {
          microphoneMuted: Boolean(body.microphoneMuted),
          speakerSuppressed: Boolean(body.speakerSuppressed),
        });
        sendJson(response, 200, {ok: true});
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/report') {
        const body = await readJson(request);
        console.log(`Browser check passed: ${body.check}`);
        sendJson(response, 200, {ok: true});
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/close') {
        sendJson(response, 200, {ok: true});
        setImmediate(async () => {
          await shutdown();
          process.exit(0);
        });
        return;
      }
      sendJson(response, 404, {error: 'Not found'});
    } catch (error) {
      sendJson(response, 500, {error: error instanceof Error ? error.message : String(error)});
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const url = `http://127.0.0.1:${address.port}`;
  console.log(`Input devices:  ${devices.input.map(device => device.name).join(', ')}`);
  console.log(`Output devices: ${devices.output.map(device => device.name).join(', ')}`);
  console.log(`\nOpen ${url} in a browser, then click “Start diagnostic”.`);
  console.log('Press Ctrl+C to stop.');
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  await shutdown().catch(() => {});
  process.exitCode = 1;
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await shutdown().catch(error => console.error(error));
    process.exit(0);
  });
}
