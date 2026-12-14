/*
 * Opus over WebCodecs for the `livecode.opus.v1` transport (see the PROTOCOL NOTES in client.js).
 * Uplink: PCM16 16 kHz chunks from the capture worklet -> raw Opus packets, 20 ms, ~24 kbps, no DTX.
 * Downlink: raw Opus packets (20 ms, 48 kHz mono) -> Float32 48 kHz for the playback worklet.
 */

import {messages} from './i18n.js';
import TEXT from './locales/audio.js';

const t = messages(TEXT);

export const UPLINK_CONFIG = {
  codec: 'opus',
  sampleRate: 16000,
  numberOfChannels: 1,
  bitrate: 24000,
  bitrateMode: 'variable',
  // DTX off: every 20 ms must produce a packet, since the server's clock is the uplink
  opus: {format: 'opus', frameDuration: 20000, usedtx: false, application: 'voip', complexity: 5},
};
export const DOWNLINK_CONFIG = {codec: 'opus', sampleRate: 48000, numberOfChannels: 1};
const FRAME_US = 20000;

/** True when this browser can encode and decode the Opus transport. Never throws. */
export async function opusSupported() {
  try {
    if (typeof AudioEncoder !== 'function' || typeof AudioDecoder !== 'function' || typeof AudioData !== 'function')
      return false;
    const [enc, dec] = await Promise.all([
      AudioEncoder.isConfigSupported(UPLINK_CONFIG),
      AudioDecoder.isConfigSupported(DOWNLINK_CONFIG),
    ]);
    return !!(enc?.supported && dec?.supported);
  } catch {
    return false;
  }
}

export class OpusUplink {
  /** onPacket(ArrayBuffer) for each 20 ms packet; onError(message). */
  constructor(onPacket, onError) {
    this.timestamp = 0;
    this.encoder = new AudioEncoder({
      output: chunk => {
        const buffer = new ArrayBuffer(chunk.byteLength);
        chunk.copyTo(buffer);
        onPacket(buffer);
      },
      error: error => onError(t('opus.encode', {error: error?.message ?? error})),
    });
    this.encoder.configure(UPLINK_CONFIG);
  }

  /** PCM16 16 kHz mono ArrayBuffer (any length). */
  encode(pcm) {
    if (this.encoder.state !== 'configured') return;
    const frames = pcm.byteLength / 2;
    const data = new AudioData({format: 's16', sampleRate: 16000, numberOfFrames: frames, numberOfChannels: 1,
      timestamp: this.timestamp, data: pcm});
    this.timestamp += Math.round((frames * 1e6) / 16000);
    this.encoder.encode(data);
    data.close();
  }

  close() {
    try {
      if (this.encoder.state !== 'closed') this.encoder.close();
    } catch {
      // already closed
    }
  }
}

export class OpusDownlink {
  /** onPcm(Float32Array at 48 kHz); onError(message). */
  constructor(onPcm, onError) {
    this.onPcm = onPcm;
    this.onError = onError;
    this.timestamp = 0;
    this.make();
  }

  make() {
    this.decoder = new AudioDecoder({
      output: data => {
        try {
          const frames = data.numberOfFrames;
          const out = new Float32Array(frames);
          data.copyTo(out, {planeIndex: 0, format: 'f32-planar'});
          if (data.sampleRate !== 48000) this.onPcm(resample(out, data.sampleRate, 48000));
          else this.onPcm(out);
        } finally {
          data.close();
        }
      },
      error: error => this.onError(t('opus.decode', {error: error?.message ?? error})),
    });
    this.decoder.configure(DOWNLINK_CONFIG);
  }

  /** One raw Opus packet. */
  decode(packet) {
    if (this.waiting) return this.waiting.push(() => this.decode(packet));
    if (this.decoder.state !== 'configured') return;
    this.decoder.decode(new EncodedAudioChunk({type: 'key', timestamp: this.timestamp, duration: FRAME_US,
      data: packet}));
    this.timestamp += FRAME_US;
  }

  /** Place a playback marker after all earlier decoder outputs and before any later packets. */
  afterAudio(callback) {
    if (this.waiting) return this.waiting.push(() => this.afterAudio(callback));
    if (this.decoder.state !== 'configured') return;
    const waiting = this.waiting = [];
    this.decoder.flush().then(() => {
      if (this.waiting !== waiting) return; // interrupted or closed
      this.waiting = undefined;
      callback();
      for (const next of waiting) next();
    }, error => {
      if (this.waiting !== waiting) return;
      this.waiting = undefined;
      this.onError(t('opus.decode', {error: error?.message ?? error}));
    });
  }

  /** Barge-in: drop packets still queued in the decoder, so nothing decoded afterwards belongs to the cut line. */
  flush() {
    this.waiting = undefined;
    try {
      if (this.decoder.state === 'configured') {
        this.decoder.reset(); // discards pending work and outputs; needs configure again
        this.decoder.configure(DOWNLINK_CONFIG);
      }
    } catch {
      this.close();
      this.make();
    }
  }

  close() {
    this.waiting = undefined;
    try {
      if (this.decoder.state !== 'closed') this.decoder.close();
    } catch {
      // already closed
    }
  }
}

function resample(input, from, to) {
  const out = new Float32Array(Math.round((input.length * to) / from));
  const step = from / to;
  for (let i = 0; i < out.length; i += 1) {
    const x = i * step;
    const j = Math.floor(x);
    const a = input[j] ?? 0;
    const b = input[j + 1] ?? a;
    out[i] = a + (b - a) * (x - j);
  }
  return out;
}
