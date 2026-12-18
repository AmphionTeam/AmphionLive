export type DiagnosticLogger = (message: string) => void;

export interface Disposable {
  dispose(): void;
}

export type TaskId = string;

export interface CodexCredential {
  accessToken: string;
  accountId?: string;
  baseUrl?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  sessionId?: string;
}

export interface ContextItem {
  role: 'user' | 'assistant';
  content: string;
}

export interface TranscriptEntry {
  role: 'user' | 'assistant';
  text: string;
  timestamp: number;
}

export type UpdateSource = 'reasoning' | 'activity';

/** A step that went on without progress: the tool running, if any, and for how long. */
export interface StepActivity {
  tool?: string;
  seconds: number;
  /** The same step was described before. */
  repeat: boolean;
}

/**
 * Why the coding agent speaks to the user on its own: `remind` points at
 * something the user should do or not forget, `report` tells them how the work
 * stands, and `result` is the final reply to work the user typed rather than
 * spoke, which voice would otherwise never hear.
 */
export type AgentMessageKind = 'remind' | 'report' | 'result';

export type BackendEvent =
  /** An accepted voice instruction, before it can produce task events. */
  | {
      type: 'task.submitted';
      taskId: TaskId;
      delegationId: string;
      mode: SubmitMode;
      text: string;
      /** A correction recovered from a user transcript rather than a server delegation. */
      origin?: 'transcript';
    }
  | {type: 'task.started'; taskId: TaskId}
  /** Tool activity: known to the voice model, not spoken. */
  | {type: 'progress'; taskId: TaskId; text: string}
  /**
   * Progress made mid-task; meant to be spoken. Without `source` it is text the
   * agent wrote. `reasoning`: the agent wrote no text and this is the provider's
   * summary of its thinking. `activity`: a step went on silently for a while and
   * this describes it, such as the file being written.
   */
  | {
      type: 'update';
      taskId: TaskId;
      text: string;
      source?: UpdateSource;
      /** With `source: 'activity'`: the quiet step, for frontends that word it themselves. */
      activity?: StepActivity;
    }
  | {type: 'task.finished'; taskId: TaskId; result: string}
  /**
   * The agent finished a reply, but the task goes on because instructions
   * arrived meanwhile. The reply is a result in its own right.
   */
  | {type: 'task.replied'; taskId: TaskId; result: string; delegationIds?: string[]}
  /** `aborted` when the task was stopped rather than broken. */
  | {type: 'task.failed'; taskId: TaskId; error: string; aborted?: boolean}
  | {
      type: 'approval.requested';
      requestId: string;
      title: string;
      summary: string;
      riskCategory: string;
      /** Epoch milliseconds after which the request lapses. */
      expiresAt?: number;
    }
  | {type: 'approval.cancelled'; requestId: string}
  /**
   * The coding agent asked the voice to tell the user something, whatever task
   * is running or none. Only hosts that let the agent call the voice send it.
   */
  | {type: 'agent.message'; kind: AgentMessageKind; text: string};

export interface AudioLevels {
  microphonePeak: number;
  speakerPeak: number;
}

export type LiveState =
  | 'connecting'
  | 'listening'
  | 'hearing'
  | 'speaking'
  | 'approval'
  | 'stopping'
  | 'devices'
  | 'ended'
  | 'unavailable';

/** Whether the microphone is always heard, or only while the talk key is used. */
export type TalkMode = 'open' | 'push';

/** A talk-key press, hold release, tap release, or immediate cancellation of listening. */
export type TalkGesture = 'down' | 'up' | 'tap' | 'cancel';

/**
 * Push-to-talk listening: `idle` waits for the key, `held` hears while it is
 * held, `turn` hears one utterance after a tap.
 */
export type Talk = 'idle' | 'held' | 'turn';

export interface LiveStatus {
  state: LiveState;
  /** A background task is running. */
  working?: boolean;
  /** Why the session ended or could not start. */
  reason?: string;
  /** The microphone is muted; user speech is not sent to the voice model. */
  muted?: boolean;
  /** Present while push-to-talk is on. */
  talk?: Talk;
  /** A spoken request waits in the composer for the user to check and send. */
  draft?: boolean;
}

/** Live speech that has not settled into the transcript yet. */
export interface Caption {
  role: TranscriptEntry['role'];
  text: string;
}

/**
 * Why a settled line adds nothing to the harness transcript: it repeats the
 * request the harness already shows, reads out a result it already shows, or
 * is a brief acknowledgement while work runs.
 */
export type LineEcho = 'request' | 'result' | 'filler';

export interface ExchangeLine {
  role: TranscriptEntry['role'];
  text: string;
  echo?: LineEcho;
}

/** When the first line of an exchange started, and when its last line settled. */
export interface ExchangeTiming {
  startedAt: number;
  endedAt: number;
}

