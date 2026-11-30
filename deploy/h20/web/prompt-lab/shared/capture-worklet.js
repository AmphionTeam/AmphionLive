/*
 * Microphone capture: the context's rate (44.1/48 kHz, whatever the phone uses) -> PCM16 mono 16 kHz.
 * A windowed-sinc low-pass (cutoff 7.2 kHz) then linear interpolation at the 16 kHz positions.
 * Posts 40 ms Int16 chunks (transferred ArrayBuffers) and 20 level readings a second.
 * While muted it posts silence at the same rate: the server's clock is this stream.
 * With no input (the track paused by the system) it also posts silence, so the clock never stops silently.
 */
const TARGET_RATE = 16000;
const CHUNK = 640; // 40 ms at 16 kHz
const TAPS = 33;

function lowpass(rate) {
  const fc = Math.min(7200, rate / 2 - 200) / rate;
  const taps = new Float32Array(TAPS);
  const mid = (TAPS - 1) / 2;
  let sum = 0;
  for (let i = 0; i < TAPS; i += 1) {
    const n = i - mid;
    const sinc = n === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * n) / (Math.PI * n);
    const window = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (TAPS - 1));
    taps[i] = sinc * window;
    sum += taps[i];
  }
  for (let i = 0; i < TAPS; i += 1) taps[i] /= sum;
  return taps;
}

class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.rate = sampleRate;
    this.step = this.rate / TARGET_RATE;
    this.filter = this.rate > TARGET_RATE ? lowpass(this.rate) : null;
    this.history = new Float32Array(TAPS);
    this.hpos = 0;
    this.prev = 0;
    this.t = 0;
    this.out = new Int16Array(CHUNK);
    this.outPos = 0;
    this.muted = false;
    this.levelSum = 0;
    this.levelCount = 0;
    this.levelEvery = Math.round(this.rate / 20); // 50 ms: drives the live waveform
    this.port.onmessage = event => {
      if (event.data?.type === 'mute') this.muted = !!event.data.muted;
    };
  }

  push(sample) {
    const v = sample > 1 ? 1 : sample < -1 ? -1 : sample;
    this.out[this.outPos++] = v < 0 ? Math.round(v * 32768) : Math.round(v * 32767);
    if (this.outPos === CHUNK) {
      const chunk = this.out;
      this.port.postMessage({type: 'pcm', pcm: chunk.buffer}, [chunk.buffer]);
      this.out = new Int16Array(CHUNK);
      this.outPos = 0;
    }
  }

  filtered(x) {
    if (!this.filter) return x;
    this.history[this.hpos] = x;
    this.hpos = (this.hpos + 1) % TAPS;
    let acc = 0;
    let j = this.hpos;
    for (let i = 0; i < TAPS; i += 1) {
      acc += this.filter[i] * this.history[j];
      j = j + 1 === TAPS ? 0 : j + 1;
    }
    return acc;
  }

  process(inputs, outputs) {
    const input = inputs[0] && inputs[0][0];
    const frames = input ? input.length : 128;
    for (let i = 0; i < frames; i += 1) {
      const raw = input ? input[i] : 0;
      this.levelSum += raw * raw;
      this.levelCount += 1;
      const y = this.filtered(this.muted ? 0 : raw);
      // emit the 16 kHz samples that fall between the previous input sample (t=0) and this one (t=1)
      while (this.t <= 1) {
        this.push(this.prev + (y - this.prev) * this.t);
        this.t += this.step;
      }
      this.t -= 1;
      this.prev = y;
    }
    if (this.levelCount >= this.levelEvery) {
      this.port.postMessage({type: 'level', rms: Math.sqrt(this.levelSum / this.levelCount), live: !!input});
      this.levelSum = 0;
      this.levelCount = 0;
    }
    const out = outputs[0] && outputs[0][0];
    if (out) out.fill(0); // connected to a silent sink only so every browser keeps pulling this node
    return true;
  }
}

registerProcessor('livecode-capture', CaptureProcessor);
