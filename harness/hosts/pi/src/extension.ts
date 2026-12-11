import {amphionLiveEnv} from '@amphionlive/core/local-config';
import type {ExtensionAPI, ExtensionContext} from '@earendil-works/pi-coding-agent';
import {isKittyProtocolActive, type AutocompleteItem, type KeyId} from '@earendil-works/pi-tui';
import {failureReason} from '@amphionlive/core/host-support';
import {
  AmphionLiveController,
  detailsHint,
  diagnosticLog,
  liveCompletions as completeLive,
  type ActionShell,
  type ControllerDependencies,
  type HostShell,
  type SetupAction,
  type SetupActionId,
  type SetupRow,
  type SetupSwitch,
} from '@amphionlive/controller';
import type {TObject, TOptional, TString} from 'typebox';
import {PiHarnessAdapter} from './adapter.js';
import type {AmphionLiveListProgress} from './export.js';
import {TalkKey, talkKeyEvent} from './push-to-talk.js';
import {openSetup} from './setup.js';
import {text as piText} from './messages.js';
import type {LiveRecorder} from './recording.js';
import {MUTE_KEY_NAME, TOGGLE_KEY_NAME} from './view.js';

export interface AmphionLiveExtensionDependencies extends ControllerDependencies {
  /** Pi session root for tests. Production lists `~/.pi/agent/sessions`. */
  sessionsDir?: string;
  /** Directory that receives `<session-id>.json`. Production uses `~/.pi/agent/amphionlive-exports`. */
  exportDir?: string;
  /** Where recording (`/live record on`) writes datasets, session exports and audio. Production uses `AMPHIONLIVE_RECORD_DIR` or `~/.pi/agent/amphionlive-recordings`. */
  recordDir?: string;
}

const EXPORT_WIDGET_KEY = 'livecode-export';
/** The push-to-talk key, as a Pi key id. */
const TALK_KEY = (amphionLiveEnv('AMPHIONLIVE_PTT_KEY')?.trim().toLowerCase() || 'f8') as KeyId;

/**
 * AMPHIONLIVE_AUTOSTART: a /live action to run when the first interactive session starts, for a Pi launched to talk
 * right away (本机配置's Launch button sets it to `start`, `1` or `on` mean the same; Sign in & launch sets `login start`:
 * sign in to the account, then voice). Read once per process, so a later session (/new, /resume) starts quiet like
 * any other.
 */
let autostart = amphionLiveEnv('AMPHIONLIVE_AUTOSTART')?.trim() ?? '';
function takeAutostart(): string {
  const value = autostart;
  autostart = '';
  return /^(?:1|on|true|yes)$/i.test(value) ? 'start' : value;
}
const TALK_KEY_NAME = TALK_KEY.toUpperCase();

/** How `/live` reads in Pi: its name, and that a key is held to talk, in the current language. */
const PI_SHELL: ActionShell = {
  product: 'Pi',
  talk: {
    key: TALK_KEY_NAME,
    get instruction() {
      return piText('talk.instruction', {key: TALK_KEY_NAME});
    },
    get hint() {
      return piText('talk.hint', {key: TALK_KEY_NAME});
    },
  },
  get composer() {
    return piText('composer');
  },
  keys: {toggle: TOGGLE_KEY_NAME, mute: MUTE_KEY_NAME},
};

/** The tool the coding agent calls to have the voice tell the user something. */
const SAY_TOOL = 'livecode_say';

const sayParameters = {
  '~kind': 'Object',
  type: 'object',
  required: ['message'],
  properties: {
    message: {
      '~kind': 'String',
      type: 'string',
      description: 'What to tell the user, in one or two plain sentences without code',
    },
    kind: {
      '~kind': 'String',
      type: 'string',
      description:
        '"remind" for something the user should do or not forget, "report" (the default) for how the work stands',
    },
  },
} as unknown as TObject<{message: TString; kind: TOptional<TString>}>;

/** Completes `/live` arguments: the actions, then the settings `/live config` edits. */
export function liveCompletions(prefix: string): AutocompleteItem[] | null {
  const items = completeLive(prefix, PI_SHELL).map(item => ({...item, label: item.value}));
  return items.length > 0 ? items : null;
}

const slashCommandParameters = {
  '~kind': 'Object',
  type: 'object',
  required: ['command'],
  properties: {
    command: {
      '~kind': 'String',
      type: 'string',
      description: 'The command, starting with "/", e.g. "/live stop"',
    },
  },
} as TObject<{command: TString}>;

