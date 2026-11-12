import type {
  AudioEngine,
  AudioTransportEvent,
  Channel,
  DelegationMode,
  Delivery,
  Disposable,
  FrontendNotice,
  RealtimeEvent,
  SessionOptions,
} from '@amphionlive/core';
import {deliverCloudNotice} from '@amphionlive/core/cloud-notices';
import {
  EnvHttpProxyAgent,
  FormData,
  WebSocket as UndiciWebSocket,
  fetch as undiciFetch,
} from 'undici';
import {randomUUID} from 'node:crypto';
import {DELEGATE_TOOL, parseDelegation} from './delegation.js';
import type {RealtimeApiOptions} from './options.js';
import type {FrontendMetadata, FrontendSetup, RealtimeFrontend} from './registry.js';

const MAX_SDP_BYTES = 256 * 1024;
/** Qwen Audio Realtime takes 16 kHz mono PCM input and returns 24 kHz output. */
const QWEN_INPUT_RATE = 16_000;
// DashScope returns response.audio.delta as 24 kHz, 16-bit, mono PCM.
const QWEN_OUTPUT_RATE = 24_000;
const OPENAI_REALTIME_METADATA: FrontendMetadata = {
  name: 'openai-realtime',
  summary: 'OpenAI, Azure and Qwen Realtime over WebRTC or WebSocket',
  implemented: true,
};

/** Official Realtime API over WebRTC; no Codex login or backend model dependency. */
export class OpenAIRealtimeProvider implements RealtimeFrontend {
  readonly frontend = OPENAI_REALTIME_METADATA;

  private readonly listeners = new Set<(event: RealtimeEvent) => void>();
  private audio: AudioEngine | undefined;
  private subscription: Disposable | undefined;
  private startup: {resolve: () => void; reject: (error: Error) => void} | undefined;
  private abort: AbortController | undefined;
  private socket: UndiciWebSocket | undefined;
  private transport: 'webrtc' | 'websocket' = 'webrtc';
  private connected = false;
  private responseActive = false;
  private responsePending = false;
  private userSpeaking = false;
  private transcript = '';
  private readonly calls = new Map<string, DelegationMode>();
  private readonly seenCalls = new Set<string>();

  constructor(private readonly options: RealtimeApiOptions) {}

  configure(): FrontendSetup {
    if ((this.options.transport ?? 'webrtc') === 'webrtc') return {transportMode: 'webrtc'};
    return this.options.protocol === 'qwen-audio-realtime'
      ? {
          transportMode: 'qwen-websocket',
          inputSampleRate: QWEN_INPUT_RATE,
          outputSampleRate: QWEN_OUTPUT_RATE,
        }
      : {transportMode: 'websocket'};
  }

  async connect(session: SessionOptions, audio: AudioEngine): Promise<void> {
    if (this.audio) throw new Error('Realtime provider is already connected');
    if (!this.options.apiKey.trim()) throw new Error('Realtime API key is missing');
    this.audio = audio;
    this.transport = this.options.transport ?? 'webrtc';
    if (this.transport === 'websocket') {
      const setup = this.configure();
      audio.setTransportMode?.(
        setup.transportMode,
        this.options.outputSampleRate ?? setup.outputSampleRate
      );
    }
    this.subscription = audio.onTransportEvent(event => this.handleTransport(event));
    const started = new Promise<void>((resolve, reject) => {
      this.startup = {resolve, reject};
    });
    const abort = new AbortController();
    this.abort = abort;
    const timer = setTimeout(() => {
      this.startup?.reject(new Error('Realtime API session did not start'));
      abort.abort();
    }, 15_000);
    try {
      if (this.transport === 'websocket')
        await this.connectWebSocket(session, abort.signal, started);
      else
        await Promise.all([
          started,
          (async () => {
            const offer = await audio.createOffer();
            abort.signal.throwIfAborted();
            const answer = await this.postOffer(offer, session, abort.signal);
            abort.signal.throwIfAborted();
            await audio.applyAnswer(answer);
          })(),
        ]);
      this.connected = true;
      this.startup = undefined;
      if (this.transport === 'webrtc') this.emit({type: 'session.started'});
    } catch (error) {
      await this.close();
      throw error;
    } finally {
      clearTimeout(timer);
      this.startup = undefined;
      this.abort = undefined;
    }
  }

  onEvent(listener: (event: RealtimeEvent) => void): Disposable {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  }

  /** Words a notice the way cloud realtime models are told things. */
  deliver(notice: FrontendNotice): Delivery {
    return deliverCloudNotice(notice, this);
  }

