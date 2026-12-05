/**
 * The `/live` command surface every host offers: its actions, the settings
 * `/live config` edits, and the switches `/live setup` lists. Pure data, so a
 * host can offer completions before anything heavier loads. The words come from
 * `messages.ts`, in the language the person chose.
 */
import {text} from './messages.js';

/** How a host operates push-to-talk; it changes the wording of actions and notices. */
export interface TalkShell {
  /** The key held to talk, when there is one (Pi reads F8); undefined when a command is run. */
  key?: string;
  /** Completes "AmphionLive push-to-talk is on: …", such as "hold F8 to talk, or tap it to say one thing". */
  instruction: string;
  /** One sentence telling how to talk, such as "Hold F8 to talk." */
  hint: string;
}

/** What the action table and notices say about the host. */
export interface ActionShell {
  /** The host's name as notices say it: "Pi", "Claude Code". */
  product: string;
  talk: TalkShell;
  /** What the host calls the box the person types in, where draft mode puts drafts: "editor", "prompt". */
  composer: string;
  /** How notices name an action: `/live` by default; Codex, which has no slash command, says `$live`. */
  command?: string;
  /** Shortcuts the host binds, which hints name instead of the command: Pi's Ctrl+Shift+L and M. */
  keys?: {toggle: string; mute: string};
}

/** An action as the person runs it in this host, such as "/live ptt off" or "$live ptt off". */
export function liveCommand(shell: Pick<ActionShell, 'command'>, args = ''): string {
  return `${shell.command ?? '/live'}${args ? ` ${args}` : ''}`;
}

/** The switches that take on or off, and report their state without them. */
export const SWITCH_VERBS = ['ptt', 'draft', 'text', 'notify', 'remember', 'record'] as const;

export interface LiveAction {
  value: string;
  description: string;
  /** Recording, exports and the experimental frontends: the lab's, not the product's. */
  lab?: boolean;
}

/**
 * The `/live` actions completion and the usage line offer. Bare `/live` turns voice on or
 * off, and `setup` holds every switch; the forms left out here (`start`, `stop`, `toggle`,
 * `status`, each switch with `on` or `off`, `qa`, `delegation`) still run.
 */
export function liveActions(shell: ActionShell): LiveAction[] {
  const {talk} = shell;
  return [
    ...(talk.key ? [] : [{value: 'talk', description: text('action.talk')}]),
    {value: 'mute', description: text('action.mute')},
    {value: 'unmute', description: text('action.unmute')},
    {value: 'setup', description: text('action.setup')},
    {value: 'devices', description: text('action.devices')},
    {value: 'voice', description: text('action.voice')},
    {value: 'config', description: text('action.config')},
    {value: 'login', description: text('action.login')},
    {value: 'logout', description: text('action.logout')},
    {value: 'record', description: text('action.record'), lab: true},
    {value: 'export', description: text('action.export'), lab: true},
    {value: 'mode', description: text('action.mode'), lab: true},
  ];
}

/** The usage line an unknown action gets: the product's verbs, then the lab's. */
export function liveUsage(shell: ActionShell): string {
  const verbs = (lab: boolean) =>
    liveActions(shell)
      .filter(action => Boolean(action.lab) === lab && !action.value.includes(' '))
      .map(action => action.value);
  const list = (items: readonly string[]) => items.join(text('list'));
  return text('usage', {
    command: liveCommand(shell),
    verbs: list(verbs(false)),
    lab: list(verbs(true)),
    switches: list(SWITCH_VERBS),
  });
}

export interface ConfigField {
  key: string;
  /** The label the settings menu shows. */
  label: string;
  /** The prompt of the input dialog, and what completion says about the field. */
  title: string;
  placeholder?: string;
}

type FieldKey =
  | 'provider'
  | 'model'
  | 'voice'
  | 'protocol'
  | 'transport'
  | 'websocketUrl'
  | 'baseUrl'
  | 'apiKey';

/** A field whose label and title follow the current language. */
function field(key: FieldKey, placeholder?: string): ConfigField {
  return {
    key,
    get label() {
      return text(`field.${key}.label`);
    },
    get title() {
      return text(`field.${key}.title`);
    },
    ...(placeholder ? {placeholder} : {}),
  };
}

/** Everything `/live config` edits, in the order the menu shows it. */
export const CONFIG_FIELDS: readonly ConfigField[] = [
  field('provider', 'openai-realtime'),
  field('model', 'qwen-audio-3.1-realtime-plus'),
  field('voice', 'longanqian'),
  field('protocol', 'qwen-audio-realtime'),
  field('transport', 'websocket'),
  field('websocketUrl', 'wss://host/api-ws/v1/realtime'),
  field('baseUrl', 'https://host'),
  field('apiKey'),
];

/** Settings are matched without regard to case, so `apiKey` and `apikey` both work. */
export function findConfigField(name: string | undefined): ConfigField | undefined {
  if (!name) return undefined;
  const wanted = name.toLowerCase();
  return CONFIG_FIELDS.find(field => field.key.toLowerCase() === wanted);
}

/** Completes `/live` arguments: the actions, then the settings `/live config` edits. */
export function liveCompletions(prefix: string, shell: ActionShell): LiveAction[] {
  const typed = prefix.trimStart().toLowerCase();
  return [
    ...liveActions(shell),
    ...CONFIG_FIELDS.map(field => ({value: `config ${field.key}`, description: field.title})),
  ].filter(
    item => item.value.toLowerCase().startsWith(typed) && item.value.toLowerCase() !== typed
  );
}

/** `/live` actions that ask the person something, so a host can open its dialog first. */
export const DIALOG_ACTIONS: readonly string[] = [
  'setup',
  'devices',
  'config',
  'mode',
  'voice',
  'export',
];

/** The `/live` switches `/live setup` lists, in the order it shows them. */
export type SetupSwitch = 'ptt' | 'draft' | 'notify' | 'ondemand' | 'text' | 'record' | 'remember';

/** The switches, as `/live setup` and the remembered configuration hold them. */
export type Switches = Record<SetupSwitch, boolean>;

export interface SetupRow {
  id: SetupSwitch;
  label: string;
  description: string;
  enabled: boolean;
}

/** The rows of `/live setup` for the current switches. */
export function setupRows(switches: Switches, shell: ActionShell): SetupRow[] {
  const {product, talk, composer} = shell;
  return [
    {
      id: 'ptt',
      label: text('setup.ptt.label'),
      description: talk.key
        ? text('setup.ptt.key')
        : text('setup.ptt.command', {command: liveCommand(shell, 'talk')}),
    },
    {
      id: 'draft',
      label: text('setup.draft.label'),
      description: text('setup.draft.description', {composer}),
    },
    {
      id: 'notify',
      label: text('setup.notify.label'),
      description: text('setup.notify.description'),
    },
    {
      id: 'ondemand',
      label: text('setup.ondemand.label'),
      description: text('setup.ondemand.description'),
    },
    {id: 'text', label: text('setup.text.label'), description: text('setup.text.description')},
    {
      id: 'record',
      label: text('setup.record.label'),
      description: text('setup.record.description'),
    },
    {
      id: 'remember',
      label: text('setup.remember.label'),
      description: text('setup.remember.description', {product}),
    },
  ].map(row => ({...row, enabled: switches[row.id as SetupSwitch]}) as SetupRow);
}

/** The hint under the setup list. */
export function setupHint(shell: Pick<ActionShell, 'command'>): string {
  return text('setup.hint', {
    devices: liveCommand(shell, 'devices'),
    config: liveCommand(shell, 'config'),
  });
}
