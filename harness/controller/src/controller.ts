/**
 * Everything `/live` does, for any host: the switches and where they are
 * remembered, voice on and off, push-to-talk, agent notices that connect on
 * demand, devices, the frontend configuration, and recording. A host plugs in
 * its adapter and a `HostShell` (how it asks the person questions, reads a
 * talk key, offers the say tool) and keeps only what its agent's API dictates.
 *
 * Loading this module is cheap. The core, the frontends, the audio engine and
 * the Codex login load on the first `/live start` (or `/live devices`,
 * `/live status`), so a host that never uses voice never pays for it. The
 * lab (@amphionlive/recording) loads with them: it logs what the voice model is
 * given for `/live export`, records sessions, and brings the full-duplex
 * frontends.
 */
import {
  DEFAULT_VOICE_FRONTEND,
  amphionLiveEnv,
  canonicalEnvName,
} from '@amphionlive/core/local-config';
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {hostname} from 'node:os';
import {basename, dirname, join} from 'node:path';
import type {
  AgentMessageKind,
  AudioDevice,
  AudioEngine,
  CodexCredential,
  DeviceSelection,
  DiagnosticLogger,
  HarnessAdapter,
  LiveSession,
  LiveStatus,
  OrchestratorOptions,
  RealtimeProvider,
  TalkGesture,
} from '@amphionlive/core';
import {failureReason, microphoneLock} from '@amphionlive/core/host-support';
import type {VoiceLogItem} from '@amphionlive/recording/voice-log';
import {
  frontendConfigured,
  frontendEnvironment,
  amphionLiveConfigPath,
  loadAmphionLiveConfig,
  isProjectConfigPath,
  projectConfigTrusted,
  projectEndpointFields,
  recommendedConfigPath,
  resolveRealtimeOptions,
  saveAmphionLiveConfig,
  setEnvVariable,
  userConfigPath,
  type AmphionLiveConfig,
  type AmphionLiveFrontendConfig,
  type AmphionLiveSwitches,
  type RealtimeApiOptions,
  type ResolvedFrontendOptions,
} from '@amphionlive/provider-realtime/config';
import {
  CONFIG_FIELDS,
  SWITCH_VERBS,
  findConfigField,
  liveCommand,
  liveUsage,
  setupActions,
  setupHint,
  setupRows,
  type ActionShell,
  type ConfigField,
  type SetupAction,
  type SetupActionId,
  type SetupRow,
  type SetupSwitch,
  type Switches,
} from './actions.js';
import {detailsHint, refreshLanguage, text} from './messages.js';
import {readUserConfig, saveRememberedSwitches} from './remember.js';
import {
  createAudioEngine,
  createCodexProvider,
  diagnosticLog,
  type TransportDependencies,
} from './diagnostics.js';

/** The frontend registry, loaded on the first start with the lab's frontends registered. */
type RealtimeModule = typeof import('@amphionlive/provider-realtime');

/** Both provider IDs use delegation in coding hosts. */
const AMPHIONLIVE_FRONTENDS = ['amphionlive-1', 'amphionlive-1-qa'];
/** Reference voices the AmphionLive-1.0 server knows by name. */
const AMPHIONLIVE_VOICES = ['serena', 'vivian', 'sohee', 'ono_anna', 'ryan'];
/** Model used when the user selects ChatGPT voice. */
const CODEX_VOICE_MODEL = 'gpt-live-1-codex';
/** A session voice opened on demand closes after this much quiet. */
const ON_DEMAND_IDLE_MS = 30_000;

/** Opens a link in the default browser, quietly: where there is none (SSH, a server) the notice still shows it. */
function openInBrowser(url: string): void {
  const [command, args]: [string, string[]] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : ['xdg-open', [url]];
  try {
    const child = spawn(command, args, {detached: true, stdio: 'ignore'});
    child.on('error', () => undefined);
    child.unref();
  } catch {
    // nothing to open it with
  }
}

type Level = 'info' | 'warning' | 'error';

/** What the controller needs from a host's adapter beyond the core contract. */
export interface ControlledHarness extends HarnessAdapter {
  /** The status the session last reported, if it runs. */
  readonly currentStatus: LiveStatus | undefined;
  /** Replies to work the user typed are read out while the agent may speak. */
  reportTypedRuns: boolean;
  /** What the agent asked to have said while no voice listens. */
  onUnheard: ((kind: AgentMessageKind, text: string) => void) | undefined;
  onStatus: ((status: LiveStatus | undefined) => void) | undefined;
  /** Voice is off but connects when needed; the status says so. */
  setStandby(standby: boolean, pushToTalk: boolean): void;
  /** The model the next session uses, for the status before the session confirms it. */
  expectFrontendModel(model: string | undefined): void;
  recordVoiceItem(item: VoiceLogItem): void;
  clearStatus(): void;
  clearUi(): void;
  /** Has the voice tell the user something; false while no voice can hear it. */
  sayToUser(kind: AgentMessageKind, text: string): boolean;
  /** Reports whether the person has an unsent draft; undefined when the host cannot tell. */
  watchDraft(listener: (typing: boolean) => void): (() => void) | undefined;
  /** The host model that answers `complete`, when one is named; `draft.model` in the config sets it. */
  completionModel: string | undefined;
}

/** Records one voice session; `/live record on` makes one per session. */
export interface SessionRecorder {
  readonly id: string;
  /** Raw tracks while the session runs. */
  readonly rawDir: string;
  /** Where the dataset and the export go. */
  readonly outDir: string;
  /** Subscribes before the session starts, so nothing said is missed. */
  attach(audio: AudioEngine, provider: RealtimeProvider): void;
  /** What the session tells its voice frontend, as it tells it. */
  observe(session: LiveSession): void;
  /** Writes the dataset once the session has closed its audio. */
  finish(): Promise<{sessions: number; exported?: Promise<string>}>;
  /** Drops the recording of a session that never started. */
  discard(): void;
}

/** The host's side of `/live`: questions, the talk key, the say tool, its own actions. */
export interface HostShell extends ActionShell {
  /** Whether a person is at the prompt to answer dialogs and press keys. */
  interactive(): boolean;
  /** Push-to-talk turned on or off: a host reads its talk key, or stops. */
  pushToTalkChanged?(enabled: boolean): void;
  /** The switches changed, or were restored: a host offers the say tool, or tells its mod. */
  switchesChanged(switches: Switches): void;
  /** Picks one option; resolves to its index, or -1 when dismissed. */
  select(title: string, options: string[]): Promise<number>;
  /** Asks for a line of text; resolves to it, or null when dismissed. */
  input(title: string, options: {value?: string; placeholder?: string}): Promise<string | null>;
  /**
   * Shows the switches as a list, with the settings under them that open a dialog of their
   * own; `apply` runs for each switch changed. Resolves once the list is closed: to the
   * setting picked, which closes it, or undefined. A host that can only show a form leaves
   * the settings out.
   */
  setup(
    rows: SetupRow[],
    actions: SetupAction[],
    hint: string,
    apply: (id: SetupSwitch, enabled: boolean) => Promise<void>
  ): Promise<SetupActionId | undefined>;
  /** The recorder for a session started with recording on; loaded on first use. */
  createRecorder(): Promise<SessionRecorder>;
  /** Actions of the host's own, by verb, such as `export`. */
  actions?: Record<string, () => Promise<void> | void>;
}

