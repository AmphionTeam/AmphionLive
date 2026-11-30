/*
 * Web Audio side: echo-cancelled microphone -> capture worklet (16 kHz PCM16 chunks),
 * playback worklet (48 kHz PCM16 patches -> speaker, jitter-buffered, flushable).
 *
 * iOS Safari: the AudioContext must be created and resumed inside the tap handler (`unlock`), before any await.
 */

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
  if (!globalThis.isSecureContext) return '需要通过 HTTPS 打开本页面才能使用麦克风。';
  if (!navigator.mediaDevices?.getUserMedia) return '此浏览器不支持麦克风访问，请使用最新版 Safari 或 Chrome。';
  if (!AC || !('audioWorklet' in AC.prototype)) return '此浏览器不支持 AudioWorklet，请升级到 iOS 14.5+ / 最新版 Chrome。';
  return '';
}

export class AudioIO {
  constructor() {
    this.ctx = undefined;
    this.stream = undefined;
    this.onPcm = () => {};
    this.onLevel = () => {};
    this.onPlayback = () => {};
    this.onInterrupted = () => {};
    this.muted = false;
    this.paused = false;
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
    this.capture = new AudioWorkletNode(ctx, 'livecode-capture', {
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

    this.playback = new AudioWorkletNode(ctx, 'livecode-playback', {
      numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1],
    });
    this.playback.connect(ctx.destination);
    this.playback.port.onmessage = event => {
      if (event.data.type === 'status') this.onPlayback(event.data);
    };
    this.setMuted(this.muted);

    const track = this.stream.getAudioTracks()[0];
    this.settings = track?.getSettings?.() ?? {};
    this.watchTrack();
    ctx.onstatechange = () => {
      // iOS reports 'interrupted' for calls/Siri; 'suspended' when the page is backgrounded
      if (!this.stopped && ctx.state !== 'running') this.onInterrupted('音频被系统中断（来电、锁屏或切到后台）。');
    };
    return {sampleRate: ctx.sampleRate, settings: this.settings};
  }

  setMuted(muted) {
    this.muted = muted;
    this.capture?.port.postMessage({type: 'mute', muted: muted || this.paused});
  }

  watchTrack() {
    // stop() on our own track does not fire 'ended': only the system taking the microphone does
    this.stream?.getAudioTracks()[0]?.addEventListener('ended',
      () => this.onInterrupted('麦克风被系统关闭（可能有来电或其他应用占用）。'));
  }

  /** Releases the microphone and drops unplayed speech; the capture node keeps posting silence (the model's clock). */
  pause() {
    this.paused = true;
    this.setMuted(this.muted);
    this.flush();
    try {
      this.source?.disconnect();
    } catch {
      // already disconnected
    }
    this.source = undefined;
    this.releaseMic();
  }

  /** Takes the microphone again; on failure the call stays paused. Call from the user's tap (iOS). */
  async resume() {
    await this.ctx?.resume().catch(() => undefined);
    if (this.ctx && this.ctx.state !== 'running') throw new Error('音频还没有恢复（可能仍在通话中，或被其他应用占用）');
    const stream = await navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS);
    if (this.stopped || !this.ctx) {
      for (const track of stream.getTracks()) track.stop();
      throw new Error('stopped');
    }
    this.stream = stream;
    this.source = this.ctx.createMediaStreamSource(stream);
    this.source.connect(this.capture);
    this.watchTrack();
    this.paused = false;
    this.setMuted(this.muted);
  }

  /** PCM16 48 kHz ArrayBuffer; transferred to the worklet. */
  play(buffer) {
    this.playback?.port.postMessage({type: 'push', pcm: buffer}, [buffer]);
  }

  /** Float32 48 kHz (decoded Opus); transferred to the worklet. */
  playFloat(samples) {
    this.playback?.port.postMessage({type: 'pushf32', pcm: samples.buffer}, [samples.buffer]);
  }

  flush() {
    this.playback?.port.postMessage({type: 'flush'});
  }

  releaseMic() {
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = undefined;
  }

  async stop() {
    this.stopped = true;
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
      await this.ctx.close().catch(() => undefined);
    }
    this.ctx = undefined;
  }
}
