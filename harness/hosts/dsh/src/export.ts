/** DSH-native session reads converted to the shared AmphionLive export format. */
import {amphionLiveEnv} from '@amphionlive/core/local-config';
import {mkdir, mkdtemp, rename, rm, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {isAbsolute, join, resolve} from 'node:path';
import {
  buildAgentMessages,
  buildVoiceSample,
  spokenVoice,
  type ExportEvent,
  type FineTuneExport,
  type FineTuneMessage,
  type FineTuneSample,
  type FineTuneTool,
  type AmphionLiveExport,
  type ReadExportOptions,
  type SpokenLine,
} from '@amphionlive/recording/export-format';
import type {VoiceLogItem} from '@amphionlive/recording/voice-log';
import type {DshAnyEvent, DshModelMessage, DshSession} from './dsh-types.js';
import {readExportLogs} from './export-log.js';
import {decodeAmphionLiveNote, LIVE_NOTE_COMMAND, type AmphionLiveNote} from './notes.js';
import {readSessionEvents} from './session-log.js';

export interface DshReadExportOptions extends ReadExportOptions {
  /** Identifies the realtime session even when its setup predates the audio clock. */
  voiceSessionId?: string;
  /** Capture failures reported by the running journal, retained in export metadata. */
  warnings?: readonly string[];
}

export interface DshExportRead {
  exported: AmphionLiveExport;
  fineTune: FineTuneExport;
  warnings: string[];
}

interface NoteRecord {
  event: DshAnyEvent;
  note: AmphionLiveNote;
}

interface VoiceSessionLog {
  id: string;
  setup?: Extract<VoiceLogItem, {kind: 'session'}>;
  items: VoiceLogItem[];
}

type CapturedAgent = Extract<ReturnType<typeof readExportLogs>[number], {kind: 'agent'}>;
const SURFACE_TYPES = new Set([
  'system/message',
  'developer/message',
  'user/message',
  'assistant/message',
  'tool/result',
]);

export class NotAmphionLiveSessionError extends Error {
  constructor() {
    super('Not a AmphionLive session');
    this.name = 'NotAmphionLiveSessionError';
  }
}

export function defaultExportDir(): string {
  const configured = amphionLiveEnv('AMPHIONLIVE_EXPORT_DIR');
  return configured
    ? expandHome(configured)
    : join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'amphionlive-exports');
}

/**
 * `~` as a shell would expand it. DSH started from the Dock runs in `/`, so a
 * relative directory would land there; it resolves against the home folder.
 */
export function expandHome(path: string): string {
  if (path === '~') return homedir();
  if (path.startsWith('~/')) return join(homedir(), path.slice(2));
  return isAbsolute(path) ? path : join(homedir(), path);
}

