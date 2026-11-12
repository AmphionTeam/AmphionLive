import type {ExtensionAPI, ExtensionContext} from '@earendil-works/pi-coding-agent';
import {isKittyProtocolActive, type AutocompleteItem, type KeyId} from '@earendil-works/pi-tui';
import {
  DETAILS_HINT,
  LiveCodeController,
  diagnosticLog,
  liveCompletions as completeLive,
  type ActionShell,
  type ControllerDependencies,
  type HostShell,
  type SetupRow,
  type SetupSwitch,
import type {TObject, TOptional, TString} from 'typebox';
import {PiHarnessAdapter} from './adapter.js';
import type {LiveCodeListProgress} from './export.js';
import {TalkKey, talkKeyEvent} from './push-to-talk.js';
import {openSetup} from './setup.js';
import type {LiveRecorder} from './recording.js';

export interface LiveCodeExtensionDependencies extends ControllerDependencies {
  recordDir?: string;
}

/** The push-to-talk key, as a Pi key id. */
const TALK_KEY = (process.env.LIVECODE_PTT_KEY?.trim().toLowerCase() || 'f8') as KeyId;
const TALK_KEY_NAME = TALK_KEY.toUpperCase();

/** How `/live` reads in Pi: its name, and that a key is held to talk. */
const PI_SHELL: ActionShell = {
  product: 'Pi',
  talk: {
    key: TALK_KEY_NAME,
    instruction: `hold ${TALK_KEY_NAME} to talk, or tap it to say one thing`,
    hint: `Hold ${TALK_KEY_NAME} to talk.`,
  },
  composer: 'editor',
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
export function createLiveCodeExtension(
  dependencies: LiveCodeExtensionDependencies = {}
): (pi: ExtensionAPI) => void {
  return pi => {
    const adapter = new PiHarnessAdapter(pi);
    adapter.talkKey = TALK_KEY_NAME;
    const shell = new PiShell(pi, adapter, dependencies);
    const controller = new LiveCodeController(adapter, shell, dependencies);
    shell.controller = controller;

    pi.registerCommand('live', {
      description:
        'Start, stop, or toggle LiveCode voice, switch push-to-talk, typed input, agent notices or session recording on or off, pick audio devices, show or configure the voice frontend, switch FlexiSLM between Q&A and delegation, change the voice, or export a past session',
      getArgumentCompletions: liveCompletions,
      handler: async (args, context) => {
        await runSafely(shell, context, () => controller.run(args));
      },
    });

    pi.registerTool({
      name: 'slash_command',
      label: 'Slash command',
      description:
        'Run a slash command that an extension registered in this Pi session, for example "/live stop" to turn off LiveCode voice (the coding agent keeps running). Pass the full command with any arguments. Pass "?" to list the available commands.',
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
        'Have the LiveCode voice assistant say something to the user out loud now, while you keep working. Use "remind" for something the user should do or not forget, and "report" for how the work stands: a milestone, a blocker, or a question only the user can answer. Keep it to one or two plain sentences without code. Your final reply is read out by itself when you finish, so never repeat it here.',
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
                  ? 'LiveCode voice is off; nothing was said.'
                  : 'The message was empty; nothing was said.',
            },
          ],
          details: {message: text},
          isError: !said,
        };
      },
    });

    pi.registerShortcut('ctrl+shift+l', {
      description: 'Toggle LiveCode voice session',
      handler: async context => {
        await runSafely(shell, context, () => controller.toggle());
      },
    });

    pi.registerShortcut('ctrl+shift+m', {
      description: 'Mute or unmute the LiveCode microphone',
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

    pi.on('session_start', async (_event, context) => {
      await runSafely(shell, context, () => shell.resume());
    });

    pi.on('session_shutdown', async (_event, context) => {
      await runSafely(shell, context, async () => {
        shell.releaseTalkKey();
        await controller.stop();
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
  readonly composer = PI_SHELL.composer;
  readonly actions: HostShell['actions'];
  controller: LiveCodeController | undefined;
  private context: ExtensionContext | undefined;
  private talkKey: TalkKey | undefined;
  private stopReadingKeys: (() => void) | undefined;

  constructor(
    private readonly pi: ExtensionAPI,
    private readonly adapter: PiHarnessAdapter,
    private readonly dependencies: LiveCodeExtensionDependencies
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
    hint: string,
    apply: (id: SetupSwitch, enabled: boolean) => Promise<void>
  ): Promise<void> {
    const context = this.context;
    if (!context || context.mode !== 'tui') {
      this.adapter.ui.notify('LiveCode setup needs the interactive terminal.', 'info');
      return;
    }
    await openSetup(context, rows, hint, apply);
  }

  async createRecorder(): Promise<LiveRecorder> {
    const {LiveRecorder} = await import('./recording.js');
    return new LiveRecorder(this.pi, this.adapter, this.dependencies.recordDir);
  }
}

  context: ExtensionContext,
  const {NotLiveCodeSessionError, listLiveCodeSessions, writeLiveCodeExport} = await import(
    './export.js'
  );
    await new Promise(resolve => setImmediate(resolve));
        (dependencies.log ?? diagnosticLog)?.(
          `export of ${session.path} failed: ${failureReason(error)}`
        );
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
