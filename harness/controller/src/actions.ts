/**
 * The `/live` command surface every host offers: its actions, the settings
 * `/live config` edits, and the switches `/live setup` lists. Pure data, so a
 * host can offer completions before anything heavier loads.
 */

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
    {value: 'setup', description: 'Turn the LiveCode switches on or off in one list'},
    {value: 'start', description: 'Turn voice on'},
    {value: 'stop', description: 'Turn voice off'},
    {value: 'toggle', description: 'Turn voice on or off'},
    {value: 'status', description: 'Show the voice frontend'},
    {value: 'mute', description: 'Mute the microphone'},
    {value: 'unmute', description: 'Unmute the microphone'},
    ...(talk.key
      ? []
      : [
          {value: 'talk', description: 'Push-to-talk: say one thing (starts voice when it is off)'},
        ]),
    {value: 'ptt', description: 'Show whether push-to-talk is on'},
    {
      value: 'ptt on',
      description: talk.key
        ? 'Talk only while the talk key is held'
        : `Talk only after ${liveCommand(shell, 'talk')}`,
    },
    {value: 'ptt off', description: 'Keep the microphone open'},
    {value: 'draft', description: 'Show whether draft mode is on'},
    {
      value: 'draft on',
      description: `What you say waits in the ${composer} for you to check and send`,
    },
    {value: 'draft off', description: 'What you say goes to the agent at once'},
    {value: 'text', description: 'Show where typed input goes'},
    {value: 'text on', description: 'Typed input goes to the voice while it is on'},
    {value: 'text off', description: 'Typed input goes to the agent'},
    {value: 'notify', description: 'Show whether the agent may speak to you'},
    {value: 'notify on', description: 'Let the coding agent remind you or report by voice'},
    {value: 'notify off', description: 'The coding agent speaks only through its replies'},
    {value: 'remember', description: `Show whether the switches survive a ${product} restart`},
    {
      value: 'remember on',
      description: `Keep notify, ptt, draft, text and record across ${product} restarts`,
    },
    {value: 'remember off', description: `Reset the switches when ${product} restarts`},
    {value: 'devices', description: 'Pick the microphone and speaker'},
    {value: 'config', description: 'Show or edit the voice frontend configuration'},
    {value: 'voice', description: 'Pick the voice'},
    {value: 'record', description: 'Show whether sessions are recorded', lab: true},
    {value: 'record on', description: 'Record every session as a dataset', lab: true},
    {value: 'record off', description: 'Stop recording sessions', lab: true},
    {value: 'export', description: 'Export a past session log', lab: true},
    {value: 'mode', description: 'Switch FlexiSLM between delegation and Q&A', lab: true},
    {value: 'qa', description: 'FlexiSLM as a plain voice assistant', lab: true},
    {value: 'delegation', description: 'FlexiSLM delegates to the coding agent', lab: true},
  ];
}

/** The usage line an unknown action gets: the product's verbs, then the lab's. */
export function liveUsage(shell: ActionShell): string {
  const verbs = (lab: boolean) =>
    liveActions(shell)
      .filter(action => Boolean(action.lab) === lab && !action.value.includes(' '))
      .map(action => action.value);
  const switches = SWITCH_VERBS.filter(verb => verbs(false).includes(verb) || verb === 'record');
  return `Use ${liveCommand(shell)} ${verbs(false).join(', ')}; the lab adds ${verbs(true).join(', ')}. The switches (${switches.join(', ')}) take on or off.`;
}

export interface ConfigField {
  key: string;
  /** The label the settings menu shows. */
  label: string;
  /** The prompt of the input dialog, and what completion says about the field. */
  title: string;
  placeholder?: string;
}

/** Everything `/live config` edits, in the order the menu shows it. */
export const CONFIG_FIELDS: readonly ConfigField[] = [
  {
    key: 'provider',
    label: 'Frontend',
    title: 'Realtime frontend provider',
    placeholder: 'openai-realtime',
  },
  {
    key: 'model',
    label: 'Model',
    title: 'Realtime model',
    placeholder: 'qwen-audio-3.1-realtime-plus',
  },
  {key: 'voice', label: 'Voice', title: 'Voice', placeholder: 'longanqian'},
  {
    key: 'protocol',
    label: 'Protocol',
    title: 'Wire protocol',
    placeholder: 'qwen-audio-realtime',
  },
  {
    key: 'transport',
    label: 'Transport',
    title: 'Transport (webrtc or websocket)',
    placeholder: 'websocket',
  },
  {
    key: 'websocketUrl',
    label: 'WebSocket URL',
    title: 'WebSocket endpoint',
    placeholder: 'wss://host/api-ws/v1/realtime',
  },
  {
    key: 'baseUrl',
    label: 'Base URL',
    title: 'HTTP base URL',
    placeholder: 'https://host',
  },
  {
    key: 'apiKey',
    label: 'API key',
    title: 'API key (written to the .env beside the configuration)',
  },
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
      label: 'Push-to-talk',
      description: talk.key
        ? 'LiveCode hears you only while you hold or tap the talk key'
        : `LiveCode hears you only after ${liveCommand(shell, 'talk')}`,
    },
    {
      id: 'draft',
      label: 'Draft mode',
      description: `What you say waits in the ${composer} for you to check and send; a quick model cleans it up first`,
    },
    {
      id: 'notify',
      label: 'Agent notices',
      description: 'While voice is on, the coding agent can remind you or report progress out loud',
    },
    {
      id: 'ondemand',
      label: 'Connect only when needed',
      description:
        'With agent notices, connect for each message instead of staying connected: uses less voice time, a few seconds slower',
    },
    {
      id: 'text',
      label: 'Typed input to voice',
      description: 'While voice is on, what you type goes to a voice model that reads text',
    },
    {
      id: 'record',
      label: 'Record sessions',
      description: 'Record every voice session started from now on as a dataset (internal)',
    },
    {
      id: 'remember',
      label: 'Keep after restart',
      description: `Keep these switches when ${product} restarts, in your own LiveCode config file`,
    },
  ].map(row => ({...row, enabled: switches[row.id as SetupSwitch]}) as SetupRow);
}

/** The hint under the setup list. */
export function setupHint(shell: Pick<ActionShell, 'command'>): string {
  return `Devices: ${liveCommand(shell, 'devices')} · voice frontend: ${liveCommand(shell, 'config')}`;
}

/** The hint under the setup list, in a host that runs `/live`. */
export const SETUP_HINT = setupHint({});