export interface ControllerDependencies extends TransportDependencies {
  /** Builds the configured voice frontend; production uses the frontend registry. */
  createFrontendProvider?: (config: RealtimeApiOptions) => RealtimeProvider;
  /** Frontend settings that win over the AmphionLive configuration file. */
  realtime?: Partial<RealtimeApiOptions>;
  /** The AmphionLive configuration file; defaults to the usual search. */
  configPath?: string;
  /** How long an on-demand session stays connected once quiet; tests shorten it. */
  onDemandIdleMs?: number;
  createSession?: (
    harness: HarnessAdapter,
    provider: RealtimeProvider,
    audio: AudioEngine,
    options: OrchestratorOptions
  ) => LiveSession;
  log?: DiagnosticLogger;
}

export class AmphionLiveController {
  private readonly lockToken = Symbol('amphionlive-microphone-owner');
  private session: LiveSession | undefined;
  private startPromise: Promise<void> | undefined;
  /** The code a /live login is waiting to have approved. */
  private loginCode: string | undefined;
  private stopPromise: Promise<void> | undefined;
  private deviceSelection: DeviceSelection | undefined;
  private recorder: SessionRecorder | undefined;
  /** Session exports still being written after their recording stopped. */
  private readonly pendingExports = new Set<Promise<void>>();
  private recordingEnabled = false;
  private pushToTalk = false;
  /** `/live draft on`: what the user says waits in the composer for them to check and send. */
  private draftMode = false;
  private typedInput = true;
  /** `/live notify on`: the coding agent may have the voice remind the user or report. */
  private agentVoice = false;
  /** `notify on` turned push-to-talk on, so `notify off` turns it off again. */
  private pushToTalkForNotices = false;
  /** Voice stands by between messages instead of staying connected. */
  private connectOnDemand = false;
  /** The running session was opened on demand and closes once quiet. */
  private onDemand = false;
  // The first voice the person starts tells how to mute, hang up and change settings.
  private startHinted = false;
  private idleTimer: NodeJS.Timeout | undefined;
  // What the agent asked to have said while voice was off, waiting for it to connect.
  private readonly unheard: Array<{kind: AgentMessageKind; text: string}> = [];
  private connecting: Promise<void> | undefined;
  /** `/live remember on`: the switches above survive a restart. */
  private rememberSwitches = false;
  private stopWatchingDraft: (() => void) | undefined;
  // Gestures made while the session the talk key started is still connecting.
  private earlyGestures: TalkGesture[] | undefined;
  /** `/live voice <name>`: the voice chosen over the configured one. */
  private voiceOverride: string | undefined;
  // The ChatGPT voice login's voice, kept apart from `voiceOverride`: any realtime override
  // would select a configured frontend instead of the login.
  private codexVoice: string | undefined;
  private realtimeModule: RealtimeModule | undefined;
  /** `/live setup` changes apply one at a time, in order. */
  private applying: Promise<void> = Promise.resolve();
  private readonly log: DiagnosticLogger | undefined;
  /** Resolves once remembered switches are read; every command waits for it. */
  readonly ready: Promise<void>;

  constructor(
    private readonly adapter: ControlledHarness,
    private readonly shell: HostShell,
    private readonly dependencies: ControllerDependencies = {}
  ) {
    this.log = dependencies.log ?? diagnosticLog;
    this.ready = this.restoreSwitches().then(() => this.syncSwitches());
  }

  /** The switches as they stand. */
  get switches(): Switches {
    return {
      ptt: this.pushToTalk,
      draft: this.draftMode,
      notify: this.agentVoice,
      ondemand: this.connectOnDemand,
      text: this.typedInput,
      record: this.recordingEnabled,
      remember: this.rememberSwitches,
    };
  }

  /** Voice is on, or on its way. */
  get running(): boolean {
    return this.session !== undefined || this.startPromise !== undefined;
  }

  // ---- /live ------------------------------------------------------------------

  /**
   * Runs one `/live` command; failures never escape. A voice start that failed is
   * already on screen as the unavailable status, and a stop ends voice anyway; any
   * other failure is shown here,
   * since a dialog the host cannot open, or an export, fails nowhere else.
   */
  async run(args: string): Promise<void> {
    try {
      await this.ready;
      // A language changed in the config file applies from the next action, like the frontend.
      refreshLanguage(this.dependencies.configPath);
      await this.dispatch(args);
    } catch (error) {
      this.log?.(`/live ${args} failed: ${failureReason(error)}`);
      // Stopping ends voice whatever failed on the way, so it has nothing to report.
      const stopping = /^(?:stop|toggle)?$/.test(args.trim().toLowerCase());
      if (!stopping && this.adapter.currentStatus?.state !== 'unavailable') {
        this.notify(
          text('run.failed', {action: args.trim() || 'toggle', reason: failureReason(error)}),
          'error'
        );
      }
    }
  }

  private async dispatch(args: string): Promise<void> {
    const trimmed = args.trim();
    const action = trimmed.toLowerCase() || 'toggle';
    // `config`, `mode` and `voice` take arguments, so they match on their first word.
    const [verb] = action.split(/\s+/, 1);
    const actions = this.shell.actions;
    const own = actions && Object.hasOwn(actions, action) ? actions[action] : undefined;
    if (action === 'start') await this.start();
    else if (action === 'stop' && !this.running) this.notify(text('stop.alreadyOff'));
    else if (action === 'stop') await this.stop();
    else if (action === 'toggle') await this.toggle();
    else if (action === 'talk') this.tap();
    else if (action === 'record on' || action === 'record off')
      await this.setRecording(action === 'record on');
    else if (action === 'record') this.reportRecording();
    else if (action === 'text on' || action === 'text off')
      await this.setTypedInput(action === 'text on');
    else if (action === 'text') this.reportTypedInput();
    else if (action === 'mute') await this.toggleMuted();
    else if (action === 'unmute') await this.setMuted(false);
    else if (action === 'ptt on' || action === 'ptt off')
      await this.setPushToTalk(action === 'ptt on');
    else if (action === 'ptt') this.reportPushToTalk();
    else if (action === 'draft on' || action === 'draft off')
      await this.setDraftMode(action === 'draft on');
    else if (action === 'draft') this.reportDraftMode();
    else if (action === 'devices') await this.selectDevices();
    else if (action === 'status') await this.showStatus();
    else if (verb === 'mode') await this.setDuplexMode(action.slice(verb.length).trim());
    else if (action === 'qa' || action === 'delegation') await this.setDuplexMode(action);
    else if (verb === 'voice') await this.setVoice(trimmed.slice(verb.length).trim());
    else if (verb === 'config') await this.configure(trimmed.slice(verb.length).trim());
    else if (action === 'notify on' || action === 'notify off')
      await this.setAgentVoice(action === 'notify on');
    else if (action === 'notify') this.reportAgentVoice();
    else if (action === 'setup') await this.setup();
    else if (action === 'remember on' || action === 'remember off')
      await this.setRemember(action === 'remember on');
    else if (action === 'login' || action === 'login start')
      await this.login(action === 'login start');
    else if (action === 'logout') await this.logout();
    else if (action === 'remember') this.reportRemember();
    else if (own) await own();
    else if ((SWITCH_VERBS as readonly string[]).includes(verb))
      this.notify(
        text('switch.needsValue', {command: this.live(verb), example: this.live(`${verb} on`)}),
        'warning'
      );
    else
      this.notify(
        text('action.unknown', {
          command: this.live(),
          action: trimmed,
          usage: liveUsage(this.shell),
        }),
        'warning'
      );
  }

