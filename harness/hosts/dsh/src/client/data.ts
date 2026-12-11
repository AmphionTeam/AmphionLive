/**
 * The React-free voice data layer. Follows the official sessions.list mainView
 * selection, keeps exactly one livecodeVoice watch channel for that session,
 * disposes each generation before the next selection takes over, and exposes
 * loading/stale/error phases — a failed channel is never shown as idle.
 */
import type {AmphionLiveVoiceFrame, AmphionLiveVoiceView} from '../voice-protocol.js';
import type {CommandEnvelope, RemoteStream, Source, VoiceClientDeps} from './contracts.js';

export type VoicePhase = 'idle' | 'loading' | 'ready' | 'stale' | 'error';

export interface VoiceSessionState {
  readonly sessionId: string;
  readonly phase: Exclude<VoicePhase, 'idle'>;
  /** Live channel failure; reported to client subscribers. */
  readonly error: string | null;
  readonly hostEpoch: string | null;
  readonly revision: number;
  readonly view: AmphionLiveVoiceView | null;
}

export interface VoiceClientSnapshot {
  /** The session the shared channel currently follows (mainView selection). */
  readonly sessionId: string | null;
  readonly displayTitle: string | null;
  /** Title (or short id) of the session that owns the running voice. */
  readonly activeSessionTitle: string | null;
  readonly session: VoiceSessionState | null;
  /**
   * The last session known to own a running voice. Survives selection loss so
   * the root can offer a return path; never presented as current state.
   */
  readonly lastOwner: {readonly sessionId: string; readonly title: string | null} | null;
  /** True while a shared voice command is in flight. */
  readonly controlPending: boolean;
  readonly pushToTalkHeld: boolean;
  /** Last shared control error, cleared on the next invocation. */
  readonly controlError: string | null;
  readonly available: boolean;
}

const IDLE_SNAPSHOT: VoiceClientSnapshot = {
  sessionId: null,
  displayTitle: null,
  activeSessionTitle: null,
  session: null,
  lastOwner: null,
  controlPending: false,
  pushToTalkHeld: false,
  controlError: null,
  available: false,
};