/** No agent is resumed and no model is called while interpreting a detached session. */
export function readDshAmphionLiveExport(
  session: DshSession,
  options: DshReadExportOptions = {}
): DshExportRead | undefined {
  const raw = [...session.snapshotEvents()];
  const notes = noteRecords(raw);
  const logs = readExportLogs(raw);
  const voices = new Map<string, VoiceSessionLog>();
  for (const log of logs) {
    if (log.kind !== 'voice') continue;
    let voice = voices.get(log.voiceSessionId);
    if (!voice) voices.set(log.voiceSessionId, (voice = {id: log.voiceSessionId, items: []}));
    if (log.item.kind === 'session') voice.setup = log.item;
    else voice.items.push(log.item);
  }
  if (
    !notes.some(({note}) => note.kind === 'mark' && note.data.kind === 'started') &&
    ![...voices.values()].some(voice => voice.setup)
  )
    return undefined;

  const warnings = [...new Set(options.warnings ?? [])];
  const warn = (message: string) => {
    if (!warnings.includes(message)) warnings.push(message);
  };
  const end = options.window?.to ?? Infinity;
  const prefix = raw.filter(event => event.time === undefined || event.time <= end);
  const surface = surfaceMessages(session, raw, prefix, warn);
  const names = toolNames(prefix);
  const normalized: Array<{seq: number; event: ExportEvent}> = [];
  const agentEvents: ExportEvent[] = [];
  for (const entry of surface) {
    const event = messageEvent(entry.event, entry.message, names);
    if (event) {
      normalized.push({seq: entry.event.seq, event});
      if (asRecord(entry.event.data)?.interrupted !== true) agentEvents.push(event);
    }
  }
  for (const {event, note} of notes) {
    if (note.kind !== 'exchange') continue;
    const lines = note.data.lines.map(line => ({...line})) as SpokenLine[];
    normalized.push({
      seq: event.seq,
      event: {
        type: 'spoken',
        startedAt: iso(note.data.timing?.startedAt ?? event.time ?? 0),
        endedAt: note.data.timing ? iso(note.data.timing.endedAt) : null,
        lines,
      },
    });
  }
  normalized.sort((a, b) => a.seq - b.seq);
  const insideWindow = (event: ExportEvent) => {
    const at = Date.parse(event.type === 'spoken' ? event.startedAt : event.at);
    return !options.window || (at >= options.window.from && at <= options.window.to);
  };
  const events = normalized.map(item => item.event).filter(insideWindow);
  const orderedVoices = [...voices.values()].sort(
    (a, b) => (a.setup?.at ?? Infinity) - (b.setup?.at ?? Infinity)
  );
  const selected = orderedVoices.filter((voice, index) => {
    if (!voice.setup || voice.setup.at > end) return false;
    if (options.voiceSessionId) return voice.id === options.voiceSessionId;
    if (!options.window) return true;
    const next = orderedVoices[index + 1]?.setup?.at ?? Infinity;
    return next > options.window.from;
  });
  const voiceSamples = selected
    .map(voice =>
      buildVoiceSample(
        voice.setup!,
        voice.items.filter(item => item.at <= end).sort((a, b) => a.at - b.at)
      )
    )
    .filter(sample => sample.messages.some(message => message.role !== 'system'));
  if (!voiceSamples.length && events.some(event => event.type === 'spoken')) {
    warn('The original voice setup was not captured; voice JSONL is unavailable for this history.');
  }

  const captures = logs.filter(
    (log): log is CapturedAgent => log.kind === 'agent' && log.at <= end
  );
  const results = new Map<string, Record<string, unknown>>();
  for (const log of logs) {
    const record = log as unknown as Record<string, unknown>;
    if (record.kind === 'agent-result' && typeof record.requestId === 'string') {
      results.set(record.requestId, record);
    }
  }
  const agentSamples = captures.length
    ? capturedAgentSamples(captures, results, prefix, warn)
    : historicalAgentSample(surface, prefix, warn, nativeProjectionAvailable(session, raw, prefix));
  const clock = (at: string) =>
    options.recording ? {t: Math.round(Date.parse(at) - options.recording.epochMs) / 1000} : {};
  const setup = selected.at(-1)?.setup;
  const marks = notes.filter(({note}) => note.kind === 'mark' && note.data.at <= end);
  const start = marks.find(
    ({note}) =>
      note.kind === 'mark' && note.data.kind === 'started' && (!setup || note.data.at >= setup.at)
  )?.note;
  const ended = marks
    .filter(
      ({note}) =>
        note.kind === 'mark' && note.data.kind === 'ended' && (!setup || note.data.at >= setup.at)
    )
    .at(-1)?.note;
  const latestCapture = captures.at(-1);
  const header = session.header ?? {};
  const nativeHeader = lastHeader(prefix);
  const config = asRecord(nativeHeader?.config);
  const model = latestCapture
    ? {provider: latestCapture.provider, id: latestCapture.model}
    : typeof config?.provider === 'string' && typeof config.model === 'string'
      ? {provider: config.provider, id: config.model}
      : null;
  const exported: AmphionLiveExport = {
    session: {
      id: session.id,
      harness: 'dsh',
      cwd: typeof header.cwd === 'string' ? header.cwd : '',
      path: `dsh:${session.id}`,
      model,
      thinkingLevel: typeof config?.reasoningEffort === 'string' ? config.reasoningEffort : '',
      voice: {
        model:
          setup?.model ??
          (start?.kind === 'mark' && start.data.kind === 'started'
            ? start.data.model
            : undefined) ??
          'gpt-live-1-codex',
        ...(setup
          ? {startedAt: iso(setup.at)}
          : start?.kind === 'mark'
            ? {startedAt: iso(start.data.at)}
            : {}),
        ...(ended?.kind === 'mark' ? {endedAt: iso(ended.data.at)} : {}),
        exchanges: events.filter(event => event.type === 'spoken').length,
        ...(ended?.kind === 'mark' && ended.data.kind === 'ended'
          ? {durationMs: ended.data.durationMs}
          : {}),
      },
    },
    ...(options.recording ? {recording: options.recording} : {}),
    ...(options.notices ? {frontend: {notices: options.notices}} : {}),
    training: {
      voice: options.voice
        ? options.voice.map(message => ({
            ...message,
            at: iso((options.recording?.epochMs ?? 0) + message.t * 1000),
          }))
        : spokenVoice(events, clock),
      agent: buildAgentMessages(agentEvents.filter(insideWindow), clock),
    },
    events,
    ...(warnings.length ? {warnings} : {}),
  };
  return {exported, fineTune: {voice: voiceSamples, agent: agentSamples}, warnings};
}