export interface ApprovalView {
  title: string;
  summary: string;
  riskCategory: string;
  expiresAt?: number;
  approveWord: string;
  denyWord: string;
}

export type SessionMark =
  | {kind: 'started'; at: number; model?: string}
  | {
      kind: 'ended';
      at: number;
      exchanges: number;
      durationMs: number;
      /** Why the session ended itself; absent when the user or host stopped it. */
      reason?: string;
    };

/**
 * What draft mode puts in the host's composer for the user to check and send.
 * Without `replaces`, `text` is added to the composer; with it, `text` stands
 * in for that earlier text where it is still there, and is dropped otherwise:
 * what the user edited meanwhile wins.
 */
export interface DraftView {
  text: string;
  replaces?: string;
}

export interface HarnessUi {
  setStatus(status: LiveStatus): void;
  /** `null` hides the level meter. */
  setAudioLevels(levels: AudioLevels | null): void;
  /** `null` clears the caption. */
  setCaption(caption: Caption | null): void;
  /** Adds one settled round of conversation to the harness transcript. */
  showExchange(lines: ExchangeLine[], timing?: ExchangeTiming): void;
  /** The approval awaiting a spoken answer; `null` clears it. */
  showApproval(approval: ApprovalView | null): void;
  showSessionMark(mark: SessionMark): void;
  /** A recoverable problem worth a passing notice. */
  notify(message: string, level: 'info' | 'warning' | 'error'): void;
  /** Draft mode: a request to show in the composer, or `null` once none waits any more. */
  showDraft?(draft: DraftView | null): void;
}

export type AmphionLiveState =
  | 'idle'
  | 'listening'
  | 'speaking'
  | 'working'
  | 'waiting-approval'
  | 'interrupted'
  | 'error'
  | 'disconnected';

export interface AmphionLiveStateEvent {
  state: AmphionLiveState;
  detail?: string;
  timestamp: number;
}

export type SubmitMode = 'new' | 'steer' | 'interrupt';

/**
 * Control requested by the realtime model for one backend delegation. The cloud
 * models' delegate tool sends `new`, `steer`, `interrupt` (an `interrupt:` body)
 * or `control` (a whole-body control word: cancel, approve, deny). AmphionLive
 * sends `steer` with the delegation text.
 */
export type DelegationMode = 'new' | 'steer' | 'interrupt' | 'control' | 'task' | 'cancel';

export interface DelegationRequest {
  text: string;
  /** Optional for legacy providers; new providers should always send it. */
  mode?: DelegationMode;
}

/** What the user sends a session besides speech; the host reports it as it happens. */
export type UserInput =
  | {type: 'text'; text: string}
  | {type: 'image'; image: ImageInput}
  /** The unsent draft became non-empty (`typing`) or empty again. */
  | {type: 'draft'; typing: boolean};

/** One completion on a model of the host's, outside the agent loop. */
export interface CompletionRequest {
  system: string;
  prompt: string;
  maxTokens: number;
  /** The reply is wanted within a second or two: a small, quick model where the host has one. */
  fast?: boolean;
}

/** The user's saved memories, kept by AmphionLive for every host (see `memories.ts`). */
export interface MemoryStore {
  /** Saved memories, verbatim. */
  list(): Promise<string[]>;
  add(text: string): Promise<void>;
  /** Removes the memory with exactly this text; false when none matches. */
  remove(text: string): Promise<boolean>;
}

/** An image the user sent while talking; `data` is base64. */
export interface ImageInput {
  data: string;
  mimeType: string;
}

/** One transcribed user or assistant turn from the live call. */
export interface VoiceContextTurn extends ContextItem {
  partial?: boolean;
  interrupted?: boolean;
}

/** One instruction for the coding agent. */
export interface Submission {
  text: string;
  /**
   * `new` starts a task, `steer` adds an instruction the running task picks up
   * after its current step, and `interrupt` stops that step now and redirects
   * the task.
   */
  mode: SubmitMode;
  /** The voice model's delegation this instruction came from. */
  delegationId?: string;
  /** A correction recovered from a user transcript rather than a server delegation. */
  origin?: 'transcript';
  /** Voice turns no earlier delegation carried, oldest first. */
  context?: VoiceContextTurn[];
  /** Index of the current user utterance in context, if already transcribed. */
  currentUserTurn?: number;
  /** Images the instruction refers to, in the order it names them. */
  images?: ImageInput[];
  /**
   * Present when the instruction carries pastes: the same instruction for a host that shows it
   * as the user's message. `text` stays the agent's labelled copy.
   */
  pasted?: PastedRequest;
}

