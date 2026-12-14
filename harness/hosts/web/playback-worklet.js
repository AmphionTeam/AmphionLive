/*
 * Assistant speech: PCM16 (or decoded Float32) mono 48 kHz in, the context's rate out, through a small jitter buffer.
 *
 * idle -> priming when audio arrives; priming -> playing once PRIME_MS is buffered, or once nothing new has
 * arrived for FLUSH_IDLE_MS (the end of a short reply). Running dry goes back to idle (an underrun is counted
 * only if more audio follows). A yield may leave up to 320 ms of an already playing, confirmed ending.
 * Other cuts fade out over ~5 ms and keep the connection greeting.
 */
const SOURCE_RATE = 48000;
const CAPACITY = SOURCE_RATE * 30; // 30 s ring
const PRIME_MS = 200;
const REPRIME_MS = 120;
const FLUSH_IDLE_MS = 300;
const TAIL_SAMPLES = SOURCE_RATE * 320 / 1000;

class PlaybackProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ring = new Float32Array(CAPACITY);
    this.write = 0; // absolute sample counts at 48 kHz
    this.read = 0; // fractional
    this.step = SOURCE_RATE / sampleRate;
    this.state = 'idle';
    this.prime = (PRIME_MS * SOURCE_RATE) / 1000;
    this.lastPush = 0;
    this.underruns = 0;
    this.dropped = 0;
    this.replyStart = 0;
    this.keepUntil = 0;
    this.final = false;
    this.reportEvery = Math.round(sampleRate / 20); // 50 ms: level for the orb, buffer for stats
    this.levelSum = 0;
    this.sinceReport = 0;
    this.port.onmessage = event => {
      const data = event.data;
      if (data?.type === 'push') this.enqueue(new Int16Array(data.pcm), 1 / 32768);
      else if (data?.type === 'pushf32') this.enqueue(new Float32Array(data.pcm), 1); // decoded Opus
      else if (data?.type === 'greeting') {
        this.greeting = new Int16Array(data.pcm);
        this.greetingRead = 0;
      } else if (data?.type === 'reply.started') {
        this.replyStart = this.write;
        this.endId = undefined;
      } else if (data?.type === 'audio.end') {
        this.endId = data.id;
        this.final = true;
        if (this.state === 'idle' || this.buffered() <= 0) this.clear();
        this.reportDrain();
      } else if (data?.type === 'audio.segment') {
        this.segment = {id: data.id, start: this.write, firstSound: Infinity, muted: false};
      } else if (data?.type === 'audio.retract') {
        const segment = this.segment;
        // Web Audio interpolates from the next sample. Never cut a line whose first sound has played.
        if (segment && data.id === segment.id && Math.ceil(this.read) <= segment.firstSound) {
          this.write = Math.max(segment.start, Math.ceil(this.read));
          segment.muted = true;
          if (this.final && this.buffered() <= 0) this.clear();
        }
      } else if (data?.type === 'flush') this.flush(data);
      else if (data?.type === 'prime' && data.ms > 0) {
        // A server that makes speech faster than real time (session.ready audio_prime_ms) needs less cushion.
        this.primeMs = Math.min(PRIME_MS, data.ms);
        if (this.state === 'idle') this.prime = (this.primeMs * SOURCE_RATE) / 1000;
      }
    };
  }

  enqueue(pcm, scale) {
    if (this.segment?.muted) return;
    this.final = false;
    this.endId = undefined;
    let n = pcm.length;
    let offset = 0;
    const free = CAPACITY - (this.write - Math.floor(this.read)) - 2;
    if (n > free) {
      // never happens at real time; keep the newest audio rather than corrupt the ring
      this.dropped += n - Math.max(0, free);
      offset = n - Math.max(0, free);
      n = Math.max(0, free);
    }
    if (this.segment?.firstSound === Infinity) {
      const first = pcm.subarray(offset, offset + n).findIndex(sample => sample !== 0);
      if (first >= 0) this.segment.firstSound = this.write + first;
    }
    for (let i = 0; i < n; i += 1) this.ring[(this.write + i) % CAPACITY] = pcm[offset + i] * scale;
    this.write += n;
    this.lastPush = currentTime;
    // more audio soon after running dry is a real gap; after a pause it is just the next reply
    if (this.dryAt !== undefined && currentTime - this.dryAt < 1) this.underruns += 1;
    this.dryAt = undefined;
    if (this.state === 'idle') this.state = 'priming';
  }

  shortTail() {
    return this.state === 'playing' && !this.greeting && this.read > this.replyStart &&
      (!this.segment || Math.ceil(this.read) > this.segment.firstSound) &&
      this.buffered() <= TAIL_SAMPLES + 1e-4; // fractional read cursor at 44.1 kHz
  }

  reportDrain() {
    if (this.endId === undefined) return;
    if (this.shortTail()) this.keepUntil = this.write;
    else if (this.state !== 'idle') return;
    this.port.postMessage({type: 'playback.drained', id: this.endId});
    this.endId = undefined;
  }

  flush({bargeIn, audioComplete} = {}) {
    this.endId = undefined;
    if (audioComplete && this.shortTail()) this.keepUntil = this.write;
    this.segment = undefined;
    if (this.state !== 'playing' || this.greeting || this.buffered() <= 0) return this.clear();
    this.final = true;
    if ((bargeIn || audioComplete) && this.read < this.keepUntil) {
      // A replacement may itself be interrupted before this ending has played.
      this.write = this.keepUntil;
      return;
    }
    this.keepUntil = 0;
    // Fade only samples already buffered at the cut. A new reply can arrive before the next render.
    const start = Math.floor(this.read);
    this.write = Math.min(this.write, start + SOURCE_RATE * 0.005);
    for (let i = start; i < this.write; i += 1)
      this.ring[i % CAPACITY] *= (this.write - i - 1) / (this.write - start);
  }

  clear() {
    this.read = this.write;
    this.state = 'idle';
    this.dryAt = undefined;
    this.keepUntil = 0;
    this.final = false;
    this.prime = ((this.primeMs ?? PRIME_MS) * SOURCE_RATE) / 1000;
  }

  buffered() {
    return this.write - this.read;
  }

  process(inputs, outputs) {
    const output = outputs[0];
    const out = output[0];
    if (this.state === 'priming') {
      const waited = currentTime - this.lastPush;
      if (this.buffered() >= this.prime || waited * 1000 >= FLUSH_IDLE_MS) this.state = 'playing';
    }
    for (let i = 0; i < out.length; i += 1) {
      if (this.greeting) {
        const index = Math.floor(this.greetingRead);
        const a = this.greeting[index];
        const b = this.greeting[index + 1] ?? 0;
        out[i] = (a + (b - a) * (this.greetingRead - index)) / 32768;
        this.greetingRead += this.step;
        if (this.greetingRead >= this.greeting.length) this.greeting = undefined;
        continue;
      }
      if (this.state !== 'playing') {
        out[i] = 0;
        continue;
      }
      if (!this.final && this.buffered() < 1 + this.step) {
        // ran dry: wait for a little more before resuming so playback does not stutter patch by patch
        this.state = 'idle';
        this.prime = (REPRIME_MS * SOURCE_RATE) / 1000;
        this.dryAt = currentTime;
        out[i] = 0;
        continue;
      }
      const index = Math.floor(this.read);
      const frac = this.read - index;
      const a = this.ring[index % CAPACITY];
      const b = index + 1 < this.write ? this.ring[(index + 1) % CAPACITY] : 0;
      out[i] = a + (b - a) * frac;
      this.read += this.step;
      if (this.final && this.read >= this.write) this.clear();
    }
    this.reportDrain();
    for (let c = 1; c < output.length; c += 1) output[c].set(out);
    for (let i = 0; i < out.length; i += 1) this.levelSum += out[i] * out[i];
    this.sinceReport += out.length;
    if (this.sinceReport >= this.reportEvery) {
      const rms = Math.sqrt(this.levelSum / this.sinceReport);
      this.sinceReport = 0;
      this.levelSum = 0;
      this.port.postMessage({type: 'status', rms, bufferedMs: Math.round((this.buffered() * 1000) / SOURCE_RATE),
        playing: Boolean(this.greeting) || this.state === 'playing', underruns: this.underruns, dropped: this.dropped});
    }
    return true;
  }
}

registerProcessor('amphionlive-playback', PlaybackProcessor);
