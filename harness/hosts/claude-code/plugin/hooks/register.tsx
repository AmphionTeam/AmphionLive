/**
 * The AmphionLive mod: Claude Code's side of AmphionLive. It starts the host process
 * (`amphionlive-claude-host`, built from this package's `src/`) the first time
 * voice is asked for, tells it what Claude Code does as one `ModEvent` per HTTP
 * POST to the host's Unix socket, and carries out the `HostMessage` lines the
 * host writes on its stdout. Voice itself (microphone, speaker, the realtime
 * model) lives in the host; this module only draws and relays.
 *
 * A session that never touches voice costs nothing: no host runs, and the
 * agent's turns and tools are relayed only while the host asks for them.
 */
import {atom, read, update} from 'claude-code';
import type {EngineInterface, Register} from 'claude-code';
import type {AmphionLiveDialogRequest} from '../types';
import {matchModLanguage, modText, type ModLanguage, type ModMessage} from './messages';
import {
  AUTOSTART_FILE,
  DIALOG_ACTIONS,
  PROTOCOL_VERSION,
  liveCompletions,
  type AgentSetup,
  type ComposerDraft,
  type HostMessage,
  type HostRequest,
  type ModEvent,
  type ModReply,
  type ModSwitches,
  type StepChunk,
} from './protocol';

const PLUGIN = 'amphionlive';
const SAY_TOOL = 'say';
const SAY_TOOL_ID = `mcp__${PLUGIN}__${SAY_TOOL}`;
const DIALOG_PANE = 'amphionlive-dialog';
/** Streaming chunks are sent in batches at most this often. */
const CHUNK_FLUSH_MS = 100;
/** How long the host has to announce its socket. */
const READY_TIMEOUT_MS = 20_000;
/** A toast shows a few short lines; a longer notice goes in the conversation. */
const TOAST_CHARS = 100;

/** The language the mod draws in: the host's, once it is ready; the environment's before. */
let language: ModLanguage = 'en';

function t(key: ModMessage, params: Record<string, string | number> = {}): string {
  return modText(language, key, {reinstall: modText(language, 'reinstall'), ...params});
}

/** `AMPHIONLIVE_LANGUAGE`, then the POSIX locale variables; the host also reads the config file. */
async function environmentLanguage($: EngineInterface): Promise<ModLanguage> {
  // The engine lists what a module reads, so each name is spelled out.
  return (
    matchModLanguage(
      (await $.env.get('AMPHIONLIVE_LANGUAGE')) ?? (await $.env.get('LIVECODE_LANGUAGE'))
    ) ??
    matchModLanguage(await $.env.get('LC_ALL')) ??
    matchModLanguage(await $.env.get('LC_MESSAGES')) ??
    matchModLanguage(await $.env.get('LANG')) ??
    'en'
  );
}

const footer = atom({plugin: 'amphionlive', key: 'footer'} as const, null);
const dialog = atom({plugin: 'amphionlive', key: 'dialog'} as const, null);

const NO_SWITCHES: ModSwitches = {
  say: false,
  guidance: false,
  typed: false,
  recordSetup: false,
  events: false,
};

const VOICE_GUIDANCE_ID = 'amphionlive-voice';

/** The voice frontend speaks; this is added to the system prompt while it listens. */
const VOICE_GUIDANCE = `AmphionLive voice session: the user is talking to you through a voice assistant that speaks your progress and results aloud.
- During longer work, include brief user-facing progress text in your assistant messages between tool calls, so the user hears what you are doing without watching the screen. Before each new step or after a meaningful finding, write one short sentence saying what you found or what you do next. Do not narrate routine commands.
- Open your final reply with a one- or two-sentence plain-language summary that works when heard. Keep code, paths, and logs below it, only where they help.
- Ask any clarifying question in ordinary assistant text.`;

const SAY_DESCRIPTION =
  'Say something to the user through the AmphionLive voice assistant, even while they are not watching the screen. ' +
  'Use kind "remind" for a reminder the user asked for, and "report" for a short update on long-running work. ' +
  'Keep the message to one or two plain sentences that work when heard.';

type DialogRequest = AmphionLiveDialogRequest;

/** What a dismissed dialog answers, per kind. */
function dismissed(request: DialogRequest): unknown {
  switch (request.kind) {
    case 'select':
      return -1;
    case 'input':
      return null;
    case 'confirm':
      return false;
    case 'setup':
      return null;
  }
}