/** Extension factory with injectable transports for hardware/account-free tests. */
export function createAmphionLiveExtension(
  dependencies: AmphionLiveExtensionDependencies = {}
): (pi: ExtensionAPI) => void {
  return pi => {
    const adapter = new PiHarnessAdapter(pi);
    adapter.talkKey = TALK_KEY_NAME;
    const shell = new PiShell(pi, adapter, dependencies);
    const controller = new AmphionLiveController(adapter, shell, dependencies);
    shell.controller = controller;

    pi.registerCommand('live', {
      description: piText('command.live'),
      getArgumentCompletions: liveCompletions,
      handler: async (args, context) => {
        await runSafely(shell, context, () => controller.run(args));
      },
    });

    pi.registerTool({
      name: 'slash_command',
      label: 'Slash command',
      description:
        'Run a slash command that an extension registered in this Pi session, for example "/live stop" to turn off AmphionLive voice (the coding agent keeps running). Pass the full command with any arguments. Pass "?" to list the available commands.',
      parameters: slashCommandParameters,
      async execute(_toolCallId, {command}, _signal, _onUpdate, context) {
        shell.setContext(context);
        const text = command.trim();
        if (text.startsWith('/') && (await adapter.runCommand(text))) {
          return {
            content: [{type: 'text', text: `Ran ${text}.`}],
            details: {command: text},
          };
        }
        const available = pi
          .getCommands()
          .filter(info => info.source === 'extension')
          .map(info => `/${info.name}${info.description ? ` — ${info.description}` : ''}`);
        return {
          content: [
            {
              type: 'text',
              text: `${text === '?' ? 'Available' : `Unknown command ${text}. Available`} commands:\n${available.join('\n') || '(none)'}`,
            },
          ],
          details: {command: text},
          isError: text !== '?',
        };
      },
    });

    pi.registerTool({
      name: SAY_TOOL,
      label: 'Say to user',
      description:
        'Have the AmphionLive voice assistant say something to the user out loud now, while you keep working. Use "remind" for something the user should do or not forget, and "report" for how the work stands: a milestone, a blocker, or a question only the user can answer. Keep it to one or two plain sentences without code. Your final reply is read out by itself when you finish, so never repeat it here.',
      parameters: sayParameters,
      // Active only while voice is on and `/live notify on` allows it.
      defaultActive: false,
      async execute(_toolCallId, {message, kind}, _signal, _onUpdate, context) {
        shell.setContext(context);
        const text = message.trim();
        const said =
          text !== '' && adapter.sayToUser(kind?.trim() === 'remind' ? 'remind' : 'report', text);
        return {
          content: [
            {
              type: 'text',
              text: said
                ? 'The voice will tell the user.'
                : text
                  ? 'AmphionLive voice is off; nothing was said.'
                  : 'The message was empty; nothing was said.',
            },
          ],
          details: {message: text},
          isError: !said,
        };
      },
    });

    pi.registerShortcut('ctrl+shift+l', {
      description: piText('shortcut.toggle'),
      handler: async context => {
        await runSafely(shell, context, () => controller.toggle());
      },
    });

    pi.registerShortcut('ctrl+shift+m', {
      description: piText('shortcut.mute'),
      handler: async context => {
        await runSafely(shell, context, () => controller.toggleMuted());
      },
    });

    // What the user types while voice is on goes to a frontend that reads typed input, which
    // passes it on as [paste #n] and [image #n]. Commands, other extensions' input, and
    // input a frontend does not read keep their usual path.
    pi.on('input', (event, context) => {
      if (event.source !== 'interactive' || event.text.trim().startsWith('/')) {
        return {action: 'continue'};
      }
      shell.setContext(context);
      return controller.receiveInput(event.text, event.images ?? [])
        ? {action: 'handled'}
        : {action: 'continue'};
    });

    let removeHangupKey: (() => void) | undefined;
    pi.on('session_start', async (_event, context) => {
      removeHangupKey?.();
      if (context.hasUI && context.mode === 'tui') {
        removeHangupKey = context.ui.onTerminalInput(data => {
          if (!controller.running || talkKeyEvent(data, 'ctrl+c') !== 'press') return;
          void controller.run('stop');
          return {consume: true};
        });
      }
      await runSafely(shell, context, () => shell.resume());
      if (!shell.interactive()) return;
      const action = takeAutostart();
      if (action) await runSafely(shell, context, () => controller.run(action));
    });

    pi.on('session_shutdown', async (_event, context) => {
      removeHangupKey?.();
      removeHangupKey = undefined;
      await runSafely(shell, context, async () => {
        shell.releaseTalkKey();
        await controller.stop();
        // Pi may exit right after this; a half-written export would lose the tracks.
        await controller.exportsDone();
        adapter.clearUi();
      });
    });
  };
}