  /** An action as the person runs it in this host: "/live ptt off", or Codex's "$live ptt off". */
  private live(args = ''): string {
    return liveCommand(this.shell, args);
  }

  private notify(message: string, level: Level = 'info'): void {
    this.adapter.ui.notify(message, level);
  }

  // ---- Push-to-talk -------------------------------------------------------------

  /**
   * Push-to-talk applies to the running session and every later one. With a
   * talk key, holding it talks and tapping it says one thing; without one, a
   * press is a tap: it hears one utterance, and pressing again stops listening.
   */
  async setPushToTalk(enabled: boolean, quiet = false): Promise<void> {
    // A talk key is pressed at a terminal; `/live talk` is a command any session can run.
    if (enabled && this.shell.talk.key && !this.shell.interactive()) {
      this.notify(text('ptt.needsInteractive'));
      return;
    }
    this.pushToTalk = enabled;
    this.pushToTalkForNotices = false;
    await this.persistSwitches();
    this.shell.pushToTalkChanged?.(enabled);
    this.syncSwitches();
    if (!quiet) {
      this.notify(
        enabled ? text('ptt.on', {instruction: this.shell.talk.instruction}) : text('ptt.off')
      );
    }
    if (this.startPromise) await this.startPromise.catch(() => undefined);
    await this.session?.setTalkMode?.(enabled ? 'push' : 'open').catch(() => undefined);
  }

  reportPushToTalk(): void {
    const {key} = this.shell.talk;
    const command = this.live(`ptt ${this.pushToTalk ? 'off' : 'on'}`);
    this.notify(
      !this.pushToTalk
        ? text('ptt.reportOff', {command})
        : key
          ? text('ptt.reportOnKey', {key, command})
          : text('ptt.reportOn', {command})
    );
  }

  // ---- Draft mode ---------------------------------------------------------------

  /**
   * Draft mode: what the user says is put in the composer for them to check
   * and send, cleaned up by a quick model, instead of going to the agent at
   * once. Applies to the running session and every later one.
   */
  async setDraftMode(enabled: boolean, quiet = false): Promise<void> {
    this.draftMode = enabled;
    await this.persistSwitches();
    this.session?.setDraftMode?.(enabled);
    this.syncSwitches();
    // Turned on mid-session, the composer is watched from now on, so a cleared draft is dropped.
    if (enabled && this.session && !this.startPromise && !this.stopWatchingDraft) {
      this.watchDraft(this.session);
    }
    if (quiet) return;
    const {composer} = this.shell;
    this.notify(enabled ? text('draft.on', {composer}) : text('draft.off'));
  }

  reportDraftMode(): void {
    const command = this.live(`draft ${this.draftMode ? 'off' : 'on'}`);
    this.notify(text(this.draftMode ? 'draft.reportOn' : 'draft.reportOff', {command}));
  }

  /** One press without a release, as `/live talk`: with voice off and push-to-talk on, it starts voice. */
  tap(): void {
    if (!this.pushToTalk) {
      this.notify(text('tap.pttOff', {command: this.live('ptt on')}));
      return;
    }
    for (const gesture of ['down', 'tap'] as const) this.gesture(gesture);
  }

  /** A talk-key gesture; the first press with voice off starts voice and is replayed to it. */
  gesture(gesture: TalkGesture): void {
    if (this.earlyGestures) {
      this.earlyGestures.push(gesture);
      return;
    }
    if (this.session && !this.startPromise && !this.stopPromise) {
      this.session.pushToTalk?.(gesture);
      return;
    }
    if (gesture !== 'down' || this.session || this.startPromise || this.stopPromise) return;
    const early: TalkGesture[] = ['down'];
    this.earlyGestures = early;
    void this.start(this.agentVoice && this.connectOnDemand)
      .then(() => {
        if (this.earlyGestures !== early) return;
        this.earlyGestures = undefined;
        for (const queued of early) this.session?.pushToTalk?.(queued);
      })
      .catch(() => {
        // The status bar already shows why voice did not start.
        if (this.earlyGestures === early) this.earlyGestures = undefined;
      });
  }

  /** Drops gestures queued for a session that will not be started by them. */
  dropGestures(): void {
    this.earlyGestures = undefined;
  }

  // ---- Session ------------------------------------------------------------------

  async toggle(): Promise<void> {
    if (this.session || this.startPromise || this.stopPromise) await this.stop();
    else await this.start();
  }

  /**
   * `onDemand`: started because the agent had something to say or the talk
   * key was pressed while notices stand by; such a session closes once quiet.
   * Any other start keeps the session until it is stopped.
   */
  async start(onDemand = false): Promise<void> {
    await this.ready;
    if (!onDemand) this.keepSession();
    if (this.stopPromise) await this.stopPromise.catch(() => undefined);
    if (this.session || this.startPromise) return;
    this.onDemand = onDemand;
    this.startPromise = this.startInternal(this.recordingEnabled);
    try {
      await this.startPromise;
    } finally {
      this.startPromise = undefined;
      this.syncSwitches();
      // The session reported listening while it was still starting.
      this.watchIdle(this.adapter.currentStatus);
    }
    if (!onDemand && !this.startHinted) {
      this.startHinted = true;
      const {keys} = this.shell;
      this.notify(
        text('start.hint', {
          mute: keys?.mute ?? this.live('mute'),
          hangUp: keys?.toggle ?? this.live(),
          setup: this.live('setup'),
        })
      );
    }
  }

  async stop(): Promise<void> {
    if (this.startPromise) await this.startPromise.catch(() => undefined);
    if (this.stopPromise) {
      await this.stopPromise.catch(() => undefined);
      return;
    }
    const session = this.session;
    if (!session) {
      this.releaseMicrophone();
      this.adapter.clearStatus();
      return;
    }
    this.session = undefined;
    this.keepSession();
    this.syncSwitches();
    this.stopPromise = (async () => {
      try {
        this.unwatchDraft();
        this.adapter.ui.setStatus({state: 'stopping'});
        await session.stop();
      } finally {
        this.releaseMicrophone();
        this.adapter.clearUi();
        await this.finishRecording();
      }
    })();
    try {
      await this.stopPromise;
    } finally {
      this.stopPromise = undefined;
    }
  }

  /** Waits for session exports that were still being written. */
  async exportsDone(): Promise<void> {
    await Promise.all(this.pendingExports);
  }

  /** Mutes or restores the microphone while voice is on; reports through a notice. */
  async setMuted(muted: boolean): Promise<void> {
    if (this.startPromise) await this.startPromise.catch(() => undefined);
    if (this.stopPromise) await this.stopPromise.catch(() => undefined);
    const session = this.session;
    if (!session) {
      this.notify(text('mute.voiceOff'));
      return;
    }
    if (!session.setMuted) {
      this.notify(text('mute.unavailable'));
      return;
    }
    try {
      await session.setMuted(muted);
    } catch (error) {
      this.notify(
        text(muted ? 'mute.failed' : 'unmute.failed', {reason: failureReason(error)}),
        'error'
      );
    }
  }