// The module's own variables last one load.
/** How to start the host, decided once per session. */
let hostCommand: {argv: string[]; cwd: string} | undefined;
/** The running host's loop; undefined while no host runs. */
let hostRun: Promise<void> | undefined;
let socket: string | undefined;
// Past the start timeout events are dropped, until the host announces itself after all.
let hostLate = false;
// The host found speaks another protocol; no other is started this session.
let hostIncompatible = false;
// Why the last host did not start or ended early, for the `/live` reply.
let hostFailure: string | undefined;
const readyWaiters: Array<(socket: string | undefined) => void> = [];
let switches = NO_SWITCHES;
let interactive = true;
let cwd = '';
// The Claude Code session the host serves; `/clear` and a resume move on to another.
let boundSession: string | undefined;
// A `/live` action that may ask something holds the pane it opened until the host is done.
let paneHeld = false;
let typing = false;
// What draft mode last put in the prompt box, and what the box held before the
// draft; the person's own edits are left alone, and come back when the draft goes.
let draftText: string | undefined;
let draftBase = '';
// Drafts edit the box one at a time, so a clear never races a fill.
let composing: Promise<unknown> = Promise.resolve();
let composedPrompt = '';
// The mod can abort a coding turn to redirect spoken work without ending the call.
let voiceAbortTurn: string | undefined;
// The footer the host sent last. Lines are handled concurrently, so each write
// stores this rather than its own message: a late write never brings back an older one.
let latestFooter: string | null = null;
// Events go out in the order they happened.
let outbox: Promise<unknown> = Promise.resolve();
// Dialog requests take turns in the one pane.
let dialogs: Promise<unknown> = Promise.resolve();
let dialogSequence = 0;
const answerDialog = new Map<number, (value: unknown) => void>();

/** Whether the agent's turns and tools go to the host: it runs, and asked for them. */
function relaying(): boolean {
  return socket !== undefined && switches.events;
}

/** The host's socket once it announced it; undefined when none runs, it failed or is late. */
function whenReady(): Promise<string | undefined> {
  if (socket || !hostRun || hostLate) return Promise.resolve(socket);
  return new Promise(resolve => readyWaiters.push(resolve));
}

function markReady(path: string | undefined): void {
  for (const resolve of readyWaiters.splice(0)) resolve(path);
}

function hello(): ModEvent {
  return {type: 'hello', sessionId: boundSession ?? '', cwd, interactive};
}

/** Tells the host when Claude Code moved on to another session since it was told. */
async function bind($: EngineInterface): Promise<void> {
  const sessionId = await $.session.id();
  if (sessionId === boundSession) return;
  boundSession = sessionId;
  // Before the host is up, its first hello carries the new id.
  if (socket) void send($, hello());
}

async function post($: EngineInterface, event: ModEvent, to?: string): Promise<ModReply> {
  const path = to ?? socket ?? (await whenReady());
  if (!path) return {};
  try {
    const response = await $.http.fetch('http://amphionlive/event', {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify(event),
      socketPath: path,
    });
    if (!response.ok) {
      $.ui.log(`amphionlive: ${event.type} answered ${response.status} ${response.text}`, {
        to: 'debug',
      });
      return {};
    }
    return (response.text ? JSON.parse(response.text) : {}) as ModReply;
  } catch (error) {
    $.ui.log(`amphionlive: ${event.type} failed: ${String(error)}`, {to: 'debug'});
    return {};
  }
}

/** Sends one event after every event sent before it, and resolves to its reply. */
function send($: EngineInterface, event: ModEvent): Promise<ModReply> {
  const sent = outbox.then(() => post($, event));
  outbox = sent.catch(() => undefined);
  return sent;
}

// ---- The host process ----------------------------------------------------------

/** Starts the host unless one runs; its ready line sends the hello. */
function startHost($: EngineInterface): void {
  if (hostRun || !hostCommand || hostIncompatible) return;
  const run = runHost($, hostCommand.argv, hostCommand.cwd);
  hostRun = run;
  // Cleared here, after the assignment: a start that fails at once settles first.
  void run.finally(() => {
    if (hostRun !== run) return;
    hostRun = undefined;
    markReady(undefined);
  });
}

