import type {
  AudioEngine,
  AudioTransportEvent,
  Channel,
  CloseCause,
  CodexCredential,
  Delivery,
  DiagnosticLogger,
  Disposable,
  FrontendNotice,
  RealtimeEvent,
  RealtimeProvider,
  SessionOptions,
} from '@amphionlive/core';
import {deliverCloudNotice} from '@amphionlive/core/cloud-notices';
import {transientError} from '@amphionlive/core/host-support';
import {EnvHttpProxyAgent, fetch as undiciFetch} from 'undici';

const DEFAULT_BASE_URL = 'https://chatgpt.com/backend-api/codex';
const SESSION_START_TIMEOUT_MS = 15_000;
const MAX_SDP_BYTES = 256 * 1024;
// A call that never connected lingers on the server and blocks an immediate
// retry, so the user is told to wait before starting again.
const PEER_NOT_CONNECTED_MESSAGE =
  'WebRTC connection not established; wait 15-20 s, then run /live start again';
// A failed start is tried once more after this; a call that never connected waits longer.
const RETRY_AFTER_MS = 1_000;
const RETRY_AFTER_LINGERING_CALL_MS = 15_000;
// The realtime server takes context appends of at most 500 UTF-8 bytes each.
const CONTEXT_CHUNK_BYTES = 500;

type ClientMessage =
  | {
      type: 'delegation.context.append';
      delegation_item_id: string;
      channel: Channel;
      content: Array<{type: 'input_text'; text: string}>;
    }
  | {
      type: 'session.context.append';
      channel: Channel;
      content: Array<{type: 'input_text'; text: string}>;
    }
  | {type: 'input_audio.pause' | 'input_audio.resume' | 'session.close'};

export interface CodexTransportOptions extends CodexCredential {
  fetch?: typeof undiciFetch;
  log?: DiagnosticLogger;
}

/** `gpt-live-1-codex` over a WebRTC call whose `oai-events` data channel carries JSON events. */
export class CodexLiveProvider implements RealtimeProvider {
  private listeners: Array<(event: RealtimeEvent) => void> = [];
  private audio: AudioEngine | null = null;
  private transportSubscription: Disposable | null = null;
  private startup: {resolve: () => void; reject: (error: Error) => void} | null = null;
  private connected = false;
  private peerConnected = false;
  private lastTransportState = 'none';
  // The last usage-limit status the server reported, to explain a close it causes.
  private usageLimit: string | undefined;

  constructor(private readonly options: CodexTransportOptions) {}

  async connect(session: SessionOptions, audio: AudioEngine): Promise<void> {
    this.audio = audio;
    this.peerConnected = false;
    this.lastTransportState = 'none';
    this.transportSubscription = audio.onTransportEvent(event => this.handleTransportEvent(event));
    const started = new Promise<void>((resolve, reject) => {
      this.startup = {resolve, reject};
    });
    const abort = new AbortController();
    let answerApplied = false;
    const timer = setTimeout(() => {
      if (!answerApplied || this.peerConnected) {
        this.startup?.reject(transientError('Realtime session did not start', RETRY_AFTER_MS));
      } else {
        this.log(`WebRTC peer never connected (last transport state: ${this.lastTransportState})`);
        this.startup?.reject(
          transientError(
            `${PEER_NOT_CONNECTED_MESSAGE} (transport: ${this.lastTransportState})`,
            RETRY_AFTER_LINGERING_CALL_MS
          )
        );
      }
      abort.abort();
    }, SESSION_START_TIMEOUT_MS);

    try {
      // A server error or closed channel can reject `started` before signaling finishes.
      await Promise.all([
        started,
        (async () => {
          this.log('creating WebRTC offer');
          const offer = await audio.createOffer();
          abort.signal.throwIfAborted();
          const answer = await this.postOffer(offer, session, abort.signal);
          abort.signal.throwIfAborted();
          await audio.applyAnswer(answer);
          answerApplied = true;
          this.log('WebRTC answer applied; waiting for session.started');
        })(),
      ]);
      this.connected = true;
      this.emit({type: 'session.started'});
    } catch (error) {
      abort.abort();
      await this.close();
      throw error;
    } finally {
      clearTimeout(timer);
      this.startup = null;
    }
  }

  onEvent(listener: (event: RealtimeEvent) => void): Disposable {
    this.listeners.push(listener);
    return {
      dispose: () => {
        this.listeners = this.listeners.filter(candidate => candidate !== listener);
      },
    };
  }

  /** Words a notice the way cloud realtime models are told things. */
  deliver(notice: FrontendNotice): Delivery {
    return deliverCloudNotice(notice, this);
  }

  appendDelegationContext(delegationId: string, channel: Channel, text: string): void {
    for (const chunk of utf8Chunks(`[BACKEND] ${text}`, CONTEXT_CHUNK_BYTES)) {
      this.send({
        type: 'delegation.context.append',
        delegation_item_id: delegationId,
        channel,
        content: [{type: 'input_text', text: chunk}],
      });
    }
  }

