/**
 * The wire between the AmphionLive mod inside Claude Code and the AmphionLive host
 * process it spawns. The host writes one `HostMessage` per line on its stdout;
 * the mod posts one `ModEvent` per HTTP request to the host's Unix socket and
 * reads a `ModReply` back.
 *
 * This file lives in the mod's folder because a mod imports only files inside
 * it; the host compiles the same file (`src/protocol.ts` re-exports it). Pure
 * types and constants only: the mod runs without Node.
 */

export const PROTOCOL_VERSION = 2;

/**
 * The file the host leaves in its data directory while remembered agent
 * notices want it running from the start of a session; the mod starts it then.
 */
export const AUTOSTART_FILE = 'autostart';

/** Host behaviour the mod applies on its side. */
export interface ModSwitches {
  /** `livecode_say` is offered to the agent and answered. */
  say: boolean;
  /** The voice guidance is part of the system prompt. */
  guidance: boolean;
  /** Typed prompts are offered to the host first: for a voice frontend that reads them, or a waiting draft. */
  typed: boolean;
  /** The agent's system prompt and tools are recorded at each turn, for export. */
  recordSetup: boolean;
  /**
   * The host wants the agent's turns, tools and drafts: voice is on, or the
   * agent may speak. Off, the mod relays nothing and the session costs nothing.
   */
  events: boolean;
}

/** Draft mode: what goes in the composer, as `DraftView` in the core describes it. */
export interface ComposerDraft {
  text: string;
  /** Replaces this earlier text where the composer still holds it; dropped otherwise. */
  replaces?: string;
}

export interface SetupRow {
  id: string;
  label: string;
  description: string;
  enabled: boolean;
}

/** Something only the mod can do or ask, answered with a `reply` event. */
export type HostRequest =
  /** The conversation so far, oldest first. */
  | {kind: 'context'}
  /** The slash commands the person can run. */
  | {kind: 'commands'}
  /** One completion on the session's model, outside the conversation. */
  | {kind: 'summarize'; system: string; text: string; maxTokens: number}
  /** One completion on `model` (an alias such as `haiku`, or an id), outside the conversation. */
  | {kind: 'complete'; system: string; prompt: string; maxTokens: number; model: string}
  /** Picks one option; replies with its index, or -1 when dismissed. */
  | {kind: 'select'; title: string; options: string[]}
  /** Asks for a line of text; replies with it, or null when dismissed. */
  | {kind: 'input'; title: string; value?: string; placeholder?: string}
  /** Replies true or false. */
  | {kind: 'confirm'; title: string; message: string}
  /** Shows the switches; each change is a `setup.toggle` event; replies once closed. */
  | {kind: 'setup'; title: string; hint: string; rows: SetupRow[]};

/** Host → mod, one JSON object per stdout line. */
export type HostMessage =
  /** `language` (`en` or `zh-CN`) is what the mod draws its own words in; an older host omits it. */
  | {type: 'ready'; socket: string; version: number; language?: string}
  /** A line in the conversation the person sees and the model never reads. */
  | {type: 'log'; text: string}
  /** AmphionLive's status line above the prompt; null hides it. */
  | {type: 'footer'; text: string | null}
  | {type: 'switches'; switches: ModSwitches}
  | {type: 'notify'; text: string; level: 'info' | 'warning' | 'error'}
  /** Starts a model turn with the person's own words. */
  | {type: 'submit'; text: string}
  /** Ends the running model turn. */
  | {type: 'abort'; turnId: string}
  /** Runs a slash command as the person would. */
  | {type: 'command'; command: string; args: string}
  /** A hidden user row the model reads: the voice conversation, written back. */
  | {type: 'transcript'; text: string}
  /** Draft mode: text for the composer, or `null` once no draft waits any more. */
  | {type: 'compose'; draft: ComposerDraft | null}
  | {type: 'request'; id: number; request: HostRequest}
  /** A `/live` action sent with `hold` is done; its questions are all answered. */
  | {type: 'released'};

/** One piece of a streaming model response on the main loop. */
export type StepChunk =
  | {kind: 'text'; text: string}
  | {kind: 'thinking'; text: string}
  | {kind: 'tool'; id: string; name: string}
  | {kind: 'input'; json: string};

/** The agent's prompt and tools, recorded for export. */
export interface AgentSetup {
  at: number;
  systemPrompt: string;
  tools: Array<{name: string; description: string; parameters: unknown}>;
}

