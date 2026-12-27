/*
 * Web Audio side: echo-cancelled microphone -> capture worklet (16 kHz PCM16 chunks),
 * playback worklet (48 kHz PCM16 patches -> speaker, jitter-buffered, flushable).
 *
 * iOS Safari: the AudioContext must be created and resumed inside the tap handler (`unlock`), before any await.
 */

import {messages} from './i18n.js';
import TEXT from './locales/audio.js';
import {playCallSound} from './sounds.js';

const t = messages(TEXT);

export const MIC_CONSTRAINTS = {
  audio: {
    echoCancellation: true, // essential: without it the model hears itself and yields
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: 1,
  },
  video: false,
};

export function audioSupport() {
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!globalThis.isSecureContext) return t('support.https');
  if (!navigator.mediaDevices?.getUserMedia) return t('support.mic');
  if (!AC || !('audioWorklet' in AC.prototype)) return t('support.worklet');
  return '';
}

export class AudioIO {
  constructor() {
    this.ctx = undefined;
    this.stream = undefined;
    this.onPcm = () => {};
    this.onLevel = () => {};
    this.onPlayback = () => {};
    this.onDrained = () => {};
    this.playbackMarks = new Map();
    this.nextPlaybackMark = 0;
    this.onInterrupted = () => {};
    this.muted = false;
    this.stopped = false;
  }

  /** Call synchronously from the user's tap. */
  unlock() {
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    // iOS: let a voice call's audio session route to the speaker with the mic open (Safari 16.4+)
    try {
      if (navigator.audioSession) navigator.audioSession.type = 'play-and-record';
    } catch {
      // older Safari
    }
    this.ctx = new AC({latencyHint: 'interactive'});
    const resumed = this.ctx.resume();
    // a one-sample silent buffer started inside the gesture unlocks output on older iOS
    try {
      const buffer = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(this.ctx.destination);
      source.start(0);
    } catch {
      // not needed elsewhere
    }
    return resumed;
  }

  async start() {
    if (!this.ctx) this.unlock();
    const ctx = this.ctx;
    this.stream = await navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS);
    if (this.stopped) {
      this.releaseMic();
      throw new Error('stopped');
    }
    const base = new URL('./', import.meta.url);
    await ctx.audioWorklet.addModule(new URL('capture-worklet.js', base).toString());
    await ctx.audioWorklet.addModule(new URL('playback-worklet.js', base).toString());
    await ctx.resume().catch(() => undefined);

    this.source = ctx.createMediaStreamSource(this.stream);
    this.capture = new AudioWorkletNode(ctx, 'amphionlive-capture', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit',
    });
    this.sink = ctx.createGain();
    this.sink.gain.value = 0;
    this.source.connect(this.capture);
    this.capture.connect(this.sink);
    this.sink.connect(ctx.destination);
    this.capture.port.onmessage = event => {
      const data = event.data;
      if (data.type === 'pcm') this.onPcm(data.pcm);
      else if (data.type === 'level') this.onLevel(data.rms);
    };

    this.playback = new AudioWorkletNode(ctx, 'amphionlive-playback', {
      numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1],
    });
    this.playback.connect(ctx.destination);
    this.playback.port.onmessage = event => {
      if (event.data.type === 'status') this.onPlayback(event.data);
      if (event.data.type === 'playback.drained') this.onDrained(event.data.id);
      if (event.data.type === 'played') {
        this.playbackMarks.get(event.data.id)?.();
        this.playbackMarks.delete(event.data.id);
      }
    };
    this.setMuted(this.muted);

    const track = this.stream.getAudioTracks()[0];
    this.settings = track?.getSettings?.() ?? {};
    track?.addEventListener('ended', () => this.onInterrupted(t('interrupted.mic')));
    track?.addEventListener('unmute', () => this.resumeIfInterrupted());
    ctx.onstatechange = () => {
      if (this.stopped) return;
      if (ctx.state === 'closed') this.onInterrupted(t('interrupted.audio'));
      else this.resumeIfInterrupted();
    };
    this.resumeIfInterrupted();
    return {sampleRate: ctx.sampleRate, settings: this.settings};
  }

  resumeIfInterrupted() {
    const ctx = this.ctx;
    if (!this.stopped && (ctx?.state === 'suspended' || ctx?.state === 'interrupted'))
      ctx.resume().catch(() => undefined);
  }

  setMuted(muted) {
    this.muted = muted;
    this.capture?.port.postMessage({type: 'mute', muted});
  }

  /** PCM16 48 kHz ArrayBuffer; transferred to the worklet. */
  play(buffer) {
    this.playback?.port.postMessage({type: 'push', pcm: buffer}, [buffer]);
  }

  /** Pre-rendered PCM16 at 48 kHz, ahead of reply audio and kept through barge-in. */
  playGreeting(buffer) {
    this.playback?.port.postMessage({type: 'greeting', pcm: buffer}, [buffer]);
  }

  /** Float32 48 kHz (decoded Opus); transferred to the worklet. */
  playFloat(samples) {
    this.playback?.port.postMessage({type: 'pushf32', pcm: samples.buffer}, [samples.buffer]);
  }

  /** Resolve at the last sample queued so far. The server's playback.drained may allow a short tail. */
  whenPlayed() {
    if (!this.playback || this.stopped) return Promise.resolve();
    return new Promise(resolve => {
      const id = ++this.nextPlaybackMark;
      this.playbackMarks.set(id, resolve);
      this.playback.port.postMessage({type: 'mark', id});
    });
  }

  flush(options) {
    this.playback?.port.postMessage({type: 'flush', ...options});
  }

  /** A call sound (sounds.js: 'start' or 'end') on this call's output; stop() lets it ring out before closing. */
  chime(kind, set) {
    if (!this.ctx) return;
    const seconds = playCallSound(this.ctx, kind, set);
    this.ringsUntil = Math.max(this.ringsUntil ?? 0, performance.now() + seconds * 1000);
  }

  /** Target tempo for synthesized replies. The worklet protects pitch and stream headroom. */
  setTempo(rate) {
    this.playback?.port.postMessage({type: 'tempo', rate});
  }

  /** How much speech to buffer before playing (never more than the player's default). */
  setPrime(ms) {
    if (Number.isFinite(ms) && ms > 0) this.playback?.port.postMessage({type: 'prime', ms});
  }

  releaseMic() {
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = undefined;
  }

  async stop() {
    this.stopped = true;
    for (const resolve of this.playbackMarks.values()) resolve();
    this.playbackMarks.clear();
    this.flush();
    this.releaseMic();
    try {
      this.source?.disconnect();
      this.capture?.disconnect();
      this.playback?.disconnect();
    } catch {
      // already disconnected
    }
    if (this.ctx) {
      this.ctx.onstatechange = null;
      const ringing = (this.ringsUntil ?? 0) - performance.now();
      if (ringing > 0) await new Promise(done => setTimeout(done, ringing));
      await this.ctx.close().catch(() => undefined);
    }
    this.ctx = undefined;
  }
}