function currentMainSessionId(deps: VoiceClientDeps): string | null {
  const list = deps.sessions?.list.getSnapshot();
  if (list === undefined) return null;
  const candidates = new Set<string>([...list.ids, ...Object.keys(list.byId)]);
  for (const id of candidates) {
    if ((list.byId[id]?.retainedBy?.mainView ?? 0) > 0) return id;
  }
  return null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function withoutCaption(view: AmphionLiveVoiceView | null): AmphionLiveVoiceView | null {
  if (view === null || view.caption === null) return view;
  return {...view, caption: null};
}

/** One session generation of the shared livecodeVoice channel. */
class VoiceChannel {
  private stream: RemoteStream | null = null;
  private consumer: Promise<void> | null = null;
  private generation = 0;
  private disposed = false;
  private view: AmphionLiveVoiceView | null = null;
  private hostEpoch: string | null = null;
  private revision = 0;
  private phase: Exclude<VoicePhase, 'idle'> = 'loading';
  private error: string | null = null;
  private reopenTimer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;

  constructor(
    private readonly deps: VoiceClientDeps,
    readonly sessionId: string,
    private readonly changed: () => void
  ) {}

  snapshot(): VoiceSessionState {
    return {
      sessionId: this.sessionId,
      phase: this.phase,
      error: this.error,
      hostEpoch: this.hostEpoch,
      revision: this.revision,
      view: this.view,
    };
  }

  open(): void {
    const voice = this.deps.remote.livecodeVoice;
    if (voice === undefined) {
      this.phase = 'error';
      this.error = 'livecodeVoice remote is not mounted';
      this.changed();
      return;
    }
    const generation = ++this.generation;
    const stream = this.deps.remote.$stream({
      name: 'AmphionLive voice',
      open: signal => voice.watch(this.sessionId, signal),
      // A host reload ends the stream normally; that reads as a failure to recover from.
      ended: () => new Error('voice stream ended'),
      carrierFailed: () => {
        if (!this.disposed && generation === this.generation) {
          this.markStale();
        }
      },
    });
    this.stream = stream;
    this.consumer = (async () => {
      for await (const item of stream) {
        if (this.disposed || generation !== this.generation) return;
        this.apply(item.value);
        item.accept();
      }
    })().then(
      () => this.recover(generation, 'voice stream ended'),
      reason => this.recover(generation, errorMessage(reason))
    );
  }

  /**
   * The window came back into focus with voice off: the stream opens again, and watching hands the pet, so the next
   * start, to this conversation (voice-service.ts). Without it the window opened last kept them: voice relaunched in
   * the previous workspace. A running voice stays where it is.
   */
  refollow(): void {
    if (this.disposed || (this.view !== null && this.view.lifecycle !== 'off')) return;
    this.stream?.restart();
  }

  /** Shows the failure, then reopens the stream so the controls come back by themselves. */
  private recover(generation: number, reason: string): void {
    if (this.disposed || generation !== this.generation) return;
    this.phase = 'error';
    this.error = reason;
    this.changed();
    const delay = Math.min(10_000, 1000 * 2 ** this.failures++);
    this.reopenTimer = setTimeout(() => {
      this.reopenTimer = null;
      if (this.disposed || generation !== this.generation) return;
      void this.stream?.dispose().catch(() => undefined);
      this.open();
    }, delay);
  }

  /** Transport loss or resync: state becomes last-known, not current. */
  private markStale(): void {
    this.phase = 'stale';
    this.view = withoutCaption(this.view);
    this.changed();
  }

  private apply(frame: AmphionLiveVoiceFrame): void {
    switch (frame.type) {
      case 'snapshot':
        this.hostEpoch = frame.hostEpoch;
        this.revision = frame.revision;
        this.view = frame.view;
        this.phase = 'ready';
        this.error = null;
        this.failures = 0;
        this.changed();
        return;
      case 'live':
        // A reconnect must deliver its snapshot before controls become usable.
        if (this.phase !== 'ready' || frame.hostEpoch !== this.hostEpoch) return;
        if (frame.revision <= this.revision) return;
        this.revision = frame.revision;
        this.view = frame.view;
        this.changed();
        return;
      case 'note':
        // Durable transcripts belong to the native window and trajectory views.
        return;
      case 'resync':
        this.markStale();
        this.stream?.restart();
        return;
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    if (this.reopenTimer !== null) clearTimeout(this.reopenTimer);
    const stream = this.stream;
    this.stream = null;
    await stream?.dispose().catch(() => undefined);
    await this.consumer?.catch(() => undefined);
  }
}

interface TalkOperation {
  readonly channel: VoiceChannel;
  readonly token: string;
  readonly hostEpoch: string;
  readonly controlGeneration: number;
  readonly sequence: number;
  readonly startedAt: number;
  readonly startedOff: boolean;
  voiceSessionId: string | null;
  observedGeneration: number;
  held: boolean;
  cancelled: boolean;
}

/** Accepted command envelope shape: transport ok and a successful result kind. */
export function commandSucceeded(envelope: CommandEnvelope): boolean {
  return envelope.ok === true && envelope.value?.result?.kind === 'success';
}

export function commandErrorText(envelope: CommandEnvelope): string {
  if (envelope.ok !== true) return envelope.error?.message ?? 'command failed';
  if (envelope.value?.result?.kind === 'error') {
    return envelope.value.result.text ?? 'command failed';
  }
  return 'command failed';
}

/**
 * The single shared voice channel owner: follows the mainView session, owns
 * the one livecodeVoice watch stream used by the composer and keyboard controls, and
 * runs voice commands against explicit session targets. Every control call is
 * guarded on the channel being synchronized, shares one pending slot, and is
 * dropped when its owning session changed underneath it.
 */
export class AmphionLiveClientVoice {
  private channel: VoiceChannel | null = null;
  private currentId: string | null = null;
  private snapshot: VoiceClientSnapshot = IDLE_SNAPSHOT;
  private lastOwner: {sessionId: string; title: string | null} | null = null;
  private controlPending = false;
  private controlError: string | null = null;
  private controlToken = 0;
  private talkPress: TalkOperation | null = null;
  private talkSequence = 0;
  private readonly listeners = new Set<() => void>();
  private readonly disposeList: () => void;
  private readonly refocus = (): void => this.channel?.refollow();
  private disposed = false;

  readonly source: Source<VoiceClientSnapshot>;

  constructor(private readonly deps: VoiceClientDeps) {
    this.source = {
      getSnapshot: () => this.snapshot,
      subscribe: listener => {
        this.listeners.add(listener);
        return () => {
          this.listeners.delete(listener);
        };
      },
    };
    const sessions = deps.sessions;
    this.disposeList = sessions?.list.subscribe(() => this.syncSelection()) ?? (() => undefined);
    globalThis.addEventListener?.('focus', this.refocus);
    this.syncSelection();
  }

  private publish(): void {
    const session = this.channel?.snapshot() ?? null;
    const view = session?.view ?? null;
    const press = this.talkPress;
    if (press !== null) {
      // Starting from off advances the host generation once. Keep the original
      // command fence, while observing that one transition for lifecycle checks.
      const ownStart =
        press.startedOff &&
        press.observedGeneration === press.controlGeneration &&
        view?.controlGeneration === press.controlGeneration + 1 &&
        (view.lifecycle === 'connecting' || view.lifecycle === 'on') &&
        view.activeSessionId === press.channel.sessionId;
      if (ownStart) press.observedGeneration = view.controlGeneration;
      if (
        this.channel !== press.channel ||
        session?.phase !== 'ready' ||
        session.hostEpoch !== press.hostEpoch ||
        view === null ||
        view.talkMode !== 'push' ||
        view.controlGeneration !== press.observedGeneration ||
        view.lifecycle === 'stopping' ||
        (view.activeSessionId !== null && view.activeSessionId !== press.channel.sessionId) ||
        (press.voiceSessionId !== null && view.voiceSessionId !== press.voiceSessionId)
      ) {
        // Detach before sending: a publish caused by the cancellation must not
        // cancel twice, and its eventual response must not clear a new press.
        this.talkPress = null;
        press.held = false;
        press.cancelled = true;
        void this.sendTalkGesture(press, 'cancel');
      } else if (view.voiceSessionId !== null) {
        press.voiceSessionId = view.voiceSessionId;
      }
    }
    const activeId = view?.activeSessionId ?? null;
    if (activeId !== null) {
      this.lastOwner = {sessionId: activeId, title: this.displayTitle(activeId)};
    }
    this.snapshot = {
      sessionId: this.channel?.sessionId ?? this.currentId,
      displayTitle: this.displayTitle(this.channel?.sessionId ?? this.currentId),
      activeSessionTitle: this.displayTitle(activeId),
      session: this.channel?.snapshot() ?? null,
      lastOwner: this.lastOwner,
      controlPending: this.controlPending,
      pushToTalkHeld: this.talkPress?.held === true,
      controlError: this.controlError,
      available: this.deps.remote.livecodeVoice !== undefined,
    };
    for (const listener of [...this.listeners]) listener();
  }

  private displayTitle(sessionId: string | null): string | null {
    if (sessionId === null) return null;
    const row = this.deps.sessions?.list.getSnapshot().byId[sessionId];
    return row?.displayTitle ?? sessionId;
  }

  /** The mainView session selection changed: retire the old generation first. */
  private syncSelection(): void {
    const nextId = currentMainSessionId(this.deps);
    const previous = this.channel;
    if (nextId === this.currentId && previous !== null) {
      this.publish();
      return;
    }
    this.currentId = nextId;
    this.channel = null;
    this.controlError = null;
    if (previous !== null) void previous.dispose();
    if (nextId !== null && this.deps.remote.livecodeVoice !== undefined) {
      this.channel = new VoiceChannel(this.deps, nextId, () => this.publish());
      this.channel.open();
    }
    this.publish();
  }

  /** Runs a /live command line against `sessionId`; resolves null on success. */
  private async runCommand(sessionId: string, line: string): Promise<string | null> {
    const envelope = await this.deps.remote.commands
      .execute(sessionId, line, [])
      .then(result => ({transport: true as const, result}))
      .catch(reason => ({transport: false as const, reason}));
    if (!envelope.transport) return errorMessage(envelope.reason);
    return commandSucceeded(envelope.result) ? null : commandErrorText(envelope.result);
  }

  /**
   * The guarded entry every control call funnels through: refuses while the
   * channel is loading/stale/error or another command is in flight, serializes
   * pending state, and only reports the error while the session that issued
   * the command is still being viewed.
   */
  private control(work: (channel: VoiceChannel) => Promise<string | null>): Promise<string | null> {
    if (this.disposed) return Promise.resolve('voice controls are disposed');
    const channel = this.channel;
    if (channel === null) return Promise.resolve('no session selected');
    if (channel.snapshot().phase !== 'ready') {
      return Promise.resolve('voice state is not synchronized');
    }
    if (this.controlPending) return Promise.resolve('a voice command is already running');
    const token = ++this.controlToken;
    const voiceSessionId = channel.snapshot().view?.voiceSessionId ?? null;
    this.controlPending = true;
    this.controlError = null;
    this.publish();
    return Promise.resolve()
      .then(() => work(channel))
      .then(error => error ?? null)
      .catch(reason => errorMessage(reason))
      .then(error => {
        if (token !== this.controlToken) return error;
        this.controlPending = false;
        const stillIssuer =
          this.channel === channel &&
          (channel.snapshot().view?.voiceSessionId ?? null) === voiceSessionId;
        if (!this.disposed && stillIssuer) this.controlError = error;
        if (!this.disposed) this.publish();
        return error;
      });
  }

  /** Starts an operation without serializing release behind host startup. */
  beginPushToTalk(): boolean {
    const channel = this.channel;
    const session = channel?.snapshot();
    const view = session?.view;
    if (
      this.disposed ||
      this.talkPress?.held ||
      this.controlPending ||
      channel === null ||
      session?.phase !== 'ready' ||
      session.hostEpoch === null ||
      view === null ||
      view === undefined ||
      view.talkMode !== 'push' ||
      (view.lifecycle !== 'off' && view.lifecycle !== 'on') ||
      (view.activeSessionId !== null && view.activeSessionId !== channel.sessionId)
    ) {
      return false;
    }
    const press: TalkOperation = {
      channel,
      token: crypto.randomUUID(),
      hostEpoch: session.hostEpoch,
      controlGeneration: view.controlGeneration,
      observedGeneration: view.controlGeneration,
      sequence: ++this.talkSequence,
      startedAt: performance.now(),
      startedOff: view.lifecycle === 'off',
      voiceSessionId: view.voiceSessionId,
      held: true,
      cancelled: false,
    };
    this.talkPress = press;
    this.controlError = null;
    // Send before publishing so synchronous subscribers cannot put a release
    // ahead of this operation's down.
    void this.sendTalkGesture(press, 'down');
    this.publish();
    return true;
  }

  private async sendTalkGesture(
    press: TalkOperation,
    gesture: 'down' | 'up' | 'tap' | 'cancel'
  ): Promise<string | null> {
    const error = await this.runCommand(
      press.channel.sessionId,
      `/live ptt ${gesture} ${press.token} ${press.hostEpoch} ${press.controlGeneration}`
    );
    if (error !== null && gesture !== 'cancel' && this.talkPress === press && !press.cancelled) {
      // An ambiguous failure may leave the host receiving audio.
      void this.cancelPushToTalk();
    }
    if (
      error !== null &&
      !this.disposed &&
      this.channel === press.channel &&
      this.talkSequence === press.sequence
    ) {
      this.controlError = error;
      this.publish();
    }
    return error;
  }

  endPushToTalk(): Promise<string | null> {
    const press = this.talkPress;
    if (press === null || !press.held) return Promise.resolve(null);
    press.held = false;
    const gesture = performance.now() - press.startedAt < 500 ? 'tap' : 'up';
    // Keep ownership after tap and through the release tail, allowing lifecycle
    // cancellation to target the original turn even after physical keyup.
    const result = this.sendTalkGesture(press, gesture);
    if (!this.disposed) this.publish();
    return result;
  }

  cancelPushToTalk(): Promise<string | null> {
    const press = this.talkPress;
    if (press === null) return Promise.resolve(null);
    this.talkPress = null;
    press.held = false;
    press.cancelled = true;
    const result = this.sendTalkGesture(press, 'cancel');
    if (!this.disposed) this.publish();
    return result;
  }

  /** The voice-control surface for the composer entry and keyboard integration. */
  readonly controls = {
    /**
     * Session-scoped command entry for components bound to a concrete session.
     * Refuses when the bound session is not the one the channel follows.
     */
    run: (sessionId: string, line: string): Promise<string | null> =>
      this.control(channel => {
        if (channel.sessionId !== sessionId) {
          return Promise.resolve('voice controls are bound to another session');
        }
        return this.runCommand(sessionId, line);
      }),
    /** Explicit start targets the session being viewed without creating a second UI. */
    start: (): Promise<string | null> =>
      this.control(channel => {
        return this.runCommand(channel.sessionId, '/live start');
      }),
    /**
     * Stop always targets the session that owns the running voice. It does not
     * queue behind a pending start, so a slow connection can be cancelled.
     */
    stop: (): Promise<string | null> => {
      const view = this.channel?.snapshot().view ?? null;
      const owner =
        view?.activeSessionId ??
        (view !== null && view.lifecycle !== 'off' ? this.channel!.sessionId : null);
      if (owner === null || owner === undefined) return Promise.resolve('voice is not on');
      if (view?.lifecycle === 'connecting') return this.runCommand(owner, '/live stop');
      return this.control(() => this.runCommand(owner, '/live stop'));
    },
    /** Mutes or unmutes the microphone of the voice running in the viewed session. */
    setMuted: (muted: boolean): Promise<string | null> =>
      this.control(channel => {
        const view = channel.snapshot().view;
        if (view?.lifecycle !== 'on' || view.activeSessionId !== channel.sessionId) {
          return Promise.resolve('voice is not on in this session');
        }
        return this.runCommand(channel.sessionId, `/live ${muted ? 'mute' : 'unmute'}`);
      }),
    /** Changes input mode for the viewed session, including while voice is off. */
    setTalkMode: (mode: 'open' | 'push'): Promise<string | null> =>
      this.control(channel => {
        const view = channel.snapshot().view;
        if (view?.activeSessionId !== null && view?.activeSessionId !== channel.sessionId) {
          return Promise.resolve('talk mode is only available in the session running voice');
        }
        void this.cancelPushToTalk();
        return this.runCommand(channel.sessionId, `/live ptt ${mode === 'push' ? 'on' : 'off'}`);
      }),
    /** Navigates back to the session that owns the running voice. */
    returnToOwner: (): void => {
      const owner = this.snapshot.session?.view?.activeSessionId ?? this.lastOwner?.sessionId;
      if (owner !== undefined && owner !== null) this.deps.uiWorkspace?.openSession(owner);
    },
  };

  async dispose(): Promise<void> {
    if (this.disposed) return;
    const cancellation = this.cancelPushToTalk();
    this.disposed = true;
    this.disposeList();
    globalThis.removeEventListener?.('focus', this.refocus);
    const channel = this.channel;
    this.channel = null;
    await Promise.all([cancellation, channel?.dispose()]);
    this.listeners.clear();
  }
}
