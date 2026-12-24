import {failureReason, microphoneLock, startRetryDelay} from './host-support.js';
import {Orchestrator, type OrchestratorOptions} from './orchestrator.js';
import type {
  AudioEngine,
  AudioTransportMode,
  Delivery,
  DeviceSelection,
  Disposable,
  FrontendNotice,
  HarnessAdapter,
  RealtimeProvider,
  TalkGesture,
  TalkMode,
  UserInput,
} from './types.js';

/**
 * A start that has not reached a live session by then fails instead of
 * connecting forever. It outlasts the frontends' own connect timeouts (Codex
 * 15 s), so their more specific reasons are what the user sees.
 */
const START_TIMEOUT_MS = 40_000;

/** What a host controls of a running voice session; the orchestrator is one. */
export interface LiveSession {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Drops or restores microphone frames; resolves when the engine confirms. */
  setMuted?(muted: boolean): Promise<void>;
  readonly muted?: boolean;
  setTalkMode?(mode: TalkMode): Promise<void>;
  pushToTalk?(gesture: TalkGesture): void;
  /** Draft mode: spoken requests wait in the composer for the user to check and send. */
  setDraftMode?(enabled: boolean): void;
  /** A draft is waiting in the composer. */
  readonly draftPending?: boolean;
  /** The user sent the waiting draft from the composer; false when none was waiting. */
  sendDraft?(text: string): boolean;
  /** The user dropped the waiting draft. */
  discardDraft?(): void;
  /** False when the session's frontend does not take this input. */
  receiveUserInput?(input: UserInput): boolean;
  /** Every notice the frontend was given, with what it sent. */
  onNotice?(listener: (notice: FrontendNotice, delivery: Delivery) => void): Disposable;
}

/** The voice frontend for one session, and how the audio engine must carry its media. */
export interface FrontendChoice {
  provider: RealtimeProvider;
  /** Set before devices open; omitted keeps the engine's WebRTC default. */
  transport?: {mode: AudioTransportMode; outputSampleRate?: number};
  /** The frontend's model and voice, when it names its own. */
  model?: string;
  voice?: string;
}

/**
 * Whether a session on this transport records audio on real devices: the audio engine records
 * only on WebRTC, the default when a frontend names no transport.
 */
export function recordsAudio(transport: AudioTransportMode | undefined): boolean {
  return transport === undefined || transport === 'webrtc';
}

/** Everything a host decides about one voice session; `startLiveSession` does the rest. */
export interface LiveSessionPlan {
  harness: HarnessAdapter;
  /** Holds the process-wide microphone lock for this session. */
  owner: symbol;
  createAudioEngine(): Promise<AudioEngine>;
  /** Builds the frontend; runs once the audio engine exists. */
  createFrontend(audio: AudioEngine): Promise<FrontendChoice>;
  /** Devices remembered from an earlier pick; one that is gone falls back to the default. */
  deviceSelection?: DeviceSelection;
  /**
   * Wraps the provider before the session uses it, such as with a voice log,
   * and attaches a recorder. Returns where raw audio is recorded, if anywhere.
   * `transport` is the frontend's, undefined for the engine's WebRTC default:
   * see `recordsAudio`.
   */
  observe?(
    audio: AudioEngine,
    provider: RealtimeProvider,
    transport: AudioTransportMode | undefined
  ): {
    provider: RealtimeProvider;
    recordDir?: string;
  };
  /** Undoes `observe` after a failed start, such as by discarding a recording. */
  abandon?(): void;
  options?: Omit<OrchestratorOptions, 'deviceSelection' | 'onEnded'>;
  /** Called once when the session ends by itself after a transport or audio failure. */
  onEnded(session: LiveSession): void;
  /**
   * Runs after each step that waits; throwing stops the start and undoes it. A
   * host uses it to drop a start the user cancelled meanwhile.
   */
  checkpoint?(): void;
  /** How long one try at starting may take before it fails; 40 s unless set. */
  startTimeoutMs?: number;
  /** Whether a start failed only because it was cancelled; the status then says ended. */
  isCancellation?(error: unknown): boolean;
  /** Sees the session as soon as it exists, before it has started. */
  created?(session: LiveSession): void;
  /** Tests replace the orchestrator. */
  createSession?(
    harness: HarnessAdapter,
    provider: RealtimeProvider,
    audio: AudioEngine,
    options: OrchestratorOptions
  ): LiveSession;
}

export interface StartedSession {
  session: LiveSession;
  /** The remembered devices still present, to keep for the next session. */
  deviceSelection?: DeviceSelection;
}

/**
 * Starts one voice session: takes the microphone, builds the audio engine and
 * frontend, and starts the orchestrator. On failure everything it opened is
 * closed, the lock is released, the status says why, and the error is rethrown
 * for the host's own cleanup.
 */
