import {draftCompletion, refinedDraft} from './draft.js';
import {failureReason} from './host-support.js';
import {classifyLine} from './echo.js';
import {Playback} from './playback.js';
import {VOICE_CONTEXT_TURNS} from './voice-delegation.js';
import {
  LONG_PASTE_CHARS,
  SUMMARY_MAX_CHARS,
  TYPING_NOTICE_MS,
  attachPastes,
  imageRefs,
  pasteRefs,
} from './user-input.js';
import {
  APPROVE_WORD,
  CANCEL_WORD,
  DENY_WORD,
  INSTRUCTIONS,
  controlWord,
  interruptRequest,
  selectContext,
  stopRequest,
  taskRedirection,
  truncateMiddle,
} from './prompt.js';
import type {
  AgentMessageKind,
  AudioEngine,
  BackendEvent,
  DelegationMode,
  Delivery,
  DelegationRequest,
  DeviceSelection,
  DiagnosticLogger,
  Disposable,
  FrontendNotice,
  FrontendProtocol,
  HarnessAdapter,
  ImageInput,
  PastedRequest,
  AmphionLiveState,
  AmphionLiveStateEvent,
  LiveStatus,
  MemoryStore,
  RealtimeEvent,
  RealtimeProvider,
  Talk,
  TalkGesture,
  TalkMode,
  TaskId,
  StepActivity,
  TranscriptEntry,
  UpdateSource,
  UserInput,
} from './types.js';

/**
 * The voices `gpt-live-1-codex` accepts at session start, from Codex's V3 voice
 * contract. GA realtime voices (`marin`, `ash`, …) are rejected by this model.
 */
export const AMPHIONLIVE_VOICES = [
  'arbor',
  'breeze',
  'cove',
  'ember',
  'juniper',
  'maple',
  'sol',
  'spruce',
  'vale',
] as const;

export interface OrchestratorOptions {
  model?: string;
  voice?: string;
  contextBudgetTokens?: number;
  deviceSelection?: DeviceSelection;
  /** Wait before each attempt to reopen lost audio devices. Defaults to 500 ms. */
  audioRecoveryDelayMs?: number;
  log?: DiagnosticLogger;
  /** Defaults to `open`: the microphone is heard unless muted. */
  talkMode?: TalkMode;
  /**
   * Draft mode: a spoken request is shown in the composer for the user to
   * check and send instead of going to the coding agent at once. Off by default.
   */
  draftMode?: boolean;
  /** Called once when the session ends by itself after a transport or audio failure. */
  onEnded?: () => void;
  /** The user's saved memories, for a frontend with a memory tool. */
  memory?: MemoryStore;
}

const DEFAULT_MODEL = 'gpt-live-1-codex';
const DEFAULT_VOICE = 'cove';
const DEFAULT_CONTEXT_BUDGET_TOKENS = 5000;
const LEVEL_POLL_INTERVAL_MS = 100;
// A lost device (unplugged headphones, dropped Bluetooth) is reopened this many
// times in a row, without a healthy poll between, before the session ends.
const MAX_AUDIO_RECOVERIES = 3;
const AUDIO_RECOVERY_DELAY_MS = 500;
const PROGRESS_FLUSH_MS = 200;
// Spoken progress is paced so a busy agent does not monopolize the conversation.
const MIN_UPDATE_INTERVAL_MS = 8000;
const SPEAKER_ACTIVE_PEAK = 0.01;
// Without turn.done, the status leaves "Speaking" after this much silence.
const SPEAKER_IDLE_MS = 1500;
// A settled caption stays readable this long before it clears.
const CAPTION_LINGER_MS = 1500;
// A round of conversation is shown once nobody has spoken for this long.
const EXCHANGE_SETTLE_MS = 1200;
// A turn that never gets turn.done settles after this much silence.
const TURN_STALE_MS = 6000;
// Recent harness text that speech is compared against to drop repeats.
const MAX_ECHO_SOURCES = 6;
// Give the server's delegation time to arrive before repairing an explicit correction.
const REDIRECTION_GRACE_MS = 800;
// How long a recovered correction can still be echoed by the server's late delegation.
const RECOVERED_ECHO_MS = 10_000;
// The microphone stays open this long after the talk key is released, so the last word is not cut.
const TALK_RELEASE_TAIL_MS = 250;
// A tap that is followed by no speech stops listening after this long.
const TALK_TURN_SILENCE_MS = 8000;

/** A cloud realtime model: approvals are answered by voice and missed corrections repaired. */
const CLOUD_PROTOCOL: FrontendProtocol = {voiceApproval: true, repairsCorrections: true};

interface ActiveTask {
  taskId: TaskId;
  delegationId: string;
  /** Every instruction the task has received, normalized for comparison. */
  instructions: Set<string>;
}

interface PendingSubmission {
  events: BackendEvent[];
}

/** A request waiting in the composer; the delegation it reports under is the first one drafted. */
interface PendingDraft {
  delegationId: string;
  /** Cancels the cleanups still running once the draft is sent or dropped. */
  refinements: AbortController;
}

interface Redirection {
  text: string;
  revision: number;
  timer: NodeJS.Timeout;
}

type Speech = 'idle' | 'hearing' | 'speaking';

type Role = TranscriptEntry['role'];

interface Turn extends TranscriptEntry {
  /** The server confirmed the turn with turn.done. */
  done: boolean;
  /** Epoch ms when this turn settled. */
  settledAt?: number;
  /** A background task was running when the turn settled. */
  working: boolean;
  /** An assistant turn that speaks a [BACKEND] message rather than answering the user. */
  prompted?: boolean;
  /** One revision per utterance, including a late authoritative correction. */
  userRevision?: number;
  redirectionText?: string;
}

/** One round of conversation, shown in the harness once it settles. */
interface Exchange {
  turns: Turn[];
  shown: boolean;
}

interface PendingApproval {
  requestId: string;
  title: string;
  summary: string;
  riskCategory: string;
  expiresAt?: number;
}

