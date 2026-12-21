/** Owns one voice session lifecycle: transports, microphone lock, start/stop. */
import {amphionLiveEnv} from '@amphionlive/core/local-config';
import {spawn} from 'node:child_process';
import {hostname} from 'node:os';
import type {
  AudioDevice,
  AudioEngine,
  CodexCredential,
  DeviceSelection,
  HarnessAdapter,
  OrchestratorOptions,
  RealtimeProvider,
  TalkGesture,
  TalkMode,
} from '@amphionlive/core';
import {
  createCodexProvider,
  diagnosticLog,
  rememberedSwitches,
  saveRememberedSwitches,
} from '@amphionlive/controller';
import type {Context} from '@deepseek-ai/cordis';
import {DshHarnessAdapter} from './adapter.js';
import type {DshAgent, DshCommandResult, DshCommandRuntime, DshUserQuestions} from './dsh-types.js';
import type {LiveSession} from '@amphionlive/core';
import {failureReason, microphoneLock} from '@amphionlive/core/host-support';
import {withVoiceLog} from '@amphionlive/recording/voice-log';
import type {RealtimeApiOptions} from '@amphionlive/provider-realtime';
import {
  frontendConfigured,
  resolveRealtimeOptions,
  uiLanguage,
  userConfigPath,
  type AmphionLiveSwitches,
  type ResolvedFrontendOptions,
} from '@amphionlive/provider-realtime/config';
import {AmphionLiveExportJournal} from './export-log.js';
import {runDshExport} from './export-command.js';
import {freezeDshSession} from './session-log.js';
import {accountText, rememberText} from './messages.js';
import {noticeNote, publishAmphionLiveNote} from './notes.js';
import {deviceLabels, selectDevices, selectVoice} from './devices.js';
import {DesktopCommandRefused} from './desktop-refused.js';
import {DshLiveRecorder} from './recording.js';
import {foldAmphionLiveHistory} from './voice-history.js';
import {AmphionLiveVoiceRuntime} from './voice-runtime.js';
import type {
  AmphionLiveConfigPatch,
  AmphionLiveConfigSnapshot,
  AmphionLiveInviteRequest,
  AmphionLiveInviteResult,
  AmphionLiveLoginStartResult,
  AmphionLiveProbeResult,
  AmphionLiveTextInput,
  AmphionLiveUiMode,
} from './voice-protocol.js';
import {
  findEditableConfigField,
  findVoicePreset,
  formatVoiceConfigSummary,
  probeVoiceFrontend,
  readVoiceConfigSnapshot,
  redeemAmphionLiveInvite,
  saveVoiceConfigPatch,
  VOICE_MODEL_PRESETS,
  voicesForFrontend,
} from './voice-config.js';
import type {DesktopVoicePet} from './desktop.js';

export interface AmphionLiveDshDependencies {
  createAudioEngine?: () => AudioEngine;
  createProvider?: (credential: CodexCredential) => RealtimeProvider;
  /** Builds the configured voice frontend; production uses the frontend registry. */
  createFrontendProvider?: (config: RealtimeApiOptions) => RealtimeProvider;
  /** Frontend settings that win over the AmphionLive configuration file. */
  realtime?: Partial<RealtimeApiOptions>;
  /**
   * The AmphionLive configuration file; defaults to AMPHIONLIVE_CONFIG, ./.amphionlive.json, then
   * ~/.config/amphionlive/config.json. Remembered switches use it, else the user's own file.
   */
  configPath?: string;
  createSession?: (
    harness: HarnessAdapter,
    provider: RealtimeProvider,
    audio: AudioEngine,
    options: OrchestratorOptions
  ) => LiveSession;
  /** Where recording (`/live record on`) writes datasets. Defaults to AMPHIONLIVE_RECORD_DIR or $DSH_HOME (else ~/.dsh)/amphionlive-recordings. */
  recordDir?: string;
  /** Where `/live export` writes sessions. Defaults to $DSH_HOME (else ~/.dsh)/amphionlive-exports. */
  exportDir?: string;
  /** Injectable fetch implementation for invite redemption and server probes in tests. */
  fetchImpl?: typeof fetch;
}

interface TalkOperation {
  readonly agent: DshAgent;
  readonly token: string;
  readonly generation: number;
  intent: TalkGesture;
}

class StartCancelled extends Error {}

/** Said when recording is on but the session's voice frontend cannot be recorded. */
const UNRECORDED_NOTICE =
  'This voice session is not recorded: only a WebRTC voice frontend (the ChatGPT voice login, or openai-realtime over WebRTC) records audio. Recording stays on for later sessions.';

/** What a voice action says; `refused`: it did nothing, and the text says why. */
interface Outcome {
  readonly text: string;
  readonly refused?: true;
}

function refused(text: string): Outcome {
  return {text, refused: true};
}

/** The AmphionLive frontends a server account (/live login) signs in to, as in the other hosts. */
const AMPHIONLIVE_FRONTENDS = ['amphionlive-1', 'amphionlive-1-qa'];
/** A pet that ran this long before exiting restarts after the first, shortest wait again. */
export const DESKTOP_STABLE_MS = 60_000;

/** Opens a link in the default browser, quietly: where there is none the notice still shows it. */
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

/** Start/stop/toggle/devices against the agent that invoked /live. */
export class AmphionLiveController {
  private readonly ctx: Context;
  /** The shared realtime voice source; the plugin service and client read it. */
  readonly runtime: AmphionLiveVoiceRuntime;
  private readonly lockToken = Symbol('amphionlive-microphone-owner');
  private adapter: DshHarnessAdapter | undefined;
  private agent: DshAgent | undefined;
  private session: LiveSession | undefined;
  private voiceSessionId: string | undefined;
  private agentDisposedListener: (() => void) | undefined;
  private startPromise: Promise<void> | undefined;
  private stopPromise: Promise<void> | undefined;
  private deviceSelection: DeviceSelection | undefined;
  private voice: string | undefined;
  private recorder: DshLiveRecorder | undefined;
  /**
   * The voice session recording was asked for but cannot record: its frontend sends audio
   * over raw PCM (AmphionLive-1.0, a WebSocket transport), and the audio engine records only
   * the WebRTC path on real devices.
   */
  private unrecordedVoiceSession: string | undefined;
  private recordingEnabled = false;
  private talkMode: TalkMode = 'open';
  /** `/live remember on`: ptt, text, record and the mode survive a restart. */
  private rememberSwitches = false;
  private startGeneration = 0;
  private talkOperation: TalkOperation | undefined;
  private readonly retiredTalkTokens = new Set<string>();
  private readonly exportJournal: AmphionLiveExportJournal;
  private readonly pendingExports = new Set<Promise<void>>();
  private exportLoggingInstalled = false;
  private desktop: DesktopVoicePet | undefined;
  private desktopAgent: DshAgent | undefined;
  /** The conversation the client watches last; the pet returns to it when voice ends. */
  private watchedAgent: DshAgent | undefined;
  private desktopStarting: Promise<void> | undefined;
  private desktopRetry: ReturnType<typeof setTimeout> | undefined;
  private desktopFailures = 0;
  /** When the running pet became ready; a pet that exits soon after keeps the backoff growing. */
  private desktopReadyAt: number | undefined;
  /** The code and verification URL a /live login is waiting to have approved. */
  private loginPending: {code: string; url: string} | undefined;
  private disposed = false;
  /** Bumped by each conversation switch, so only the newest one restarts voice. */
  private followGeneration = 0;