  appendSessionContext(channel: Channel, text: string): void {
    for (const chunk of utf8Chunks(text, CONTEXT_CHUNK_BYTES)) {
      this.send({
        type: 'session.context.append',
        channel,
        content: [{type: 'input_text', text: chunk}],
      });
    }
  }

  /** Speech sent while paused gets no transcript or reply; a turn already heard still completes. */
  setInputPaused(paused: boolean): void {
    this.send({type: paused ? 'input_audio.pause' : 'input_audio.resume'});
  }

  async close(): Promise<void> {
    // Ending the call explicitly frees it on the server instead of leaving it to time out.
    if (this.connected) this.send({type: 'session.close'});
    this.connected = false;
    this.startup?.reject(new Error('Realtime startup cancelled'));
    this.startup = null;
    this.transportSubscription?.dispose();
    this.transportSubscription = null;
    this.audio = null;
  }

  private async postOffer(
    offer: string,
    session: SessionOptions,
    signal: AbortSignal
  ): Promise<string> {
    const baseUrl = (this.options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    const dispatcher = new EnvHttpProxyAgent(proxyOptions(this.options.env));
    try {
      this.log('posting WebRTC offer');
      let response;
      try {
        response = await (this.options.fetch ?? undiciFetch)(
          `${baseUrl}/realtime/calls?intent=quicksilver&architecture=avas`,
          {
            method: 'POST',
            signal,
            dispatcher,
            headers: this.buildHeaders(),
            body: JSON.stringify({
              sdp: offer,
              session: {
                model: session.model,
                instructions: session.instructions,
                audio: {output: {voice: session.voice}},
                delegation: {type: 'client', ack_filler: true},
                ...(session.initialItems.length > 0 ? {initial_items: session.initialItems} : {}),
              },
            }),
          }
        );
      } catch (error) {
        if (signal.aborted) throw error;
        const failure = realtimeFetchError(error);
        throw transientError(failure.message, RETRY_AFTER_MS, failure.cause);
      }
      if (response.status !== 201) {
        this.log(`call setup failed (HTTP ${response.status})`);
        const message = `Failed to initiate call: HTTP ${response.status}`;
        // A server-side hiccup is worth one more try; a refusal is not.
        throw response.status >= 500 || response.status === 429
          ? transientError(message, RETRY_AFTER_MS)
          : new Error(message);
      }
      this.log('call setup accepted');
      const declaredBytes = Number(response.headers.get('content-length'));
      const text = declaredBytes > MAX_SDP_BYTES ? '' : await response.text();
      if (!text || Buffer.byteLength(text) > MAX_SDP_BYTES) {
        throw new Error('Call response was empty or exceeded the SDP size limit');
      }
      return text;
    } finally {
      await dispatcher.close();
    }
  }

  private buildHeaders(): Record<string, string> {
    // Forwarded harness headers may carry a stale authorization in any casing.
    const headers = new Headers(this.options.headers);
    headers.set('authorization', `Bearer ${this.options.accessToken}`);
    headers.set('openai-alpha', 'quicksilver=v2');
    headers.set('content-type', 'application/json');
    headers.set('originator', 'pi');
    headers.set('user-agent', 'pi-livecode');
    if (this.options.accountId) headers.set('chatgpt-account-id', this.options.accountId);
    if (this.options.sessionId) headers.set('x-session-id', this.options.sessionId);
    return Object.fromEntries(headers);
  }

  private handleTransportEvent(event: AudioTransportEvent): void {
    if (event.type === 'state') this.lastTransportState = event.state;
    if (
      event.type === 'data' ||
      (event.type === 'state' && (event.state === 'connected' || event.state === 'ready'))
    ) {
      this.peerConnected = true;
    }
    if (event.type === 'data') {
      this.handleServerEvent(event.message);
    } else if (event.type === 'error') {
      this.fail(event.message, true, 'error');
    } else if (event.state === 'ready') {
      this.log('realtime data channel ready');
    } else if (event.state === 'failed' || event.state === 'closed') {
      this.fail(`Realtime connection ${event.state}`, true, 'transport', true);
    }
  }

  private handleServerEvent(value: unknown): void {
    const event = asRecord(value);
    if (!event) return;
    if (event.type !== 'input_transcript.added' && event.type !== 'output_transcript.added') {
      this.log(`server event ${String(event.type)}`);
    }
    switch (event.type) {
      case 'session.started':
        this.log('session.started received');
        this.startup?.resolve();
        break;
      case 'input_transcript.added':
      case 'output_transcript.added': {
        const transcript = transcriptText(event);
        if (transcript) this.emit({type: event.type, transcript});
        break;
      }
      case 'turn.done': {
        const turn = asRecord(event.turn);
        if (turn?.role === 'user' || turn?.role === 'assistant') {
          const transcript = typeof turn.transcript === 'string' ? turn.transcript : '';
          this.emit({type: 'turn.done', role: turn.role, transcript});
        }
        break;
      }
      case 'delegation.created': {
        const item = asRecord(event.item);
        const text = contentText(item?.content);
        if (
          item?.type === 'delegation' &&
          item.target === 'client' &&
          typeof item.id === 'string' &&
          item.id.trim() !== '' &&
          text
        ) {
          this.emit({type: 'delegation.created', delegationId: item.id, text});
        } else {
          const parts = Array.isArray(item?.content)
            ? item.content.map(part => String(asRecord(part)?.type)).join(',')
            : typeof item?.content;
          this.log(
            `delegation ignored (type ${String(item?.type)}, target ${String(item?.target)}, id ${typeof item?.id === 'string' && item.id.trim() ? 'present' : 'missing'}, content ${parts}, text ${text ? 'present' : 'empty'})`
          );
          if (item?.target === 'client') {
            this.emit({type: 'error', message: 'The voice model sent an unreadable delegation.'});
          }
        }
        break;
      }
      case 'session.closed': {
        // The service ended the call; the peer closing follows and is not the cause.
        const detail = typeof event.reason === 'string' && event.reason ? `: ${event.reason}` : '';
        this.log(`session closed by the server${detail}`);
        const limit = this.usageLimit ? ` (usage limit: ${this.usageLimit})` : '';
        this.fail(`the voice service ended the session${detail}${limit}`, true, 'server');
        break;
      }
      case 'session.usage.updated': {
        const status = asRecord(event.usage_limit)?.status;
        this.usageLimit = typeof status === 'string' && status ? status : undefined;
        break;
      }
      case 'error': {
        const error = asRecord(event.error) ?? event;
        this.log(
          `server error received (code ${typeof error.code === 'string' ? error.code : 'unknown'})`
        );
        this.fail(
          typeof error.message === 'string' ? error.message : 'Codex realtime error',
          false
        );
        break;
      }
    }
  }

  /**
   * Rejects startup; afterwards reports either a fatal close or a recoverable
   * error. A connection lost while starting is worth one more try.
   */
  private fail(message: string, fatal: boolean, cause?: CloseCause, transient = false): void {
    if (this.startup) {
      this.startup.reject(transient ? transientError(message, RETRY_AFTER_MS) : new Error(message));
    } else if (this.connected) {
      if (fatal) this.connected = false;
      this.emit(
        fatal
          ? {type: 'closed', reason: message, ...(cause ? {cause} : {})}
          : {type: 'error', message}
      );
    }
  }

  private emit(event: RealtimeEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private send(message: ClientMessage): void {
    if (!this.audio || !this.connected) {
      this.log(`realtime data channel not open; skipped ${message.type}`);
      return;
    }
    this.audio.sendData(message);
  }

  private log(message: string): void {
    this.options.log?.(`[amphionlive:codex] ${message}`);
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
}

/** Fragments are deltas whose spacing is meaningful, so they are not trimmed. */
function transcriptText(event: Record<string, unknown>): string | undefined {
  const text = typeof event.transcript === 'string' ? event.transcript : asRecord(event.item)?.text;
  return typeof text === 'string' && text !== '' ? text : undefined;
}

function contentText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (!Array.isArray(value)) return '';
  return value
    .map(asRecord)
    .filter(
      part =>
        (part?.type === 'input_text' || part?.type === 'text' || part?.type === 'output_text') &&
        typeof part.text === 'string'
    )
    .map(part => part!.text as string)
    .join('')
    .trim();
}

/** Splits text into pieces of at most `maxBytes` UTF-8 bytes without splitting a code point. */
export function utf8Chunks(text: string, maxBytes: number): string[] {
  const chunks: string[] = [];
  let current = '';
  let bytes = 0;
  for (const character of text) {
    const size = Buffer.byteLength(character);
    if (bytes + size > maxBytes && current) {
      chunks.push(current);
      current = '';
      bytes = 0;
    }
    current += character;
    bytes += size;
  }
  if (current || chunks.length === 0) chunks.push(current);
  return chunks;
}

/** Proxy settings forwarded by the harness; unset values fall back to process.env, as in Pi. */
function proxyOptions(env: Record<string, string> | undefined): EnvHttpProxyAgent.Options {
  const lookup = (name: string) =>
    Object.entries(env ?? {}).find(([key]) => key.toLowerCase() === name)?.[1];
  const allProxy = lookup('all_proxy');
  return {
    httpProxy: lookup('http_proxy') ?? allProxy,
    httpsProxy: lookup('https_proxy') ?? allProxy,
    noProxy: lookup('no_proxy'),
  };
}

/** undici hides the socket error behind "fetch failed"; keep the cause code. */
function realtimeFetchError(error: unknown): Error {
  if (!(error instanceof Error) || error.message !== 'fetch failed') {
    return error instanceof Error ? error : new Error(String(error));
  }
  const code = nestedErrorCode(error);
  return new Error(
    code
      ? `Could not reach the Codex realtime API (${code})`
      : 'Could not reach the Codex realtime API',
    {cause: error}
  );
}

function nestedErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const code = (current as {code?: unknown}).code;
    if (typeof code === 'string' && code.length > 0) return code;
    current = (current as {cause?: unknown}).cause;
  }
  return undefined;
}