/**
 * Pi's side of `/live`: questions through Pi's dialogs, the talk key read from
 * the terminal, the say tool switched in Pi's tool set, and the export of Pi
 * session logs.
 */
class PiShell implements HostShell {
  readonly product = PI_SHELL.product;
  readonly talk = PI_SHELL.talk;
  readonly keys = PI_SHELL.keys;
  get composer(): string {
    return PI_SHELL.composer;
  }
  readonly actions: HostShell['actions'];
  controller: AmphionLiveController | undefined;
  private context: ExtensionContext | undefined;
  private talkKey: TalkKey | undefined;
  private stopReadingKeys: (() => void) | undefined;

  constructor(
    private readonly pi: ExtensionAPI,
    private readonly adapter: PiHarnessAdapter,
    private readonly dependencies: AmphionLiveExtensionDependencies
  ) {
    this.actions = {
      export: async () => {
        if (this.context) await runExport(this.context, this.dependencies);
      },
    };
  }

  /** The context of the command or event being handled; dialogs and the talk key need it. */
  setContext(context: ExtensionContext): void {
    this.context = context;
    this.adapter.updateContext(context);
  }

  interactive(): boolean {
    return this.context?.hasUI !== false;
  }

  /** While push-to-talk is on, the talk key never reaches Pi's editor. */
  pushToTalkChanged(enabled: boolean): void {
    this.releaseTalkKey();
    if (enabled && this.context) this.readTalkKey(this.context);
  }

  /** A Pi session began: a remembered or still-on push-to-talk reads the key again, quietly. */
  async resume(): Promise<void> {
    const controller = this.controller;
    if (!controller) return;
    await controller.ready;
    // Remembered notices stand by again; the tool set is Pi's per session.
    controller.syncSwitches();
    if (!controller.switches.ptt || this.talkKey || !this.context || !this.interactive()) return;
    this.readTalkKey(this.context);
  }

  /** Stops reading the talk key; the setting itself is kept. */
  releaseTalkKey(): void {
    this.stopReadingKeys?.();
    this.stopReadingKeys = undefined;
    this.talkKey?.dispose();
    this.talkKey = undefined;
    this.controller?.dropGestures();
  }

  private readTalkKey(context: ExtensionContext): void {
    const talkKey = new TalkKey(
      gesture => this.controller?.gesture(gesture),
      () => isKittyProtocolActive()
    );
    this.talkKey = talkKey;
    this.stopReadingKeys = context.ui.onTerminalInput(data => {
      const event = talkKeyEvent(data, TALK_KEY);
      if (!event) return undefined;
      talkKey.input(event);
      return {consume: true};
    });
  }

  /**
   * Offers the agent the say tool while notices are on. Before the first
   * context Pi's tool set is not up yet; `resume` syncs again once it is.
   */
  switchesChanged(switches: {notify: boolean}): void {
    if (!this.context) return;
    try {
      const active = this.pi.getActiveTools();
      const wanted = switches.notify;
      if (active.includes(SAY_TOOL) === wanted) return;
      this.pi.setActiveTools(
        wanted ? [...active, SAY_TOOL] : active.filter(name => name !== SAY_TOOL)
      );
    } catch (error) {
      (this.dependencies.log ?? diagnosticLog)?.(
        `updating the ${SAY_TOOL} tool failed: ${failureReason(error)}`
      );
    }
  }

  async select(title: string, options: string[]): Promise<number> {
    if (!this.context) return -1;
    const picked = await this.context.ui.select(title, options);
    return picked === undefined ? -1 : options.indexOf(picked);
  }

  async input(
    title: string,
    options: {value?: string; placeholder?: string}
  ): Promise<string | null> {
    if (!this.context) return null;
    const value = await this.context.ui.input(title, options.value || options.placeholder);
    return value === undefined ? null : value;
  }

  /** `/live setup`: every switch in one settings list, as Pi's own settings are. */
  async setup(
    rows: SetupRow[],
    actions: SetupAction[],
    hint: string,
    apply: (id: SetupSwitch, enabled: boolean) => Promise<void>
  ): Promise<SetupActionId | undefined> {
    const context = this.context;
    if (!context || context.mode !== 'tui') {
      this.adapter.ui.notify(piText('setup.needsInteractive'), 'info');
      return undefined;
    }
    return openSetup(context, rows, actions, hint, apply);
  }

  async createRecorder(): Promise<LiveRecorder> {
    const {LiveRecorder} = await import('./recording.js');
    return new LiveRecorder(this.pi, this.adapter, this.dependencies.recordDir);
  }
}