  constructor(
    ctx: Context,
    private readonly dependencies: AmphionLiveDshDependencies,
    runtime?: AmphionLiveVoiceRuntime
  ) {
    this.ctx = ctx;
    this.runtime = runtime ?? new AmphionLiveVoiceRuntime(ctx);
    this.exportJournal = new AmphionLiveExportJournal(ctx, diagnosticLog);
    this.restoreSwitches();
  }

  installExportLogging(): void {
    if (this.exportLoggingInstalled) return;
    this.exportLoggingInstalled = true;
    this.exportJournal.install();
  }

  async exportSession(
    agent: DshAgent,
    target: string,
    signal: AbortSignal
  ): Promise<DshCommandResult> {
    if (agent.session.id === this.agent?.session.id) await this.adapter?.flushNotes();
    return runDshExport(this.ctx, agent, target, signal, {
      outDir: this.dependencies.exportDir,
      journal: this.exportJournal,
      notify: (message, level) => this.notifyExport(agent, message, level),
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    clearTimeout(this.desktopRetry);
    // Closing first ends a runtime download the startup would otherwise wait out.
    const desktop = this.desktop;
    const closing = desktop?.dispose();
    // A failed startup is reported to its caller; it must not skip voice teardown.
    await Promise.allSettled([this.desktopStarting, closing]);
    if (this.desktop !== desktop) await this.desktop?.dispose();
    this.desktop = undefined;
    this.runtime.setDesktopConnected(false);
    try {
      await this.stop();
    } finally {
      try {
        while (this.pendingExports.size) await Promise.all([...this.pendingExports]);
      } finally {
        await this.exportJournal.dispose();
      }
    }
  }

  get running(): boolean {
    return this.session !== undefined || this.startPromise !== undefined;
  }

  async toggle(agent: DshAgent): Promise<string> {
    if (this.session || this.startPromise || this.stopPromise) {
      const elsewhere = this.agent !== undefined && this.agent.id !== agent.id;
      await this.stop();
      return elsewhere
        ? 'AmphionLive voice stopped in another conversation. Run /live again to start it here.'
        : 'AmphionLive voice stopped.';
    }
    return await this.start(agent);
  }

  /** Offer text only to the same live call that the composer submitted it to. */
  receiveInput(agent: DshAgent, {voiceSessionId, text}: AmphionLiveTextInput): boolean {
    if (
      !this.runtime.typedInput ||
      this.agent?.id !== agent.id ||
      this.voiceSessionId !== voiceSessionId ||
      this.startPromise ||
      this.stopPromise ||
      !text.trim() ||
      text.trimStart().startsWith('/')
    )
      return false;
    return this.session?.receiveUserInput?.({type: 'text', text}) ?? false;
  }

  async textSetting(agent: DshAgent, enabled?: boolean): Promise<string> {
    if (enabled !== undefined) {
      this.runtime.setTypedInput(enabled);
      await this.persistSwitches(agent);
    }
    return this.recordingNotice(
      agent,
      `AmphionLive typed input is ${this.runtime.typedInput ? 'on' : 'off'}.`
    );
  }

  /** Applies to later voice sessions; a running session keeps its recording mode. */
  async setRecording(agent: DshAgent, enabled: boolean): Promise<string> {
    this.recordingEnabled = enabled;
    await this.persistSwitches(agent);
    const running = this.session || this.startPromise;
    return this.recordingNotice(
      agent,
      enabled
        ? `AmphionLive recording is on${running ? ' from the next session' : ''}. Every /live session is recorded as a dataset.`
        : `AmphionLive recording is off${running && this.recorder ? ' from the next session' : ''}.`
    );
  }

  async reportRecording(agent: DshAgent): Promise<string> {
    return this.recordingNotice(
      agent,
      `AmphionLive recording is ${this.recordingEnabled ? 'on' : 'off'}. Use /live record ${this.recordingEnabled ? 'off' : 'on'} to switch.`
    );
  }

  /** Switches the DSH voice presentation between direct pet mode and character-free plain mode. */
  async setMode(agent: DshAgent, mode: AmphionLiveUiMode): Promise<string> {
    this.runtime.setExternalSurface(false);
    this.runtime.setUiMode(mode);
    // `/live mode pet` is also how a hidden pet is brought back.
    if (mode === 'pet') this.runtime.setPetHidden(false);
    await this.persistSwitches(agent);
    return this.recordingNotice(
      agent,
      mode === 'pet'
        ? 'AmphionLive UI mode is pet (direct pet conversation).'
        : 'AmphionLive UI mode is plain (window without character).'
    );
  }

  async reportMode(agent: DshAgent): Promise<string> {
    const mode = this.runtime.getUiMode();
    const other: AmphionLiveUiMode = mode === 'pet' ? 'plain' : 'pet';
    return this.recordingNotice(
      agent,
      `AmphionLive UI mode is ${mode}. Use /live mode ${other} to switch.`
    );
  }

  /** Settings notices use the same durable voice history even while voice is off. */
  private async recordingNotice(
    agent: DshAgent,
    text: string,
    level: 'info' | 'warning' = 'info'
  ): Promise<string> {
    try {
      const commands = this.ctx.get('commands') as DshCommandRuntime;
      await publishAmphionLiveNote(commands, agent, noticeNote(text, level));
    } catch {
      // The command result still reports the setting if note publication fails.
    }
    return text;
  }

  /**
   * On, ptt, text, record and the mode keep their values across restarts in the
   * `switches` section of the user's config, which Pi, Claude Code and Codex CLI share;
   * off removes the section, so every host starts at its defaults again.
   */
  async setRemember(agent: DshAgent, enabled: boolean): Promise<string> {
    const path = this.userConfigFile();
    saveRememberedSwitches(path, enabled ? this.currentSwitches() : undefined);
    this.rememberSwitches = enabled;
    return this.recordingNotice(
      agent,
      enabled
        ? rememberText('remember.on', {product: 'DSH', path})
        : rememberText('remember.off', {product: 'DSH'})
    );
  }

  async reportRemember(agent: DshAgent): Promise<string> {
    return this.recordingNotice(
      agent,
      this.rememberSwitches
        ? rememberText('remember.reportOn', {
            product: 'DSH',
            path: this.userConfigFile(),
            command: '/live remember off',
          })
        : rememberText('remember.reportOff', {product: 'DSH', command: '/live remember on'})
    );
  }

  /** Applies what an earlier run remembered; a broken file leaves the defaults. */
  private restoreSwitches(): void {
    try {
      const switches = rememberedSwitches(this.userConfigFile());
      if (!switches) return;
      this.rememberSwitches = true;
      if (switches.ptt !== undefined) {
        this.talkMode = switches.ptt ? 'push' : 'open';
        this.runtime.setTalkMode(this.talkMode);
      }
      if (switches.text !== undefined) this.runtime.setTypedInput(switches.text);
      this.recordingEnabled = switches.record ?? this.recordingEnabled;
      if (switches.plain !== undefined) this.runtime.setUiMode(switches.plain ? 'plain' : 'pet');
    } catch (error) {
      // DSH shows plugin errors at load; a bad file must not stop the plugin.
      diagnosticLog?.(`reading remembered switches failed: ${failureReason(error)}`);
    }
  }

  private currentSwitches(): AmphionLiveSwitches {
    return {
      remember: true,
      ptt: this.talkMode === 'push',
      text: this.runtime.typedInput,
      record: this.recordingEnabled,
      plain: this.runtime.getUiMode() === 'plain',
    };
  }

  /** Keeps a changed switch when switches are remembered; a failed write says so. */
  private async persistSwitches(agent: DshAgent): Promise<void> {
    if (!this.rememberSwitches) return;
    try {
      saveRememberedSwitches(this.userConfigFile(), this.currentSwitches());
    } catch (error) {
      await this.recordingNotice(
        agent,
        rememberText('persist.failed', {reason: failureReason(error)}),
        'warning'
      );
    }
  }

  /** The user's own config file: remembered switches live here, as in the other hosts. */
  private userConfigFile(): string {
    return this.dependencies.configPath ?? userConfigPath();
  }

  // ---- Account sign-in, as in the other hosts ---------------------------------------

  /** The frontend the next start builds, or undefined when none is configured or it is invalid. */
  private configuredFrontend(): ResolvedFrontendOptions | undefined {
    try {
      return frontendConfigured(this.dependencies)
        ? resolveRealtimeOptions(this.dependencies.realtime, false, this.dependencies.configPath)
        : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * The frontend settings for a voice start. An AmphionLive frontend on a server with no key
   * set takes the account this computer signed in to (/live login) as its key.
   */
  private async voiceOverrides(): Promise<Partial<RealtimeApiOptions> | undefined> {
    const overrides = this.dependencies.realtime;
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
          accountText('login.ended', {
            server: gatewayOrigin(frontend.websocketUrl),
            command: '/live login',
          })
        );
      }
      throw error;
    }
  }

  private get voiceBusy(): boolean {
    return Boolean(this.session || this.startPromise || this.stopPromise);
  }

  private configReadOptions() {
    return {
      configPath: this.dependencies.configPath,
      voiceActive: this.voiceBusy,
      loginPending: this.loginPending ?? null,
    };
  }

  /** Secret-free voice model configuration snapshot for DSH Settings and `/live config`. */
  async getConfig(): Promise<AmphionLiveConfigSnapshot> {
    return readVoiceConfigSnapshot(this.configReadOptions());
  }

  /** Saves a preset or field patch from DSH Settings. */
  async saveConfig(patch: AmphionLiveConfigPatch): Promise<AmphionLiveConfigSnapshot> {
    const {snapshot} = await saveVoiceConfigPatch({
      ...this.configReadOptions(),
      patch,
    });
    if (patch.preset !== undefined || patch.provider !== undefined || patch.voice !== undefined) {
      this.voice = undefined;
    }
    return snapshot;
  }

  /** Redeems an AmphionLive invite code, saves the resulting credential, and activates AmphionLive-1.0. */
  async redeemInvite(request: AmphionLiveInviteRequest): Promise<AmphionLiveInviteResult> {
    const result = await redeemAmphionLiveInvite(request, {
      ...this.configReadOptions(),
      fetchImpl: this.dependencies.fetchImpl,
    });
    this.voice = undefined;
    return result;
  }

  /** Tests connectivity and credentials against the configured voice frontend. */
  async probeServer(): Promise<AmphionLiveProbeResult> {
    return probeVoiceFrontend({
      ...this.configReadOptions(),
      fetchImpl: this.dependencies.fetchImpl,
    });
  }

  /**
   * Starts RFC 8628 device sign-in against the configured AmphionLive server.
   * Shared by `/live login` (which posts session notices) and DSH Settings (root-scoped).
   */
  async startDeviceLoginFlow(agent?: DshAgent): Promise<AmphionLiveLoginStartResult> {
    const frontend = this.configuredFrontend();
    if (!frontend?.websocketUrl || !AMPHIONLIVE_FRONTENDS.includes(frontend.provider ?? '')) {
      throw new Error(accountText('login.noServer', {command: this.userConfigFile()}));
    }
    if (this.loginPending) {
      throw new Error(accountText('login.busy', {code: this.loginPending.code}));
    }
    const core = await import('@amphionlive/core');
    const origin = core.gatewayOrigin(frontend.websocketUrl);
    const config = this.userConfigFile();
    const grant = await core.startDeviceLogin(
      origin,
      `DSH · ${hostname()}`,
      this.dependencies.fetchImpl
    );
    const link = grant.verification_uri_complete ?? grant.verification_uri;
    const pending = core.pendingLoginPath(config);
    await core.writePendingLogin(pending, {
      server: origin,
      user_code: grant.user_code,
      verification_uri: link,
      client_name: 'DSH',
      expires: Date.now() + grant.expires_in * 1000,
      pid: process.pid,
    });
    if (amphionLiveEnv('AMPHIONLIVE_LOGIN_BROWSER') !== '0') openInBrowser(link);
    this.loginPending = {code: grant.user_code, url: link};
    void core
      .waitForApproval(origin, grant, {fetchImpl: this.dependencies.fetchImpl})
      .then(async tokens => {
        await core.saveAccount(core.accountPath(config), {
          server: origin,
          refresh_token: tokens.refresh_token,
          ...(tokens.user ? {user: tokens.user} : {}),
          saved: Date.now(),
        });
        const name = tokens.user?.display_name ?? tokens.user?.id ?? '—';
        if (agent) {
          await this.recordingNotice(agent, accountText('login.done', {server: origin, name}));
        }
      })
      .catch(async error => {
        const code = error instanceof core.AccountError ? error.code : '';
        if (agent) {
          await this.recordingNotice(
            agent,
            code === 'access_denied'
              ? accountText('login.denied')
              : code === 'expired_token'
                ? accountText('login.expired', {command: '/live login'})
                : accountText('login.failed', {reason: failureReason(error)}),
            'warning'
          );
        }
      })
      .finally(() => {
        this.loginPending = undefined;
        void core.clearPendingLogin(pending);
      });
    return {server: origin, code: grant.user_code, url: link};
  }

  /** Signs out of the saved AmphionLive account from DSH Settings. */
  async logoutFromSettings(): Promise<AmphionLiveConfigSnapshot> {
    const {signOut} = await import('@amphionlive/core');
    await signOut(this.userConfigFile(), this.dependencies.fetchImpl);
    return this.getConfig();
  }

  /**
   * `/live model [preset]` — switches the active voice frontend model via preset name or
   * interactive picker (`userQuestions`).
   */
  async selectModel(agent: DshAgent, rawArgs = ''): Promise<string> {
    if (this.voiceBusy) {
      return this.recordingNotice(
        agent,
        'Stop AmphionLive voice before changing the voice model.',
        'warning'
      );
    }
    const target = rawArgs.trim();
    if (target) {
      const preset = findVoicePreset(target);
      if (!preset) {
        const names = VOICE_MODEL_PRESETS.map(item => item.id).join(', ');
        return this.recordingNotice(
          agent,
          `Unknown voice model preset "${target}". Available presets: ${names}.`,
          'warning'
        );
      }
      const {snapshot, projectWarning} = await saveVoiceConfigPatch({
        ...this.configReadOptions(),
        patch: {preset: preset.id},
      });
      this.voice = undefined;
      const text = [
        `Voice model set to ${preset.label}. Used from the next voice session.`,
        ...(projectWarning ? [projectWarning] : []),
        '',
        formatVoiceConfigSummary(snapshot),
      ].join('\n');
      return this.recordingNotice(agent, text, projectWarning ? 'warning' : 'info');
    }

    const current = await this.getConfig();
    const userQuestions = this.ctx.get('userQuestions') as DshUserQuestions | undefined;
    if (!userQuestions) {
      return this.recordingNotice(
        agent,
        `${formatVoiceConfigSummary(current)}\n\nSwitch with: /live model <${VOICE_MODEL_PRESETS.map(p => p.id).join('|')}>`
      );
    }
    const optionFor = (preset: (typeof VOICE_MODEL_PRESETS)[number]) =>
      preset.id === current.preset ? `${preset.label} (current)` : preset.label;
    const answer = await userQuestions.ask({
      agent,
      questions: [
        {
          id: 'voice-model',
          question: 'Select voice model frontend',
          options: VOICE_MODEL_PRESETS.map(preset => ({
            label: optionFor(preset),
            description: preset.description,
          })),
        },
      ],
    });
    const pickedLabel = answer.answers.find(item => item.id === 'voice-model')?.selected[0];
    const picked = VOICE_MODEL_PRESETS.find(preset => optionFor(preset) === pickedLabel);
    if (!picked) return 'No voice model change made.';
    const {snapshot, projectWarning} = await saveVoiceConfigPatch({
      ...this.configReadOptions(),
      patch: {preset: picked.id},
    });
    this.voice = undefined;
    const text = [
      `Voice model set to ${picked.label}. Used from the next voice session.`,
      ...(projectWarning ? [projectWarning] : []),
      '',
      formatVoiceConfigSummary(snapshot),
    ].join('\n');
    return this.recordingNotice(agent, text, projectWarning ? 'warning' : 'info');
  }

  /**
   * `/live config [use <preset> | reset | <field> <value>]` — inspects or updates the
   * AmphionLive voice frontend configuration.
   */
  async configure(agent: DshAgent, rawArgs = ''): Promise<string> {
    const trimmed = rawArgs.trim();
    if (!trimmed) {
      const snapshot = await this.getConfig();
      const summary = formatVoiceConfigSummary(snapshot);
      return this.recordingNotice(
        agent,
        `${summary}\n\nTip: use "/live model" to switch presets, "/live config <field> <value>" to edit fields, or open DSH Settings → AmphionLive.`
      );
    }

    const parts = trimmed.split(/\s+/);
    const first = parts[0].toLowerCase();
    if (first === 'reset') {
      return this.selectModel(agent, 'amphionlive-local');
    }
    if (first === 'use' || first === 'preset' || first === 'model-preset') {
      return this.selectModel(agent, parts.slice(1).join(' '));
    }

    const field = findEditableConfigField(parts[0]);
    if (!field) {
      const preset = findVoicePreset(trimmed);
      if (preset) return this.selectModel(agent, preset.id);
      return this.recordingNotice(
        agent,
        `Unknown config field "${parts[0]}". Editable fields: provider, model, voice, protocol, transport, websocketUrl, baseUrl, promptLanguage, apiKeyEnv, authHeader — or use "/live model <preset>".`,
        'warning'
      );
    }

    const value = parts.slice(1).join(' ').trim();
    if (field === 'apiKey') {
      return this.recordingNotice(
        agent,
        'Do not pass API keys in chat commands (they stay in session logs). Set API keys or redeem an invite code in DSH Settings → AmphionLive.',
        'warning'
      );
    }
    if (!value) {
      const snapshot = await this.getConfig();
      const currentValue = (snapshot as unknown as Record<string, unknown>)[field];
      return this.recordingNotice(
        agent,
        `${field} = ${typeof currentValue === 'string' ? currentValue : '(default)'}\nSet with: /live config ${field} <value> (or "clear" to unset)`
      );
    }
    if (this.voiceBusy) {
      return this.recordingNotice(
        agent,
        'Stop AmphionLive voice before changing the voice model configuration.',
        'warning'
      );
    }
    const nextValue = value.toLowerCase() === 'clear' ? null : value;
    const {snapshot, projectWarning} = await saveVoiceConfigPatch({
      ...this.configReadOptions(),
      patch: {[field]: nextValue} as AmphionLiveConfigPatch,
    });
    if (field === 'provider' || field === 'voice') this.voice = undefined;
    const text = [
      nextValue === null ? `Cleared ${field}.` : `Set ${field} = ${nextValue}.`,
      ...(projectWarning ? [projectWarning] : []),
      '',
      formatVoiceConfigSummary(snapshot),
    ].join('\n');
    return this.recordingNotice(agent, text, projectWarning ? 'warning' : 'info');
  }

  /**
   * /live login: signs this computer in to the account of the server its AmphionLive frontend
   * runs on (RFC 8628). It opens the page to approve the code and waits in the background; the
   * AmphionLive page on this computer approves a waiting code by itself (login-pending.json).
   */
  async login(agent: DshAgent): Promise<string> {
    const frontend = this.configuredFrontend();
    if (!frontend?.websocketUrl || !AMPHIONLIVE_FRONTENDS.includes(frontend.provider ?? '')) {
      return this.recordingNotice(
        agent,
        accountText('login.noServer', {command: this.userConfigFile()}),
        'warning'
      );
    }
    if (this.loginPending) {
      return this.recordingNotice(agent, accountText('login.busy', {code: this.loginPending.code}));
    }
    const started = await this.startDeviceLoginFlow(agent);
    return this.recordingNotice(
      agent,
      accountText('login.open', {code: started.code, link: started.url})
    );
  }

  /** /live logout: the server forgets this computer's sign-in and account.json goes. */
  async logout(agent: DshAgent): Promise<string> {
    const {signOut} = await import('@amphionlive/core');
    const account = await signOut(this.userConfigFile(), this.dependencies.fetchImpl);
    return this.recordingNotice(
      agent,
      account ? accountText('logout.done', {server: account.server}) : accountText('logout.none')
    );
  }

  /**
   * One conversation, one voice: the client opened `agent`'s conversation, so voice
   * running in another one moves here, with this conversation and its workspace.
   */
  followConversation(agent: DshAgent): void {
    this.showDesktop(agent);
    if (this.disposed || !this.agent || this.agent.id === agent.id) return;
    if (!this.session && !this.startPromise) return;
    const generation = ++this.followGeneration;
    void (async () => {
      await this.stop();
      if (this.disposed || generation !== this.followGeneration || this.running) return;
      await this.start(agent);
    })().catch(error =>
      console.error('AmphionLive could not move voice to this conversation:', error)
    );
  }

  /**
   * Shows the pet for the conversation the user is looking at, in the background: a
   * slow first-start download or a failed helper never holds back the voice controls.
   */
  showDesktop(agent: DshAgent): void {
    void this.attachDesktop(agent).catch(error => {
      if (this.disposed) return;
      console.error('AmphionLive desktop pet failed to start:', error);
      this.retryDesktop();
    });
  }

  /** Attach the visible session without starting audio; active voice retains ownership. */
  async attachDesktop(agent: DshAgent): Promise<void> {
    if ((!process.versions.electron && !process.env.DSH_DESKTOP_NODE_EXECUTABLE) || this.disposed)
      return;
    this.watchedAgent = agent;
    if (!this.running) this.desktopAgent = agent;
    if (this.desktopStarting) return this.desktopStarting;
    if (this.desktop) return;
    clearTimeout(this.desktopRetry);
    this.desktopRetry = undefined;
    const starting = this.openDesktop();
    this.desktopStarting = starting;
    try {
      await starting;
    } finally {
      if (this.desktopStarting === starting) this.desktopStarting = undefined;
    }
  }

  private retryDesktop(): void {
    if (this.disposed || this.desktopRetry || !this.desktopAgent) return;
    const delay = Math.min(30000, 1000 * 2 ** Math.min(this.desktopFailures++, 5));
    this.desktopRetry = setTimeout(() => {
      this.desktopRetry = undefined;
      if (this.disposed || !this.desktopAgent) return;
      void this.attachDesktop(this.desktopAgent).catch(error => {
        console.error('AmphionLive desktop recovery failed:', error);
        this.retryDesktop();
      });
    }, delay);
    this.desktopRetry.unref();
  }

  private async openDesktop(): Promise<void> {
    const {DesktopVoicePet} = await import('./desktop.js');
    if (this.disposed) return;
    const desktop = new DesktopVoicePet(
      {
        snapshot: () => {
          const owner = this.desktopAgent;
          if (!owner) return null;
          const events = owner.session.snapshotEvents();
          let title: unknown;
          for (let index = events.length - 1; index >= 0; index--) {
            if (events[index].type !== 'session/title') continue;
            title = (events[index].data as {title: unknown}).title;
            break;
          }
          if (title !== undefined && typeof title !== 'string')
            throw new Error('Invalid DSH session title');
          return {
            ...this.runtime.viewFor(owner.id),
            sessionTitle: title ?? null,
            modelIssue: this.agent?.id === owner.id ? this.adapter?.desktopModelIssue : undefined,
            recordingEnabled: this.recordingEnabled,
            recordingActive: Boolean(this.recorder),
            recordingUnavailable:
              this.unrecordedVoiceSession !== undefined &&
              this.unrecordedVoiceSession === this.voiceSessionId,
          };
        },
        history: (sessionId, beforeSeq) => {
          const owner = this.desktopAgent;
          if (!owner || owner.id !== sessionId) throw new Error('Desktop session changed');
          return foldAmphionLiveHistory(owner.session.snapshotEvents(), {limit: 50, beforeSeq});
        },
        command: async command => {
          const owner = this.desktopAgent;
          if (this.disposed || !owner || owner.id !== command.sessionId)
            throw new Error('Desktop session changed');
          // A refusal reaches the pet as one (409 with its reason), not as a success.
          const settle = (outcome: Outcome) => {
            if (outcome.refused) throw new DesktopCommandRefused(outcome.text);
          };
          if (command.action === 'start') {
            if (this.talkMode !== 'open') await this.setTalkMode(owner, 'open');
            settle(await this.startOutcome(owner));
          } else if (command.action === 'stop') await this.stop();
          else if (command.action === 'listen') {
            if (this.talkMode !== 'open') await this.setTalkMode(owner, 'open');
          } else if (command.action === 'devices') settle(await this.selectDevicesOutcome(owner));
          else if (command.action === 'voice') settle(await this.selectVoiceOutcome(owner));
          else if (command.action === 'ptt-on' || command.action === 'ptt-off')
            await this.setTalkMode(owner, command.action === 'ptt-on' ? 'push' : 'open');
          else if (command.action === 'mute' || command.action === 'unmute')
            settle(await this.setMutedOutcome(owner, command.action === 'mute'));
          else if (command.action === 'record-on' || command.action === 'record-off')
            await this.setRecording(owner, command.action === 'record-on');
          else if (command.action === 'pet-hide' || command.action === 'pet-show')
            this.runtime.setPetHidden(command.action === 'pet-hide');
          else await this.setMode(owner, command.action === 'mode-pet' ? 'pet' : 'plain');
        },
        getConfig: async () => ({
          ...(await this.getConfig()),
          interfaceLanguage: uiLanguage(process.env, process.cwd(), this.userConfigFile()),
        }),
        saveConfig: patch => this.saveConfig(patch),
        redeemInvite: request => this.redeemInvite(request),
        probeServer: () => this.probeServer(),
        startLogin: () => this.startDeviceLoginFlow(this.desktopAgent),
        logout: () => this.logoutFromSettings(),
      },
      () => {
        if (this.desktop !== desktop) return;
        this.desktop = undefined;
        this.runtime.setDesktopConnected(false);
        // Only a pet that ran a while counts as recovered; one that keeps crashing waits longer each time.
        const readyAt = this.desktopReadyAt;
        this.desktopReadyAt = undefined;
        if (readyAt !== undefined && Date.now() - readyAt >= DESKTOP_STABLE_MS)
          this.desktopFailures = 0;
        this.retryDesktop();
      }
    );
    this.desktop = desktop;
    try {
      await desktop.start();
      if (this.desktop === desktop && !this.disposed) {
        this.desktopReadyAt = Date.now();
        this.runtime.setDesktopConnected(true);
      }
    } catch (error) {
      this.desktop = undefined;
      await desktop.dispose();
      throw error;
    }
  }

  async start(agent: DshAgent): Promise<string> {
    return (await this.startOutcome(agent)).text;
  }

  /** What start says, and whether it refused: the pet's bridge answers a refusal as one. */
  private async startOutcome(agent: DshAgent): Promise<Outcome> {
    if (this.disposed) throw new Error('AmphionLive controller is disposed');
    const requestedGeneration = this.runtime.controlGeneration;
    if (this.stopPromise) {
      await this.stopPromise;
      if (requestedGeneration !== this.runtime.controlGeneration)
        return {text: 'AmphionLive start cancelled.'};
    }
    if (this.session || this.startPromise) {
      if (this.agent?.id === agent.id) return {text: 'AmphionLive voice is already on.'};
      return refused(
        'AmphionLive voice is already on in another session. Stop it first with /live stop.'
      );
    }
    const record = this.recordingEnabled;
    const generation = ++this.startGeneration;
    const starting = this.startInternal(agent, record, generation);
    this.startPromise = starting;
    try {
      await starting;
      return {
        text: !record
          ? 'AmphionLive voice on.'
          : this.unrecordedVoiceSession !== undefined &&
              this.unrecordedVoiceSession === this.voiceSessionId
            ? `AmphionLive voice on. ${UNRECORDED_NOTICE}`
            : 'AmphionLive voice on, recording this session as a dataset.',
      };
    } catch (error) {
      if (error instanceof StartCancelled) return {text: 'AmphionLive start cancelled.'};
      throw error;
    } finally {
      if (this.startPromise === starting) this.startPromise = undefined;
    }
  }

  async startOwned(agent: DshAgent): Promise<string> {
    if (this.agent && this.agent.id !== agent.id)
      throw new Error('Voice belongs to another session.');
    return this.start(agent);
  }

  async stopOwned(agent: DshAgent): Promise<string> {
    if (this.agent && this.agent.id !== agent.id)
      throw new Error('Voice belongs to another session.');
    return this.stop();
  }

  setExternalSurface(enabled: boolean): string {
    this.runtime.setExternalSurface(enabled);
    return enabled
      ? 'AmphionLive presentation delegated to external pet. Use /live surface builtin to restore.'
      : 'AmphionLive built-in presentation restored.';
  }

  async stop(): Promise<string> {
    if (this.stopPromise) {
      await this.stopPromise;
      return 'AmphionLive voice stopped.';
    }
    const wasRunning = this.running;
    this.startGeneration += 1;
    this.runtime.invalidateControls();
    this.talkOperation = undefined;
    this.session?.pushToTalk?.('cancel');
    const voiceSessionId = this.voiceSessionId;
    if (voiceSessionId !== undefined) this.runtime.stopping(voiceSessionId);
    // Install the stop fence before awaiting startup, so no new gesture can
    // acquire intent while a cancelled startup is draining its resources.
    const stopping = Promise.resolve().then(async () => {
      if (this.startPromise) await this.startPromise.catch(() => undefined);
      const session = this.session;
      if (!session) {
        this.releaseMicrophone();
        return;
      }
      this.session = undefined;
      const adapter = this.adapter;
      const agent = this.agent;
      const recorder = this.recorder;
      this.adapter = undefined;
      this.recorder = undefined;
      this.voiceSessionId = undefined;
      try {
        adapter?.ui.setStatus({state: 'stopping'});
        await session.stop();
      } finally {
        const endedAt = Date.now();
        this.releaseMicrophone();
        this.unlistenAgentDisposed();
        await this.finalizeSession(adapter, agent, recorder, voiceSessionId, endedAt);
        this.agent = undefined;
        this.followWatchedAgent();
      }
    });
    this.stopPromise = stopping;
    try {
      await stopping;
      return wasRunning ? 'AmphionLive voice stopped.' : 'AmphionLive voice is not on.';
    } finally {
      if (this.stopPromise === stopping) this.stopPromise = undefined;
    }
  }

  async reportTalkMode(agent: DshAgent): Promise<string> {
    return this.recordingNotice(
      agent,
      `AmphionLive PTT is ${this.talkMode === 'push' ? 'on' : 'off'}. Key: ${this.runtime.pttKey}. Use /live ptt on|off.`
    );
  }

  /**
   * `/live mute` and `/live unmute`, as in Pi: while voice is on, the microphone stops
   * reaching the voice model, on top of push-to-talk. Each new voice session starts unmuted.
   */
  async setMuted(agent: DshAgent, muted: boolean): Promise<string> {
    return (await this.setMutedOutcome(agent, muted)).text;
  }

  private async setMutedOutcome(agent: DshAgent, muted: boolean): Promise<Outcome> {
    if (this.startPromise) await this.startPromise.catch(() => undefined);
    if (this.stopPromise) await this.stopPromise.catch(() => undefined);
    const session = this.session;
    if (!session) return refused('AmphionLive voice is not on.');
    if (this.agent && this.agent.id !== agent.id)
      throw new DesktopCommandRefused('Voice belongs to another session.');
    if (!session.setMuted) return refused('Microphone mute is not available in this session.');
    await session.setMuted(muted);
    return {text: muted ? 'AmphionLive microphone muted.' : 'AmphionLive microphone unmuted.'};
  }

  async setTalkMode(agent: DshAgent, mode: TalkMode): Promise<string> {
    // Thrown, it is an error for /live as before; the pet's bridge answers it as a refusal.
    if (this.agent && this.agent.id !== agent.id)
      throw new DesktopCommandRefused('Voice belongs to another session.');
    this.talkOperation = undefined;
    this.session?.pushToTalk?.('cancel');
    this.talkMode = mode;
    this.runtime.setTalkMode(mode);
    await this.persistSwitches(agent);
    // Gesture generations are independent of the startup cancellation generation.
    this.runtime.invalidateControls();
    if (this.session?.setTalkMode) await this.session.setTalkMode(mode);
    return this.reportTalkMode(agent);
  }

  /** Gestures update intent synchronously, including while startup is awaiting I/O. */
  async pushToTalk(
    agent: DshAgent,
    gesture: TalkGesture,
    token: string,
    epoch: string,
    generation: number
  ): Promise<string> {
    if (epoch !== this.runtime.hostEpoch) throw new Error('The voice host changed.');
    const previous = this.talkOperation;
    if (gesture !== 'down') {
      if (
        !previous ||
        previous.token !== token ||
        previous.agent !== agent ||
        previous.generation !== generation
      ) {
        this.retireTalkToken(token);
        return 'Stale PTT gesture ignored.';
      }
      if (gesture === 'cancel' || previous.intent === 'down') {
        previous.intent = gesture;
        if (!this.startPromise) this.session?.pushToTalk?.(gesture);
      }
      if (gesture === 'cancel' || gesture === 'up') this.retireTalkToken(token);
      return 'PTT gesture applied.';
    }
    if (this.retiredTalkTokens.has(token)) return 'Stale PTT gesture ignored.';
    if (previous?.token === token) return 'PTT gesture already applied.';
    if (generation !== this.runtime.controlGeneration)
      throw new Error('The voice session changed.');
    if (this.talkMode !== 'push') throw new Error('Enable /live ptt on first.');
    if (this.stopPromise) throw new Error('Voice is stopping.');
    if (this.agent && this.agent !== agent) throw new Error('Voice belongs to another session.');
    if (previous) this.retireTalkToken(previous.token);
    const operation: TalkOperation = {agent, token, generation, intent: 'down'};
    this.talkOperation = operation;
    if (!this.running) {
      await this.start(agent);
    } else if (!this.startPromise) {
      this.session?.pushToTalk?.('down');
    }
    return 'PTT gesture applied.';
  }

  private retireTalkToken(token: string): void {
    this.retiredTalkTokens.add(token);
    if (this.retiredTalkTokens.size > 256) {
      this.retiredTalkTokens.delete(this.retiredTalkTokens.values().next().value!);
    }
  }

  /** Lets the user pick devices through the host question surface. */
  async selectDevices(agent: DshAgent): Promise<string> {
    return (await this.selectDevicesOutcome(agent)).text;
  }

  private async selectDevicesOutcome(agent: DshAgent): Promise<Outcome> {
    if (this.session || this.startPromise || this.stopPromise) {
      return refused('Stop AmphionLive voice before picking devices.');
    }
    let audio: AudioEngine | undefined;
    try {
      audio = await this.createAudioEngine();
      const [inputs, outputs] = await Promise.all([
        audio.listDevices('input'),
        audio.listDevices('output'),
      ]);
      const userQuestions = this.ctx.get('userQuestions') as DshUserQuestions | undefined;
      const selection = await selectDevices(userQuestions, agent, inputs, outputs);
      if (!selection) {
        return userQuestions
          ? {text: 'No device selection made.'}
          : refused('Device selection is not available in this host.');
      }
      this.deviceSelection = selection;
      const name = (devices: readonly AudioDevice[], id: string | undefined) =>
        id === undefined
          ? 'system default'
          : deviceLabels(devices)[devices.findIndex(device => device.id === id)] ?? id;
      // A notice, so a pick made from the pet or voice window is confirmed too.
      return {
        text: await this.recordingNotice(
          agent,
          `Microphone: ${name(inputs, selection.inputDeviceId)}. Speaker: ${name(outputs, selection.outputDeviceId)}. Used from the next voice session.`
        ),
      };
    } finally {
      await audio?.close().catch(() => undefined);
    }
  }

  /** Lets the user pick the voice timbre used by the next session. */
  async selectVoice(agent: DshAgent): Promise<string> {
    return (await this.selectVoiceOutcome(agent)).text;
  }

  private async selectVoiceOutcome(agent: DshAgent): Promise<Outcome> {
    if (this.session || this.startPromise || this.stopPromise) {
      return refused('Stop AmphionLive voice before picking a voice.');
    }
    const userQuestions = this.ctx.get('userQuestions') as DshUserQuestions | undefined;
    const frontend = this.configuredFrontend();
    const provider = frontend ? frontend.provider ?? 'openai-realtime' : 'codex';
    const voices = voicesForFrontend(provider, frontend?.protocol);
    const currentVoice = this.voice ?? (frontend ? frontend.voice : undefined);
    const voice = await selectVoice(userQuestions, agent, voices, currentVoice);
    if (voice === undefined) {
      return userQuestions
        ? {text: 'No voice selection made.'}
        : refused('Voice selection is not available in this host.');
    }
    if (voice === null) return {text: 'No voice selection made.'};
    this.voice = voice;
    if (frontend) {
      await saveVoiceConfigPatch({
        ...this.configReadOptions(),
        patch: {voice},
      }).catch(() => undefined);
    }
    return {
      text: await this.recordingNotice(
        agent,
        `Voice set to ${voice}. Used from the next voice session.`
      ),
    };
  }

  private async startInternal(agent: DshAgent, record: boolean, generation: number): Promise<void> {
    this.desktopAgent = agent;
    const voiceSessionId = this.runtime.begin(agent.id);
    this.voiceSessionId = voiceSessionId;
    this.unrecordedVoiceSession = undefined;
    const adapter = new DshHarnessAdapter(this.ctx, agent, this.runtime, voiceSessionId);
    this.adapter = adapter;
    this.agent = agent;
    this.listenAgentDisposed(agent);
    adapter.installGuidance();
    // The started session, until the start is complete; a later failure must stop it.
    let live: LiveSession | undefined;
    try {
      // Loaded on the first start, so registering the plugin stays cheap. The lab
      // registers its full-duplex frontends with the registry selectFrontend reads.
      const [{startLiveSession, memoriesBeside, recordsAudio}, {selectFrontend, userConfigPath}] =
        await Promise.all([
          import('@amphionlive/core'),
          import('@amphionlive/provider-realtime'),
          import('@amphionlive/provider-amphionlive1'),
        ]);
      const checkStart = (): void => {
        if (generation !== this.startGeneration || this.agent !== agent) {
          throw new StartCancelled('Voice start was cancelled.');
        }
      };
      checkStart();
      const talkMode = this.talkMode;
      const started = await startLiveSession({
        harness: adapter,
        owner: this.lockToken,
        createAudioEngine: () => this.createAudioEngine(),
        createFrontend: async () =>
          selectFrontend({
            realtime: await this.voiceOverrides(),
            configPath: this.dependencies.configPath,
            createFrontendProvider: this.dependencies.createFrontendProvider,
            codex: async () => this.createProvider(await adapter.getCodexCredential()),
          }),
        deviceSelection: this.deviceSelection,
        observe: (audio, provider, transport) => {
          this.exportJournal.track(agent);
          const logged = withVoiceLog(provider, item =>
            this.exportJournal.recordVoice(agent, voiceSessionId, item)
          );
          if (!record) return {provider: logged};
          if (!recordsAudio(transport)) {
            // No recorder: it would end with "Nothing was recorded." after saying it records.
            this.unrecordedVoiceSession = voiceSessionId;
            return {provider: logged};
          }
          this.recorder = new DshLiveRecorder(
            this.ctx,
            agent,
            adapter,
            this.dependencies.recordDir
          );
          this.recorder.attach(audio, logged);
          return {provider: logged, recordDir: this.recorder.rawDir};
        },
        abandon: () => {
          this.recorder?.discard();
          this.recorder = undefined;
        },
        options: {
          talkMode,
          ...(this.voice ? {voice: this.voice} : {}),
          ...(diagnosticLog ? {log: diagnosticLog} : {}),
          memory: memoriesBeside(this.dependencies.configPath ?? userConfigPath()),
        },
        checkpoint: checkStart,
        isCancellation: error => error instanceof StartCancelled,
        created: session => {
          this.session = session;
          this.recorder?.observe(session);
        },
        onEnded: session => this.handleSessionEnded(session),
        ...(this.dependencies.createSession
          ? {createSession: this.dependencies.createSession}
          : {}),
      });
      if (started.deviceSelection) this.deviceSelection = started.deviceSelection;
      const session = started.session;
      live = session;
      // The talk mode may have changed while the session started.
      if (talkMode !== this.talkMode) await session.setTalkMode?.(this.talkMode);
      checkStart();
      const operation = this.talkOperation;
      if (this.talkMode === 'push' && operation?.agent === agent) {
        if (operation.intent === 'down' || operation.intent === 'tap') {
          session.pushToTalk?.('down');
          if (operation.intent === 'tap') session.pushToTalk?.('tap');
        }
      }
      if (this.recorder) {
        adapter.ui.notify(`Recording this AmphionLive session to ${this.recorder.outDir}`, 'info');
      } else if (this.unrecordedVoiceSession === voiceSessionId) {
        adapter.ui.notify(UNRECORDED_NOTICE, 'info');
      }
      // Pi probes with an empty draft too. It consumes no paste number or model input.
      const readsText = session.receiveUserInput?.({type: 'draft', typing: false}) === true;
      this.runtime.live(voiceSessionId, readsText);
    } catch (error) {
      this.session = undefined;
      // startLiveSession undoes its own failures; one after it returned is undone here.
      if (live) {
        this.recorder?.discard();
        this.recorder = undefined;
        await live.stop().catch(() => undefined);
        this.releaseMicrophone();
        adapter.ui.setAudioLevels(null);
        adapter.ui.setStatus(
          error instanceof StartCancelled
            ? {state: 'ended'}
            : {state: 'unavailable', reason: failureReason(error)}
        );
      }
      await adapter.flushNotes().catch(() => undefined);
      adapter.dispose();
      if (error instanceof StartCancelled) this.runtime.end(voiceSessionId);
      else this.runtime.fail(voiceSessionId, failureReason(error));
      this.adapter = undefined;
      this.agent = undefined;
      this.followWatchedAgent();
      this.voiceSessionId = undefined;
      this.unlistenAgentDisposed();
      throw error;
    }
  }

  /** The session stopped itself and left its reason in the status bar. */
  private handleSessionEnded(session: LiveSession | undefined): void {
    if (!session || this.session !== session) return;
    this.startGeneration += 1;
    this.runtime.invalidateControls();
    this.talkOperation = undefined;
    this.session = undefined;
    this.releaseMicrophone();
    this.unlistenAgentDisposed();
    const adapter = this.adapter;
    const voiceSessionId = this.voiceSessionId;
    const agent = this.agent;
    const recorder = this.recorder;
    const endedAt = Date.now();
    if (voiceSessionId !== undefined) this.runtime.stopping(voiceSessionId);
    this.adapter = undefined;
    this.recorder = undefined;
    this.voiceSessionId = undefined;
    this.agent = undefined;
    this.followWatchedAgent();
    const finalizer = this.finalizeSession(adapter, agent, recorder, voiceSessionId, endedAt);
    this.stopPromise = finalizer;
    void finalizer.finally(() => {
      if (this.stopPromise === finalizer) this.stopPromise = undefined;
    });
  }

  /** Drains final records before freezing the log; audio encoding runs afterwards. */
  private async finalizeSession(
    adapter: DshHarnessAdapter | undefined,
    agent: DshAgent | undefined,
    recorder: DshLiveRecorder | undefined,
    voiceSessionId: string | undefined,
    endedAt: number
  ): Promise<void> {
    try {
      if (adapter) await adapter.flushNotes();
      await this.exportJournal.flush(agent?.session.id);
      if (agent) {
        for (const error of this.exportJournal.getErrors(agent.session.id)) {
          adapter?.ui.notify(
            `Some model conversation records could not be saved: ${failureReason(error)}`,
            'warning'
          );
        }
      }
      if (recorder) {
        const snapshot = agent ? freezeDshSession(agent.session, endedAt) : undefined;
        const {sessions, exported} = await recorder.finish({
          session: snapshot,
          endedAt,
          voiceSessionId,
          warnings: agent
            ? this.exportJournal
                .getErrors(agent.session.id)
                .map(error => `Model capture failed: ${error}`)
            : undefined,
        });
        adapter?.ui.notify(
          sessions > 0
            ? `Recorded ${sessions} dataset session${sessions === 1 ? '' : 's'} to ${recorder.outDir}`
            : exported
              ? 'No dataset turns; writing the full session export.'
              : 'Nothing was recorded.',
          'info'
        );
        if (exported && agent) {
          const owner = agent;
          const pending = exported
            .then(
              async result => {
                await this.notifyExport(
                  owner,
                  `Session export saved to ${result.path}${result.warnings.length ? `\n${result.warnings.join('\n')}` : ''}`,
                  result.warnings.length ? 'warning' : 'info'
                );
              },
              async error => {
                diagnosticLog?.(
                  `session export failed: ${error instanceof Error ? error.stack : String(error)}`
                );
                await publishAmphionLiveNote(
                  this.ctx.commands,
                  owner,
                  noticeNote(
                    `Session export failed: ${failureReason(error)}. Raw audio kept in ${recorder.rawDir}`,
                    'error'
                  )
                );
              }
            )
            .catch(error => diagnosticLog?.(`export notice failed: ${String(error)}`));
          this.pendingExports.add(pending);
          void pending.then(() => this.pendingExports.delete(pending));
        }
      }
      if (adapter) await adapter.flushNotes();
    } catch (error) {
      diagnosticLog?.(
        `recording finalization failed: ${error instanceof Error ? error.stack : String(error)}`
      );
      adapter?.ui.notify(
        `Recording failed: ${failureReason(error)}${recorder ? `. Raw audio kept in ${recorder.rawDir}` : ''}`,
        'error'
      );
      await adapter?.flushNotes().catch(() => undefined);
    } finally {
      adapter?.dispose();
      if (voiceSessionId !== undefined) this.runtime.end(voiceSessionId);
    }
  }

  /** Keep batch reports within the voice Remote's per-note boundary. */
  private async notifyExport(
    agent: DshAgent,
    message: string,
    level: 'info' | 'warning' | 'error'
  ): Promise<void> {
    for (const chunk of message.match(/.{1,8192}/gsu) ?? ['']) {
      await publishAmphionLiveNote(this.ctx.commands, agent, noticeNote(chunk, level));
    }
  }

  /** With voice off, the pet belongs to the conversation on screen again. */
  private followWatchedAgent(): void {
    if (this.watchedAgent) this.desktopAgent = this.watchedAgent;
  }

  private listenAgentDisposed(agent: DshAgent): void {
    this.unlistenAgentDisposed();
    this.agentDisposedListener = agent.ctx.on('agent/disposed', () => {
      void this.stop();
    });
  }

  private unlistenAgentDisposed(): void {
    this.agentDisposedListener?.();
    this.agentDisposedListener = undefined;
  }

  /** The injected engine, or the sidecar, whose own diagnostics go to AMPHIONLIVE_LOG. */
  private async createAudioEngine(): Promise<AudioEngine> {
    if (this.dependencies.createAudioEngine) return this.dependencies.createAudioEngine();
    const {SidecarAudioEngine} = await import('@amphionlive/audio-io');
    return new SidecarAudioEngine(undefined, diagnosticLog);
  }

  private createProvider(credential: CodexCredential): Promise<RealtimeProvider> {
    return createCodexProvider(this.dependencies, credential);
  }

  private releaseMicrophone(): void {
    microphoneLock.release(this.lockToken);
  }
}