/** Couples one realtime voice session to one harness: delegation, steering, results, approvals. */
export class Orchestrator {
  private task: ActiveTask | null = null;
  private readonly approvals: PendingApproval[] = [];
  private readonly exchanges: Exchange[] = [];
  // Speech of both sides streams at once: user transcription lags behind the reply.
  private readonly openTurns: Partial<Record<Role, Turn>> = {};
  private readonly staleTimers: Partial<Record<Role, NodeJS.Timeout>> = {};
  private captionRole: Role | undefined;
  private captionTimer: NodeJS.Timeout | undefined;
  private exchangeTimer: NodeJS.Timeout | undefined;
  /** Set when the session ends itself, so the end mark records why. */
  private endReason: string | undefined;
  private readonly requests: string[] = [];
  private readonly results: string[] = [];
  private startedAt: number | undefined;
  private micMuted = false;
  // Whether the engine drops microphone frames and the model's input is paused, as last confirmed.
  private gateClosed = false;
  private providerReady = false;
  private gateQueue: Promise<void> = Promise.resolve();
  private mode: TalkMode;
  private draftMode: boolean;
  private draft: PendingDraft | undefined;
  private talk: Talk = 'idle';
  private talkTimer: NodeJS.Timeout | undefined;
  // The key press that ended a one-turn listen; its release must not start another.
  private talkCancelled = false;
  private speech: Speech = 'idle';
  private speakerActiveAt = 0;
  private pendingUpdate: {text: string; source?: UpdateSource; activity?: StepActivity} | undefined;
  // The last update the agent wrote itself that was sent to be spoken.
  private spokenUpdate: string | undefined;
  private lastUpdateAt = -Infinity;
  private updateTimer: NodeJS.Timeout | undefined;
  private delegations: Promise<void> = Promise.resolve();
  private pendingSubmission: PendingSubmission | undefined;
  private readonly delegationIds = new Set<string>();
  private readonly localDelegations = new Set<string>();
  private redirection: Redirection | undefined;
  private userRevision = 0;
  private redirectionSequence = 0;
  private stopRepair: NodeJS.Timeout | undefined;
  private cancelledAt = -Infinity;
  private readonly deliveredInstructions: Array<{
    text: string;
    revision: number;
    at: number;
    recovered: boolean;
    claimed: boolean;
  }> = [];
  // The text each voice turn had when a delegation last carried it; the agent already holds those.
  private readonly delegatedTurns = new WeakMap<Turn, string>();
  private progress: string[] = [];
  // What the coding agent asked to have said, waiting for the user to stop talking.
  private agentMessages: Array<{kind: AgentMessageKind; text: string}> = [];
  private progressTimer: NodeJS.Timeout | undefined;
  private levelTimer: NodeJS.Timeout | undefined;
  private levelPollPending = false;
  private audioRecoveries = 0;
  private readonly subscriptions: Disposable[];
  private readonly playback = new Playback(suppressed => this.suppressSpeaker(suppressed));
  // Speakable context was sent and its reply may not be heard yet.
  private replyPending = false;
  /**
   * Results and agent messages sent to be spoken whose reply has not been
   * heard through yet; if it is cut off they are shown as text instead.
   */
  private unsaid: Array<{at: number; text: string}> = [];
  private stopPromise: Promise<void> | undefined;
  private readonly stateListeners = new Set<(event: AmphionLiveStateEvent) => void>();
  private readonly noticeListeners = new Set<
    (notice: FrontendNotice, delivery: Delivery) => void
  >();
  private lastState: AmphionLiveState | undefined;
  private readonly protocol: FrontendProtocol;
  // Typed text and images, numbered as the voice model saw them.
  private readonly pastes = new Map<number, string>();
  /** Pastes the coding agent has been given, named or attached to a delegation. */
  private readonly deliveredPastes = new Set<number>();
  private readonly images = new Map<number, ImageInput>();
  private imageCount = 0;
  private typingTimer: NodeJS.Timeout | undefined;
  private typingNoticed = false;
  private readonly summaries = new AbortController();

  constructor(
    private readonly harness: HarnessAdapter,
    private readonly provider: RealtimeProvider,
    private readonly audio: AudioEngine,
    private readonly options: OrchestratorOptions = {}
  ) {
    this.mode = options.talkMode ?? 'open';
    // Draft mode needs a composer to draft in; a host without one sends as usual.
    this.draftMode = (options.draftMode ?? false) && harness.ui.showDraft !== undefined;
    this.protocol = provider.protocol ?? CLOUD_PROTOCOL;
    this.subscriptions = [
      harness.onBackendEvent(event => this.handleBackendEvent(event)),
      provider.onEvent(event => this.handleRealtimeEvent(event)),
    ];
  }

  onState(listener: (event: AmphionLiveStateEvent) => void): Disposable {
    this.stateListeners.add(listener);
    return {dispose: () => this.stateListeners.delete(listener)};
  }

  /** Every notice the frontend was given, with what it sent; for recordings and logs. */
  onNotice(listener: (notice: FrontendNotice, delivery: Delivery) => void): Disposable {
    this.noticeListeners.add(listener);
    return {dispose: () => this.noticeListeners.delete(listener)};
  }

  /** Public control boundary for hosts; voice and typed input share the same routing. */
  delegate(delegationId: string, request: DelegationRequest): Promise<void> {
    const operation = this.delegations.then(() =>
      this.handleDelegation(delegationId, request.text, undefined, request.mode)
    );
    this.delegations = operation.catch(() => undefined);
    return operation;
  }

  async start(): Promise<void> {
    if (this.stopPromise) throw new Error('AmphionLive session has stopped');
    const context = await this.harness.readContext();
    const initialItems = selectContext(
      context,
      this.options.contextBudgetTokens ?? DEFAULT_CONTEXT_BUDGET_TOKENS
    );
    const savedMemories = await this.savedMemories();
    if (this.stopPromise) throw new Error('AmphionLive session has stopped');
    const model = this.options.model ?? DEFAULT_MODEL;
    this.harness.setVoiceApprovals?.(this.protocol.voiceApproval);
    try {
      await this.provider.connect(
        {
          model,
          voice: this.options.voice ?? DEFAULT_VOICE,
          instructions: INSTRUCTIONS,
          initialItems,
          ...(savedMemories ? {savedMemories} : {}),
        },
        this.audio
      );
      this.providerReady = true;
      // Push-to-talk starts closed, before the first captured frame can be sent.
      await this.enqueueGate(() => this.applyGate(this.gateWanted()));
      if (this.stopPromise) throw new Error('AmphionLive session has stopped');
      await this.audio.openDevices(this.options.deviceSelection);
      if (this.stopPromise) throw new Error('AmphionLive session has stopped');
    } catch (error) {
      await this.stop().catch(() => undefined);
      throw error;
    }

    this.startedAt = Date.now();
    this.harness.ui.showSessionMark({kind: 'started', at: this.startedAt, model});
    this.updateStatus();
    this.flushAgentMessages();
    this.levelTimer = setInterval(() => void this.pollAudioLevels(), LEVEL_POLL_INTERVAL_MS);
    this.levelTimer.unref();
  }

  /** The memories a frontend with a memory tool starts with; undefined for other frontends. */
  private async savedMemories(): Promise<string[] | undefined> {
    if (!this.protocol.memory || !this.options.memory) return undefined;
    try {
      return await this.options.memory.list();
    } catch (error) {
      const reason = failureReason(error);
      this.log(`reading saved memories failed: ${reason}`);
      this.harness.ui.notify(
        `AmphionLive: saved memories were not loaded (${reason}); this session starts without them`,
        'warning'
      );
      return [];
    }
  }

  /**
   * Text the user typed or pasted, an image they sent, or a change of their
   * unsent draft. False when this frontend does not take it, so the host
   * handles the input as it would without voice.
   */
  receiveUserInput(input: UserInput): boolean {
    if (!this.protocol.userInput || this.stopPromise || this.startedAt === undefined) return false;
    switch (input.type) {
      case 'text': {
        if (!input.text.trim()) return false;
        const n = this.pastes.size + 1;
        this.pastes.set(n, input.text);
        this.clearTyping();
        this.log(`user text #${n} (${input.text.length} characters)`);
        this.notify({type: 'user.text', n, text: input.text});
        if (input.text.length > LONG_PASTE_CHARS) void this.summarize(n, input.text);
        return true;
      }
      case 'image': {
        const n = ++this.imageCount;
        this.images.set(n, input.image);
        this.log(`user image #${n}`);
        this.notify({type: 'user.image', n, image: input.image});
        return true;
      }
      case 'draft':
        if (!input.typing) {
          this.clearTyping();
        } else if (!this.typingTimer && !this.typingNoticed) {
          this.typingTimer = setTimeout(() => {
            this.typingTimer = undefined;
            this.typingNoticed = true;
            this.notify({type: 'user.typing'});
          }, TYPING_NOTICE_MS);
          this.typingTimer.unref();
        }
        return true;
    }
  }

  private clearTyping(): void {
    clearTimeout(this.typingTimer);
    this.typingTimer = undefined;
    this.typingNoticed = false;
  }

  /** A long paste is summarized by the harness model; the voice model hears the summary when it is in. */
  private async summarize(n: number, text: string): Promise<void> {
    if (!this.harness.summarizeText) {
      this.log(`no summary for user text #${n}: the harness cannot write one`);
      return;
    }
    try {
      const summary = (await this.harness.summarizeText(text, this.summaries.signal)).trim();
      if (this.stopPromise || !summary) return;
      this.notify({type: 'user.text.summary', n, summary: summary.slice(0, SUMMARY_MAX_CHARS)});
    } catch {
      if (!this.stopPromise) this.log(`summary of user text #${n} failed`);
    }
  }