  appendDelegationContext(delegationId: string, channel: Channel, text: string): void {
    if (!this.connected) return;
    const content = `[BACKEND] ${channel}: ${text}`;
    if (channel === 'commentary') {
      if (this.calls.has(delegationId) && this.calls.get(delegationId) !== 'new') {
        this.finishCall(delegationId, content);
      } else this.sendMessage(content);
    } else {
      // Steering may have changed the core's current delegation id. Resolve
      // every still-open call so the initial handoff is completed exactly once.
      if (!this.calls.size) this.sendMessage(content);
      for (const callId of [...this.calls.keys()]) this.finishCall(callId, content);
      this.requestResponse();
    }
  }

  appendSessionContext(channel: Channel, text: string): void {
    if (!this.connected) return;
    this.sendMessage(`[BACKEND] ${channel}: ${text}`);
    if (channel === 'speakable') this.requestResponse();
  }

  async close(): Promise<void> {
    this.connected = false;
    this.startup?.reject(new Error('Realtime startup cancelled'));
    this.abort?.abort();
    this.socket?.close();
    this.socket = undefined;
    this.subscription?.dispose();
    this.subscription = undefined;
    this.audio = undefined;
    this.responseActive = false;
    this.responsePending = false;
    this.userSpeaking = false;
    this.transcript = '';
    this.calls.clear();
    this.seenCalls.clear();
  }

  private async postOffer(
    offer: string,
    session: SessionOptions,
    signal: AbortSignal
  ): Promise<string> {
    const dispatcher = new EnvHttpProxyAgent();
    const form = new FormData();
    form.set('sdp', offer);
    form.set(
      'session',
      JSON.stringify({
        type: 'realtime',
        model: this.routeModel(session),
        instructions: [
          session.instructions,
          ...session.initialItems.flatMap(item => item.content.map(part => part.text)),
        ].join('\n\n'),
        output_modalities: ['audio'],
        audio: {
          input: {
            transcription: {
              model: this.options.transcriptionModel ?? 'gpt-4o-mini-transcribe',
            },
            turn_detection: {
              type: 'semantic_vad',
              create_response: true,
              interrupt_response: true,
            },
          },
          output: {voice: this.options.voice ?? session.voice},
        },
        tools: [DELEGATE_TOOL],
        tool_choice: 'auto',
      })
    );
    try {
      const response = await (this.options.fetch ?? undiciFetch)(
        `${(this.options.baseUrl ?? 'https://api.openai.com/v1').replace(/\/+$/, '')}/realtime/calls`,
        {
          method: 'POST',
          signal,
          dispatcher,
          headers: {
            ...authHeaders(this.options),
            ...(this.options.safetyIdentifier
              ? {'openai-safety-identifier': this.options.safetyIdentifier}
              : {}),
          },
          body: form,
        }
      );
      if (!response.ok) throw new Error(`Realtime call setup failed: HTTP ${response.status}`);
      if (Number(response.headers.get('content-length')) > MAX_SDP_BYTES)
        throw new Error('Oversized SDP answer');
      const answer = await response.text();
      if (!answer || Buffer.byteLength(answer) > MAX_SDP_BYTES)
        throw new Error('Empty or oversized SDP answer');
      return answer;
    } finally {
      await dispatcher.close();
    }
  }