/** Mod → host, one per HTTP POST to `/event`. */
export type ModEvent =
  | {
      type: 'hello';
      sessionId: string;
      cwd: string;
      interactive: boolean;
      transcriptPath?: string;
    }
  /**
   * `/live <args>`. With `hold`, the mod opened the dialog pane for the questions
   * the action may ask, and the host sends `released` once the action is done.
   */
  | {type: 'live'; args: string; hold?: boolean}
  /** `/live talk`. */
  | {type: 'talk'}
  | {type: 'turn.start'; turnId: string; text: string}
  | {type: 'step.start'; turnId: string; index: number}
  | {type: 'chunks'; chunks: StepChunk[]}
  /** `setup`: the prompt and tools this step was sent with, while they are recorded. */
  | {
      type: 'step.end';
      stopReason: string | null;
      answer: string;
      tools: number;
      setup?: AgentSetup;
    }
  | {type: 'tool.start'; id: string; name: string; input: unknown}
  /** Replies with the steers the model should read after this result. */
  | {type: 'tool.end'; id: string; name: string; isError: boolean; text: string | null}
  | {
      type: 'turn.complete';
      turnId: string;
      answer: string;
      reason: 'answer' | 'aborted' | 'refusal' | 'error';
    }
  /** A prompt typed at the composer; replies `handled` when voice took it. */
  | {type: 'prompt'; text: string; attachments: number}
  | {type: 'draft'; typing: boolean}
  /** `livecode_say`. */
  | {type: 'say'; kind: string; message: string}
  | {type: 'setup.toggle'; id: string; enabled: boolean}
  | {type: 'reply'; id: number; ok: boolean; value?: unknown; error?: string}
  /** The conversation ended but Claude Code goes on (`/clear`, a resume); a `hello` follows. */
  | {type: 'end'}
  | {type: 'bye'};

export interface ModReply {
  /** `tool.end`: user instructions to hand the model with the tool's result. */
  steers?: string[];
  /** `prompt`: voice took the typed text, so it does not start a turn. */
  handled?: boolean;
  /** `say`: what the tool answers the agent. */
  text?: string;
  isError?: boolean;
}

/** Heads the hidden row that writes the voice conversation back for the model. */
export const VOICE_TRANSCRIPT_HEADER = '[AmphionLive voice conversation]';
const SPEAKERS = {user: 'User', assistant: 'AmphionLive'} as const;

/** The row `transcript` carries: the header, then one `Speaker: text` line per turn. */
export function voiceTranscript(
  entries: ReadonlyArray<{role: 'user' | 'assistant'; text: string}>
): string {
  const lines = entries.map(entry => `${SPEAKERS[entry.role]}: ${entry.text}`);
  return [VOICE_TRANSCRIPT_HEADER, ...lines].join('\n');
}

/** `/live` actions that ask the person something in the dialog pane. */
export const DIALOG_ACTIONS: readonly string[] = [
  'setup',
  'devices',
  'config',
  'mode',
  'voice',
  'export',
];

/**
 * Every `/live` action, as completion offers it: the controller's table for
 * Claude Code, copied here because a mod imports only its own folder.
 * `tests/live-actions.test.ts` keeps the two equal.
 */
export const LIVE_ACTIONS: ReadonlyArray<{value: string; description: string; lab?: boolean}> = [
  {value: 'talk', description: 'Push-to-talk: say one thing (starts voice when it is off)'},
  {value: 'mute', description: 'Mute the microphone'},
  {value: 'unmute', description: 'Unmute the microphone'},
  {value: 'setup', description: 'Turn the AmphionLive switches on or off in one list'},
  {value: 'devices', description: 'Pick the microphone and speaker'},
  {value: 'voice', description: 'Pick the voice'},
  {value: 'config', description: 'Show or edit the voice frontend configuration'},
  {
    value: 'login',
    description:
      'Sign this computer in to your AmphionLive account, for the voice front end on its server',
  },
  {value: 'logout', description: 'Sign this computer out of your AmphionLive account'},
  {value: 'record', description: 'Show whether sessions are recorded', lab: true},
  {value: 'export', description: 'Export a past session log', lab: true},
  {value: 'mode', description: 'Switch AmphionLive-1.0 between delegation and Q&A', lab: true},
];

/** The settings `/live config` edits, as completion offers them. */
export const CONFIG_KEYS: ReadonlyArray<{key: string; title: string}> = [
  {key: 'provider', title: 'Realtime frontend provider'},
  {key: 'model', title: 'Realtime model'},
  {key: 'voice', title: 'Voice'},
  {key: 'protocol', title: 'Wire protocol'},
  {key: 'transport', title: 'Transport (webrtc or websocket)'},
  {key: 'websocketUrl', title: 'WebSocket endpoint'},
  {key: 'baseUrl', title: 'HTTP base URL'},
  {key: 'apiKey', title: 'API key (written to the .env beside the configuration)'},
];

/** Completes `/live` arguments: the actions, then the settings `/live config` edits. */
export function liveCompletions(prefix: string): Array<{value: string; description: string}> {
  const typed = prefix.trimStart().toLowerCase();
  return [
    ...LIVE_ACTIONS,
    ...CONFIG_KEYS.map(field => ({value: `config ${field.key}`, description: field.title})),
  ].filter(
    item => item.value.toLowerCase().startsWith(typed) && item.value.toLowerCase() !== typed
  );
}