async function runExport(
  context: ExtensionContext,
  dependencies: AmphionLiveExtensionDependencies
): Promise<void> {
  if (context.hasUI === false) {
    context.ui.notify(piText('export.needsInteractive'), 'info');
    return;
  }
  const {NotAmphionLiveSessionError, listAmphionLiveSessions, writeAmphionLiveExport} =
    await import('./export.js');
  let sessions: Awaited<ReturnType<typeof listAmphionLiveSessions>>;
  try {
    context.ui.setWidget(EXPORT_WIDGET_KEY, [piText('export.scanning')]);
    await new Promise(resolve => setImmediate(resolve));
    sessions = await listAmphionLiveSessions(dependencies.sessionsDir, progress => {
      context.ui.setWidget(EXPORT_WIDGET_KEY, [formatExportProgress(progress)]);
    });
  } catch (error) {
    context.ui.notify(piText('export.failed', {reason: failureReason(error)}), 'error');
    return;
  } finally {
    context.ui.setWidget(EXPORT_WIDGET_KEY, undefined);
  }
  if (sessions.length === 0) {
    context.ui.notify(piText('export.none'), 'info');
    return;
  }
  const labels = uniqueLabels(sessions);
  const all = piText('export.all');
  const selected = await context.ui.select(piText('export.pick'), [all, ...labels]);
  if (!selected) return;
  const index = labels.indexOf(selected);
  const chosen = selected === all ? sessions : index >= 0 ? [sessions[index]] : [];
  if (chosen.length === 0) return;
  const confirmed = await context.ui.confirm(
    piText('export.confirmTitle'),
    selected === all
      ? piText(sessions.length === 1 ? 'export.confirmAllOne' : 'export.confirmAllMany', {
          count: sessions.length,
        })
      : piText('export.confirmOne', {id: chosen[0].id})
  );
  if (!confirmed) return;
  // One session that cannot be exported must not stop the others.
  const written: string[] = [];
  const skipped: string[] = [];
  const failed: string[] = [];
  for (const session of chosen) {
    try {
      written.push(await writeAmphionLiveExport(session.path, dependencies.exportDir));
    } catch (error) {
      if (error instanceof NotAmphionLiveSessionError) {
        skipped.push(session.id);
      } else {
        failed.push(session.id);
        (dependencies.log ?? diagnosticLog)?.(
          `export of ${session.path} failed: ${failureReason(error)}`
        );
      }
    }
  }
  context.ui.notify(exportSummary(written, skipped, failed), failed.length > 0 ? 'error' : 'info');
}

function exportSummary(written: string[], skipped: string[], failed: string[]): string {
  if (written.length + skipped.length + failed.length === 1) {
    if (written.length === 1) return piText('export.written', {path: written[0]});
    if (skipped.length === 1) return piText('export.skippedOne', {id: skipped[0]});
    return piText('export.failedOne', {id: failed[0], details: detailsHint()});
  }
  const parts: string[] = [];
  if (written.length > 0) parts.push(`${piText('export.writtenMany')}\n${written.join('\n')}`);
  if (skipped.length > 0) parts.push(`${piText('export.skippedMany')}\n${skipped.join('\n')}`);
  if (failed.length > 0) {
    parts.push(`${piText('export.failedMany')}\n${failed.join('\n')}${detailsHint()}`);
  }
  return parts.join('\n');
}

/** Picker labels, made unique so a choice names exactly one file (copied sessions share an id). */
function uniqueLabels(sessions: Array<{label: string; path: string}>): string[] {
  const counts = new Map<string, number>();
  for (const {label} of sessions) counts.set(label, (counts.get(label) ?? 0) + 1);
  return sessions.map(({label, path}) =>
    (counts.get(label) ?? 0) > 1 ? `${label}  ${path}` : label
  );
}

function formatExportProgress(progress: AmphionLiveListProgress): string {
  const width = 24;
  const ratio = progress.total === 0 ? 0 : progress.loaded / progress.total;
  const filled = Math.min(width, Math.round(ratio * width));
  const bar = `${'█'.repeat(filled)}${'░'.repeat(width - filled)}`;
  return piText(progress.found === 1 ? 'export.progressOne' : 'export.progressMany', {
    bar,
    loaded: progress.loaded,
    total: progress.total,
    found: progress.found,
  });
}

async function runSafely(
  shell: PiShell,
  context: ExtensionContext,
  operation: () => Promise<void>
): Promise<void> {
  try {
    shell.setContext(context);
    await operation();
  } catch {
    // Failures already left their reason in the status bar. They must never
    // escape into Pi's editor as command errors.
  }
}