/** Matched successful internal commands are the durable source, not Remote history pages. */
function noteRecords(events: readonly DshAnyEvent[]): NoteRecord[] {
  const commands = new Map<string, string>();
  const notes: NoteRecord[] = [];
  for (const event of events) {
    const data = asRecord(event.data);
    if (typeof data?.commandId !== 'string') continue;
    if (event.type === 'command/run' && typeof data.name === 'string') {
      commands.set(data.commandId, data.name);
    } else if (
      event.type === 'command/done' &&
      data.kind === 'success' &&
      commands.get(data.commandId) === LIVE_NOTE_COMMAND &&
      typeof data.text === 'string'
    ) {
      const note = decodeAmphionLiveNote(data.text);
      if (note) notes.push({event, note});
    }
  }
  return notes;
}

function nativeProjectionAvailable(
  session: DshSession,
  raw: readonly DshAnyEvent[],
  prefix: readonly DshAnyEvent[]
): boolean {
  const kept = new Set(prefix);
  return (
    Boolean(session.deriveMessages || session.deriveEventMessage) &&
    !raw.some(
      event => !kept.has(event) && (SURFACE_TYPES.has(event.type) || event.type === 'image/offload')
    )
  );
}

/** The ordered replacement fold used by DSH's public Session surface. */
function surfaceMessages(
  session: DshSession,
  raw: readonly DshAnyEvent[],
  prefix: readonly DshAnyEvent[],
  warn: (message: string) => void
): Array<{event: DshAnyEvent; message: DshModelMessage}> {
  const canUseNative = nativeProjectionAvailable(session, raw, prefix);
  let nodes: number[] = [];
  if (canUseNative && session.surface) nodes = [...session.surface.nodes];
  else {
    for (const event of prefix) {
      if (!SURFACE_TYPES.has(event.type)) continue;
      const op = (event as unknown as Record<string, unknown>).surfaceOp;
      if (op === undefined) {
        warn('Historical surface markers are absent; native message order is used.');
        nodes.push(event.seq);
      } else if (op === 'append') nodes.push(event.seq);
      else {
        const replacement = asRecord(op);
        const first = nodes.indexOf(Number(replacement?.startSeq));
        const last = nodes.indexOf(Number(replacement?.endSeq));
        if (replacement?.op !== 'replace' || first < 0 || last < first) {
          throw new Error(`Invalid DSH surface replacement at seq ${event.seq}`);
        }
        nodes.splice(first, last - first + 1, event.seq);
      }
    }
  }
  const projected =
    canUseNative && session.deriveMessages
      ? new Map(
          session
            .deriveMessages()
            .flatMap(message => (message.id ? [[message.id, message] as const] : []))
        )
      : undefined;
  if (projected && !session.surface) {
    const messages = new Map(
      prefix.flatMap(event => {
        const message = eventMessage(event);
        return message?.id ? [[message.id, event] as const] : [];
      })
    );
    nodes = [...projected.keys()].flatMap(id => (messages.has(id) ? [messages.get(id)!.seq] : []));
  }
  if (
    prefix.some(event => event.type === 'image/offload') &&
    !projected &&
    !session.deriveEventMessage
  ) {
    warn('A native message projection is unavailable; projected agent JSONL is omitted.');
  }
  const bySeq = new Map(prefix.map(event => [event.seq, event]));
  return nodes.flatMap(seq => {
    const event = bySeq.get(seq);
    if (!event) return [];
    const original = eventMessage(event);
    const message =
      canUseNative && session.deriveEventMessage
        ? session.deriveEventMessage(event)
        : original?.id && projected?.has(original.id)
          ? projected.get(original.id)
          : original;
    return message ? [{event, message}] : [];
  });
}

