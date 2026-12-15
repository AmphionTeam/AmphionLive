/** Shared contracts for the React-free client data layer and the slot components that consume it. */
import type {
  AmphionLiveConfigPatch,
  AmphionLiveConfigSnapshot,
  AmphionLiveHistoryPage,
  AmphionLiveHistoryRequest,
  AmphionLiveInviteRequest,
  AmphionLiveInviteResult,
  AmphionLiveLoginStartResult,
  AmphionLiveProbeResult,
  AmphionLiveTextInput,
  AmphionLiveVoiceFrame,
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

export type RemoteResult<T> = {ok: true; value: T} | {ok: false; error: {message: string}};

export interface VoiceRemote {
  input(sessionId: string, input: AmphionLiveTextInput): Promise<RemoteResult<boolean>>;
  watch(sessionId: string, signal: AbortSignal): AsyncIterable<AmphionLiveVoiceFrame>;
  history(
    sessionId: string,
    request: AmphionLiveHistoryRequest
  ): Promise<{ok: boolean; value?: AmphionLiveHistoryPage; error?: {message?: string}}>;
  getConfig?(): Promise<RemoteResult<AmphionLiveConfigSnapshot>>;
  saveConfig?(patch: AmphionLiveConfigPatch): Promise<RemoteResult<AmphionLiveConfigSnapshot>>;
  redeemInvite?(request: AmphionLiveInviteRequest): Promise<RemoteResult<AmphionLiveInviteResult>>;
  startLogin?(): Promise<RemoteResult<AmphionLiveLoginStartResult>>;
  logout?(): Promise<RemoteResult<AmphionLiveConfigSnapshot>>;
  probeServer?(): Promise<RemoteResult<AmphionLiveProbeResult>>;
}

export interface StreamItem {
  value: AmphionLiveVoiceFrame;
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
  open(signal: AbortSignal): AsyncIterable<AmphionLiveVoiceFrame>;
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
