import type {
  AudioEngine,
  AudioTransportEvent,
  Delivery,
  Disposable,
  FrontendNotice,
  FrontendProtocol,
  RealtimeEvent,
  SessionOptions,
} from '@amphionlive/core';
import {WebSocket as UndiciWebSocket} from 'undici';
import {
  DELEGATE_KINDS,
  MEMORY_OPS,
  USER_TYPING_MESSAGE,
  type DelegateKind,
  type MemoryOp,
} from './contract.js';
import {
  delegationText,
  fallbackRoute,
  routeKindless,
  type KindlessRoute,
} from './delegation-route.js';
import {AmphionLiveRuntime, INPUT_SAMPLE_RATE} from './runtime.js';
import {deciderFromEnv} from './route-decider.js';
import {
  attributeNotice,
  emptyLedger,
  noteDelegation,
  previousLine,
  type Ledger,
} from './task-ledger.js';
import type {
  FrontendMetadata,
  FrontendSetup,
  RealtimeApiOptions,
  RealtimeFrontend,
} from '@amphionlive/provider-realtime';

/**
 * Q&A: the plain voice-assistant prompt, no tools, nothing but the microphone.
 * Delegation: the trained delegation prompt, tools, saved memories and event wording.
 * The server builds the prompt for either mode from the contract it trained on.
 */
export type AmphionLiveMode = 'qa' | 'delegation';

const METADATA: Record<AmphionLiveMode, FrontendMetadata> = {
  delegation: {
    name: 'amphionlive-1',
    summary: 'AmphionLive-1.0 duplex (80 ms frames) that hands coding work to the agent',
    implemented: true,
  },
  qa: {
    name: 'amphionlive-1-qa',
    summary: 'AmphionLive-1.0 duplex (80 ms frames) as a plain voice assistant, no tools',
    implemented: true,
  },
};