/** The host's announcement, when `line` is one. */
function announcement(line: string): {version: number; language?: string} | undefined {
  try {
    const message = JSON.parse(line) as HostMessage;
    return message.type === 'ready' ? message : undefined;
  } catch {
    return undefined;
  }
}

/** The host's socket, starting the host first when none runs. */
function ensureReady($: EngineInterface): Promise<string | undefined> {
  startHost($);
  return whenReady();
}

async function runHost($: EngineInterface, argv: string[], cwd: string): Promise<void> {
  let buffered = '';
  hostFailure = undefined;
  const timeout = $.clock.after(READY_TIMEOUT_MS, () => {
    if (socket) return;
    $.ui.toast(t('slowStart'));
    hostLate = true;
    markReady(undefined);
  });
  try {
    const child = $.process.spawn({argv, cwd});
    reading: for await (const {stream, text} of child) {
      if (stream === 'stderr') {
        $.ui.log(`amphionlive-host: ${text.trimEnd()}`, {to: 'debug'});
        continue;
      }
      buffered += text;
      let newline: number;
      while ((newline = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, newline).trim();
        buffered = buffered.slice(newline + 1);
        if (!line) continue;
        const announced = announcement(line);
        language = matchModLanguage(announced?.language) ?? language;
        if (announced && announced.version !== PROTOCOL_VERSION) {
          // Leaving the loop ends the host; nothing it says would be understood.
          hostIncompatible = true;
          $.ui.toast(t('otherProtocolVersion', {host: announced.version, mod: PROTOCOL_VERSION}));
          break reading;
        }
        void handleLine($, line);
      }
    }
    if (!hostIncompatible) {
      const ended = await child.result;
      $.ui.log(`amphionlive: the voice host exited (${ended.signal ?? ended.code})`, {to: 'debug'});
      if (!socket) hostFailure = `it exited (${ended.signal ?? ended.code}) before it was ready`;
    }
  } catch (error) {
    hostFailure = error instanceof Error ? error.message : String(error);
    $.ui.log(`amphionlive: the voice host could not start: ${hostFailure}`, {to: 'debug'});
  } finally {
    timeout.cancel?.();
    // The next `/live` starts a new host (`startHost` clears the run itself).
    socket = undefined;
    hostLate = false;
    typing = false;
    // Past an unload nothing is left to clear.
    try {
      const offered = switches.say;
      switches = NO_SWITCHES;
      if (offered) $.ui.invalidate('tool.describe');
      latestFooter = null;
      await update($, footer, () => null);
    } catch {
      // The module is gone.
    }
  }
}

async function handleLine($: EngineInterface, line: string): Promise<void> {
  let message: HostMessage;
  try {
    message = JSON.parse(line) as HostMessage;
  } catch {
    $.ui.log(`amphionlive-host: ${line}`, {to: 'debug'});
    return;
  }
  try {
    await handleMessage($, message);
  } catch (error) {
    $.ui.log(`amphionlive: ${message.type} failed: ${String(error)}`, {to: 'debug'});
  }
}

async function handleMessage($: EngineInterface, message: HostMessage): Promise<void> {
  switch (message.type) {
    case 'ready': {
      // Hello goes first, ahead of the events queued while the host started.
      await post($, hello(), message.socket);
      socket = message.socket;
      hostLate = false;
      markReady(message.socket);
      return;
    }
    case 'footer':
      latestFooter = message.text;
      await update($, footer, () => latestFooter);
      return;
    case 'switches': {
      const sayChanged = message.switches.say !== switches.say;
      switches = message.switches;
      if (sayChanged) $.ui.invalidate('tool.describe');
      // Drafts are reported again from a clean slate once typed input returns.
      if (!switches.typed) typing = false;
      return;
    }
    case 'notify':
      // A toast is drawn under the plugin's name, a few short lines wide. A warning, an
      // error or a long notice goes in the conversation instead, where all of it shows.
      if (message.level === 'info' && message.text.length <= TOAST_CHARS) $.ui.toast(message.text);
      else logLines($, message.text);
      return;
    case 'submit':
      await $.prompt.submit({text: message.text, asUser: true});
      return;
    case 'abort':
      voiceAbortTurn = message.turnId;
      try {
        await $.turn.abort({turnId: message.turnId});
      } catch (error) {
        if (voiceAbortTurn === message.turnId) voiceAbortTurn = undefined;
        throw error;
      }
      return;
    case 'command':
      await $.command.run({command: message.command, args: message.args});
      return;
    case 'log':
      // Its own row in the conversation, in order, under the plugin's name.
      logLines($, message.text);
      return;
    case 'transcript':
      await $.session.append({
        message: {type: 'user', content: [{type: 'text', text: message.text}]},
      });
      return;
    case 'compose': {
      const composed = composing.then(() => compose($, message.draft));
      composing = composed.catch(() => undefined);
      await composed;
      return;
    }
    case 'request':
      void answer($, message.id, message.request);
      return;
    case 'released':
      await releasePane($);
      return;
  }
}

