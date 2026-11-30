/** Shared contracts for the React-free client data layer and the slot components that consume it. */
import type {
  LivecodeHistoryPage,
  LivecodeHistoryRequest,
  LivecodeTextInput,
  LivecodeVoiceFrame,
} from '../voice-protocol.js';

/** The renderer's external-source contract (getSnapshot + subscribe). */
export interface Source<T> {
  getSnapshot(): T;
  subscribe(listener: () => void): () => void;
}

/** sessions.list snapshot: only the fields the voice data layer reads. */
export interface SessionsListSnapshot {
  phase?: string;
  ids: readonly string[];
  byId: Record<
    string,
    {retainedBy?: {mainView?: number}; displayTitle?: string; running?: boolean}
  >;
}

export interface SessionsService {
  list: Source<SessionsListSnapshot>;
}

/** Envelope of one remote.commands.execute call; value.result.kind is the command outcome. */
export interface CommandEnvelope {
  ok: boolean;
  value?: {
    commandId?: string;
    result?: {kind: 'success'; text?: string} | {kind: 'error'; text?: string};
  };
  error?: {message?: string};
}

export interface VoiceRemote {
  input(
    sessionId: string,
    input: LivecodeTextInput
  ): Promise<{ok: true; value: boolean} | {ok: false; error: {message: string}}>;
  watch(sessionId: string, signal: AbortSignal): AsyncIterable<LivecodeVoiceFrame>;
  history(
    sessionId: string,
    request: LivecodeHistoryRequest
  ): Promise<{ok: boolean; value?: LivecodeHistoryPage; error?: {message?: string}}>;
}

export interface StreamItem {
  value: LivecodeVoiceFrame;
  generation: number;
  accept(): void;
}

/** The gateway's reconnecting-stream handle ($stream). */
export interface RemoteStream {
  readonly signal: AbortSignal;
  restart(): void;
  dispose(): Promise<void>;
  [Symbol.asyncIterator](): AsyncIterator<StreamItem>;
}

export interface StreamOptions {
  name: string;
  open(signal: AbortSignal): AsyncIterable<LivecodeVoiceFrame>;
  /** Required by the DSH gateway: it throws what this returns when a stream ends. */
  ended: (accepted: boolean) => Error;
  carrierFailed?: (error: unknown) => void;
}

export interface VoiceClientDeps {
  sessions?: SessionsService;
  remote: {
    commands: {
      execute(sessionId: string, line: string, attachments: unknown[]): Promise<CommandEnvelope>;
    };
    livecodeVoice?: VoiceRemote;
    $stream(options: StreamOptions): RemoteStream;
  };
  uiWorkspace?: {openSession(target: string): void};
}