  async toggleMuted(): Promise<void> {
    if (this.startPromise) await this.startPromise.catch(() => undefined);
    await this.setMuted(!this.session?.muted);
  }

  /** True when the listening session took the typed text and its images. */
  receiveInput(text: string, images: Array<{data: string; mimeType: string}> = []): boolean {
    const session = this.session;
    if (!session || this.startPromise || this.stopPromise) return false;
    // A draft waiting in the composer is what Enter sends, however it was edited; its images
    // follow it (the draft is only handled after this call returns, so they arrive first).
    if (session.draftPending && text.trim() && session.sendDraft?.(text)) {
      if (session.receiveUserInput) {
        for (const image of images) session.receiveUserInput({type: 'image', image});
      }
      return true;
    }
    if (!this.typedInput || !session.receiveUserInput) return false;
    // The first input tells whether this frontend reads typed input at all.
    const [first, ...rest] = [
      ...images.map(image => ({type: 'image' as const, image})),
      ...(text.trim() ? [{type: 'text' as const, text}] : []),
    ];
    if (!first || !session.receiveUserInput(first)) return false;
    for (const input of rest) session.receiveUserInput(input);
    return true;
  }

  private keepSession(): void {
    this.onDemand = false;
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  private async startInternal(record: boolean): Promise<void> {
    let startLiveSession: typeof import('@amphionlive/core').startLiveSession;
    let memoriesBeside: typeof import('@amphionlive/core').memoriesBeside;
    let recordsAudio: typeof import('@amphionlive/core').recordsAudio;
    let withVoiceLog: typeof import('@amphionlive/recording/voice-log').withVoiceLog;
    let realtime: RealtimeModule;
    let recorder: SessionRecorder | undefined;
    // Recording is on but this session's frontend cannot be recorded.
    let unrecorded = false;
    try {
      [{startLiveSession, memoriesBeside, recordsAudio}, {withVoiceLog}, realtime] =
        await Promise.all([
          import('@amphionlive/core'),
          import('@amphionlive/recording/voice-log'),
          this.realtime(),
        ]);
      if (record) recorder = await this.shell.createRecorder();
    } catch (error) {
      // Before the session host runs nothing else reports it, and a start must never fail unseen.
      this.adapter.ui.setStatus({state: 'unavailable', reason: failureReason(error)});
      throw error;
    }
    // The footer and a failure notice name the model before the session confirms it.
    this.adapter.expectFrontendModel(this.expectedModel());
    try {
      const started = await startLiveSession({
        harness: this.adapter,
        owner: this.lockToken,
        createAudioEngine: () => createAudioEngine(this.dependencies),
        createFrontend: async () =>
          realtime.selectFrontend({
            realtime: await this.voiceOverrides(),
            configPath: this.dependencies.configPath,
            createFrontendProvider: this.dependencies.createFrontendProvider,
            codex: async () => this.createProvider(await this.adapter.getCodexCredential()),
          }),
        deviceSelection: this.deviceSelection,
        observe: (audio, provider, transport) => {
          const logged = withVoiceLog(provider, item => this.adapter.recordVoiceItem(item));
          if (!recorder) return {provider: logged};
          if (!recordsAudio(transport)) {
            // Attached, it would end with "Nothing was recorded." after saying it records.
            recorder.discard();
            unrecorded = true;
            return {provider: logged};
          }
          this.recorder = recorder;
          recorder.attach(audio, logged);
          return {provider: logged, recordDir: recorder.rawDir};
        },
        abandon: () => {
          this.recorder?.discard();
          this.recorder = undefined;
        },
        options: {
          ...(this.log ? {log: this.log} : {}),
          talkMode: this.pushToTalk ? 'push' : 'open',
          draftMode: this.draftMode,
          ...(this.codexVoice ? {voice: this.codexVoice} : {}),
          memory: memoriesBeside(this.userConfigFile()),
        },
        created: session => {
          this.session = session;
          // Draft mode switched while the session was starting applies to it too.
          session.setDraftMode?.(this.draftMode);
          this.recorder?.observe(session);
        },
        onEnded: session => this.handleSessionEnded(session),
        ...(this.dependencies.createSession
          ? {createSession: this.dependencies.createSession}
          : {}),
      });
      if (started.deviceSelection) this.deviceSelection = started.deviceSelection;
      this.watchDraft(started.session);
      if (this.recorder) {
        this.notify(text('record.session', {dir: this.recorder.outDir}));
      } else if (unrecorded) {
        this.notify(text('record.unrecorded'));
      }
    } catch (error) {
      this.session = undefined;
      throw error;
    }
  }

  /** The session stopped itself and left its reason in the status bar. */
  private handleSessionEnded(session: LiveSession | undefined): void {
    if (this.session !== session) return;
    this.session = undefined;
    this.keepSession();
    this.syncSwitches();
    this.unwatchDraft();
    this.releaseMicrophone();
    void this.finishRecording();
  }

  /**
   * Watches the composer while something needs it: a frontend that reads typed
   * input learns of an unsent draft, and a draft-mode draft the user clears is
   * dropped.
   */
  private watchDraft(session: LiveSession): void {
    const receive = session.receiveUserInput?.bind(session);
    const reads = receive?.({type: 'draft', typing: false}) === true;
    if (!reads && !this.draftMode) return;
    this.stopWatchingDraft = this.adapter.watchDraft(typing => {
      if (reads && this.typedInput) receive?.({type: 'draft', typing});
      if (!typing && session.draftPending) session.discardDraft?.();
    });
  }

  private unwatchDraft(): void {
    this.stopWatchingDraft?.();
    this.stopWatchingDraft = undefined;
  }

  /** Writes the recorded session as a dataset once its audio is closed. */
  private async finishRecording(): Promise<void> {
    const recorder = this.recorder;
    if (!recorder) return;
    this.recorder = undefined;
    try {
      const {sessions, exported} = await recorder.finish();
      this.notify(
        sessions > 0
          ? text(sessions === 1 ? 'record.doneOne' : 'record.doneMany', {
              count: sessions,
              dir: recorder.outDir,
            })
          : text('record.nothing')
      );
      if (exported) {
        const pending = exported.then(
          path => this.notify(text('record.exported', {file: basename(path)})),
          error => {
            this.log?.(`session export ${recorder.id} failed: ${failureReason(error)}`);
            this.notify(
              text('record.exportFailed', {id: recorder.id, details: detailsHint()}),
              'error'
            );
          }
        );
        this.pendingExports.add(pending);
        void pending.finally(() => this.pendingExports.delete(pending));
      }
    } catch (error) {
      this.notify(
        text('record.failed', {reason: failureReason(error), dir: recorder.rawDir}),
        'error'
      );
    }
  }

  private releaseMicrophone(): void {
    microphoneLock.release(this.lockToken);
  }

  // ---- Switches -----------------------------------------------------------------

  /** Applies to sessions started after this call; a running session keeps its mode. */
  async setRecording(enabled: boolean, quiet = false): Promise<void> {
    this.recordingEnabled = enabled;
    await this.persistSwitches();
    if (quiet) return;
    const running = this.session || this.startPromise;
    this.notify(
      enabled
        ? text(running ? 'record.onNext' : 'record.on')
        : text(running && this.recorder ? 'record.offNext' : 'record.off')
    );
  }

  reportRecording(): void {
    const command = this.live(`record ${this.recordingEnabled ? 'off' : 'on'}`);
    this.notify(text(this.recordingEnabled ? 'record.reportOn' : 'record.reportOff', {command}));
  }

  /** On, typed input goes to a frontend that reads it while voice is on; off, it goes to the agent. */
  async setTypedInput(enabled: boolean, quiet = false): Promise<void> {
    this.typedInput = enabled;
    await this.persistSwitches();
    this.syncSwitches();
    if (quiet) return;
    this.notify(enabled ? text('text.on') : text('text.off'));
  }

  reportTypedInput(): void {
    const command = this.live(`text ${this.typedInput ? 'off' : 'on'}`);
    this.notify(text(this.typedInput ? 'text.reportOn' : 'text.reportOff', {command}));
  }

  /**
   * On, the coding agent reaches the user by voice. By default voice stays
   * connected, in push-to-talk, as Codex keeps its own session: what the
   * agent says is heard within a second or two. With "connect only when
   * needed", voice stands by instead and connects for each message, a few
   * seconds slower but metered only while it talks. Off leaves a running
   * session alone. `wait: false` starts voice without waiting for it.
   */
  async setAgentVoice(
    enabled: boolean,
    {quiet = false, wait = true}: {quiet?: boolean; wait?: boolean} = {}
  ): Promise<void> {
    this.agentVoice = enabled;
    await this.persistSwitches();
    let pushToTalkChanged = false;
    if (enabled && !this.pushToTalk && this.shell.interactive()) {
      await this.setPushToTalk(true, true);
      this.pushToTalkForNotices = pushToTalkChanged = true;
    } else if (!enabled && this.pushToTalkForNotices && this.pushToTalk) {
      // The user did not ask for push-to-talk; notices did, and they are off now.
      await this.setPushToTalk(false, true);
      pushToTalkChanged = true;
    }
    this.syncSwitches();
    const starting = enabled && !this.connectOnDemand && !this.session && !this.startPromise;
    if (!quiet) {
      const talk = !this.pushToTalk
        ? ''
        : text(pushToTalkChanged ? 'notify.pttTurnedOn' : 'notify.talkHint', {
            hint: this.shell.talk.hint,
          });
      this.notify(
        !enabled
          ? text('notify.off') + (pushToTalkChanged ? text('notify.pttOffAgain') : '')
          : (this.connectOnDemand
              ? text('notify.onDemand', {seconds: this.idleMs() / 1000})
              : text('notify.on')) + talk
      );
    }
    if (!starting) return;
    const started = this.start().catch(() => undefined);
    if (wait) await started;
  }

  reportAgentVoice(): void {
    this.notify(
      this.agentVoice
        ? text(this.connectOnDemand ? 'notify.reportOnDemand' : 'notify.reportOn', {
            command: this.live('notify off'),
          })
        : text('notify.reportOff', {command: this.live('notify on')})
    );
  }

  /**
   * "Connect only when needed": voice stands by between messages instead of
   * staying connected. Applies from the next session; a running one turns into
   * the new kind.
   */
  async setConnectOnDemand(enabled: boolean): Promise<void> {
    this.connectOnDemand = enabled;
    await this.persistSwitches();
    if (!this.session) return;
    if (enabled && this.agentVoice) {
      this.onDemand = true;
      this.watchIdle(this.adapter.currentStatus);
    } else {
      this.keepSession();
    }
  }

  private idleMs(): number {
    return this.dependencies.onDemandIdleMs ?? ON_DEMAND_IDLE_MS;
  }

  /** `/live setup`: every switch in one list; each change applies at once. */
  async setup(): Promise<void> {
    if (!this.shell.interactive()) {
      this.notify(text('setup.needsInteractive'));
      return;
    }
    const picked = await this.shell.setup(
      setupRows(this.switches, this.shell),
      setupActions(),
      setupHint(),
      (id, enabled) => this.applySetupSwitch(id, enabled)
    );
    if (picked === 'devices') await this.selectDevices();
    else if (picked === 'voice') await this.setVoice('');
    else if (picked === 'config') await this.configure('');
    else if (picked === 'account') await this.account();
    else if (picked === 'developer') await this.developerOptions();
  }

  /** `/live setup` → AmphionLive account: sign in or out. */
  private async account(): Promise<void> {
    const index = await this.shell.select(text('account.title'), [
      text('account.login'),
      text('account.logout'),
    ]);
    if (index === 0) await this.login();
    else if (index === 1) await this.logout();
  }

  /** `/live setup` → Developer options: what only the lab and its users need. */
  private async developerOptions(): Promise<void> {
    const index = await this.shell.select(text('developer.title'), [
      text('developer.record', {
        state: text(this.recordingEnabled ? 'state.on' : 'state.off'),
      }),
      text('developer.export'),
      text('developer.mode'),
      text('developer.status'),
    ]);
    if (index === 0) await this.setRecording(!this.recordingEnabled);
    else if (index === 1) await this.shell.actions!.export!();
    else if (index === 2) await this.setDuplexMode('');
    else if (index === 3) await this.showStatus();
  }

  /** One `/live setup` switch changed. Changes apply one at a time, in order. */
  applySetupSwitch(id: string, enabled: boolean): Promise<void> {
    this.applying = this.applying
      .then(async () => {
        if (id === 'ptt') await this.setPushToTalk(enabled, true);
        else if (id === 'draft') await this.setDraftMode(enabled, true);
        // Connecting must not hold the list open.
        else if (id === 'notify') await this.setAgentVoice(enabled, {quiet: true, wait: false});
        else if (id === 'ondemand') await this.setConnectOnDemand(enabled);
        else if (id === 'text') await this.setTypedInput(enabled, true);
        else if (id === 'record') await this.setRecording(enabled, true);
        else if (id === 'remember') await this.setRemember(enabled, true);
      })
      .catch(() => undefined);
    return this.applying;
  }

  /**
   * On, the `/live` switches keep their values across restarts, in the user's
   * config file; off, they reset to their defaults when the host restarts.
   */
  async setRemember(enabled: boolean, quiet = false): Promise<void> {
    const path = this.userConfigFile();
    try {
      this.saveSwitches(enabled ? this.currentSwitches() : undefined);
    } catch (error) {
      this.notify(`AmphionLive · ${failureReason(error)}`, 'warning');
      return;
    }
    this.rememberSwitches = enabled;
    this.syncSwitches();
    if (quiet) return;
    const {product} = this.shell;
    this.notify(enabled ? text('remember.on', {product, path}) : text('remember.off', {product}));
  }

  reportRemember(): void {
    const {product} = this.shell;
    this.notify(
      this.rememberSwitches
        ? text('remember.reportOn', {
            product,
            path: this.userConfigFile(),
            command: this.live('remember off'),
          })
        : text('remember.reportOff', {product, command: this.live('remember on')})
    );
  }

  /**
   * Applies what an earlier run left in the user's config: the switches it
   * remembered, and the model that cleans drafts up. A broken file leaves the
   * defaults.
   */
  private async restoreSwitches(): Promise<void> {
    try {
      const config = readUserConfig(this.userConfigFile());
      if (config.draft?.model) this.adapter.completionModel = config.draft.model;
      const {switches} = config;
      if (!switches?.remember) return;
      this.rememberSwitches = true;
      this.agentVoice = switches.notify ?? this.agentVoice;
      this.pushToTalk = switches.ptt ?? this.pushToTalk;
      this.draftMode = switches.draft ?? this.draftMode;
      this.typedInput = switches.text ?? this.typedInput;
      this.recordingEnabled = switches.record ?? this.recordingEnabled;
      this.connectOnDemand = switches.ondemand ?? this.connectOnDemand;
    } catch (error) {
      // Hosts show plugin errors next to the editor; a bad file must not.
      this.log?.(`reading remembered switches failed: ${failureReason(error)}`);
    }
  }

  private currentSwitches(): AmphionLiveSwitches {
    return {
      remember: true,
      notify: this.agentVoice,
      ptt: this.pushToTalk,
      draft: this.draftMode,
      text: this.typedInput,
      record: this.recordingEnabled,
      ondemand: this.connectOnDemand,
    };
  }

  /** Keeps a changed switch when switches are remembered; a failed write says so. */
  private async persistSwitches(): Promise<void> {
    if (!this.rememberSwitches) return;
    try {
      this.saveSwitches(this.currentSwitches());
    } catch (error) {
      this.notify(text('persist.failed', {reason: failureReason(error)}), 'warning');
    }
  }

  /** Writes the switches into the user's config, leaving its other sections alone. */
  private saveSwitches(switches: AmphionLiveSwitches | undefined): void {
    saveRememberedSwitches(this.userConfigFile(), switches);
  }

  /** The user's own config file: remembered switches live here, saved memories beside it. */
  private userConfigFile(): string {
    return this.dependencies.configPath ?? userConfigPath();
  }

  // ---- Account sign-in ------------------------------------------------------------

  /**
   * The front-end settings for a voice start. When the AmphionLive front end on a server has no key set and this
   * computer is signed in to that server (/live login), the account's access token goes in as the key.
   */
  private async voiceOverrides(): Promise<Partial<RealtimeApiOptions> | undefined> {
    const overrides = this.realtimeOverrides();
    const frontend = this.configuredFrontend();
    if (
      !frontend?.websocketUrl ||
      frontend.apiKey?.trim() ||
      !AMPHIONLIVE_FRONTENDS.includes(frontend.provider ?? '')
    )
      return overrides;
    const {AccountError, accountAccessToken, gatewayOrigin} = await import('@amphionlive/core');
    try {
      const token = await accountAccessToken(this.userConfigFile(), frontend.websocketUrl);
      return token ? {...overrides, apiKey: token} : overrides;
    } catch (error) {
      if (error instanceof AccountError && error.code === 'signed_out') {
        throw new Error(
          text('login.ended', {
            server: gatewayOrigin(frontend.websocketUrl),
            command: this.live('login'),
          })
        );
      }
      throw error;
    }
  }

  /**
   * /live login: signs this computer in to the account of the server its AmphionLive front end runs on (RFC 8628).
   * It shows the code and opens the page to approve it, then waits in the background; the AmphionLive page on this
   * computer approves a waiting code by itself (it reads login-pending.json). `startAfter`: voice comes on once
   * signed in (a Pi launched from that page to sign in and talk).
   */
  private async login(startAfter = false): Promise<void> {
    const frontend = this.configuredFrontend();
    if (!frontend?.websocketUrl || !AMPHIONLIVE_FRONTENDS.includes(frontend.provider ?? '')) {
      this.notify(text('login.noServer', {command: this.live('config')}), 'warning');
      return;
    }
    if (this.loginCode) {
      this.notify(text('login.busy', {code: this.loginCode}));
      return;
    }
    const core = await import('@amphionlive/core');
    const origin = core.gatewayOrigin(frontend.websocketUrl);
    const config = this.userConfigFile();
    const grant = await core.startDeviceLogin(origin, `${this.shell.product} · ${hostname()}`);
    const link = grant.verification_uri_complete ?? grant.verification_uri;
    const pending = core.pendingLoginPath(config);
    await core.writePendingLogin(pending, {
      server: origin,
      user_code: grant.user_code,
      verification_uri: link,
      client_name: this.shell.product,
      expires: Date.now() + grant.expires_in * 1000,
      pid: process.pid,
    });
    // Launched by the page to sign in, the page approves the code; otherwise the approval page opens.
    const byPage = amphionLiveEnv('AMPHIONLIVE_LOGIN_BROWSER') === '0';
    if (!byPage) openInBrowser(link);
    this.notify(text(byPage ? 'login.page' : 'login.open', {code: grant.user_code, link}));
    this.loginCode = grant.user_code;
    void core
      .waitForApproval(origin, grant)
      .then(async tokens => {
        await core.saveAccount(core.accountPath(config), {
          server: origin,
          refresh_token: tokens.refresh_token,
          ...(tokens.user ? {user: tokens.user} : {}),
          saved: Date.now(),
        });
        this.notify(
          text('login.done', {
            server: origin,
            name: tokens.user?.display_name ?? tokens.user?.id ?? '—',
          })
        );
        if (startAfter && !this.running) await this.start();
      })
      .catch(error => {
        const code = error instanceof core.AccountError ? error.code : '';
        if (code === 'access_denied') this.notify(text('login.denied'), 'warning');
        else if (code === 'expired_token')
          this.notify(text('login.expired', {command: this.live('login')}), 'warning');
        else this.notify(text('login.failed', {reason: failureReason(error)}), 'error');
      })
      .finally(() => {
        this.loginCode = undefined;
        void core.clearPendingLogin(pending);
      });
  }

  /** /live logout: the server forgets this computer's sign-in and account.json goes. */
  private async logout(): Promise<void> {
    const {signOut} = await import('@amphionlive/core');
    const account = await signOut(this.userConfigFile());
    this.notify(account ? text('logout.done', {server: account.server}) : text('logout.none'));
  }

  // ---- Agent notices ------------------------------------------------------------

  /** Connects voice to say what the agent asked for; it disconnects again once quiet. */
  private speakOnDemand(kind: AgentMessageKind, text: string): void {
    this.unheard.push({kind, text});
    this.connecting ??= this.connectToSpeak().finally(() => {
      this.connecting = undefined;
    });
  }

  private async connectToSpeak(): Promise<void> {
    try {
      if (this.startPromise) await this.startPromise;
      else await this.start(this.connectOnDemand);
    } catch {
      // The failure is already on screen; the messages follow below.
    }
    const messages = this.unheard.splice(0);
    if (!this.session) {
      // Never lose what the agent wanted said: show it instead.
      for (const message of messages) {
        this.notify(text('unheard', {text: message.text}), 'warning');
      }
      return;
    }
    for (const message of messages) this.adapter.sayToUser(message.kind, message.text);
  }

  /**
   * A session voice opened on demand closes after a quiet spell: nobody talks,
   * the voice is silent, and no voice task or approval waits.
   */
  private watchIdle(status: LiveStatus | undefined): void {
    const idle =
      this.onDemand &&
      this.session !== undefined &&
      !this.startPromise &&
      !this.stopPromise &&
      status?.state === 'listening' &&
      !status.working &&
      (status.talk ?? 'idle') === 'idle';
    if (!idle) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
      return;
    }
    if (this.idleTimer) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      if (this.onDemand) void this.stop().catch(() => undefined);
    }, this.idleMs());
    this.idleTimer.unref?.();
  }

  /**
   * Wires the adapter for the switches as they stand, and tells the host, which
   * offers the agent the say tool while notices are on. A host calls it again
   * when its agent session restarts and the tool set with it.
   */
  syncSwitches(): void {
    this.adapter.reportTypedRuns = this.agentVoice;
    this.adapter.onUnheard = this.agentVoice
      ? (kind, text) => this.speakOnDemand(kind, text)
      : undefined;
    this.adapter.onStatus = status => this.watchIdle(status);
    // With voice off, notices still connect it when the agent has something to say.
    this.adapter.setStandby(this.agentVoice, this.pushToTalk);
    try {
      this.shell.switchesChanged(this.switches);
    } catch (error) {
      this.log?.(`applying the switches failed: ${failureReason(error)}`);
    }
  }

  // ---- Frontend configuration ---------------------------------------------------

  /** The registry with every frontend registered, the lab's included. */
  private async realtime(): Promise<RealtimeModule> {
    if (!this.realtimeModule) {
      const [realtime, lab] = await Promise.all([
        import('@amphionlive/provider-realtime'),
        import('@amphionlive/provider-amphionlive1'),
      ]);
      lab.registerLabFrontends();
      this.realtimeModule = realtime;
    }
    return this.realtimeModule;
  }

  /** The selected voice overrides the host and file defaults. */
  private realtimeOverrides(): Partial<RealtimeApiOptions> | undefined {
    if (!this.voiceOverride) return this.dependencies.realtime;
    return {...this.dependencies.realtime, voice: this.voiceOverride};
  }

  private frontendConfigured(): boolean {
    return frontendConfigured(this.dependencies);
  }

  /** The frontend this host would build now, or undefined when none is configured or it is invalid. */
  private configuredFrontend(): ResolvedFrontendOptions | undefined {
    try {
      return this.frontendConfigured()
        ? resolveRealtimeOptions(this.realtimeOverrides(), false, this.dependencies.configPath)
        : undefined;
    } catch {
      return undefined;
    }
  }

  /** The voice model the next session will use; undefined when the configuration is invalid. */
  private expectedModel(): string | undefined {
    try {
      if (!this.frontendConfigured()) return CODEX_VOICE_MODEL;
      return this.configuredFrontend()?.model;
    } catch {
      return undefined;
    }
  }

  /** Reports the configured frontend without opening a microphone or a session. */
  async showStatus(): Promise<void> {
    let realtime: ResolvedFrontendOptions | undefined;
    try {
      if (!this.frontendConfigured()) {
        this.notify(text('status.codex', {model: CODEX_VOICE_MODEL}));
        return;
      }
      realtime = resolveRealtimeOptions(
        this.realtimeOverrides(),
        false,
        this.dependencies.configPath
      );
    } catch (error) {
      this.notify(text('status.invalid', {reason: failureReason(error)}), 'warning');
      return;
    }
    const registry = await this.realtime();
    const name = realtime.provider ?? 'openai-realtime';
    const frontend = registry.listFrontends().includes(name)
      ? registry.createFrontend(name, realtime)
      : undefined;
    const setup = frontend?.configure?.();
    const endpoint = realtime.websocketUrl ?? realtime.baseUrl ?? text('status.defaultEndpoint');
    const state = text(
      frontend?.frontend.implemented === false ? 'status.reserved' : 'status.configured'
    );
    const protocol = AMPHIONLIVE_FRONTENDS.includes(name)
      ? ''
      : ` · ${realtime.protocol ?? 'openai-realtime'}`;
    this.notify(
      `AmphionLive · ${name} (${state})${protocol}` +
        `${setup ? ` · ${setup.transportMode}` : ''} · ${endpoint}`
    );
  }

  /**
   * Reads and edits the realtime frontend configuration.
   *
   * A bare `/live config` shows the active settings and offers to edit one; a
   * field name edits it through a dialog, and `field value` without one. Only
   * the frontend section is touched, so the backend and audio sections of an
   * existing file survive.
   */
  async configure(args: string): Promise<void> {
    if (this.session || this.startPromise || this.stopPromise) {
      this.notify(text('config.stopFirst'), 'warning');
      return;
    }
    const path = this.dependencies.configPath ?? amphionLiveConfigPath() ?? recommendedConfigPath();
    let config: AmphionLiveConfig;
    try {
      // A first run has no file yet; the first edit creates it.
      config = existsSync(path) ? loadAmphionLiveConfig(path) : {};
    } catch (error) {
      this.notify(`AmphionLive · ${failureReason(error)}`, 'warning');
      return;
    }
    config.frontend ??= {...DEFAULT_VOICE_FRONTEND};
    if (!args) {
      this.showConfiguration(config, path);
      if (this.shell.interactive()) await this.editField(config, path);
      return;
    }
    const [field, ...rest] = args.split(/\s+/);
    const value = rest.join(' ').trim();
    if (value && field.toLowerCase() === 'apikey') {
      // A key typed after the command stays in the input history and the session log.
      this.notify(text('config.apiKeyInline', {command: this.live('config apiKey')}), 'warning');
      return;
    }
    if (value) {
      await this.writeField(config, path, field, value);
      return;
    }
    await this.editField(config, path, field);
  }

  private showConfiguration(config: AmphionLiveConfig, path: string): void {
    const frontend = config.frontend ?? {};
    const keyName = canonicalEnvName(frontend.apiKeyEnv ?? 'AMPHIONLIVE_REALTIME_API_KEY');
    const key = amphionLiveEnv(keyName, frontendEnvironment(path));
    const fallback = text('config.default');
    const lines = [
      `model ${frontend.model ?? frontend.provider ?? fallback}`,
      `voice ${frontend.voice ?? fallback}`,
      `protocol ${frontend.protocol ?? (AMPHIONLIVE_FRONTENDS.includes(frontend.provider ?? '') ? 'duplex-websocket' : 'openai-realtime')}`,
      `url ${frontend.websocketUrl ?? frontend.baseUrl ?? fallback}`,
      `key ${key ? text('config.keySet', {env: keyName}) : text('config.keyMissing')}`,
    ];
    this.notify(`AmphionLive · ${path}\n\n${lines.join('\n')}`);
  }

  private async editField(
    config: AmphionLiveConfig,
    path: string,
    preselected?: string
  ): Promise<void> {
    let field = findConfigField(preselected);
    if (preselected && !field) {
      this.notify(text('config.unknown', {name: preselected}), 'warning');
      return;
    }
    if (!field) {
      const index = await this.shell.select(
        text('config.selectTitle'),
        CONFIG_FIELDS.map(candidate => candidate.label)
      );
      field = CONFIG_FIELDS[index];
    }
    if (!field) return;
    const current = String(
      (config.frontend ?? {})[field.key as keyof AmphionLiveFrontendConfig] ?? ''
    );
    const value = await this.shell.input(field.title, {
      ...(field.key === 'apiKey' ? {} : {value: current}),
      ...(field.placeholder ? {placeholder: field.placeholder} : {}),
    });
    if (value === null) return;
    await this.writeField(config, path, field.key, value.trim(), field);
  }

  private async writeField(
    config: AmphionLiveConfig,
    path: string,
    key: string,
    value: string,
    field: ConfigField | undefined = findConfigField(key)
  ): Promise<void> {
    if (!field) {
      this.notify(text('config.unknown', {name: key}), 'warning');
      return;
    }
    if (field.key === 'apiKey') {
      const name = canonicalEnvName(config.frontend?.apiKeyEnv ?? 'AMPHIONLIVE_REALTIME_API_KEY');
      try {
        setEnvVariable(join(dirname(path), '.env'), name, value);
      } catch (error) {
        this.notify(`AmphionLive · ${failureReason(error)}`, 'warning');
        return;
      }
      process.env[name] = value;
      this.notify(text('config.keySaved', {name, path: join(dirname(path), '.env')}));
      return;
    }
    const previous = config.frontend;
    config.frontend = {...config.frontend, [field.key]: value};
    try {
      saveAmphionLiveConfig(config, path);
    } catch (error) {
      config.frontend = previous;
      this.notify(`AmphionLive · ${failureReason(error)}`, 'warning');
      return;
    }
    this.notify(`AmphionLive · ${field.key} = ${value}`);
    if (
      isProjectConfigPath(path) &&
      !projectConfigTrusted() &&
      projectEndpointFields(config).length
    ) {
      this.notify(text('config.projectRefused', {key: field.key}), 'warning');
      return;
    }
    await this.showStatus();
  }

  /** A new voice session in the current settings: the running one ends, or voice turns on. */
  private async restartVoice(): Promise<void> {
    await this.stop();
    await this.start();
  }

  /**
   * `/live voice <name>` speaks with another voice; a bare `/live voice` picks one from a list
   * (the ChatGPT voice login's voices, or AmphionLive-1.0's reference voices). Either way voice
   * restarts as a new session. The file keeps its voice (`/live config voice` changes it).
   */
  async setVoice(name: string): Promise<void> {
    if (!this.frontendConfigured()) {
      await this.setCodexVoice(name);
      return;
    }
    const realtime = this.configuredFrontend();
    if (!realtime) {
      this.notify(text('voice.invalidConfig', {config: this.live('config')}), 'warning');
      return;
    }
    const isAmphionLive = AMPHIONLIVE_FRONTENDS.includes(realtime.provider ?? '');
    const choices = isAmphionLive
      ? text('voice.choices', {list: AMPHIONLIVE_VOICES.join(', ')})
      : '';
    if (!name) {
      if (!isAmphionLive || !this.shell.interactive()) {
        this.notify(text('voice.show', {voice: realtime.voice, choices}));
        return;
      }
      const index = await this.shell.select(
        text('voice.selectTitle'),
        AMPHIONLIVE_VOICES.map(voice =>
          voice === realtime.voice ? text('option.current', {name: voice}) : voice
        )
      );
      if (index < 0) return;
      name = AMPHIONLIVE_VOICES[index];
    }
    // The AmphionLive-1.0 server names its reference voices in lowercase.
    if (isAmphionLive) name = name.toLowerCase();
    if (isAmphionLive && !AMPHIONLIVE_VOICES.includes(name)) {
      this.notify(text('voice.unknown', {name, choices}), 'warning');
      return;
    }
    this.voiceOverride = name;
    await this.restartVoice();
    this.notify(text('voice.changed', {name}));
  }

  /** The ChatGPT voice login's voices, which `gpt-live-1-codex` takes at session start. */
  private async setCodexVoice(name: string): Promise<void> {
    const {AMPHIONLIVE_VOICES} = await import('@amphionlive/core');
    const voices: readonly string[] = AMPHIONLIVE_VOICES;
    const current = this.codexVoice ?? 'cove';
    const choices = text('voice.choices', {list: voices.join(', ')});
    if (!name) {
      if (!this.shell.interactive()) {
        this.notify(text('voice.show', {voice: current, choices}));
        return;
      }
      const index = await this.shell.select(
        text('voice.selectTitle'),
        voices.map(voice => (voice === current ? text('option.current', {name: voice}) : voice))
      );
      if (index < 0) return;
      name = voices[index];
    }
    name = name.toLowerCase();
    if (!voices.includes(name)) {
      this.notify(text('voice.unknownCodex', {name, choices}), 'warning');
      return;
    }
    this.codexVoice = name;
    await this.restartVoice();
    this.notify(text('voice.changed', {name}));
  }

  /** Report delegation mode and direct Q&A requests to the web client. */
  async setDuplexMode(mode: string): Promise<void> {
    const provider = this.configuredFrontend()?.provider;
    if (!provider || !AMPHIONLIVE_FRONTENDS.includes(provider)) {
      this.notify(
        text('mode.otherProvider', {
          command: this.live('mode'),
          provider: provider ?? text('mode.codexLogin'),
        }),
        'warning'
      );
      return;
    }
    // A coding host always delegates: its voice is for directing the agent. Voice Q&A is the web page's.
    if (mode === 'qa') {
      this.notify(text('mode.alwaysDelegation'), 'warning');
      return;
    }
    if (mode && mode !== 'delegation') {
      this.notify(text('mode.unknown', {mode}), 'warning');
      return;
    }
    this.notify(text('mode.show', {mode: 'delegation'}));
  }

  // ---- Devices --------------------------------------------------------------------

  async selectDevices(): Promise<void> {
    if (this.session || this.startPromise || this.stopPromise) {
      this.notify(text('devices.stopFirst', {command: this.live('stop')}));
      return;
    }
    if (!this.shell.interactive()) {
      this.notify(text('devices.needsInteractive'));
      return;
    }
    this.adapter.ui.setStatus({state: 'devices'});
    let audio: AudioEngine | undefined;
    try {
      audio = await createAudioEngine(this.dependencies);
      const [inputs, outputs] = await Promise.all([
        audio.listDevices('input'),
        audio.listDevices('output'),
      ]);
      const inputDeviceId = await this.selectDevice(text('devices.microphone'), inputs);
      if (inputDeviceId === null) return;
      const outputDeviceId = await this.selectDevice(text('devices.speaker'), outputs);
      if (outputDeviceId === null) return;
      this.deviceSelection = {inputDeviceId, outputDeviceId};
      const name = (devices: AudioDevice[], id: string | undefined) =>
        devices.find(device => device.id === id)?.name ?? text('devices.defaultName');
      this.notify(
        text('devices.chosen', {
          microphone: name(inputs, inputDeviceId),
          speaker: name(outputs, outputDeviceId),
          product: this.shell.product,
        })
      );
    } catch (error) {
      this.notify(text('devices.failed', {reason: failureReason(error)}), 'warning');
    } finally {
      await audio?.close().catch(() => undefined);
      this.adapter.clearStatus();
    }
  }

  private async selectDevice(
    title: string,
    devices: AudioDevice[]
  ): Promise<string | undefined | null> {
    const index = await this.shell.select(title, [
      text('devices.default'),
      ...devices.map(
        (device, at) =>
          `${at + 1}. ${device.name}${loopback(device) ? text('devices.loopback') : ''}`
      ),
    ]);
    if (index < 0) return null;
    return index === 0 ? undefined : devices[index - 1]?.id;
  }

  private createProvider(credential: CodexCredential): Promise<RealtimeProvider> {
    return createCodexProvider(this.dependencies, credential, this.log);
  }
}

/** A PulseAudio monitor: it records what an output plays, so voice would hear itself. */
function loopback(device: AudioDevice): boolean {
  return device.id.endsWith('.monitor') || /^monitor of /i.test(device.name);
}