async function answer($: EngineInterface, id: number, request: HostRequest): Promise<void> {
  let reply: ModEvent;
  try {
    reply = {type: 'reply', id, ok: true, value: await fulfil($, request)};
  } catch (error) {
    reply = {type: 'reply', id, ok: false, error: String(error)};
  }
  await send($, reply);
}

async function fulfil($: EngineInterface, request: HostRequest): Promise<unknown> {
  switch (request.kind) {
    case 'context': {
      const messages = await $.session.messages();
      return messages.map(({role, text}) => ({role, text}));
    }
    case 'commands': {
      const commands = await $.command.list();
      return commands.map(({name, description, source}) => ({name, description, source}));
    }
    case 'summarize': {
      const result = await $.model.complete({
        model: await $.session.model(),
        system: request.system,
        prompt: request.text,
        maxTokens: request.maxTokens,
      });
      if (!result.isAnswered) throw new Error(`the summary failed: ${result.reason}`);
      return result.text;
    }
    case 'complete': {
      const result = await $.model.complete({
        model: request.model,
        system: request.system,
        prompt: request.prompt,
        maxTokens: request.maxTokens,
      });
      if (!result.isAnswered) throw new Error(`the completion failed: ${result.reason}`);
      return result.text;
    }
    default:
      return ask($, request);
  }
}

// ---- Draft mode ------------------------------------------------------------------

/**
 * Draft mode's composer: a new draft is added to the prompt box, a cleaned-up
 * one replaces the transcription it came from where that is still there, and
 * `null` puts back what the box held before the draft, only while the box holds
 * exactly what drafts put there, so the person's own edits are never lost.
 *
 * `prompt.fill` raises no `prompt.edit`, so the typing state the host watches
 * (an emptied box discards the draft) is kept here for what drafts fill in.
 */
async function compose($: EngineInterface, draft: ComposerDraft | null): Promise<void> {
  const {text: current} = await $.prompt.read();
  if (draft === null) {
    if (draftText !== undefined && current === draftText) await fillDraft($, draftBase);
    draftText = undefined;
    return;
  }
  let next: string;
  if (draft.replaces !== undefined) {
    if (!current.includes(draft.replaces)) return;
    next = current.replace(draft.replaces, () => draft.text);
    // Once the person has edited the draft, a clear leaves the box to them.
    if ((await fillDraft($, next)) && current === draftText) draftText = next;
    return;
  }
  if (draftText === undefined || current !== draftText) draftBase = current;
  next = current.trim() ? `${current.replace(/\s+$/, '')}\n${draft.text}` : draft.text;
  if (await fillDraft($, next)) draftText = next;
}

/** Fills the prompt box for a draft and tells the host when it went empty or stopped being. */
async function fillDraft($: EngineInterface, text: string): Promise<boolean> {
  const {isFilled} = await $.prompt.fill({text});
  if (!isFilled) return false;
  const now = text.trim() !== '';
  if (now !== typing && socket) {
    typing = now;
    void send($, {type: 'draft', typing: now});
  }
  return true;
}

/** `$.ui.log` draws one line, so a text of several goes as one row per line it has. */
function logLines($: EngineInterface, text: string): void {
  for (const line of text.split('\n')) if (line.trim()) $.ui.log(line);
}

// ---- Dialogs ---------------------------------------------------------------------