/** dots speaks at 48 kHz; the engine resamples to the device. */
const OUTPUT_SAMPLE_RATE = 48_000;
// The raw sidecar primes an empty playout queue with silence (devices.rs).
const PLAYOUT_PRIME_MS = 60;
const MAX_GREETING_BASE64_LENGTH = (4 * OUTPUT_SAMPLE_RATE * 2 * 4) / 3;
/** Loading the prompt takes well under a second; a cold server can take longer. */
const READY_TIMEOUT_MS = 60_000;
/** One model frame of silence: the clock runs on microphone audio, so a closed mic still sends it. */
const FRAME_MS = 80;
const SILENT_FRAME = Buffer.alloc((INPUT_SAMPLE_RATE * 2 * FRAME_MS) / 1000);
/** A delegation that repeats the last one's text within this window is the model echoing itself. */
const REPEAT_DELEGATION_MS = 30_000;
/** The header typed text carries (`userTextMessage`), when the model writes it where `[paste #n]` belongs. */
const USER_TEXT_REF = /\[USER TEXT #(\d+)\]/g;

/** The parts of a WebSocket this frontend uses; tests pass a fake. */
export interface FrameSocket {
  binaryType?: string;
  send(data: string | Uint8Array): void;
  close(): void;
  addEventListener(
    type: 'open' | 'message' | 'close' | 'error',
    listener: (event: {data?: unknown}) => void
  ): void;
}

export type FrameSocketFactory = (url: string, headers: Record<string, string>) => FrameSocket;

/** Client → server JSON frames; microphone audio goes as binary PCM16 16 kHz frames. */
export type AmphionLiveClientFrame =
  | {
      type: 'session.start';
      mode: AmphionLiveMode;
      memories: string[];
      /** A reference voice the server knows by name (`frontend.voice`); others get its default. */
      voice: string;
      greeting?: boolean;
      /** Evaluation can disable the optional server-side task transcript. */
      delegation_asr?: false;
      benchmark?: boolean;
      playback_feedback?: boolean;
      prompt_language?: 'en' | 'zh';
    }
  /** Read by the model before its next frame: typed text as `user`, backend events as `tool`. */
  | {type: 'input.text'; role: 'user' | 'tool'; text: string}
  | {type: 'playback.drained'; id: string}
  | {type: 'session.end'};

/** Server → client JSON frames; the model's speech comes as binary PCM16 48 kHz frames. */
export type AmphionLiveServerFrame =
  | {
      type: 'session.ready';
      /** A schema-only memory tool does not handle saved notes or edits. */
      memory_enabled?: boolean;
      mode: AmphionLiveMode;
      output_sample_rate: number;
      prompt_language?: 'en' | 'zh';
    }
  | {type: 'session.greeting'; sample_rate: number; audio: string}
  | {type: 'audio.end'; id: string; samples: number; finish_samples: number}
  | {type: 'reply.started'; frame: number}
  | {type: 'reply.text'; frame: number; delta: string}
  | {type: 'reply.done'; frame: number; reason: string; text: string}
  | {type: 'user.text'; delta: string; final: boolean; text?: string}
  /** The user cut in and the model stopped talking. */
  | {type: 'yield'; frame: number; prob: number; audio_complete?: boolean}
  | {
      type: 'tool_call';
      frame: number;
      text: string;
      name: string | null;
      arguments: Record<string, string>;
      delegate_mode?: 'steer';
      /** The server selected a full-utterance transcript for arguments.text. */
      delegate_text_source?: 'qwen_asr';
    }
  | {
      type: 'stats';
      frame: number;
      backlog_frames: number;
      /** How long the newest microphone audio waited before its frames ran. */
      input_lag_ms?: number;
      frame_ms_p50: number;
      frame_ms_max: number;
    }
  | {type: 'input.read'; role: string; frame: number}
  | {type: 'error'; message: string};

/**
 * The AmphionLive-1.0 duplex model served frame by frame (`model_serving/amphionlive1/server.py`).
 *
 * Microphone audio from the engine's raw duplex transport (16 kHz, echo-cancelled) goes to the
 * server as it is captured; the server runs one model step per 80 ms of it and streams back
 * speech patch by patch with the reply's text, yields and tool calls. In delegation mode
 * {@link AmphionLiveRuntime} words notices in the trained event format and decides when they may go.
 */
export class AmphionLiveDuplexFrontend implements RealtimeFrontend {
  readonly frontend: FrontendMetadata;
  readonly protocol: FrontendProtocol;

  private readonly listeners = new Set<(event: RealtimeEvent) => void>();
  private readonly runtime: AmphionLiveRuntime;
  private readonly log: (message: string) => void;
  private socket: FrameSocket | undefined;
  private audio: AudioEngine | undefined;
  private subscription: Disposable | undefined;
  private silence: NodeJS.Timeout | undefined;
  private speakerSuppressed = false;
  private dropAudio = false;
  private queuedUntil = 0;
  private greetingUntil = 0;
  private replySamples = 0;
  private protectedUntil = 0;
  private waiting: Buffer[] = [];
  private releaseTimer?: NodeJS.Timeout;
  private drain?: Extract<AmphionLiveServerFrame, {type: 'audio.end'}>;
  private drainTimer?: NodeJS.Timeout;
  private speech = '';
  private calls = 0;
  private lastDelegation: {text: string; at: number} | undefined;
  private lastMemoryCall: {key: string; at: number} | undefined;
  /** Which request the one task slot holds, and the requests it replaced. */
  private ledger: Ledger = emptyLedger();
  /** Kindless delegations a decider is reading, kept in the order the model made them. */
  private kindless: Promise<void> = Promise.resolve();
  private deciding = 0;
  private readonly decider = deciderFromEnv();
  /** Final captions since the last delegation, in arrival order. */
  private heard: string[] = [];
  private ready = false;
  private greetingReceived = false;
  private closed = false;

  constructor(
    private readonly options: RealtimeApiOptions,
    private readonly mode: AmphionLiveMode,
    private readonly openSocket: FrameSocketFactory = (url, headers) =>
      new UndiciWebSocket(url, {headers}) as unknown as FrameSocket,
    log?: (message: string) => void
  ) {
    this.frontend = METADATA[mode];
    const delegation = mode === 'delegation';
    this.protocol = {
      voiceApproval: false,
      repairsCorrections: false,
      nativeInterruption: true,
      alwaysSteerDelegations: delegation,
      userInput: delegation,
      memory: delegation,
    };
    this.log = log ?? (() => undefined);
    this.runtime = new AmphionLiveRuntime({log: this.log});
  }

  configure(): FrontendSetup {
    return {
      transportMode: 'duplex-websocket',
      inputSampleRate: INPUT_SAMPLE_RATE,
      outputSampleRate: this.options.outputSampleRate ?? OUTPUT_SAMPLE_RATE,
    };
  }

  async connect(session: SessionOptions, audio: AudioEngine): Promise<void> {
    const url = this.options.websocketUrl;
    if (!url) throw new Error(`${this.frontend.name} needs frontend.websocketUrl`);
    this.audio = audio;
    const headers: Record<string, string> = this.options.apiKey
      ? {authorization: `Bearer ${this.options.apiKey}`}
      : {};
    const socket = this.openSocket(url, headers);
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('AmphionLive-1.0 server did not get ready in time')),
        READY_TIMEOUT_MS
      );
      timer.unref();
      socket.addEventListener('open', () => {
        this.send({
          type: 'session.start',
          mode: this.mode,
          memories: this.mode === 'delegation' ? [...(session.savedMemories ?? [])] : [],
          voice: session.voice,
          greeting: true,
          playback_feedback: true,
          ...(this.options.promptLanguage ? {prompt_language: this.options.promptLanguage} : {}),
        });
      });
      socket.addEventListener('message', event => {
        if (typeof event.data !== 'string') {
          this.play(event.data);
          return;
        }
        const frame = parseFrame(event.data);
        if (frame?.type === 'session.ready' && !this.ready) {
          clearTimeout(timer);
          if (
            this.options.promptLanguage &&
            frame.prompt_language !== this.options.promptLanguage
          ) {
            reject(new Error('AmphionLive did not confirm the requested system prompt language'));
            socket.close();
            return;
          }
          if (frame.memory_enabled === false) this.protocol.memory = false;
          this.ready = true;
          resolve();
          return;
        }
        if (frame?.type === 'error' && !this.ready) {
          clearTimeout(timer);
          reject(new Error(`AmphionLive-1.0 server refused the session: ${frame.message}`));
          return;
        }
        if (frame) this.handleFrame(frame);
      });
      socket.addEventListener('close', () => {
        clearTimeout(timer);
        if (!this.ready) reject(new Error('AmphionLive-1.0 server closed the connection'));
        else this.end('AmphionLive-1.0 server closed the connection');
      });
      socket.addEventListener('error', () => {
        if (this.ready) this.emit({type: 'error', message: 'AmphionLive-1.0 connection error'});
      });
    });
    try {
      await ready;
    } catch (error) {
      this.socket = undefined;
      socket.close();
      throw error;
    }
    this.subscription = audio.onTransportEvent(event => this.handleTransport(event));
    this.emit({type: 'session.started'});
  }

  onEvent(listener: (event: RealtimeEvent) => void): Disposable {
    this.listeners.add(listener);
    return {dispose: () => this.listeners.delete(listener)};
  }

  /** Q&A mode trained on the microphone alone: every notice stays out. */
  deliver(notice: FrontendNotice): Delivery {
    if (this.mode === 'qa') return {spoken: false, context: []};
    if (notice.type === 'result' || notice.type === 'replied') {
      // A replaced request's late answer is not spoken, and one that could be heard as
      // another request's answer carries the request it answers.
      const attributed = attributeNotice(this.ledger, notice);
      if (!attributed) return {spoken: false, context: []};
      return this.runtime.deliver(attributed);
    }
    return this.runtime.deliver(notice);
  }

  /** The model's clock is the microphone, so a closed microphone sends silence instead. */
  setInputPaused(paused: boolean): void {
    clearInterval(this.silence);
    this.silence = undefined;
    if (!paused) return;
    this.silence = setInterval(() => this.sendAudio(SILENT_FRAME), FRAME_MS);
    this.silence.unref();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.cancelPlaybackTimers();
    clearInterval(this.silence);
    this.silence = undefined;
    this.subscription?.dispose();
    this.subscription = undefined;
    if (this.socket) this.send({type: 'session.end'});
    this.socket?.close();
    this.socket = undefined;
  }

  private handleTransport(event: AudioTransportEvent): void {
    if (event.type === 'error') {
      this.emit({type: 'error', message: event.message});
      return;
    }
    if (event.type !== 'data' || this.silence) return;
    const message = event.message as {type?: unknown; audio?: unknown} | undefined;
    if (message?.type !== 'audio.input' || typeof message.audio !== 'string') return;
    this.sendAudio(Buffer.from(message.audio, 'base64'));
  }

  /**
   * Audio goes out as captured. The runtime still packs it in one-second units: those carry the
   * typed text and backend events it lets through, which the model reads before its next frame.
   */
  private sendAudio(pcm: Buffer): void {
    if (this.mode === 'delegation') {
      for (const unit of this.runtime.addAudio(pcm)) {
        // What the user sends asks the model for a reply (the server's `respond`, as the web page's typed text does);
        // without it the model only reads the text and stays quiet. Sent while they talk, it goes with their words,
        // which the model answers when they stop, as in training (a paste sent while asking about it); a reply asked
        // for at once would answer the paste alone. That the user is typing asks for nothing.
        const respond = !this.runtime.userSpeaking;
        for (const text of unit.userText)
          this.send({
            type: 'input.text',
            role: 'user',
            text,
            ...(respond && text !== USER_TYPING_MESSAGE ? {respond: true} : {}),
          });
        for (const text of unit.events) this.send({type: 'input.text', role: 'tool', text});
      }
    }
    this.socket?.send(pcm);
  }

  private play(data: unknown): void {
    if (this.dropAudio || this.closed) return;
    const bytes =
      data instanceof ArrayBuffer
        ? Buffer.from(data)
        : ArrayBuffer.isView(data)
          ? Buffer.from(data.buffer, data.byteOffset, data.byteLength)
          : undefined;
    if (!bytes?.length) return;
    this.replySamples += bytes.length / 2;
    // Sidecar suppression clears *all* queued speech. Hold the next reply here until
    // the protected ending has played, so a second interruption can drop only that reply.
    const wait = this.protectedUntil - performance.now();
    if (!this.releaseTimer && wait <= 0) {
      this.playPcm(bytes);
      return;
    }
    this.waiting.push(bytes);
    if (this.releaseTimer) return;
    this.releaseTimer = setTimeout(() => {
      this.releaseTimer = undefined;
      for (const packet of this.waiting) this.playPcm(packet);
      this.waiting = [];
      this.scheduleDrain();
    }, Math.ceil(wait));
    this.releaseTimer.unref();
  }

  private playPcm(bytes: Buffer): void {
    const rate = this.options.outputSampleRate ?? OUTPUT_SAMPLE_RATE;
    const delay = this.queuePcm(bytes.length, rate);
    this.runtime.replyAudio(bytes, delay, rate);
    this.audio?.sendData({type: 'audio.play', audio: bytes.toString('base64')});
  }

  private cancelPlaybackTimers(): void {
    clearTimeout(this.drainTimer);
    clearTimeout(this.releaseTimer);
    this.releaseTimer = undefined;
    this.waiting = [];
    this.drain = undefined;
  }

  /** The sidecar reports no queue depth. Count PCM16 samples at the configured playout rate. */
  private queuePcm(bytes: number, rate: number): number {
    const now = performance.now();
    const start = this.queuedUntil > now ? this.queuedUntil : now + PLAYOUT_PRIME_MS;
    this.queuedUntil = start + (bytes * 500) / rate;
    return start - now;
  }

  private timeToTail(): number {
    if (!this.drain || this.releaseTimer) return Infinity;
    const {samples, finish_samples: finish} = this.drain;
    // Earlier speech can arrive after reply.started. The server counts just this
    // reply and estimates its finish allowance from the text actually synthesized.
    const valid =
      Number.isSafeInteger(samples) &&
      samples > 0 &&
      samples <= this.replySamples &&
      Number.isSafeInteger(finish) &&
      finish >= 0 &&
      finish <= samples;
    // Even if every word fits, the first sample must already have played.
    const allowed = valid ? Math.min(samples - 1, finish) : 0;
    const rate = this.options.outputSampleRate ?? OUTPUT_SAMPLE_RATE;
    return this.queuedUntil - (allowed * 1000) / rate - performance.now();
  }

  private scheduleDrain(): void {
    if (!this.drain || this.releaseTimer) return;
    const wait = Math.ceil(this.timeToTail());
    if (wait <= 0) {
      this.protectedUntil = this.queuedUntil;
      this.send({type: 'playback.drained', id: this.drain.id});
    } else {
      this.drainTimer = setTimeout(() => this.scheduleDrain(), wait);
      this.drainTimer.unref();
    }
  }

  private handleFrame(frame: AmphionLiveServerFrame): void {
    switch (frame.type) {
      case 'session.greeting':
        if (
          this.ready &&
          !this.closed &&
          !this.greetingReceived &&
          frame.sample_rate === OUTPUT_SAMPLE_RATE &&
          typeof frame.audio === 'string' &&
          frame.audio.length > 0 &&
          frame.audio.length <= MAX_GREETING_BASE64_LENGTH
        ) {
          this.greetingReceived = true;
          this.queuePcm(Buffer.byteLength(frame.audio, 'base64'), frame.sample_rate);
          this.greetingUntil = this.queuedUntil;
          this.audio?.sendData({type: 'audio.play', audio: frame.audio, greeting: true});
        }
        break;
      case 'audio.end':
        if (
          this.ready &&
          !this.closed &&
          !this.dropAudio &&
          typeof frame.id === 'string' &&
          frame.id &&
          frame.id !== this.drain?.id
        ) {
          clearTimeout(this.drainTimer);
          this.drain = frame;
          this.scheduleDrain();
        }
        break;
      case 'reply.started':
        this.runtime.replyStarted();
        clearTimeout(this.drainTimer);
        this.drain = undefined;
        this.replySamples = 0;
        this.dropAudio = false;
        this.endSpeech();
        this.suppressSpeaker(false);
        break;
      case 'user.text':
        if (frame.final) {
          // The kindless route checks a delegation against what was heard since the last one.
          if (frame.text?.trim()) this.heard.push(frame.text.trim());
          this.emit({type: 'turn.done', role: 'user', transcript: frame.text ?? ''});
        } else if (frame.delta) {
          this.emit({type: 'input_transcript.added', transcript: frame.delta});
        }
        break;
      case 'reply.text':
        this.speech += frame.delta;
        this.emit({type: 'output_transcript.added', transcript: frame.delta});
        break;
      case 'reply.done':
        this.runtime.replyEnded(frame.reason === 'eos');
        clearTimeout(this.drainTimer);
        this.drain = undefined;
        this.endSpeech();
        break;
      case 'yield':
        this.runtime.replyEnded(false);
        this.dropAudio = true;
        // A yield may cross our acknowledgement. Recheck the same text allowance.
        if (frame.audio_complete === true && this.timeToTail() <= 0)
          this.protectedUntil = this.queuedUntil;
        this.cancelPlaybackTimers();
        if (this.protectedUntil <= performance.now()) {
          this.queuedUntil = this.greetingUntil;
          this.suppressSpeaker(true);
        }
        break;
      case 'tool_call':
        this.toolCall(frame);
        break;
      case 'stats':
        if (frame.backlog_frames > 2 || (frame.input_lag_ms ?? 0) > 300)
          this.log(
            `AmphionLive-1.0 behind: ${frame.backlog_frames} frames, input lag ${frame.input_lag_ms ?? '?'} ms ` +
              `(frame p50 ${frame.frame_ms_p50} ms)`
          );
        break;
      case 'error':
        this.emit({type: 'error', message: frame.message});
        break;
    }
  }

  private toolCall(frame: Extract<AmphionLiveServerFrame, {type: 'tool_call'}>): void {
    if (frame.name === 'memory' && !this.protocol.memory) return;
    const args = frame.arguments ?? {};
    // Typed text reaches the model as `[USER TEXT #n]`, and a delegation refers to it as `[paste #n]`,
    // which the core expands into what was typed. The model sometimes copies the input header
    // instead; read it as the reference it means, so the agent still gets the typed words.
    const text = (args.text ?? '').trim().replace(USER_TEXT_REF, '[paste #$1]');
    if (this.mode !== 'delegation' || !text) {
      this.log(`frame ${frame.frame}: unusable tool call`);
      return;
    }
    const kind = args.kind as DelegateKind | undefined;
    if (
      frame.name === 'delegate' &&
      frame.delegate_mode !== 'steer' &&
      kind !== undefined &&
      DELEGATE_KINDS.includes(kind)
    ) {
      // The training profile preserves the explicit kind.
      this.acceptDelegation(frame.frame, text, kind);
    } else if (frame.name === 'delegate' && (kind === undefined || DELEGATE_KINDS.includes(kind))) {
      // A streaming caption can still contain the identifier that the server just corrected.
      const request =
        frame.delegate_text_source === 'qwen_asr' ? text : delegationText(text, this.heard);
      this.acceptKindless(frame.frame, request);
    } else if (frame.name === 'memory' && MEMORY_OPS.includes(args.op as MemoryOp)) {
      // Repeated on the next frames like a delegation: a second remove would report a miss.
      const now = Date.now();
      const key = `${args.op} ${text.toLowerCase()}`;
      if (this.lastMemoryCall?.key === key && now - this.lastMemoryCall.at < REPEAT_DELEGATION_MS) {
        this.log(`frame ${frame.frame}: dropped a repeated memory ${args.op}`);
        return;
      }
      this.lastMemoryCall = {key, at: now};
      this.emit({type: 'memory.requested', op: args.op as MemoryOp, text});
    } else {
      this.log(`frame ${frame.frame}: unusable tool call`);
    }
  }

  /**
   * A kindless delegation defaults to steer unless the rules or a configured decider are sure it
   * stops, replaces or repeats. Without a decider it goes out at once, as before.
   */
  private acceptKindless(frame: number | undefined, text: string): void {
    const fallback = fallbackRoute(text, this.ledger.current?.instructions ?? []);
    // Nothing is being decided: go out now, exactly when #26 did.
    const asks =
      fallback === 'steer' && !!this.decider && (this.ledger.current?.instructions.length ?? 0) > 0;
    if (!asks && this.deciding === 0) {
      this.sendKindless(frame, text, fallback);
      return;
    }
    this.deciding += 1;
    const previous = previousLine(this.ledger);
    this.kindless = this.kindless
      .then(async () => {
        const route = !asks
          ? fallback
          : await routeKindless(
              text,
              this.ledger.current?.instructions ?? [],
              this.decider,
              previous,
              this.log
            );
        this.sendKindless(frame, text, route);
      })
      .catch(() => this.log(`frame ${frame}: kindless delegation was not routed`))
      .finally(() => {
        this.deciding -= 1;
      });
  }

  private sendKindless(frame: number | undefined, text: string, route: KindlessRoute): void {
    if (this.closed) return;
    if (route === 'drop') {
      this.heard = [];
      this.log(`frame ${frame}: dropped a repeated or empty delegation of "${text}"`);
      return;
    }
    this.acceptDelegation(frame, text, route === 'steer' ? 'task' : route, route === 'steer');
  }

  /** A repeat of the same text inside the window, while that request is still open, is the model echoing itself. */
  private acceptDelegation(
    frame: number | undefined,
    text: string,
    kind: DelegateKind,
    steer = false
  ): void {
    const now = Date.now();
    const same = this.lastDelegation?.text.toLowerCase() === text.toLowerCase();
    // Once that request has finished, the same words are a new request.
    const stillOpen = this.ledger.current?.instructions.some(
      item => item.toLowerCase() === text.toLowerCase()
    );
    if (same && stillOpen && now - (this.lastDelegation?.at ?? 0) < REPEAT_DELEGATION_MS) {
      this.log(`frame ${frame}: dropped a repeated delegation of "${text}"`);
      return;
    }
    const delegationId = `amphionlive-delegation-${this.calls + 1}`;
    this.runtime.newRequest();
    noteDelegation(this.ledger, kind, text, delegationId);
    this.heard = [];
    this.lastDelegation = {text, at: now};
    this.calls += 1;
    this.emit({type: 'delegation.created', delegationId, text, mode: steer ? 'steer' : kind});
  }

  /** Only what was said reaches the transcript; a reply cut by a yield keeps what came before. */
  private endSpeech(): void {
    if (!this.speech) return;
    this.emit({type: 'turn.done', role: 'assistant', transcript: this.speech});
    this.speech = '';
  }

  private suppressSpeaker(suppressed: boolean): void {
    if (this.speakerSuppressed === suppressed) return;
    this.speakerSuppressed = suppressed;
    void this.audio?.setSpeakerSuppressed(suppressed).catch(() => undefined);
  }

  private send(frame: AmphionLiveClientFrame): void {
    this.socket?.send(JSON.stringify(frame));
  }

  private end(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.cancelPlaybackTimers();
    this.emit({type: 'closed', reason});
  }

  private emit(event: RealtimeEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}

function parseFrame(data: string): AmphionLiveServerFrame | undefined {
  try {
    const frame = JSON.parse(data) as {type?: unknown};
    return typeof frame?.type === 'string' ? (frame as AmphionLiveServerFrame) : undefined;
  } catch {
    return undefined;
  }
}