/** A delegation that carries pastes, split for a host that shows the user's message as such. */
export interface PastedRequest {
  /** The delegation as the user reads it: each named paste in place of its reference, unlabelled. */
  request: string;
  /** Pastes the delegation does not name, labelled for the agent; absent when there are none. */
  earlier?: string;
}

export interface HarnessCommand {
  /** Without the leading slash. */
  name: string;
  description?: string;
}

/** Everything the core needs from a coding-agent harness. */
export interface HarnessAdapter {
  getCodexCredential(): Promise<CodexCredential>;
  /** Recent conversation, oldest first; the core applies the token budget. */
  readContext(): Promise<ContextItem[]>;
  /** Hands one instruction to the coding agent; resolves to the task that will report. */
  submit(submission: Submission): Promise<TaskId>;
  /** Slash commands the voice model may run. */
  listCommands(): Promise<HarnessCommand[]>;
  /** Runs `text` as a harness command; false when it is not one and should be submitted. */
  runCommand(text: string): Promise<boolean>;
  cancel(taskId: TaskId): Promise<void>;
  answerApproval(requestId: string, approved: boolean): Promise<void>;
  onBackendEvent(listener: (event: BackendEvent) => void): Disposable;
  recordTranscript(entries: TranscriptEntry[]): Promise<void>;
  /**
   * Whether the voice model answers approvals. Off, the host's own approval UI
   * answers them; the adapter may still report pending ones so the frontend
   * can say what it waits for. On unless told otherwise.
   */
  setVoiceApprovals?(enabled: boolean): void;
  /** A short summary of a long paste, for the voice model; written by the harness model. */
  summarizeText?(text: string, signal: AbortSignal): Promise<string>;
  /** One completion outside the agent loop, such as cleaning up a draft; absent when the host offers none. */
  complete?(request: CompletionRequest, signal: AbortSignal): Promise<string>;
  readonly ui: HarnessUi;
}

export type Channel = 'speakable' | 'commentary';

export interface RealtimeItem {
  type: 'message';
  role: 'developer';
  content: Array<{type: 'input_text'; text: string}>;
}

export interface SessionOptions {
  model: string;
  instructions: string;
  voice: string;
  initialItems: RealtimeItem[];
  /** Memories the user saved before this session, for a frontend with a memory tool. */
  savedMemories?: string[];
}

export type RealtimeEvent =
  | {type: 'session.started'}
  /** Streamed transcript fragments, concatenated as-is. */
  | {type: 'input_transcript.added'; transcript: string}
  | {type: 'output_transcript.added'; transcript: string}
  /** A finished turn; `transcript` is authoritative when non-empty. */
  | {type: 'turn.done'; role: 'user' | 'assistant'; transcript: string}
  | {
      type: 'delegation.created';
      delegationId: string;
      text: string;
      mode?: DelegationMode;
    }
  /** The user asked to remember a note, or to forget one; `text` is the saved note verbatim. */
  | {type: 'memory.requested'; op: 'add' | 'remove'; text: string}
  | {type: 'error'; message: string}
  /**
   * The session is over. `cause`: the voice service ended it (`server`), the
   * connection dropped (`transport`), or a fatal error ended it (`error`).
   */
  | {type: 'closed'; reason: string; cause?: CloseCause};

export type CloseCause = 'server' | 'transport' | 'error';

/** The approval a notice is about. */
export interface ApprovalSummary {
  title: string;
  summary: string;
  riskCategory: string;
}

/** A notice about one delegation; `local` when the core recovered it without a server delegation. */
interface DelegationNotice {
  delegationId: string;
  local?: boolean;
}

/**
 * Something the runtime tells the voice frontend. It says what happened, not
 * how to word it: each frontend renders it (cloud models as instructions,
 * AmphionLive-1.0 in its trained event format) or leaves it out.
 */