function eventMessage(event: DshAnyEvent): DshModelMessage | undefined {
  if (!SURFACE_TYPES.has(event.type)) return undefined;
  const data = asRecord(event.data);
  const message = event.type === 'user/message' ? data : asRecord(data?.message);
  if (message && typeof message.role === 'string' && Array.isArray(message.content)) {
    if (!message.content.length && message.role !== 'user' && message.role !== 'tool')
      return undefined;
    return message as unknown as DshModelMessage;
  }
  // Old adapter fixtures kept only the compact, committed assistant stream.
  if (event.type === 'assistant/message' && Array.isArray(data?.stream)) {
    const text: string[] = [];
    const reasoning: string[] = [];
    for (const record of data.stream) {
      const item = asRecord(record);
      if (Array.isArray(item?.texts)) {
        if (item.type === 'text-chunks') text.push(item.texts.join(''));
        if (item.type === 'reasoning-chunks') reasoning.push(item.texts.join(''));
      }
      const chunk = asRecord(item?.chunk);
      if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') text.push(chunk.text);
      if (chunk?.type === 'reasoning-delta' && typeof chunk.text === 'string')
        reasoning.push(chunk.text);
    }
    return {
      role: 'assistant',
      content: [
        ...(reasoning.length ? [{type: 'reasoning', text: reasoning.join('')}] : []),
        ...(text.length ? [{type: 'text', text: text.join('')}] : []),
      ],
    };
  }
  return undefined;
}

function toolNames(events: readonly DshAnyEvent[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const event of events) {
    const data = asRecord(event.data);
    if (
      event.type === 'tool/call' &&
      typeof data?.callId === 'string' &&
      typeof data.name === 'string'
    ) {
      names.set(data.callId, data.name);
    }
    const message = eventMessage(event);
    for (const block of message?.content ?? []) {
      if (block.type === 'tool-call' && block.id && block.name) names.set(block.id, block.name);
    }
  }
  return names;
}

function messageEvent(
  event: DshAnyEvent,
  message: DshModelMessage,
  names: ReadonlyMap<string, string>
): ExportEvent | undefined {
  const at = iso(event.time ?? 0);
  if (message.role === 'user') return {type: 'user', at, text: contentText(message.content)};
  if (message.role === 'tool') {
    return {
      type: 'tool_result',
      at,
      ...(message.toolCallId ? {toolCallId: message.toolCallId} : {}),
      name: names.get(message.toolCallId ?? '') ?? '',
      isError: message.isError === true || asRecord(event.data)?.error !== undefined,
      text: contentText(message.content),
    };
  }
  if (message.role !== 'assistant') return undefined;
  const usage = asRecord(asRecord(event.data)?.usage);
  const source = asRecord(message.source);
  return {
    type: 'assistant',
    at,
    ...(typeof source?.model === 'string' ? {model: source.model} : {}),
    thinking:
      message.content
        .filter(block => block.type === 'reasoning')
        .map(block => block.text ?? '')
        .join('') || null,
    text: message.content
      .filter(block => block.type === 'text')
      .map(block => block.text ?? '')
      .join(''),
    toolCalls: message.content.flatMap(block =>
      block.type === 'tool-call' && block.id && block.name
        ? [{id: block.id, name: block.name, arguments: parseArguments(block.arguments)}]
        : []
    ),
    usage: {
      input:
        numeric(usage?.inputTokens) +
        numeric(usage?.cacheReadTokens) +
        numeric(usage?.cacheWriteTokens),
      output: numeric(usage?.outputTokens),
      reasoning: numeric(usage?.reasoningTokens),
    },
  };
}