  private async connectWebSocket(
    session: SessionOptions,
    signal: AbortSignal,
    started: Promise<void>
  ): Promise<void> {
    const url = new URL(this.options.websocketUrl ?? websocketUrlFromBase(this.options.baseUrl));
    if (!url.searchParams.has('model')) url.searchParams.set('model', this.routeModel(session));
    const socket = new UndiciWebSocket(url, {
      headers: {
        accept: 'application/json',
        ...authHeaders(this.options),
        ...(this.options.protocol === 'qwen-audio-realtime'
          ? {'x-dashscope-dataInspection': 'disable'}
          : {}),
      },
    });
    this.socket = socket;
    socket.addEventListener('message', event => {
      void this.handleWebSocketMessage(event.data);
    });
    socket.addEventListener('error', () => {
      // During startup, let the close event report the WebSocket code. Undici
      // emits a generic empty error for an upstream 1006 close.
      if (!this.startup) this.fail('Realtime WebSocket connection failed', true);
    });
    socket.addEventListener('close', event => {
      const close = event as {code?: unknown; reason?: unknown};
      const code = typeof close.code === 'number' ? close.code : undefined;
      const reason = typeof close.reason === 'string' && close.reason ? close.reason : '';
      const detail = code === undefined ? '' : ` (code ${code}${reason ? `: ${reason}` : ''})`;
      if (this.connected) this.fail(`Realtime WebSocket connection closed${detail}`, true);
      else this.fail(`Realtime WebSocket closed during startup${detail}`, false);
    });
    const opened = new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        socket.close();
        reject(new Error('Realtime WebSocket startup cancelled'));
      };
      signal.addEventListener('abort', onAbort, {once: true});
      socket.addEventListener('open', () => {
        signal.removeEventListener('abort', onAbort);
        this.sendWebSocket({
          type: 'session.update',
          session: this.sessionPayload(session),
        });
        resolve();
      });
      socket.addEventListener('error', () =>
        reject(new Error('Realtime WebSocket connection failed'))
      );
    });
    await Promise.race([opened, started]);
    await started;
  }

  private sessionPayload(session: SessionOptions): Record<string, unknown> {
    if (this.options.protocol === 'qwen-audio-realtime') {
      return {
        instructions: [
          session.instructions,
          ...session.initialItems.flatMap(item => item.content.map(part => part.text)),
        ].join('\n\n'),
        modalities: ['text', 'audio'],
        voice: this.options.voice ?? session.voice,
        input_audio_format: 'pcm',
        output_audio_format: 'pcm',
        turn_detection: {
          type: 'server_vad',
          threshold: 0.5,
          silence_duration_ms: 500,
        },
        tools: [qwenDelegateTool()],
        max_history_turns: 50,
      };
    }
    return {
      type: 'realtime',
      model: this.routeModel(session),
      instructions: [
        session.instructions,
        ...session.initialItems.flatMap(item => item.content.map(part => part.text)),
      ].join('\n\n'),
      output_modalities: ['audio'],
      audio: {
        input: {
          transcription: {
            model: this.options.transcriptionModel ?? 'gpt-4o-mini-transcribe',
          },
          turn_detection: {
            type: 'semantic_vad',
            create_response: true,
            interrupt_response: true,
          },
        },
        output: {voice: this.options.voice ?? session.voice},
      },
      tools: [DELEGATE_TOOL],
      tool_choice: 'auto',
    };
  }

  private async handleWebSocketMessage(data: unknown): Promise<void> {
    let text: string;
    if (typeof data === 'string') text = data;
    else if (data instanceof ArrayBuffer) text = new TextDecoder().decode(data);
    else if (ArrayBuffer.isView(data))
      text = new TextDecoder().decode(
        new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength)
      );
    else return;
    try {
      this.handleEvent(JSON.parse(text) as Record<string, unknown>);
    } catch {
      this.fail('Realtime WebSocket returned invalid JSON', false);
    }
  }

  private handleTransport(event: AudioTransportEvent): void {
    if (event.type === 'data') {
      const message = asRecord(event.message);
      if (
        this.transport === 'websocket' &&
        message?.type === 'audio.input' &&
        typeof message.audio === 'string'
      ) {
        this.sendWebSocket({
          type: 'input_audio_buffer.append',
          audio: message.audio,
        });
      } else this.handleEvent(message);
    } else if (event.type === 'error') this.fail(event.message, true);
    else if (event.state === 'failed' || event.state === 'closed')
      this.fail(`Realtime connection ${event.state}`, true);
  }

  private handleEvent(event: Record<string, unknown> | undefined): void {
    if (!event) return;
    switch (event.type) {
      case 'session.created':
        this.startup?.resolve();
        if (this.transport === 'websocket') this.emit({type: 'session.started'});
        break;
      case 'response.created':
        this.responseActive = true;
        break;
      case 'input_audio_buffer.speech_started':
        this.userSpeaking = true;
        // With WebRTC, interrupt_response makes the server cancel generation
        // and truncate its output buffer to the played position. No fabricated
        // audio_end_ms or duplicate response.cancel is needed on this transport.
        break;
      case 'input_audio_buffer.speech_stopped':
        this.userSpeaking = false;
        // VAD creates the next response; let response.done flush backend replies.
        break;
      case 'conversation.item.input_audio_transcription.delta':
        if (typeof event.delta === 'string')
          this.emit({
            type: 'input_transcript.added',
            transcript: event.delta,
          });
        break;
      case 'conversation.item.input_audio_transcription.completed':
        if (typeof event.transcript === 'string')
          this.emit({
            type: 'turn.done',
            role: 'user',
            transcript: event.transcript,
          });
        break;
      case 'conversation.item.input_audio_transcription.failed':
        this.fail('Input transcription failed', false);
        break;
      case 'response.audio_transcript.delta':
      case 'response.output_audio_transcript.delta':
        if (typeof event.delta === 'string') {
          this.transcript += event.delta;
          this.emit({
            type: 'output_transcript.added',
            transcript: event.delta,
          });
        }
        break;
      case 'response.audio.delta':
      case 'response.output_audio.delta':
        if (typeof event.delta === 'string' && this.transport === 'websocket')
          this.audio?.sendData({type: 'audio.play', audio: event.delta});
        break;
      case 'response.audio_transcript.done':
      case 'response.output_audio_transcript.done':
        if (typeof event.transcript === 'string') this.transcript = event.transcript;
        break;
      case 'response.function_call_arguments.done':
        if (event.name === DELEGATE_TOOL.name) this.delegate(event.call_id, event.arguments);
        break;
      case 'response.output_item.done': {
        const item = asRecord(event.item);
        if (item?.type === 'function_call' && item.name === DELEGATE_TOOL.name)
          this.delegate(item.call_id, item.arguments);
        break;
      }
      case 'response.cancelled':
      case 'response.done': {
        this.responseActive = false;
        const response = asRecord(event.response);
        if (Array.isArray(response?.output)) {
          for (const value of response.output) {
            const item = asRecord(value);
            if (item?.type === 'function_call' && item.name === DELEGATE_TOOL.name)
              this.delegate(item.call_id, item.arguments);
          }
        }
        if (this.transcript)
          this.emit({
            type: 'turn.done',
            role: 'assistant',
            transcript: this.transcript,
          });
        this.transcript = '';
        if (response?.status === 'failed') this.fail('Realtime response failed', false);
        this.flushResponse();
        break;
      }
      case 'error': {
        const error = asRecord(event.error);
        if (error?.code === 'conversation_already_has_active_response') {
          this.responseActive = true;
          this.responsePending = true;
        } else
          this.fail(
            typeof error?.message === 'string' ? error.message : 'Realtime API error',
            false
          );
        break;
      }
    }
  }

  private delegate(callId: unknown, args: unknown): void {
    if (typeof callId !== 'string' || this.seenCalls.has(callId)) return;
    this.seenCalls.add(callId);
    if (this.seenCalls.size > 2048) this.seenCalls.delete(this.seenCalls.values().next().value!);
    const request = parseDelegation(args);
    if (!request) {
      this.send({
        type: 'conversation.item.create',
        item: {
          type: 'function_call_output',
          call_id: callId,
          output:
            'Invalid delegation. Supply JSON with text and mode: new, steer, interrupt, or control.',
        },
      });
      this.requestResponse();
      return;
    }
    this.calls.set(callId, request.mode);
    this.emit({type: 'delegation.created', delegationId: callId, ...request});
  }

  private finishCall(callId: string, output: string): void {
    this.send({
      type: 'conversation.item.create',
      item: {type: 'function_call_output', call_id: callId, output},
    });
    this.calls.delete(callId);
  }
  private sendMessage(text: string): void {
    this.send({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{type: 'input_text', text}],
      },
    });
  }
  private requestResponse(): void {
    this.responsePending = true;
    this.flushResponse();
  }
  private flushResponse(): void {
    if (!this.responsePending || this.responseActive || this.userSpeaking || !this.connected)
      return;
    this.responsePending = false;
    this.responseActive = true;
    this.send(
      this.options.protocol === 'qwen-audio-realtime'
        ? {
            type: 'response.create',
            response: {modalities: ['audio', 'text']},
          }
        : {type: 'response.create'}
    );
  }
  private send(message: unknown): void {
    if (!this.connected) return;
    if (this.transport === 'websocket') this.sendWebSocket(message);
    else this.audio?.sendData(message);
  }
  private sendWebSocket(message: unknown): void {
    if (this.socket?.readyState !== UndiciWebSocket.OPEN) return;
    const value =
      message &&
      typeof message === 'object' &&
      !Array.isArray(message) &&
      !Object.hasOwn(message, 'event_id')
        ? {event_id: randomUUID(), ...message}
        : message;
    this.socket.send(JSON.stringify(value));
  }
  private routeModel(session: SessionOptions): string {
    const model = this.options.model ?? session.model;
    return this.options.protocol === 'azure-openai-realtime'
      ? this.options.deployment ?? model
      : model;
  }
  private fail(message: string, fatal: boolean): void {
    if (this.startup) this.startup.reject(new Error(message));
    else if (this.connected) {
      if (fatal) this.connected = false;
      this.emit(fatal ? {type: 'closed', reason: message} : {type: 'error', message});
    }
  }
  private emit(event: RealtimeEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        /* isolate observers */
      }
    }
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function websocketUrlFromBase(baseUrl = 'https://api.openai.com/v1'): string {
  const url = new URL(baseUrl);
  url.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:';
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/realtime`;
  return url.toString();
}

function qwenDelegateTool(): Record<string, unknown> {
  return {
    type: 'function',
    function: {
      name: DELEGATE_TOOL.name,
      description: DELEGATE_TOOL.description,
      parameters: DELEGATE_TOOL.parameters,
    },
  };
}

function authHeaders(options: RealtimeApiOptions): Record<string, string> {
  return options.authHeader === 'api-key'
    ? {'api-key': options.apiKey}
    : {authorization: `Bearer ${options.apiKey}`};
}