export type FrontendNotice =
  /** Progress meant to be heard while work continues. */
  | {type: 'progress'; text: string; source?: UpdateSource; activity?: StepActivity}
  /** An approval is pending, or (`null`) none is any more. */
  | {type: 'approval'; approval: ApprovalSummary | null}
  /** Text the user typed or pasted, numbered in order of arrival. */
  | {type: 'user.text'; n: number; text: string}
  /** The harness model's summary of a long paste. */
  | {type: 'user.text.summary'; n: number; summary: string}
  /** An image the user sent, numbered apart from texts. */
  | {type: 'user.image'; n: number; image: ImageInput}
  /** The user has been typing a while without sending. */
  | {type: 'user.typing'}
  /** The coding agent asked for this to be said to the user now. */
  | {type: 'agent.message'; kind: AgentMessageKind; text: string}
  | (DelegationNotice &
      (
        | /** Tool activity: for the model's awareness, not to be spoken. */
        {type: 'working'; text: string}
        | {type: 'accepted'; as: 'steer' | 'interrupt'}
        /** The running task already has this instruction; nothing was sent. */
        | {type: 'repeated'}
        /** The agent answered earlier instructions and goes on with newer ones. */
        | {type: 'replied'; text: string; openingHeard: boolean}
        | {type: 'result'; outcome: 'done'; text: string; openingHeard: boolean}
        | {type: 'result'; outcome: 'failed'; error: string}
        /** Stopped before it finished, by a cancel or otherwise. */
        | {type: 'result'; outcome: 'stopped'}
        /** `unknown-reference`: it names typed text or an image that never arrived. */
        | {type: 'rejected'; reason: 'empty' | 'undeliverable' | 'no-task' | 'unknown-reference'}
        | {type: 'command'; command: string}
        | {type: 'approval.answer'; outcome: 'approved' | 'denied' | 'reprompt' | 'unrecorded'}
        /**
         * Draft mode: the request waits on screen for the user to check and send
         * (`shown`), or was dropped unsent (`discarded`). Once sent it reports as usual.
         */
        | {type: 'draft'; outcome: 'shown' | 'discarded'}
      ));

/** What the voice model was given for one notice. */
export interface Delivery {
  /** The model is expected to speak about it. */
  spoken: boolean;
  /** The context sent, as the model reads it; empty when the notice was left out. */
  context: Array<{delegationId?: string; channel: Channel; text: string}>;
}

/** How the core drives a frontend beyond the notices it words itself. */
export interface FrontendProtocol {
  /** The model answers approvals by voice; otherwise they are answered on screen. */
  voiceApproval: boolean;
  /** A correction the model only acknowledged is delegated for it. */
  repairsCorrections: boolean;
  /** Submit explicit steers with literal text, including when the harness is idle. */
  alwaysSteerDelegations?: boolean;
  /**
   * The model reads typed text, pastes and images, and names them as
   * `[paste #n]` and `[image #n]` in its delegations.
   */
  userInput?: boolean;
  /** The model keeps the user's saved memories with a memory tool. */
  memory?: boolean;
  /** The provider handles barge-in itself. User transcripts are for context. */
  nativeInterruption?: boolean;
}

/** A realtime speech model that delegates work to the client. */
export interface RealtimeProvider {
  /** Omitted: a cloud realtime model, with voice approvals and correction repair. */
  readonly protocol?: FrontendProtocol;
  connect(options: SessionOptions, audio: AudioEngine): Promise<void>;
  onEvent(listener: (event: RealtimeEvent) => void): Disposable;
  /** Tells the voice model about something; it words the notice itself. */
  deliver(notice: FrontendNotice): Delivery;
  /** Stops or resumes the voice model hearing input audio; its replies still play. */
  setInputPaused?(paused: boolean): void;
  close(): Promise<void>;
}

export type AudioTransportEvent =
  | {type: 'state'; state: string}
  | {type: 'data'; message: unknown}
  | {type: 'error'; message: string};

export interface AudioDevice {
  id: string;
  name: string;
}

export interface DeviceSelection {
  inputDeviceId?: string;
  outputDeviceId?: string;
  /** Record the conversation's audio into this directory. */
  recordDir?: string;
}

/** Owns the WebRTC peer and local devices; signaling stays with the provider. */
export interface AudioEngine {
  listDevices(kind: 'input' | 'output'): Promise<AudioDevice[]>;
  createOffer(): Promise<string>;
  applyAnswer(sdp: string): Promise<void>;
  onTransportEvent(listener: (event: AudioTransportEvent) => void): Disposable;
  sendData(message: unknown): void;
  /**
   * Selects the media transport before the orchestrator opens devices. WebRTC
   * keeps the peer connection; the raw PCM modes open devices directly and
   * exchange `audio.input`/`audio.play` frames instead of media tracks.
   *
   * `outputSampleRate` is the rate the frontend sends its audio at. Zeros and
   * omissions fall back to the engine default (24 kHz).
   */
  setTransportMode?(mode: AudioTransportMode, outputSampleRate?: number): void;
  openDevices(selection?: DeviceSelection): Promise<void>;
  inspectLevels(): Promise<AudioLevels>;
  /** While suppressed, received speech is dropped, including speech already queued for playout. */
  setSpeakerSuppressed(suppressed: boolean): Promise<void>;
  /** While muted, captured microphone audio is dropped before it reaches the peer. */
  setMicrophoneMuted(muted: boolean): Promise<void>;
  close(): Promise<void>;
}

/**
 * How the audio engine carries media. Full-duplex frontend models use a raw
 * PCM websocket; `qwen-websocket` is the same path with 16 kHz capture.
 */
export type AudioTransportMode = 'webrtc' | 'websocket' | 'qwen-websocket' | 'duplex-websocket';