/** Shows one host dialog in the pane, after any already showing; resolves to its answer. */
function ask($: EngineInterface, request: DialogRequest): Promise<unknown> {
  if (!interactive) return Promise.resolve(dismissed(request));
  const shown = dialogs.then(
    () =>
      new Promise<unknown>(resolve => {
        const id = ++dialogSequence;
        answerDialog.set(id, resolve);
        const rows = request.kind === 'setup' ? request.rows : undefined;
        // In the pane the person's command opened, this only retitles it.
        void update($, dialog, () => ({id, request, ...(rows ? {rows} : {})}))
          .then(() =>
            $.ui.open({
              id: DIALOG_PANE,
              title: request.title,
              focus: true,
              closeOnEscape: true,
              rows: dialogRows(request),
            })
          )
          .then(async opened => {
            // An unasked pane waits undrawn on a narrow terminal; the question stays open.
            if (!opened.isPlaced) {
              $.ui.toast(t('narrowPane', {title: request.title}));
              return;
            }
            // Opening a pane that is already open only retitles it, so the keys go to the
            // new question here.
            await $.ui.focus({requestId: DIALOG_PANE, key: focusKey(request)});
          })
          .catch(error =>
            $.ui.log(`amphionlive: the dialog could not take the keys: ${String(error)}`, {
              to: 'debug',
            })
          );
      })
  );
  dialogs = shown.catch(() => undefined);
  return shown;
}

async function settle($: EngineInterface, id: number, value: unknown): Promise<void> {
  const resolve = answerDialog.get(id);
  if (!resolve) return;
  answerDialog.delete(id);
  // The command may ask again; reopening the pane later would no longer be the person's.
  // Its answered question stays drawn until then, since a pane drawn without a control
  // gives the keys back to the prompt and could not take them again for the next one.
  if (paneHeld) {
    resolve(value);
    return;
  }
  await update($, dialog, current => (current?.id === id ? null : current));
  resolve(value);
  await $.ui.close({id: DIALOG_PANE});
}

/** The person's `/live` action opens the pane its questions will show in. */
async function holdPane($: EngineInterface): Promise<void> {
  paneHeld = true;
  await $.ui.open({
    id: DIALOG_PANE,
    title: 'AmphionLive',
    focus: true,
    closeOnEscape: true,
    rows: 4,
  });
}

/** The host finished the action: the pane goes unless a question still shows. */
async function releasePane($: EngineInterface): Promise<void> {
  if (!paneHeld) return;
  paneHeld = false;
  const current = await read($, dialog);
  if (current && answerDialog.has(current.id)) return;
  await update($, dialog, () => null);
  await $.ui.close({id: DIALOG_PANE});
}

/**
 * Where the host keeps AmphionLive's data for Claude Code. The host leaves a file
 * there while remembered switches need it from the start of a session.
 */
async function dataDir($: EngineInterface): Promise<string | undefined> {
  const named =
    (await $.env.get('AMPHIONLIVE_CLAUDE_DIR')) ?? (await $.env.get('LIVECODE_CLAUDE_DIR'));
  if (named) return named;
  // USERPROFILE first: it is Node's home on Windows, where HOME may be set as well.
  const home = (await $.env.get('USERPROFILE')) || (await $.env.get('HOME'));
  if (!home) return undefined;
  const current = `${home}/.claude/amphionlive`;
  const legacy = `${home}/.claude/livecode`;
  return !(await $.fs.exists(current)) && (await $.fs.exists(legacy)) ? legacy : current;
}