  /** Whether captured microphone audio reaches the voice model. */
  get muted(): boolean {
    return this.micMuted;
  }

  /**
   * Drops or restores microphone frames and pauses or resumes the voice model's
   * input, so a muted user is not heard even if a frame slips through. While
   * muted the user cannot barge in; the level meter still shows local pickup.
   *
   * Intents run in invocation order. The flag and its status publish only after
   * the audio engine confirms; a failed control rejects with the previously
   * confirmed flag intact, and an intent still queued or in flight when stop
   * begins rejects instead of resurrecting a dead session's mute state.
   */
  setMuted(muted: boolean): Promise<void> {
    return this.enqueueGate(() => this.applyMuted(muted));
  }

  get talkMode(): TalkMode {
    return this.mode;
  }

  /**
   * Switches between an always-open microphone and push-to-talk, where the
   * user is heard only while `pushToTalk` gestures open the microphone. Mute
   * still applies on top of either mode.
   */
  setTalkMode(mode: TalkMode): Promise<void> {
    if (this.stopPromise) {
      return Promise.reject(new Error('talk mode rejected: session is stopping'));
    }
    if (this.mode === mode) return Promise.resolve();
    this.mode = mode;
    clearTimeout(this.talkTimer);
    this.talk = 'idle';
    this.talkCancelled = false;
    this.log(`talk mode ${mode}`);
    this.updateStatus();
    return this.enqueueGate(() => this.applyGate(this.gateWanted())).catch(error => {
      this.end('Microphone control failed');
      throw error;
    });
  }

  /**
   * Applies one talk-key gesture while push-to-talk is on. Holding the key
   * hears the user until a short tail after release; a tap hears one
   * utterance, and pressing again during it stops listening. Cancellation
   * closes either kind of listen immediately, without the release tail.
   */
  pushToTalk(gesture: TalkGesture): void {
    if (this.mode !== 'push' || this.stopPromise) return;
    if (gesture === 'cancel') {
      clearTimeout(this.talkTimer);
      this.talkCancelled = false;
      this.changeTalk('idle');
      return;
    }
    if (gesture === 'down') {
      clearTimeout(this.talkTimer);
      this.talkCancelled = this.talk === 'turn';
      this.changeTalk(this.talkCancelled ? 'idle' : 'held');
      return;
    }
    if (this.talkCancelled) {
      this.talkCancelled = false;
      return;
    }
    if (this.talk !== 'held') return;
    if (gesture === 'tap') {
      this.changeTalk('turn');
      this.closeTalkAfter(TALK_TURN_SILENCE_MS);
    } else {
      this.closeTalkAfter(TALK_RELEASE_TAIL_MS);
    }
  }

  /** Whether spoken requests are drafted on screen first. */
  get drafting(): boolean {
    return this.draftMode;
  }

  /** A draft is waiting in the composer. */
  get draftPending(): boolean {
    return this.draft !== undefined;
  }

  /**
   * Switches draft mode for the requests still to come. A draft already on
   * screen stays there until it is sent or dropped.
   */
  setDraftMode(enabled: boolean): void {
    if (enabled && !this.harness.ui.showDraft) {
      this.log('draft mode unavailable: the host has no composer to draft in');
      return;
    }
    if (this.draftMode === enabled) return;
    this.draftMode = enabled;
    this.log(`draft mode ${enabled ? 'on' : 'off'}`);
  }

  /**
   * The user sent the draft from the composer, as it stands now. It goes to
   * the coding agent under the delegation that was drafted first, so its
   * result reaches the voice as usual. False when no draft was waiting, so
   * the host handles the text as it would without voice.
   */
  sendDraft(text: string): boolean {
    const draft = this.draft;
    if (!draft || this.stopPromise) return false;
    this.clearDraft();
    this.log(`draft sent (${text.length} characters)`);
    this.delegations = this.delegations
      .then(() => this.handleDelegation(draft.delegationId, text, undefined, undefined, true))
      .catch(() => {
        if (this.stopPromise) return;
        this.log('sending the draft failed');
        this.notify({type: 'rejected', delegationId: draft.delegationId, reason: 'undeliverable'});
      });
    return true;
  }

  /** The user dropped the draft, such as by clearing the composer; nothing is sent. */
  discardDraft(): void {
    const draft = this.draft;
    if (!draft) return;
    this.clearDraft();
    this.log('draft discarded');
    this.notify({type: 'draft', delegationId: draft.delegationId, outcome: 'discarded'});
  }

  private clearDraft(): void {
    const draft = this.draft;
    if (!draft) return;
    this.draft = undefined;
    draft.refinements.abort();
    this.harness.ui.showDraft?.(null);
    this.updateStatus();
  }

  /**
   * Puts a request in the composer instead of sending it, and has the host's
   * model clean the transcription up meanwhile. A second request while one
   * waits joins it: the user sends both together.
   */
  private draftRequest(delegationId: string, text: string): void {
    const draft = (this.draft ??= {delegationId, refinements: new AbortController()});
    this.log(`delegation ${delegationId} drafted (${text.length} characters)`);
    this.harness.ui.showDraft?.({text});
    this.notify({type: 'draft', delegationId, outcome: 'shown'});
    this.updateStatus();
    void this.refineDraft(draft, text);
  }

  private async refineDraft(draft: PendingDraft, raw: string): Promise<void> {
    if (!this.harness.complete) return;
    try {
      const sessionContext = await this.harness.readContext();
      if (this.draft !== draft) return;
      const voiceTurns = this.exchanges
        .flatMap(exchange => exchange.turns)
        .map(turn => ({role: turn.role, content: turn.text}));
      const reply = await this.harness.complete(
        draftCompletion(raw, voiceTurns, sessionContext),
        draft.refinements.signal
      );
      if (this.draft !== draft || draft.refinements.signal.aborted) return;
      const refined = refinedDraft(raw, reply);
      if (!refined) {
        this.log('draft cleanup kept the transcription');
        return;
      }
      this.log('draft cleaned up');
      this.harness.ui.showDraft?.({text: refined, replaces: raw});
    } catch {
      if (this.draft === draft && !this.stopPromise) this.log('draft cleanup failed');
    }
  }

  private closeTalkAfter(ms: number): void {
    clearTimeout(this.talkTimer);
    this.talkTimer = setTimeout(() => this.changeTalk('idle'), ms);
    this.talkTimer.unref();
  }

  private changeTalk(talk: Talk): void {
    if (this.talk === talk) return;
    this.talk = talk;
    this.log(`talk ${talk}`);
    this.updateStatus();
    this.enqueueGate(async () => {
      if (!this.stopPromise) await this.applyGate(this.gateWanted());
    }).catch(() => this.end('Microphone control failed'));
  }