export async function startLiveSession(plan: LiveSessionPlan): Promise<StartedSession> {
  const {harness} = plan;
  try {
    microphoneLock.acquire(plan.owner);
  } catch (error) {
    harness.ui.setStatus({state: 'unavailable', reason: failureReason(error)});
    throw error;
  }

  harness.ui.setStatus({state: 'connecting'});
  for (let attempt = 1; ; attempt++) {
    try {
      return await startAttempt(plan);
    } catch (error) {
      let failure = error;
      const delay =
        attempt === 1 && !plan.isCancellation?.(error) ? startRetryDelay(error) : undefined;
      if (delay !== undefined) {
        // One more try, as Codex makes after a failed negotiation; the attempt closed its own.
        harness.ui.setStatus({state: 'connecting', reason: 'retrying'});
        try {
          await new Promise(resolve => setTimeout(resolve, delay));
          plan.checkpoint?.();
          continue;
        } catch (cancelled) {
          failure = cancelled;
        }
      }
      microphoneLock.release(plan.owner);
      harness.ui.setAudioLevels(null);
      harness.ui.setStatus(
        plan.isCancellation?.(failure)
          ? {state: 'ended'}
          : {state: 'unavailable', reason: failureReason(failure)}
      );
      throw failure;
    }
  }
}

/** One try at starting; on failure everything it opened is closed again. */
async function startAttempt(plan: LiveSessionPlan): Promise<StartedSession> {
  const {harness} = plan;
  let audio: AudioEngine | undefined;
  let provider: RealtimeProvider | undefined;
  let session: LiveSession | undefined;
  const deadline = startDeadline(plan.startTimeoutMs ?? START_TIMEOUT_MS);
  try {
    audio = await deadline.within(plan.createAudioEngine(), late => late.close());
    plan.checkpoint?.();
    const deviceSelection = await deadline.within(
      availableDevices(harness, audio, plan.deviceSelection)
    );
    plan.checkpoint?.();
    const frontend = await deadline.within(plan.createFrontend(audio), late =>
      late.provider.close()
    );
    provider = frontend.provider;
    plan.checkpoint?.();
    // The transport has to be chosen before the session opens devices.
    if (frontend.transport) {
      audio.setTransportMode?.(frontend.transport.mode, frontend.transport.outputSampleRate);
    }
    const observed = plan.observe?.(audio, provider, frontend.transport?.mode);
    if (observed) provider = observed.provider;
    const selection = observed?.recordDir
      ? {...deviceSelection, recordDir: observed.recordDir}
      : deviceSelection;
    const options: OrchestratorOptions = {
      ...(frontend.model ? {model: frontend.model} : {}),
      ...(frontend.voice ? {voice: frontend.voice} : {}),
      ...plan.options,
      ...(selection ? {deviceSelection: selection} : {}),
      onEnded: () => {
        if (session) plan.onEnded(session);
      },
    };
    session = plan.createSession
      ? plan.createSession(harness, provider, audio, options)
      : new Orchestrator(harness, provider, audio, options);
    plan.created?.(session);
    plan.checkpoint?.();
    await deadline.within(session.start());
    plan.checkpoint?.();
    return {session, ...(deviceSelection ? {deviceSelection} : {})};
  } catch (error) {
    plan.abandon?.();
    if (session) {
      await session.stop().catch(() => undefined);
    } else {
      // A close that throws must not keep the failure from being reported.
      await Promise.allSettled([provider, audio].map(async opened => opened?.close()));
    }
    throw error;
  } finally {
    deadline.clear();
  }
}

/**
 * Fails the steps of a start that runs past `ms`. A step that finishes after
 * that is handed to `late`, so what it opened is closed rather than leaked.
 */
function startDeadline(ms: number) {
  let expired = false;
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      expired = true;
      reject(new Error(`voice did not start within ${Math.round(ms / 1000)} s`));
    }, ms);
    timer.unref?.();
  });
  timeout.catch(() => undefined);
  return {
    within<T>(step: Promise<T>, late?: (value: T) => Promise<unknown> | void): Promise<T> {
      if (late) {
        step.then(
          value => {
            if (expired) void Promise.resolve(late(value)).catch(() => undefined);
          },
          () => undefined
        );
      }
      return Promise.race([step, timeout]);
    },
    clear(): void {
      clearTimeout(timer);
    },
  };
}

/** Drops remembered devices that are no longer present, saying so, so the default is used. */
async function availableDevices(
  harness: HarnessAdapter,
  audio: AudioEngine,
  remembered: DeviceSelection | undefined
): Promise<DeviceSelection | undefined> {
  if (!remembered) return undefined;
  const selection = {...remembered};
  for (const [kind, key, label] of [
    ['input', 'inputDeviceId', 'microphone'],
    ['output', 'outputDeviceId', 'speaker'],
  ] as const) {
    const id = selection[key];
    if (id === undefined) continue;
    // A failed listing fails the start: the session must not quietly use another device.
    if ((await audio.listDevices(kind)).some(device => device.id === id)) continue;
    delete selection[key];
    harness.ui.notify(
      `The selected ${label} is no longer available; using the system default ${label}.`,
      'warning'
    );
  }
  return selection;
}