function capturedAgentSamples(
  captures: CapturedAgent[],
  results: ReadonlyMap<string, Record<string, unknown>>,
  events: readonly DshAnyEvent[],
  warn: (message: string) => void
): FineTuneSample[] {
  const samples: FineTuneSample[] = [];
  for (const [index, capture] of captures.entries()) {
    const request = capture as unknown as Record<string, unknown>;
    const result = results.get(capture.requestId);
    if (result?.outcome === 'attempt') {
      warn('Agent requests without a committed reply are excluded from agent JSONL.');
      continue;
    }
    let response: DshAnyEvent | undefined;
    if (typeof result?.responseSeq === 'number') {
      response = events.find(event => event.seq === result.responseSeq);
    } else if (typeof request.responseSeq === 'number') {
      response = events.find(event => event.seq === request.responseSeq);
    } else if (typeof request.requestSeq === 'number') {
      const next = captures[index + 1] as unknown as Record<string, unknown> | undefined;
      response = events.find(
        event =>
          event.seq > Number(request.requestSeq) &&
          (typeof next?.requestSeq !== 'number' || event.seq <= next.requestSeq) &&
          (event.type === 'assistant/message' || event.type === 'assistant/attempt')
      );
    }
    if (response?.type !== 'assistant/message' || asRecord(response.data)?.interrupted === true) {
      warn('Agent requests without a complete committed reply are excluded from agent JSONL.');
      continue;
    }
    const message = eventMessage(response);
    if (!message) continue;
    if (
      capture.toolHistory &&
      (capture.toolHistory.updates.length > 0 ||
        capture.toolHistory.tools.some(tool => tool.deferLoading === true))
    ) {
      warn('Deferred or dynamic tool history cannot be represented faithfully in chat JSONL.');
      continue;
    }
    const sample = modelSample(capture.messages, capture.system, capture.tools, message, warn);
    if (sample) samples.push(sample);
  }
  return samples;
}

function historicalAgentSample(
  surface: readonly {event: DshAnyEvent; message: DshModelMessage}[],
  events: readonly DshAnyEvent[],
  warn: (message: string) => void,
  nativeProjection = false
): FineTuneSample[] {
  const messages = surface.map(entry => entry.message);
  if (!messages.some(message => message.role === 'assistant')) return [];
  warn(
    'Exact agent requests were not captured; agent JSONL uses the current native model surface.'
  );
  if (
    surface.some(
      entry =>
        entry.message.role === 'assistant' && asRecord(entry.event.data)?.interrupted === true
    )
  ) {
    warn('Historical interrupted replies are retained in the log but excluded from agent JSONL.');
    return [];
  }
  if (!nativeProjection && events.some(event => event.type === 'image/offload')) return [];
  const header = lastHeader(events);
  const tools = Array.isArray(header?.tools) ? header.tools : undefined;
  const sample = modelSample(messages, undefined, tools, undefined, warn);
  return sample ? [sample] : [];
}

function modelSample(
  input: readonly DshModelMessage[],
  system: string | undefined,
  tools: readonly unknown[] | undefined,
  response: DshModelMessage | undefined,
  warn: (message: string) => void
): FineTuneSample | undefined {
  const messages: FineTuneMessage[] = system ? [{role: 'system', content: system}] : [];
  for (const message of [...input, ...(response ? [response] : [])]) {
    const converted = modelMessage(message);
    if (!converted) {
      warn(
        'Agent inputs with unresolved attachments or dynamic tool changes cannot be represented faithfully in chat JSONL.'
      );
      return undefined;
    }
    messages.push(converted);
  }
  const convertedTools: FineTuneTool[] = [];
  for (const tool of tools ?? []) {
    const value = asRecord(tool);
    if (!value || value.deferLoading === true || typeof value.name !== 'string') {
      warn(
        'Deferred or unsupported tool declarations cannot be represented faithfully in chat JSONL.'
      );
      return undefined;
    }
    convertedTools.push({
      type: 'function',
      function: {
        name: value.name,
        description: typeof value.description === 'string' ? value.description : '',
        parameters: value.parameters ?? {},
      },
    });
  }
  return {messages, ...(convertedTools.length ? {tools: convertedTools} : {})};
}