  /** Microphone controls run in invocation order. */
  private enqueueGate(task: () => Promise<void>): Promise<void> {
    const run = this.gateQueue.then(task);
    this.gateQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  /** Whether the user must go unheard: muted, or push-to-talk with the key unused. */
  private gateWanted(muted = this.micMuted): boolean {
    return muted || (this.mode === 'push' && this.talk === 'idle');
  }

  private async applyMuted(muted: boolean): Promise<void> {
    if (this.stopPromise) throw new Error('microphone control rejected: session is stopping');
    if (this.micMuted === muted) return;
    await this.applyGate(this.gateWanted(muted));
    if (this.stopPromise) throw new Error('microphone control rejected: session is stopping');
    this.micMuted = muted;
    this.log(`microphone ${muted ? 'muted' : 'unmuted'}`);
    this.updateStatus();
  }

  private async applyGate(closed: boolean): Promise<void> {
    if (this.stopPromise) throw new Error('microphone control rejected: session is stopping');
    // Before connect completes, controls only record intent; start applies it before opening devices.
    if (!this.providerReady || this.gateClosed === closed) return;
    // The model is told to listen before frames flow and to stop after they stop.
    if (!closed) this.provider.setInputPaused?.(false);
    try {
      await this.audio.setMicrophoneMuted(closed);
    } catch (error) {
      if (!closed) this.provider.setInputPaused?.(true);
      throw error;
    }
    if (closed) this.provider.setInputPaused?.(true);
    this.gateClosed = closed;
  }

  async stop(): Promise<void> {
    // Whatever was still to be said is shown, not lost with the session.
    if (!this.stopPromise) this.showUnsaid();
    this.stopPromise ??= (async () => {
      clearInterval(this.levelTimer);
      this.emitState('idle');
      clearTimeout(this.progressTimer);
      clearTimeout(this.updateTimer);
      clearTimeout(this.talkTimer);
      this.clearTyping();
      this.summaries.abort();
      if (this.draft) {
        this.draft.refinements.abort();
        this.draft = undefined;
        this.harness.ui.showDraft?.(null);
      }
      this.clearRedirection();
      clearTimeout(this.stopRepair);
      this.levelTimer = undefined;
      for (const subscription of this.subscriptions) subscription.dispose();
      this.harness.ui.setAudioLevels(null);
      this.closeTranscript();
      try {
        await this.harness.recordTranscript(
          this.exchanges.flatMap(exchange =>
            exchange.turns.map(({role, text, timestamp}) => ({role, text, timestamp}))
          )
        );
      } finally {
        try {
          await this.provider.close();
        } finally {
          await this.audio.close();
        }
      }
    })();
    await this.stopPromise;
  }

  /** Settles all speech, shows what is left, and closes the session in the transcript. */
  private closeTranscript(): void {
    for (const role of ['user', 'assistant'] as const) {
      if (this.openTurns[role]) this.finishTurn(role);
    }
    clearTimeout(this.captionTimer);
    clearTimeout(this.exchangeTimer);
    this.harness.ui.setCaption(null);
    this.showExchange(this.exchanges.at(-1));
    if (this.approvals.length > 0 && this.protocol.voiceApproval)
      this.harness.ui.showApproval(null);
    if (this.startedAt === undefined) return;
    const now = Date.now();
    this.harness.ui.showSessionMark({
      kind: 'ended',
      at: now,
      exchanges: this.exchanges.length,
      durationMs: now - this.startedAt,
      ...(this.endReason ? {reason: this.endReason} : {}),
    });
  }

  private end(reason: string): void {
    if (this.stopPromise) return;
    this.log(`session ended (${reason})`);
    this.endReason = reason;
    void this.stop()
      .catch(() => this.log('cleanup after session end failed'))
      .finally(() => {
        this.harness.ui.setStatus({state: 'ended', reason});
        this.options.onEnded?.();
      });
  }

  private async pollAudioLevels(): Promise<void> {
    if (this.levelPollPending || this.stopPromise) return;
    this.levelPollPending = true;
    try {
      const levels = await this.audio.inspectLevels();
      this.audioRecoveries = 0;
      this.harness.ui.setAudioLevels(levels);
      this.trackSpeaker(levels.speakerPeak);
    } catch {
      await this.recoverAudio();
    } finally {
      this.levelPollPending = false;
    }
  }

  /**
   * Reopens the devices after the audio pipeline failed, so unplugging
   * headphones moves the session to the new default devices instead of ending
   * it. A recording is not restarted mid-session, so it ends instead.
   */
  private async recoverAudio(): Promise<void> {
    if (this.stopPromise) return;
    if (this.options.deviceSelection?.recordDir) {
      this.end('Audio unavailable');
      return;
    }
    if (this.audioRecoveries === 0) {
      this.harness.ui.notify('AmphionLive: audio device lost, reconnecting...', 'warning');
    }
    // A failed reopen leaves the engine without devices and reporting no error,
    // so retries happen here instead of waiting for the next poll to notice.
    while (this.audioRecoveries < MAX_AUDIO_RECOVERIES) {
      this.audioRecoveries += 1;
      this.log(`audio failed; reopening devices (attempt ${this.audioRecoveries})`);
      await new Promise(resolve => {
        const delay = this.options.audioRecoveryDelayMs ?? AUDIO_RECOVERY_DELAY_MS;
        setTimeout(resolve, delay).unref();
      });
      if (this.stopPromise) return;
      try {
        await this.audio.openDevices(this.options.deviceSelection);
        this.log('audio devices reopened');
        return;
      } catch {
        this.log('reopening audio devices failed');
      }
    }
    this.end('Audio unavailable');
  }

  private handleRealtimeEvent(event: RealtimeEvent): void {
    switch (event.type) {
      case 'input_transcript.added':
        if (event.transcript.trim() && !this.protocol.nativeInterruption) {
          this.reportCutOff();
          if (!this.openTurns.user) this.clearRedirection();
          this.playback.inputStarted(this.replyPending);
        }
        // A tapped turn is being spoken; it now ends with the utterance, not the silence timeout.
        if (event.transcript.trim() && this.talk === 'turn') clearTimeout(this.talkTimer);
        this.appendTranscript('user', event.transcript);
        break;
      case 'output_transcript.added':
        if (event.transcript.trim()) this.playback.outputAdded();
        this.appendTranscript('assistant', event.transcript);
        break;
      case 'turn.done':
        this.log(`turn.done ${event.role}: ${event.transcript}`);
        this.finishTurn(event.role, event.transcript);
        break;
      case 'delegation.created':
        this.log(`delegation.created ${event.delegationId}: ${event.text}`);
        this.enqueueDelegation(event.delegationId, event.text, undefined, event.mode);
        break;
      case 'memory.requested':
        void this.editMemory(event.op, event.text);
        break;
      case 'error':
        this.log('realtime provider error');
        this.harness.ui.notify(`AmphionLive: ${event.message}`, 'warning');
        this.emitState('error', event.message);
        break;
      case 'closed':
        this.log(`connection closed (${event.cause ?? 'unknown cause'}): ${event.reason}`);
        this.emitState('disconnected', event.reason);
        this.end(event.reason ? `Disconnected: ${event.reason}` : 'Disconnected');
        break;
    }
  }

  /** Merges streamed fragments so the transcript holds one entry per turn. */
  private appendTranscript(role: Role, fragment: string): void {
    let turn = this.openTurns[role];
    if (!turn) {
      turn = {role, text: '', timestamp: Date.now(), done: false, working: false};
      if (role === 'assistant') turn.prompted = this.replyPending;
      this.openTurns[role] = turn;
    }
    // Fragments are deltas, but tolerate a server that resends the whole turn so far.
    turn.text = turn.text && fragment.startsWith(turn.text) ? fragment : turn.text + fragment;
    this.speech = role === 'user' ? 'hearing' : 'speaking';
    if (role === 'assistant') this.speakerActiveAt = Date.now();
    clearTimeout(this.exchangeTimer);
    clearTimeout(this.staleTimers[role]);
    this.staleTimers[role] = setTimeout(() => this.finishTurn(role), TURN_STALE_MS);
    this.staleTimers[role].unref();
    this.showCaption(turn);
    this.updateStatus();
  }

  /**
   * Settles the open turn of `role`. A turn.done for a turn that already
   * settled without one only corrects the stored text.
   */
  private finishTurn(role: Role, transcript = ''): void {
    const authoritative = transcript.trim();
    const turn = this.openTurns[role];
    // A reply that began after the notice and was spoken through delivered it.
    if (role === 'assistant' && (authoritative || turn?.text.trim())) {
      const startedAt = turn?.timestamp ?? Date.now();
      this.unsaid = this.unsaid.filter(item => item.at > startedAt);
    }
    if (turn) {
      delete this.openTurns[role];
      clearTimeout(this.staleTimers[role]);
      turn.text = authoritative || turn.text.trim();
      turn.done = authoritative !== '';
      this.turnEnded(role);
      if (turn.text) this.settle(turn);
    } else if (authoritative) {
      const earlier = this.exchanges
        .flatMap(exchange => exchange.turns)
        .reverse()
        .find(entry => entry.role === role);
      if (earlier && !earlier.done) {
        earlier.text = authoritative;
        earlier.done = true;
        earlier.settledAt = Date.now();
        if (role === 'user') this.observeRedirection(earlier);
        return;
      }
      if (
        role === 'user' &&
        earlier?.done &&
        earlier.text === authoritative &&
        Date.now() - (earlier.settledAt ?? 0) < REDIRECTION_GRACE_MS
      )
        return;
      const prompted = role === 'assistant' && this.replyPending;
      this.turnEnded(role);
      this.settle({
        role,
        text: authoritative,
        timestamp: Date.now(),
        done: true,
        working: false,
        prompted,
      });
    } else {
      return;
    }

    const other = this.openTurns[role === 'user' ? 'assistant' : 'user'];
    this.speech = !other ? 'idle' : other.role === 'user' ? 'hearing' : 'speaking';
    if (this.captionRole === role) this.releaseCaption(other);
    this.updateStatus();
    this.flushUpdate();
    this.flushAgentMessages();
  }

  /**
   * Files a settled turn into the current round. A late user transcription
   * goes before the reply it prompted, but after speech that read out a
   * backend message, since talking over that is an interruption; a new user
   * turn after a full round starts the next round.
   */
  private settle(turn: Turn): void {
    turn.settledAt = Date.now();
    turn.working = this.task !== null;
    if (turn.role === 'user' && !this.protocol.nativeInterruption) {
      this.observeRedirection(turn);
      this.observeStop(turn);
    }
    let exchange = this.exchanges.at(-1);
    if (!exchange || exchange.shown) {
      exchange = {turns: [], shown: false};
      this.exchanges.push(exchange);
    }
    if (turn.role === 'user') {
      const replied = exchange.turns.some(entry => entry.role === 'assistant');
      const asked = exchange.turns.some(entry => entry.role === 'user');
      if (replied && asked) {
        this.showExchange(exchange);
        exchange = {turns: [], shown: false};
        this.exchanges.push(exchange);
      }
      const answer = asked
        ? -1
        : exchange.turns.findIndex(entry => entry.role === 'assistant' && !entry.prompted);
      if (answer >= 0) {
        exchange.turns.splice(answer, 0, turn);
      } else {
        exchange.turns.push(turn);
      }
    } else {
      exchange.turns.push(turn);
    }
    if (this.openTurns.user || this.openTurns.assistant) return;
    clearTimeout(this.exchangeTimer);
    this.exchangeTimer = setTimeout(
      () => this.showExchange(this.exchanges.at(-1)),
      EXCHANGE_SETTLE_MS
    );
    this.exchangeTimer.unref();
  }

  private showExchange(exchange: Exchange | undefined): void {
    if (!exchange || exchange.shown || exchange.turns.length === 0) return;
    clearTimeout(this.exchangeTimer);
    exchange.shown = true;
    const turns = exchange.turns;
    this.harness.ui.showExchange(
      turns.map(({role, text, working}) => {
        const echo = classifyLine(
          {role, text},
          {requests: this.requests, results: this.results, working}
        );
        return echo ? {role, text, echo} : {role, text};
      }),
      {
        startedAt: turns[0].timestamp,
        endedAt: turns[turns.length - 1].settledAt ?? Date.now(),
      }
    );
  }

  private showCaption(turn: Turn): void {
    clearTimeout(this.captionTimer);
    this.captionRole = turn.role;
    this.harness.ui.setCaption({role: turn.role, text: turn.text});
  }

  /** Hands the caption to speech still in progress, or lets the settled line linger. */
  private releaseCaption(next: Turn | undefined): void {
    if (next) {
      this.showCaption(next);
      return;
    }
    clearTimeout(this.captionTimer);
    this.captionTimer = setTimeout(() => {
      this.captionRole = undefined;
      this.harness.ui.setCaption(null);
    }, CAPTION_LINGER_MS);
    this.captionTimer.unref();
  }

  /** Falls back to the speaker level when the server never closes a spoken turn. */
  private trackSpeaker(peak: number): void {
    const now = Date.now();
    if (peak >= SPEAKER_ACTIVE_PEAK) {
      this.speakerActiveAt = now;
      this.playback.audioActivity();
    } else if (this.speech === 'speaking' && now - this.speakerActiveAt >= SPEAKER_IDLE_MS) {
      this.speech = 'idle';
      this.updateStatus();
    }
  }

  /** Tells barge-in handling, and a tapped push-to-talk turn, that a turn ended. */
  private turnEnded(role: Role): void {
    if (role === 'user') {
      if (this.talk === 'turn') this.changeTalk('idle');
      if (!this.protocol.nativeInterruption) this.playback.inputFinished(this.replyPending);
    } else {
      this.playback.outputFinished();
      this.replyPending = false;
    }
  }

  /** Mutes or restores the speaker; the engine drops audio that arrives while muted. */
  private suppressSpeaker(suppressed: boolean): void {
    if (this.stopPromise) return;
    this.log(`speaker ${suppressed ? 'suppressed for barge-in' : 'restored'}`);
    this.audio.setSpeakerSuppressed(suppressed).catch(() => this.log('speaker control failed'));
  }

  /** Tells the voice model; the provider words the notice for its model. */
  private notify(notice: FrontendNotice): Delivery {
    const delivered =
      'delegationId' in notice && this.localDelegations.has(notice.delegationId)
        ? {...notice, local: true}
        : notice;
    const delivery = this.provider.deliver(delivered);
    for (const item of delivery.context) {
      this.log(
        `context ${item.channel}${item.delegationId ? ` for ${item.delegationId}` : ''}: ${item.text.slice(0, 200)}`
      );
    }
    if (delivery.spoken) {
      this.replyPending = true;
      const text = unsaidText(delivered);
      if (text) this.unsaid.push({at: Date.now(), text});
    }
    for (const listener of this.noticeListeners) {
      try {
        listener(delivered, delivery);
      } catch {
        /* Observers cannot interrupt the session. */
      }
    }
    return delivery;
  }

  /** Repairs explicit goal corrections when the model only acknowledges them aloud. */
  private observeRedirection(turn: Turn): void {
    const revision = (turn.userRevision ??= ++this.userRevision);
    if (revision < this.userRevision || !this.protocol.repairsCorrections) return;
    const correction = taskRedirection(turn.text);
    if (correction && turn.redirectionText && sameRequest(turn.redirectionText, correction)) return;
    this.clearRedirection();
    turn.redirectionText = correction;
    if (
      !correction ||
      // Without running work a correction is ordinary speech for the voice model to handle.
      (!this.task && !this.pendingSubmission) ||
      this.approvals.length > 0
    )
      return;
    // The delegation can arrive before the authoritative user transcript. One that followed
    // the start of this speech answers it however worded; a turn that never streamed has no
    // start time, so its delegation must match the words.
    const delivered = this.deliveredInstructions.find(
      item =>
        !item.claimed &&
        item.revision >= this.userRevision - 1 &&
        (item.at > turn.timestamp || sameRequest(item.text, correction))
    );
    if (delivered) {
      delivered.claimed = true;
      return;
    }
    this.progress = [];
    clearTimeout(this.progressTimer);
    this.progressTimer = undefined;
    this.clearPendingUpdate();
    this.spokenUpdate = undefined;
    const timer = setTimeout(() => {
      if (this.stopPromise || this.redirection?.revision !== revision) return;
      this.redirection = undefined;
      const delegationId = `amphionlive-redirect-${++this.redirectionSequence}`;
      this.localDelegations.add(delegationId);
      this.log('recovering an explicit correction without a server delegation');
      this.enqueueDelegation(delegationId, `interrupt: ${correction}`, 'transcript');
    }, REDIRECTION_GRACE_MS);
    timer.unref();
    this.redirection = {text: correction, revision, timer};
  }

  /**
   * Stops the task when the user only asked to stop and the model delegated something
   * else, or nothing: it may repeat the task, or only say it stopped.
   */
  private observeStop(turn: Turn): void {
    clearTimeout(this.stopRepair);
    this.stopRepair = undefined;
    const task = this.task;
    if (!this.protocol.repairsCorrections || !task || !stopRequest(turn.text)) return;
    if (this.cancelledAt >= turn.timestamp) return;
    this.stopRepair = setTimeout(() => {
      this.stopRepair = undefined;
      if (this.stopPromise || this.task !== task || this.cancelledAt >= turn.timestamp) return;
      const delegationId = `amphionlive-stop-${++this.redirectionSequence}`;
      this.localDelegations.add(delegationId);
      this.log('recovering a spoken stop without a server cancel');
      this.enqueueDelegation(delegationId, CANCEL_WORD, 'transcript', 'cancel');
    }, REDIRECTION_GRACE_MS);
    this.stopRepair.unref();
  }

  private clearRedirection(): void {
    if (this.redirection) clearTimeout(this.redirection.timer);
    this.redirection = undefined;
  }

  private enqueueDelegation(
    delegationId: string,
    text: string,
    origin?: 'transcript',
    requestedMode?: DelegationMode
  ): void {
    if (this.delegationIds.has(delegationId)) return;
    this.delegationIds.add(delegationId);
    this.delegations = this.delegations
      .then(() => this.handleDelegation(delegationId, text, origin, requestedMode))
      .catch(() => {
        if (this.stopPromise) return;
        this.log('delegation handling failed');
        this.notify({type: 'rejected', delegationId, reason: 'undeliverable'});
      });
  }

  private async handleDelegation(
    delegationId: string,
    text: string,
    origin?: 'transcript',
    requestedMode?: DelegationMode,
    /**
     * The text is the draft the user sent from the composer: their own words, sent on
     * purpose, so it is neither drafted again nor read for markers, repeats or corrections.
     */
    sent = false
  ): Promise<void> {
    if (this.stopPromise) return;
    const steer = this.protocol.alwaysSteerDelegations && requestedMode === 'steer';
    // These submissions carry the user's own words, including any text that resembles control markers.
    const literal = steer || requestedMode === 'task' || requestedMode === 'cancel' || sent;
    const word = literal ? undefined : controlWord(text);
    // Otherwise the text decides as well as the mode: an 'interrupt:' body interrupts and a
    // whole-body control word controls, so an explicit mode only adds what the text cannot say.
    const request = literal ? {interrupt: false, text: text.trim()} : interruptRequest(text);
    if (requestedMode === 'interrupt') request.interrupt = true;
    // The models seldom delegate the bare word: "cancel that, stop" or "算了，别做了" stops too.
    const cancels =
      requestedMode === 'cancel' || word === CANCEL_WORD || (!literal && stopRequest(request.text));
    // While an approval is pending only an explicit interrupt or stop gets past it, and
    // what the user sent from the composer, which the agent takes as a typed message would be.
    const bypassesApproval =
      sent ||
      requestedMode === 'interrupt' ||
      requestedMode === 'cancel' ||
      (requestedMode === 'control' && word === CANCEL_WORD);
    if (this.protocol.voiceApproval && this.approvals.length > 0 && !bypassesApproval) {
      await this.answerApproval(delegationId, word);
      return;
    }
    if (cancels) {
      if (requestedMode === 'cancel') this.log(`cancel ${delegationId}: ${text.slice(0, 200)}`);
      // A draft on screen is what the user sees; the spoken word drops it before any task,
      // while the host's own stop (a key, a button) drops it and stops the task in one go.
      if (this.draft) {
        this.discardDraft();
        if (requestedMode !== 'cancel') return;
      }
      await this.cancelTask(delegationId);
      return;
    }
    // Harness commands run outside the task slot; a command may even end this session.
    if (!steer && text.trim().startsWith('/') && (await this.harness.runCommand(text.trim()))) {
      this.notify({type: 'command', delegationId, command: text.trim()});
      return;
    }

    if (!request.text) {
      this.notify({type: 'rejected', delegationId, reason: 'empty'});
      return;
    }
    const attachments = this.attachments(request.text);
    if (!attachments) {
      this.log(`delegation ${delegationId} names input that never arrived`);
      this.notify({type: 'rejected', delegationId, reason: 'unknown-reference'});
      return;
    }
    if (this.stopPromise) return;
    const latestUser = this.exchanges
      .flatMap(exchange => exchange.turns)
      .filter(turn => turn.role === 'user')
      .at(-1);
    const recovered =
      origin === undefined &&
      !sent &&
      this.deliveredInstructions.some(
        item =>
          item.recovered &&
          Date.now() - item.at < RECOVERED_ECHO_MS &&
          sameRequest(item.text, request.text) &&
          !(
            latestUser &&
            (latestUser.userRevision ?? 0) > item.revision &&
            sameRequest(latestUser.text, request.text)
          )
      );
    if (recovered) {
      this.notify({type: 'repeated', delegationId});
      return;
    }
    // A delegation during the grace period is the model acting on the correction, however worded.
    const claimed = origin === 'transcript' || (!sent && this.redirection !== undefined);
    if (claimed) {
      request.interrupt = true;
      this.clearRedirection();
    }
    const running = this.task;
    // An explicit mode decides; without one, a correction worded as such still interrupts.
    const interrupt =
      !steer &&
      (request.interrupt ||
        (!requestedMode &&
          !sent &&
          running !== null &&
          taskRedirection(request.text) !== undefined));
    const mode = steer || (running && !interrupt) ? 'steer' : running ? 'interrupt' : 'new';
    // A correction is urgent and goes straight through, as does what the user typed or sent
    // from the composer; anything else waits for the user in draft mode.
    if (
      this.draftMode &&
      this.harness.ui.showDraft &&
      !sent &&
      !steer &&
      requestedMode !== 'task' &&
      !interrupt
    ) {
      this.draftRequest(delegationId, request.text);
      return;
    }
    const instruction = normalizeInstruction(request.text);
    // Repeating an instruction cannot steer the task that is already doing it; a sent
    // draft is the user repeating themselves on purpose.
    if (mode === 'steer' && !sent && running?.instructions.has(instruction)) {
      this.log('dropped a steer that repeats an instruction of the running task');
      this.notify({type: 'repeated', delegationId});
      return;
    }
    if (interrupt) {
      this.progress = [];
      clearTimeout(this.progressTimer);
      this.progressTimer = undefined;
      this.clearPendingUpdate();
      this.spokenUpdate = undefined;
    }
    this.log(`delegation ${delegationId} submitted as ${mode}`);
    const turns = [
      ...this.exchanges.slice(-VOICE_CONTEXT_TURNS).flatMap(exchange => exchange.turns),
      ...Object.values(this.openTurns),
    ]
      .filter(turn => turn.text.trim() && this.delegatedTurns.get(turn) !== turn.text)
      .sort((a, b) => a.timestamp - b.timestamp)
      .slice(-VOICE_CONTEXT_TURNS);
    const latestUserTurn = [...turns].reverse().find(turn => turn.role === 'user');
    const lastDispatch = this.deliveredInstructions.at(-1)?.at ?? -Infinity;
    const matchesUser = latestUserTurn?.text.trim() === request.text.trim();
    const currentUserTurn =
      !sent &&
      latestUserTurn &&
      (latestUserTurn.timestamp > lastDispatch || (origin === 'transcript' && matchesUser)) &&
      (latestUserTurn === turns.at(-1) || matchesUser)
        ? turns.indexOf(latestUserTurn)
        : undefined;
    const pending: PendingSubmission = {events: []};
    this.pendingSubmission = pending;
    let taskId: TaskId;
    try {
      taskId = await this.harness.submit({
        text: attachments.text,
        mode,
        delegationId,
        ...(origin ? {origin} : {}),
        ...(attachments.images.length ? {images: attachments.images} : {}),
        ...(attachments.pasted ? {pasted: attachments.pasted} : {}),
        context: turns.map(turn => ({
          role: turn.role,
          content: turn.text,
          ...(!turn.done ? {partial: true} : {}),
        })),
        ...(currentUserTurn !== undefined ? {currentUserTurn} : {}),
      });
    } catch (error) {
      this.pendingSubmission = undefined;
      for (const event of pending.events) this.handleBackendEvent(event);
      throw error;
    }
    this.pendingSubmission = undefined;
    for (const turn of turns) this.delegatedTurns.set(turn, turn.text);
    if (this.stopPromise) return;
    remember(this.requests, request.text);
    this.deliveredInstructions.push({
      text: request.text,
      revision: this.userRevision,
      at: Date.now(),
      recovered: origin === 'transcript',
      claimed,
    });
    if (this.deliveredInstructions.length > MAX_ECHO_SOURCES) this.deliveredInstructions.shift();
    if (!running) this.spokenUpdate = undefined;
    const instructions =
      running?.taskId === taskId && !interrupt ? running.instructions : new Set<string>();
    instructions.add(instruction);
    this.task = {taskId, delegationId, instructions};
    if (mode === 'interrupt') this.emitState('interrupted');
    if (running) {
      this.notify({type: 'accepted', delegationId, as: interrupt ? 'interrupt' : 'steer'});
    }
    // submit can synchronously start or finish work before its promise returns.
    for (const event of pending.events) this.handleBackendEvent(event);
    this.updateStatus();
  }

  /**
   * The instruction with its `[paste #n]` texts put back, any paste the agent has not been given
   * yet after it, and the images it names; undefined when it names input that never arrived.
   */
  private attachments(
    text: string
  ): {text: string; images: ImageInput[]; pasted?: PastedRequest} | undefined {
    if (!this.protocol.userInput) return {text, images: []};
    const images = [...new Set(imageRefs(text))].map(n => this.images.get(n));
    if (pasteRefs(text).some(n => !this.pastes.has(n)) || images.includes(undefined)) {
      return undefined;
    }
    const attached = attachPastes(text, this.pastes, this.deliveredPastes);
    for (const n of attached.delivered) this.deliveredPastes.add(n);
    return {
      text: attached.text,
      images: images as ImageInput[],
      ...(attached.pasted ? {pasted: attached.pasted} : {}),
    };
  }

  /**
   * Saves or forgets a memory for the user. The voice model gets no receipt, as it was
   * trained; the user sees what changed.
   */
  private async editMemory(op: 'add' | 'remove', text: string): Promise<void> {
    const memory = this.options.memory;
    if (!memory) {
      this.log(`memory ${op} dropped: no memory store`);
      return;
    }
    try {
      if (op === 'add') {
        await memory.add(text);
        this.log('memory added');
        this.harness.ui.notify(`AmphionLive remembered: ${text}`, 'info');
      } else if (!(await memory.remove(text))) {
        this.log('memory remove matched no saved memory; nothing was removed');
        this.harness.ui.notify(`AmphionLive: no saved memory reads "${text}"`, 'warning');
      } else {
        this.log('memory removed');
        this.harness.ui.notify(`AmphionLive forgot: ${text}`, 'info');
      }
    } catch (error) {
      const reason = failureReason(error);
      this.log(`memory ${op} failed: ${reason}`);
      this.harness.ui.notify(
        `AmphionLive: could not ${op === 'add' ? 'save' : 'remove'} the memory (${reason})`,
        'warning'
      );
    }
  }

  private async cancelTask(delegationId: string): Promise<void> {
    this.clearRedirection();
    this.cancelledAt = Date.now();
    const task = this.task;
    if (!task) {
      this.notify({type: 'rejected', delegationId, reason: 'no-task'});
      return;
    }
    await this.harness.cancel(task.taskId);
    this.task = null;
    this.progress = [];
    this.pendingUpdate = undefined;
    this.notify({type: 'result', delegationId, outcome: 'stopped'});
    this.updateStatus();
  }

  private async answerApproval(delegationId: string, word: string | undefined): Promise<void> {
    const approval = this.approvals[0];
    if (word !== APPROVE_WORD && word !== DENY_WORD) {
      this.notify({type: 'approval.answer', delegationId, outcome: 'reprompt'});
      return;
    }

    const approved = word === APPROVE_WORD;
    try {
      await this.harness.answerApproval(approval.requestId, approved);
    } catch {
      this.log('voice approval answer failed');
      this.notify({type: 'approval.answer', delegationId, outcome: 'unrecorded'});
      return;
    }
    this.log(`voice approval answer sent (${approved ? 'approved' : 'denied'})`);
    this.notify({
      type: 'approval.answer',
      delegationId,
      outcome: approved ? 'approved' : 'denied',
    });
    this.removeApproval(approval.requestId);
  }

  private handleBackendEvent(event: BackendEvent): void {
    if (event.type === 'approval.requested') {
      if (this.approvals.some(approval => approval.requestId === event.requestId)) return;
      const {requestId, title, summary, riskCategory, expiresAt} = event;
      this.approvals.push({requestId, title, summary, riskCategory, expiresAt});
      if (this.approvals.length === 1) this.announceApproval();
      this.updateStatus();
      return;
    }
    if (event.type === 'approval.cancelled') {
      this.removeApproval(event.requestId);
      return;
    }
    if (event.type === 'agent.message') {
      const text = event.text.trim();
      if (!text) return;
      this.agentMessages.push({kind: event.kind, text});
      this.flushAgentMessages();
      return;
    }
    if (event.type === 'task.submitted') return;
    if (this.pendingSubmission) {
      this.pendingSubmission.events.push(event);
      return;
    }

    const task = this.task;
    if (!task || event.taskId !== task.taskId) return;
    if (this.redirection) {
      // The user replaced this request; its late results must not be read aloud.
      if (event.type === 'task.finished' || event.type === 'task.failed') {
        this.task = null;
        this.progress = [];
        this.clearPendingUpdate();
        this.updateStatus();
      }
      return;
    }
    switch (event.type) {
      case 'progress':
        this.progress.push(event.text);
        this.progressTimer ??= setTimeout(() => this.flushProgress(), PROGRESS_FLUSH_MS);
        break;
      case 'update': {
        const text = event.text.trim();
        // Summaries and activity are not on screen as written, so speech about them is no echo.
        if (!event.source) remember(this.results, text);
        // Only the newest unsent update matters; older ones are already stale.
        // A described activity never displaces progress the agent reported.
        const displaces = event.source !== 'activity' || this.pendingUpdate?.source === 'activity';
        if (text && (displaces || !this.pendingUpdate)) {
          this.pendingUpdate = {
            text,
            ...(event.source ? {source: event.source} : {}),
            ...(event.activity ? {activity: event.activity} : {}),
          };
        }
        this.flushUpdate();
        break;
      }
      case 'task.finished':
        this.finishTask(task, {
          type: 'result',
          delegationId: task.delegationId,
          outcome: 'done',
          text: event.result,
          openingHeard: this.openingHeard(event.result),
        });
        break;
      case 'task.replied':
        // The reply is final for what was asked before; newer instructions continue the task.
        this.clearPendingUpdate();
        this.flushProgress();
        this.notify({
          type: 'replied',
          delegationId: event.delegationIds?.at(-1) ?? task.delegationId,
          text: event.result,
          openingHeard: this.openingHeard(event.result),
        });
        this.spokenUpdate = undefined;
        break;
      case 'task.failed':
        this.finishTask(
          task,
          event.aborted
            ? {type: 'result', delegationId: task.delegationId, outcome: 'stopped'}
            : {
                type: 'result',
                delegationId: task.delegationId,
                outcome: 'failed',
                error: event.error,
              }
        );
        break;
    }
  }

  private flushProgress(): void {
    clearTimeout(this.progressTimer);
    this.progressTimer = undefined;
    const lines = this.progress;
    this.progress = [];
    if (!this.task || lines.length === 0) return;
    this.notify({type: 'working', delegationId: this.task.delegationId, text: lines.join('\n')});
  }

  /** Speaks the newest progress update once the floor is free and pacing allows. */
  private flushUpdate(): void {
    clearTimeout(this.updateTimer);
    this.updateTimer = undefined;
    const update = this.pendingUpdate;
    if (!update || !this.task || this.stopPromise) return;
    // Voice approval mode and a talking user both hold updates back; turn ends retry.
    if ((this.protocol.voiceApproval && this.approvals.length > 0) || this.speech === 'hearing')
      return;
    const wait = this.lastUpdateAt + MIN_UPDATE_INTERVAL_MS - Date.now();
    if (wait > 0) {
      this.updateTimer = setTimeout(() => this.flushUpdate(), wait);
      return;
    }
    this.pendingUpdate = undefined;
    this.lastUpdateAt = Date.now();
    this.flushProgress();
    if (!update.source) this.spokenUpdate = update.text;
    this.notify({type: 'progress', ...update});
  }

  /**
   * The user talked over a reply that was saying a result or an agent
   * message: playback drops the rest, so it is shown as text instead.
   */
  private reportCutOff(): void {
    if (this.unsaid.length === 0) return;
    const reply = this.openTurns.assistant;
    const speaking = reply && this.unsaid.some(item => item.at <= reply.timestamp);
    if (speaking || this.replyPending) this.showUnsaid();
  }

  private showUnsaid(): void {
    for (const {text} of this.unsaid.splice(0)) this.harness.ui.notify(text, 'info');
  }

  /** Says what the coding agent asked to tell the user, once the floor is free. */
  private flushAgentMessages(): void {
    if (this.agentMessages.length === 0 || this.stopPromise || this.startedAt === undefined) return;
    if ((this.protocol.voiceApproval && this.approvals.length > 0) || this.speech === 'hearing')
      return;
    for (const message of this.agentMessages.splice(0)) {
      // The tool call that asked for it is on screen, so reading it out is no news.
      remember(this.results, message.text);
      const delivery = this.notify({type: 'agent.message', ...message});
      // A frontend that cannot say it, such as AmphionLive-1.0, leaves it to the screen;
      // the reply to typed work is on screen already.
      if (!delivery.spoken && message.kind !== 'result') {
        this.harness.ui.notify(`AmphionLive: ${message.text}`, 'info');
      }
    }
  }

  /**
   * Whether the opening of a reply was already heard as a progress update: a
   * long reply is spoken while the rest is still being written.
   */
  private openingHeard(reply: string): boolean {
    remember(this.results, reply);
    return Boolean(this.spokenUpdate && reply.trim().startsWith(this.spokenUpdate));
  }

  /** A result supersedes any progress update that was not spoken yet. */
  private clearPendingUpdate(): void {
    clearTimeout(this.updateTimer);
    this.updateTimer = undefined;
    this.pendingUpdate = undefined;
  }

  private finishTask(task: ActiveTask, result: FrontendNotice): void {
    this.clearPendingUpdate();
    this.flushProgress();
    this.notify(result);
    this.task = null;
    this.updateStatus();
  }

  private announceApproval(): void {
    const approval = this.approvals[0];
    // An approval answered on screen is shown by the host's own approval UI.
    if (this.protocol.voiceApproval) this.showApprovalCard(approval);
    this.notify({
      type: 'approval',
      approval: approval
        ? {title: approval.title, summary: approval.summary, riskCategory: approval.riskCategory}
        : null,
    });
  }

  private showApprovalCard(approval: PendingApproval | undefined): void {
    this.harness.ui.showApproval(
      approval
        ? {
            title: approval.title,
            summary: approval.summary,
            riskCategory: approval.riskCategory,
            ...(approval.expiresAt !== undefined ? {expiresAt: approval.expiresAt} : {}),
            approveWord: APPROVE_WORD,
            denyWord: DENY_WORD,
          }
        : null
    );
  }

  private removeApproval(requestId: string): void {
    const index = this.approvals.findIndex(approval => approval.requestId === requestId);
    if (index < 0) return;
    this.approvals.splice(index, 1);
    if (index === 0) this.announceApproval();
    this.updateStatus();
    this.flushUpdate();
    this.flushAgentMessages();
  }

  private updateStatus(): void {
    if (this.stopPromise) return;
    this.harness.ui.setStatus(this.describeStatus());
    this.emitState(
      this.approvals.length > 0
        ? 'waiting-approval'
        : this.speech === 'speaking'
          ? 'speaking'
          : this.task
            ? 'working'
            : 'listening'
    );
  }

  private describeStatus(): LiveStatus {
    const working = this.task !== null;
    const status: LiveStatus =
      this.approvals.length > 0
        ? {state: 'approval', working}
        : this.speech === 'hearing'
          ? {state: 'hearing', working}
          : this.speech === 'speaking'
            ? {state: 'speaking', working}
            : {state: 'listening', working};
    if (this.micMuted) status.muted = true;
    if (this.mode === 'push') status.talk = this.talk;
    if (this.draft) status.draft = true;
    return status;
  }

  private log(message: string): void {
    this.options.log?.(`[amphionlive:core] ${message}`);
  }

  private emitState(state: AmphionLiveState, detail?: string): void {
    if (state === this.lastState && !detail) return;
    this.lastState = state;
    const event: AmphionLiveStateEvent = {
      state,
      timestamp: Date.now(),
      ...(detail ? {detail} : {}),
    };
    for (const listener of this.stateListeners) {
      try {
        listener(event);
      } catch {
        /* UI observers cannot interrupt the session. */
      }
    }
  }
}

const MAX_UNSAID_CHARS = 300;

/** What the user is shown when the voice could not finish saying a notice; undefined for others. */
function unsaidText(notice: FrontendNotice): string | undefined {
  if (notice.type === 'agent.message') {
    return notice.kind === 'result'
      ? 'AmphionLive was cut off before reading the result; it is in the chat above.'
      : `AmphionLive did not get to say: ${truncateMiddle(notice.text, MAX_UNSAID_CHARS)}`;
  }
  if (notice.type === 'result' && notice.outcome === 'failed') {
    return `AmphionLive was cut off before saying the task failed: ${truncateMiddle(notice.error, MAX_UNSAID_CHARS)}`;
  }
  if (notice.type === 'result' && notice.outcome === 'done') {
    return 'AmphionLive was cut off before reading the result; it is in the chat above.';
  }
  return undefined;
}

/** Folds case, spacing, and closing punctuation so a repeated instruction compares equal. */
function normalizeInstruction(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[\s.!?,;:。！？，；：、]+$/u, '')
    .trim();
}

/** Matches a correction echoed by the server, allowing an omitted lead-in. */
function sameRequest(left: string, right: string): boolean {
  const a = normalizeInstruction(interruptRequest(left).text);
  const b = normalizeInstruction(interruptRequest(right).text);
  return a === b || (Math.min(a.length, b.length) >= 6 && (a.endsWith(b) || b.endsWith(a)));
}

/** Keeps the newest few non-empty texts. */
function remember(list: string[], text: string): void {
  if (!text.trim()) return;
  list.push(text);
  if (list.length > MAX_ECHO_SOURCES) list.shift();
}