export const register: Register = on => {
  // ---- Session ---------------------------------------------------------------------

  on('session.start', async ($, e, next) => {
    const started = await next(e);
    voiceAbortTurn = undefined;
    interactive = e.isInteractive;
    cwd = e.cwd;
    language = await environmentLanguage($);
    boundSession = await $.session.id();
    latestFooter = null;
    await update($, footer, () => null);
    await update($, dialog, () => null);
    await $.command.register({
      name: 'live',
      description: t('commandDescription'),
      argumentHint: '[talk|mute|setup]',
    });
    await $.tool.register({
      name: SAY_TOOL,
      description: SAY_DESCRIPTION,
      inputSchema: {
        type: 'object',
        properties: {
          kind: {type: 'string', enum: ['remind', 'report']},
          message: {type: 'string', description: 'What the voice says to the user.'},
        },
        required: ['kind', 'message'],
      },
    });
    // The npm package carries the host in the plugin's own dist/; a checkout builds it beside.
    const packaged = `${$.plugin.root}/dist/host.js`;
    const host =
      (await $.env.get('AMPHIONLIVE_CLAUDE_HOST')) ??
      (await $.env.get('LIVECODE_CLAUDE_HOST')) ??
      ((await $.fs.exists(packaged)) ? packaged : `${$.plugin.root}/../dist/src/host.js`);
    const node =
      (await $.env.get('AMPHIONLIVE_CLAUDE_NODE')) ??
      (await $.env.get('LIVECODE_CLAUDE_NODE')) ??
      'node';
    hostCommand = {argv: [node, host], cwd: e.cwd};
    hostIncompatible = false;
    // The host starts with the first `/live`, or now when remembered agent
    // notices want the say tool offered from the start.
    const dir = await dataDir($);
    if (dir && (await $.fs.exists(`${dir}/${AUTOSTART_FILE}`))) startHost($);
    return started;
  });

  on('session.end', async ($, e, next) => {
    if (socket) {
      // After `/clear` or a resume Claude Code goes on under another session, with no session.start.
      const goesOn = e.reason === 'clear' || e.reason === 'resume';
      await Promise.race([
        send($, {type: goesOn ? 'end' : 'bye'}),
        $.clock.sleep(Math.max(0, next.budget.remainingMs - 200)),
      ]);
    }
    return next(e);
  });

  // ---- /live -----------------------------------------------------------------------

  on('command.run', {command: 'live'}, async ($, e) => {
    if (!(await ensureReady($))) {
      return {
        text: hostIncompatible
          ? t('otherProtocol')
          : hostLate
            ? t('stillStarting')
            : t('couldNotStart', {
                reason: hostFailure ? t('failureDetail', {reason: hostFailure}) : '',
              }),
      };
    }
    await bind($);
    const args = e.args.trim();
    if (args === 'talk') {
      await send($, {type: 'talk'});
      return {};
    }
    const [verb = ''] = args.toLowerCase().split(/\s+/, 1);
    // Opened here, by the person's command, the pane shows at any terminal width;
    // one the host opened later would wait undrawn below 144 columns.
    const asks = interactive && DIALOG_ACTIONS.includes(verb);
    if (asks) await holdPane($);
    await send($, {type: 'live', args, ...(asks ? {hold: true} : {})});
    return {};
  });

  on('prompt.autocomplete', async ($, e, next) => {
    const found = await next(e);
    const match = /^\/live\s+(.*)$/.exec(e.text.slice(0, e.cursor));
    if (!match) return found;
    const typed = match[1] ?? '';
    // A suggestion replaces the token at the cursor, so offer the rest from that token on.
    const head = typed.length - e.token.length;
    const suggestions = liveCompletions(typed)
      .filter(item => item.value.length > head)
      .map(item => ({
        text: item.value.slice(head),
        label: item.value,
        description: item.description,
      }));
    return {suggestions: [...found.suggestions, ...suggestions]};
  });

  // ---- The agent's turns -----------------------------------------------------------
  // Relayed only while the host asks for them: voice is on, or the agent may speak.

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e);
    composedPrompt = composed.sections.map(section => section.text).join('\n\n');
    if (!switches.guidance) return composed;
    const sections = [
      ...composed.sections,
      {id: VOICE_GUIDANCE_ID, text: VOICE_GUIDANCE, scope: 'session' as const},
    ];
    if (switches.recordSetup) composedPrompt += `\n\n${VOICE_GUIDANCE}`;
    return {...composed, sections};
  });

  on('turn.start', async ($, e, next) => {
    const started = await next(e);
    if (!relaying()) return started;
    await bind($);
    void send($, {type: 'turn.start', turnId: e.turnId, text: e.text});
    return started;
  });

  on('turn.step', async function* ($, e, next) {
    if (e.agentId || !relaying()) return yield* next(e);
    void send($, {type: 'step.start', turnId: e.turnId, index: e.index});
    let pending: StepChunk[] = [];
    let flushedAt = await $.clock.now();
    // The request is out by its first chunk, so this step's system prompt is composed.
    let systemPrompt: string | undefined;
    const flush = () => {
      if (pending.length === 0) return;
      void send($, {type: 'chunks', chunks: pending});
      pending = [];
    };
    const stream = next(e);
    for await (const chunk of stream) {
      systemPrompt ??= composedPrompt;
      switch (chunk.kind) {
        case 'text':
        case 'thinking':
          pending.push({kind: chunk.kind, text: chunk.text});
          break;
        case 'tool':
          pending.push({kind: 'tool', id: chunk.id, name: chunk.name});
          break;
        case 'input':
          pending.push({kind: 'input', json: chunk.json});
          break;
      }
      const now = await $.clock.now();
      if (chunk.kind === 'tool' || now - flushedAt >= CHUNK_FLUSH_MS) {
        flush();
        flushedAt = now;
      }
      yield chunk;
    }
    flush();
    const result = await stream.result;
    let setup: AgentSetup | undefined;
    if (switches.recordSetup) {
      const tools = await $.tool.list();
      setup = {
        at: await $.clock.now(),
        systemPrompt: systemPrompt ?? composedPrompt,
        tools: tools.map(({name, description}) => ({name, description, parameters: null})),
      };
    }
    void send($, {
      type: 'step.end',
      stopReason: result.stopReason,
      answer: result.answer,
      tools: result.toolUses.length,
      ...(setup ? {setup} : {}),
    });
    return result;
  });

  on('tool.call', async ($, e, next) => {
    // The tool is this mod's to answer from any loop; the host decides whether voice can say it.
    if (e.tool === SAY_TOOL_ID) {
      const input = e as unknown as {kind?: unknown; message?: unknown};
      const said: ModReply = (await ensureReady($))
        ? await send($, {
            type: 'say',
            kind: typeof input.kind === 'string' ? input.kind : 'report',
            message: typeof input.message === 'string' ? input.message : '',
          })
        : {};
      const text = said.text ?? 'AmphionLive voice is off; nothing was said.';
      return said.text === undefined || said.isError
        ? {isError: true, result: text, text}
        : {result: text, text};
    }
    if (e.agentId || !relaying()) return next(e);
    const {tool, tool_use_id: id, ...input} = e as {tool: string; tool_use_id: string};
    void send($, {type: 'tool.start', id, name: tool, input});
    const ran = await next(e);
    if (ran.deny !== undefined) {
      void send($, {type: 'tool.end', id, name: tool, isError: true, text: ran.deny});
      return ran;
    }
    const text = ran.text ?? (typeof ran.result === 'string' ? ran.result : null);
    const {steers = []} = await send($, {
      type: 'tool.end',
      id,
      name: tool,
      isError: ran.isError === true,
      text,
    });
    if (steers.length === 0) return ran;
    return {...ran, context: [...(ran.context ?? []), ...steers]};
  });

  on('tool.describe', {tool: SAY_TOOL_ID}, async ($, e, next) => {
    const described = await next(e);
    // While the agent may speak, the tool sits in the prompt's list rather than behind search.
    return switches.say ? {...described, isDeferred: false} : described;
  });

  on('turn.complete', async ($, e, next) => {
    const completed = await next(e);
    if (!e.agentId && relaying()) {
      const voiceRequested = voiceAbortTurn === e.turnId;
      if (voiceRequested) voiceAbortTurn = undefined;
      void send($, {type: 'turn.complete', turnId: e.turnId, answer: e.answer, reason: e.reason});
      if (switches.guidance && e.reason === 'aborted' && !voiceRequested)
        await send($, {type: 'live', args: 'stop'});
    }
    return completed;
  });

  // ---- The composer ----------------------------------------------------------------

  on('prompt.submit', async ($, e, next) => {
    if (e.origin.kind !== 'composer' || !switches.typed || !socket) return next(e);
    await bind($);
    const {handled} = await send($, {
      type: 'prompt',
      text: e.text,
      attachments: e.attachments?.length ?? 0,
    });
    return handled ? {drop: t('sentToVoice')} : next(e);
  });

  on('prompt.edit', async ($, e, next) => {
    const box = await next(e);
    if (switches.guidance && e.key?.key === 'c' && e.key.ctrl && !e.key.shift && !e.key.meta) {
      await send($, {type: 'live', args: 'stop'});
      return box;
    }
    if (!switches.typed || !socket) return box;
    const now = box.text.trim() !== '';
    if (now !== typing) {
      typing = now;
      void send($, {type: 'draft', typing: now});
    }
    return box;
  });

  // ---- Drawing ---------------------------------------------------------------------

  // AmphionLive's state shows as one dim line just above the prompt; a survey takes the band.
  on('ui.render', {component: 'AbovePrompt'}, async ($, e, next) => {
    const text = await read($, footer);
    if (!text || e.props.hasSurvey) return next(e);
    const {Text} = $.ui.resolve(e);
    return <Text dimColor>{text}</Text>;
  });

  on('ui.render', {component: 'Pane', requestId: DIALOG_PANE}, async ($, e) => {
    const current = await read($, dialog);
    if (e.surface === 'mobile') {
      const {Text} = $.ui.resolve(e);
      return <Text dimColor>{t('answerInTerminal')}</Text>;
    }
    const {Box, Button, Input, Text} = $.ui.resolve(e);
    if (!current) return <Text dimColor>AmphionLive…</Text>;
    const {id, request} = current;
    switch (request.kind) {
      case 'select':
        return (
          <Box flexDirection="column">
            {request.options.map((option, index) => (
              <Button
                key={`option-${index}`}
                plain
                autoFocus={index === 0 ? true : undefined}
                label={option}
                onPress={() => void settle($, id, index)}
              />
            ))}
          </Box>
        );
      case 'input':
        return (
          <Input
            key="value"
            autoFocus
            {...(request.value !== undefined ? {value: request.value} : {})}
            {...(request.placeholder !== undefined ? {placeholder: request.placeholder} : {})}
            onSubmit={value => void settle($, id, value)}
          />
        );
      case 'confirm':
        return (
          <Box flexDirection="column">
            <Text>{request.message}</Text>
            <Box flexDirection="row">
              <Button
                key="yes"
                hotkey="y"
                variant="primary"
                autoFocus
                label={t('yes')}
                onPress={() => void settle($, id, true)}
              />
              <Button
                key="no"
                hotkey="n"
                label={t('no')}
                onPress={() => void settle($, id, false)}
              />
            </Box>
          </Box>
        );
      case 'setup': {
        const rows = current.rows ?? request.rows;
        return (
          <Box flexDirection="column">
            {rows.map((row, index) => (
              <Button
                key={`row-${row.id}`}
                plain
                autoFocus={index === 0 ? true : undefined}
                onPress={() => {
                  const enabled = !row.enabled;
                  void update($, dialog, latest =>
                    latest?.id === id
                      ? {
                          ...latest,
                          rows: (latest.rows ?? request.rows).map(one =>
                            one.id === row.id ? {...one, enabled} : one
                          ),
                        }
                      : latest
                  );
                  void send($, {type: 'setup.toggle', id: row.id, enabled});
                }}
              >
                {row.enabled ? '[x] ' : '[ ] '}
                {row.label} <Text dimColor>{row.description}</Text>
              </Button>
            ))}
            {request.actions.map(action => (
              <Button
                key={`action-${action.id}`}
                plain
                onPress={() => void settle($, id, action.id)}
              >
                {action.label} › <Text dimColor>{action.description}</Text>
              </Button>
            ))}
            <Text dimColor>{request.hint}</Text>
            <Button
              key="done"
              variant="primary"
              label={t('done')}
              onPress={() => void settle($, id, null)}
            />
          </Box>
        );
      }
    }
  });

  on('ui.close', {id: DIALOG_PANE}, async ($, e, next) => {
    const closed = await next(e);
    const current = await read($, dialog);
    if (current) await settle($, current.id, dismissed(current.request));
    // An answered question kept for the next one goes with the pane.
    await update($, dialog, () => null);
    return closed;
  });
};

/** The control a question's keys start on, by the key the pane draws it under. */
function focusKey(request: DialogRequest): string {
  switch (request.kind) {
    case 'select':
      return 'option-0';
    case 'input':
      return 'value';
    case 'confirm':
      return 'yes';
    case 'setup':
      return `row-${request.rows[0]?.id}`;
  }
}

/** How tall the dialog pane opens: its content and a little room. */
function dialogRows(request: DialogRequest): number {
  switch (request.kind) {
    case 'select':
      return Math.min(20, request.options.length + 2);
    case 'input':
      return 4;
    case 'confirm':
      return 5;
    case 'setup':
      return Math.min(24, request.rows.length + request.actions.length + 4);
  }
}