function modelMessage(message: DshModelMessage): FineTuneMessage | undefined {
  if (message.content.some(block => !['text', 'reasoning', 'tool-call'].includes(block.type)))
    return undefined;
  const text = message.content
    .filter(block => block.type === 'text')
    .map(block => block.text ?? '')
    .join('\n');
  if (message.role === 'system' || message.role === 'developer')
    return {role: 'system', content: text};
  if (message.role === 'user') return {role: 'user', content: text};
  if (message.role === 'tool')
    return message.toolCallId
      ? {role: 'tool', tool_call_id: message.toolCallId, content: text}
      : undefined;
  if (message.role !== 'assistant') return undefined;
  const reasoning = message.content
    .filter(block => block.type === 'reasoning')
    .map(block => block.text ?? '')
    .join('');
  const toolCalls = message.content.filter(block => block.type === 'tool-call');
  if (toolCalls.some(block => !block.id || !block.name)) return undefined;
  return {
    role: 'assistant',
    content: text || (toolCalls.length ? null : ''),
    ...(reasoning ? {reasoning_content: reasoning} : {}),
    ...(toolCalls.length
      ? {
          tool_calls: toolCalls.map(block => ({
            id: block.id!,
            type: 'function' as const,
            function: {name: block.name!, arguments: block.arguments ?? '{}'},
          })),
        }
      : {}),
  };
}

function lastHeader(events: readonly DshAnyEvent[]): Record<string, unknown> | undefined {
  let header: Record<string, unknown> | undefined;
  for (const event of events) {
    if (event.type === 'request/header') header = asRecord(asRecord(event.data)?.header);
  }
  return header;
}

function contentText(content: DshModelMessage['content']): string {
  const text = content
    .filter(block => block.type === 'text')
    .map(block => block.text ?? '')
    .join('\n');
  return text || (content.length ? JSON.stringify(content) : '');
}

function parseArguments(value: unknown): unknown {
  if (typeof value !== 'string') return value ?? {};
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function numeric(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function iso(at: number): string {
  return new Date(Number.isFinite(at) ? at : 0).toISOString();
}

const writes = new Map<string, Promise<void>>();

/** Writes companions first and publishes the JSON last; concurrent writes are serialized. */
export async function writeDshAmphionLiveExport(
  session: DshSession,
  outDir = defaultExportDir(),
  options: DshReadExportOptions = {}
): Promise<{path: string; warnings: string[]}> {
  const header = {...session.header};
  const events = structuredClone([...(await readSessionEvents(session))]);
  const loaded = readDshAmphionLiveExport(
    {
      id: session.id,
      header,
      append: () => {
        throw new Error('Detached export sessions are read-only');
      },
      snapshotEvents: () => events,
      readEvents: async () => events,
      ...(session.surface ? {surface: {nodes: [...session.surface.nodes]}} : {}),
      ...(session.deriveMessages ? {deriveMessages: () => session.deriveMessages!()} : {}),
      ...(session.deriveEventMessage
        ? {deriveEventMessage: (event: DshAnyEvent) => session.deriveEventMessage!(event)}
        : {}),
    },
    options
  );
  if (!loaded) throw new NotAmphionLiveSessionError();
  const name = options.recording?.id ?? session.id;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/.test(name) || name === '.' || name === '..') {
    throw new Error('Invalid DSH export filename identity');
  }
  const directory = resolve(outDir);
  const destination = join(directory, `${name}.json`);
  const previous = writes.get(destination);
  const writing = (async () => {
    await previous?.catch(() => undefined);
    await mkdir(directory, {recursive: true});
    const temporary = await mkdtemp(join(directory, '.amphionlive-export-'));
    try {
      const files = new Map<string, string>();
      files.set(
        `${name}.dsh-session.jsonl`,
        [{type: 'session', ...header, id: session.id}, ...events]
          .map(event => JSON.stringify(event))
          .join('\n') + '\n'
      );
      for (const model of ['voice', 'agent'] as const) {
        const samples = loaded.fineTune[model];
        if (samples.length)
          files.set(
            `${name}.${model}.jsonl`,
            samples.map(sample => JSON.stringify(sample)).join('\n') + '\n'
          );
      }
      files.set(`${name}.json`, JSON.stringify(loaded.exported, null, 2) + '\n');
      for (const [file, content] of files) {
        await writeFile(join(temporary, file), content, {mode: 0o600});
      }
      for (const file of files.keys()) await rename(join(temporary, file), join(directory, file));
      for (const model of ['voice', 'agent']) {
        const file = `${name}.${model}.jsonl`;
        if (!files.has(file)) await rm(join(directory, file), {force: true});
      }
    } finally {
      await rm(temporary, {recursive: true, force: true});
    }
  })();
  writes.set(destination, writing);
  try {
    await writing;
    return {path: destination, warnings: loaded.warnings};
  } finally {
    if (writes.get(destination) === writing) writes.delete(destination);
  }
}
