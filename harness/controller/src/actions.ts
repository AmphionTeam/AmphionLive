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
  /** Completes "LiveCode push-to-talk is on: …", such as "hold F8 to talk, or tap it to say one thing". */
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

/** Every `/live` action, as the argument completion offers it. */
export function liveActions(shell: ActionShell): LiveAction[] {
  const {product, talk, composer} = shell;
  return [
    {value: 'setup', description: text('action.setup')},
    {value: 'start', description: text('action.start')},
    {value: 'stop', description: text('action.stop')},
    {value: 'toggle', description: text('action.toggle')},
    {value: 'status', description: text('action.status')},
    {value: 'mute', description: text('action.mute')},
    {value: 'unmute', description: text('action.unmute')},
    ...(talk.key ? [] : [{value: 'talk', description: text('action.talk')}]),
    {value: 'ptt', description: text('action.ptt')},
    {
      value: 'ptt on',
      description: talk.key
        ? text('action.pttOnKey')
        : text('action.pttOnCommand', {command: liveCommand(shell, 'talk')}),
    },
    {value: 'ptt off', description: text('action.pttOff')},
    {value: 'draft', description: text('action.draft')},
    {value: 'draft on', description: text('action.draftOn', {composer})},
    {value: 'draft off', description: text('action.draftOff')},
    {value: 'text', description: text('action.text')},
    {value: 'text on', description: text('action.textOn')},
    {value: 'text off', description: text('action.textOff')},
    {value: 'notify', description: text('action.notify')},
    {value: 'notify on', description: text('action.notifyOn')},
    {value: 'notify off', description: text('action.notifyOff')},
    {value: 'remember', description: text('action.remember', {product})},
    {value: 'remember on', description: text('action.rememberOn', {product})},
    {value: 'remember off', description: text('action.rememberOff', {product})},
    {value: 'devices', description: text('action.devices')},
    {value: 'config', description: text('action.config')},
    {value: 'login', description: text('action.login')},
    {value: 'logout', description: text('action.logout')},
    {value: 'voice', description: text('action.voice')},
    {value: 'record', description: text('action.record'), lab: true},
    {value: 'record on', description: text('action.recordOn'), lab: true},
    {value: 'record off', description: text('action.recordOff'), lab: true},
    {value: 'export', description: text('action.export'), lab: true},
    {value: 'mode', description: text('action.mode'), lab: true},
    {value: 'qa', description: text('action.qa'), lab: true},
    {value: 'delegation', description: text('action.delegation'), lab: true},
  ];
}

/** The usage line an unknown action gets: the product's verbs, then the lab's. */
export function liveUsage(shell: ActionShell): string {
  const verbs = (lab: boolean) =>
    liveActions(shell)
      .filter(action => Boolean(action.lab) === lab && !action.value.includes(' '))
      .map(action => action.value);
  const switches = SWITCH_VERBS.filter(verb => verbs(false).includes(verb) || verb === 'record');
  const list = (items: readonly string[]) => items.join(text('list'));
  return text('usage', {
    command: liveCommand(shell),
    verbs: list(verbs(false)),
    lab: list(verbs(true)),
    switches: list(switches),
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
