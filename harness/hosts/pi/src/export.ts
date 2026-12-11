import {createReadStream, mkdirSync, writeFileSync} from 'node:fs';
import {open, readdir} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename, join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {
  buildAgentMessages,
  buildVoiceSample,
  spokenVoice,
} from '@amphionlive/recording/export-format';
import type {
  ExportEvent,
  FineTuneExport,
  FineTuneMessage,
  FineTuneSample,
  AmphionLiveExport,
  ReadExportOptions,
  SpokenLine,
} from '@amphionlive/recording/export-format';
export type {
  FineTuneExport,
  FineTuneMessage,
  FineTuneSample,
  FineTuneTool,
  AmphionLiveExport,
  ReadExportOptions,
  RecordingInfo,
  TrainingAgentMessage,
  TrainingVoiceMessage,
} from '@amphionlive/recording/export-format';
import type {AgentSetup} from './adapter.js';
import type {VoiceLogItem} from './voice-log.js';

// Pi's bundled CLI does not hand its own modules to extensions, so a static import
// here would load a second copy of Pi on every startup (about 25 s on WSL /mnt/g).
const loadPi = () => import('@earendil-works/pi-coding-agent');

const VOICE_MODEL = 'gpt-live-1-codex';
const MARK_TYPE = 'livecode-mark';
const EXCHANGE_TYPE = 'livecode-exchange';
const TRANSCRIPT_TYPE = 'livecode-transcript';
const VOICE_TYPE = 'amphionlive-voice';
const AGENT_SETUP_TYPE = 'livecode-agent-setup';
export interface ListedAmphionLiveSession {
  id: string;
  path: string;
  label: string;
}

export interface AmphionLiveListProgress {
  loaded: number;
  total: number;
  found: number;
}

interface TranscriptLine {
  role: 'user' | 'assistant';
  text: string;
  timestamp: number;
}

interface RawEntry {
  id: string;
  type: string;
  timestamp: string;
  cwd?: string;
  customType?: string;
  data?: Record<string, unknown>;
  details?: {entries?: unknown};
  message?: Record<string, unknown>;
}

const SCAN_CHUNK_BYTES = 64 * 1024;
const SCAN_CONCURRENCY = 32;
const MARK_NEEDLES = [
  Buffer.from(`"customType":"${MARK_TYPE}"`),
  Buffer.from(`"customType": "${MARK_TYPE}"`),
];
const MARK_CARRY_BYTES = Math.max(...MARK_NEEDLES.map(needle => needle.length)) - 1;

/**
 * Sessions that contain a AmphionLive voice mark, newest file activity first.
 * Byte-scans session files for the mark. Pi's `SessionManager.listAll` parses every
 * message of every session, which stalls the picker when the session directory is large.
 * The scan sees every branch, so a listed session whose mark is only on an abandoned
 * branch has nothing to export (`NotAmphionLiveSessionError`).
 */
export async function listAmphionLiveSessions(
  sessionsDir?: string,
  onProgress?: (progress: AmphionLiveListProgress) => void
): Promise<ListedAmphionLiveSession[]> {
  const files = await collectSessionFiles(sessionsDir ?? defaultSessionsRoot());
  if (files.length === 0) return [];

  let loaded = 0;
  let found = 0;
  let lastReport = 0;
  const total = files.length;
  const report = (force = false) => {
    if (!onProgress) return;
    const now = Date.now();
    if (!force && loaded !== total && now - lastReport < 100) return;
    lastReport = now;
    onProgress({loaded, total, found});
  };
  report(true);

  const listed: Array<{session: ListedAmphionLiveSession; mtimeMs: number}> = [];
  await mapWithConcurrency(files, SCAN_CONCURRENCY, async path => {
    try {
      const session = await scanSessionFile(path);
      if (session) {
        found++;
        listed.push(session);
      }
    } catch {
      // One unreadable file must not hide the sessions that can be exported.
    } finally {
      loaded++;
      report(loaded === total);
    }
  });
  return listed
    .sort((a, b) => b.mtimeMs - a.mtimeMs || b.session.path.localeCompare(a.session.path))
    .map(item => item.session);
}

/** The training log for one Pi session file. Undefined when it never used AmphionLive. */
export async function readAmphionLiveExport(
  sessionPath: string,
  options: ReadExportOptions = {}
): Promise<AmphionLiveExport | undefined> {
  return (await loadExport(sessionPath, options))?.exported;
}

async function loadExport(
  sessionPath: string,
  options: ReadExportOptions
): Promise<{exported: AmphionLiveExport; fineTune: FineTuneExport} | undefined> {
  const {SessionManager, buildContextEntries, buildSessionProjection, convertToLlm} =
    await loadPi();
  const path = resolve(sessionPath);
  const manager = SessionManager.open(path);
  const header = manager.getHeader();
  if (!header) return undefined;
  const entries = manager.getEntries();
  const leafId = manager.getLeafId();
  const projected = buildSessionProjection(entries, leafId);
  const context = buildContextEntries(entries, leafId) as RawEntry[];
  if (!context.some(entry => entry.type === 'custom' && entry.customType === MARK_TYPE))
    return undefined;

  const transcript = transcriptLines(context);
  let transcriptCursor = 0;
  const events: ExportEvent[] = [];
  let voiceModel = VOICE_MODEL;
  let voiceStartedAt: string | undefined;
  let voiceEndedAt: string | undefined;
  let voiceExchanges: number | undefined;
  let voiceDurationMs: number | undefined;
  const messagesById = new Map(
    projected.entries.map(entry => [entry.sourceEntry.id, entry.messages])
  );

  for (const entry of context) {
    if (entry.type === 'custom' && entry.customType === MARK_TYPE) {
      const data = entry.data ?? {};
      if (data.kind === 'started') {
        if (typeof data.model === 'string' && data.model) voiceModel = data.model;
        voiceStartedAt = epochIso(data.at) ?? entry.timestamp;
      } else if (data.kind === 'ended') {
        voiceEndedAt = epochIso(data.at) ?? entry.timestamp;
        if (typeof data.exchanges === 'number') voiceExchanges = data.exchanges;
        if (typeof data.durationMs === 'number') voiceDurationMs = data.durationMs;
      }
      continue;
    }
    if (entry.type === 'custom' && entry.customType === EXCHANGE_TYPE) {
      const lines = spokenLines(entry.data?.lines);
      const storedStart = epochIso(entry.data?.startedAt);
      const storedEnd = epochIso(entry.data?.endedAt);
      const aligned = alignTranscript(lines, transcript, transcriptCursor);
      transcriptCursor = aligned.cursor;
      events.push({
        type: 'spoken',
        startedAt: storedStart ?? aligned.startedAt ?? entry.timestamp,
        endedAt: storedEnd,
        lines,
      });
      continue;
    }
    if (entry.type !== 'message') continue;
    const messages = messagesById.get(entry.id) ?? [];
    for (const message of messages) {
      const event = messageEvent(entry.timestamp, message as Record<string, unknown>);
      if (event) events.push(event);
    }
  }

  const {window, recording} = options;
  if (window) {
    const inside = (iso: string) => {
      const time = Date.parse(iso);
      return !Number.isFinite(time) || (time >= window.from && time <= window.to);
    };
    const kept = events.filter(event =>
      inside(event.type === 'spoken' ? event.startedAt : event.at)
    );
    events.splice(0, events.length, ...kept);
  }
  const clock = (iso: string) => {
    const time = Date.parse(iso);
    return recording && Number.isFinite(time)
      ? {t: Math.round(time - recording.epochMs) / 1000}
      : {};
  };

  const spokenCount = events.filter(event => event.type === 'spoken').length;
  const fineTune: FineTuneExport = {
    voice: voiceSamples(context, window),
    agent: agentSamples(
      projected.entries.map(entry => ({
        at: entry.sourceEntry.timestamp,
        messages: convertToLlm(entry.messages) as unknown as Array<Record<string, unknown>>,
      })),
      latestAgentSetup(context, window),
      window
    ),
  };
  const exported: AmphionLiveExport = {
    session: {
      id: header.id,
      cwd: header.cwd,
      path,
      model: projected.model
        ? {provider: projected.model.provider, id: projected.model.modelId}
        : null,
      thinkingLevel: projected.thinkingLevel,
      voice: {
        model: voiceModel,
        ...(voiceStartedAt ? {startedAt: voiceStartedAt} : {}),
        ...(voiceEndedAt ? {endedAt: voiceEndedAt} : {}),
        exchanges: voiceExchanges ?? spokenCount,
        ...(voiceDurationMs !== undefined ? {durationMs: voiceDurationMs} : {}),
      },
    },
    ...(recording ? {recording} : {}),
    ...(options.notices ? {frontend: {notices: options.notices}} : {}),
    training: {
      voice: options.voice
        ? options.voice.map(message => ({
            ...message,
            at: new Date((recording?.epochMs ?? 0) + message.t * 1000).toISOString(),
          }))
        : spokenVoice(events, clock),
      agent: buildAgentMessages(events, clock),
    },
    events,
  };
  return {exported, fineTune};
}

/** One fine-tuning sample per realtime session: what the voice model was given and said. */
function voiceSamples(entries: RawEntry[], window?: {from: number; to: number}): FineTuneSample[] {
  const sessions: VoiceLogItem[][] = [];
  for (const entry of entries) {
    if (entry.type !== 'custom' || entry.customType !== VOICE_TYPE || !entry.data) continue;
    const item = entry.data as unknown as VoiceLogItem;
    if (item.kind === 'session') sessions.push([item]);
    else sessions.at(-1)?.push(item);
  }
  return sessions
    .filter(([setup]) => !window || (setup.at >= window.from && setup.at <= window.to))
    .map(items => {
      const [setup, ...rest] = items as [
        Extract<VoiceLogItem, {kind: 'session'}>,
        ...VoiceLogItem[],
      ];
      // Speech is stamped when it started, so a user turn that settled after the
      // delegation it caused still comes first.
      rest.sort((a, b) => a.at - b.at);
      return buildVoiceSample(setup, rest);
    })
    .filter(sample => sample.messages.some(message => message.role !== 'system'));
}

/** The prompt and tools the agent had last, as of the end of the window. */
function latestAgentSetup(
  entries: RawEntry[],
  window?: {from: number; to: number}
): AgentSetup | undefined {
  let setup: AgentSetup | undefined;
  for (const entry of entries) {
    if (entry.type !== 'custom' || entry.customType !== AGENT_SETUP_TYPE || !entry.data) continue;
    const data = entry.data as unknown as AgentSetup;
    if (window && data.at > window.to) break;
    setup = data;
  }
  return setup;
}

/** The agent's conversation in the order Pi sent it to the model, up to the end of the window. */
function agentSamples(
  entries: Array<{at: string; messages: Array<Record<string, unknown>>}>,
  setup: AgentSetup | undefined,
  window?: {from: number; to: number}
): FineTuneSample[] {
  const messages: FineTuneMessage[] = setup ? [{role: 'system', content: setup.systemPrompt}] : [];
  for (const entry of entries) {
    if (window && Date.parse(entry.at) > window.to) break;
    for (const message of entry.messages) {
      const converted = fineTuneMessage(message);
      if (converted) messages.push(converted);
    }
  }
  if (!messages.some(message => message.role === 'assistant')) return [];
  return [
    {
      messages,
      ...(setup && setup.tools.length > 0
        ? {
            tools: setup.tools.map(tool => ({
              type: 'function' as const,
              function: {
                name: tool.name,
                description: tool.description,
                parameters: tool.parameters,
              },
            })),
          }
        : {}),
    },
  ];
}

function fineTuneMessage(message: Record<string, unknown>): FineTuneMessage | undefined {
  if (message.role === 'user') {
    if (typeof message.content === 'string') return {role: 'user', content: message.content};
    if (!Array.isArray(message.content)) return undefined;
    type Part = Exclude<Extract<FineTuneMessage, {role: 'user'}>['content'], string>[number];
    const parts = message.content.flatMap((part): Part[] => {
      const record = part as Record<string, unknown>;
      if (record.type === 'text' && typeof record.text === 'string') {
        return [{type: 'text', text: record.text}];
      }
      if (record.type === 'image' && typeof record.data === 'string') {
        const url = `data:${String(record.mimeType ?? 'image/png')};base64,${record.data}`;
        return [{type: 'image_url', image_url: {url}}];
      }
      return [];
    });
    const texts = parts.flatMap(part => (part.type === 'text' ? [part.text] : []));
    return texts.length === parts.length
      ? {role: 'user', content: texts.join('\n')}
      : {role: 'user', content: parts};
  }
  if (message.role === 'toolResult') {
    return {
      role: 'tool',
      tool_call_id: typeof message.toolCallId === 'string' ? message.toolCallId : '',
      content: textOf(message.content),
    };
  }
  if (message.role !== 'assistant') return undefined;
  const text = textOf(message.content);
  const thinking = thinkingOf(message.content);
  const calls = toolCallsOf(message.content).map((call, index) => ({
    id: call.id ?? `call_${index + 1}`,
    type: 'function' as const,
    function: {name: call.name, arguments: JSON.stringify(call.arguments ?? {})},
  }));
  return {
    role: 'assistant',
    content: text || (calls.length > 0 ? null : ''),
    ...(thinking ? {reasoning_content: thinking} : {}),
    ...(calls.length > 0 ? {tool_calls: calls} : {}),
  };
}

/** The session has no AmphionLive voice mark on its current branch, so there is nothing to export. */
export class NotAmphionLiveSessionError extends Error {
  constructor() {
    super('Not a AmphionLive session');
    this.name = 'NotAmphionLiveSessionError';
  }
}

/**
 * Writes `~/.pi/agent/amphionlive-exports/<session-id>.json` and returns that path.
 * A recording is written as `<recording-id>.json` instead, next to its audio.
 * Beside it, `<name>.voice.jsonl` and `<name>.agent.jsonl` hold the fine-tuning
 * samples of each model, when the log has any.
 */
export async function writeAmphionLiveExport(
  sessionPath: string,
  exportDir = defaultExportDir(),
  options: ReadExportOptions = {}
): Promise<string> {
  const loaded = await loadExport(sessionPath, options);
  if (!loaded) throw new NotAmphionLiveSessionError();
  const {exported, fineTune} = loaded;
  mkdirSync(exportDir, {recursive: true});
  const name = options.recording?.id ?? exported.session.id;
  const destination = join(exportDir, `${name}.json`);
  writeFileSync(destination, `${JSON.stringify(exported, null, 2)}\n`);
  for (const [model, samples] of Object.entries(fineTune)) {
    if (samples.length === 0) continue;
    const lines = samples.map((sample: FineTuneSample) => JSON.stringify(sample)).join('\n');
    writeFileSync(join(exportDir, `${name}.${model}.jsonl`), `${lines}\n`);
  }
  return destination;
}

function defaultExportDir(): string {
  return join(homedir(), '.pi', 'agent', 'amphionlive-exports');
}

function defaultSessionsRoot(): string {
  const override = process.env.PI_CODING_AGENT_DIR;
  const agent = override ? expandHome(override) : join(homedir(), '.pi', 'agent');
  return join(agent, 'sessions');
}

function expandHome(path: string): string {
  if (path === '~') return homedir();
  if (path.startsWith('~/')) return join(homedir(), path.slice(2));
  return path;
}

/** Jsonl files in the directory and in its immediate child directories. */
async function collectSessionFiles(root: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(root, {withFileTypes: true});
  } catch {
    return [];
  }
  const files: string[] = [];
  const directories: string[] = [];
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.name.endsWith('.jsonl') && (entry.isFile() || entry.isSymbolicLink())) {
      files.push(path);
    } else if (entry.isDirectory() || entry.isSymbolicLink()) {
      directories.push(path);
    }
  }
  const nested = await mapWithConcurrency(directories, SCAN_CONCURRENCY, async directory => {
    try {
      const names = await readdir(directory);
      return names.filter(name => name.endsWith('.jsonl')).map(name => join(directory, name));
    } catch {
      return [];
    }
  });
  return [...files, ...nested.flat()];
}

async function scanSessionFile(
  path: string
): Promise<{session: ListedAmphionLiveSession; mtimeMs: number} | undefined> {
  const handle = await open(path, 'r');
  let mtimeMs = 0;
  let marked = false;
  try {
    mtimeMs = (await handle.stat()).mtimeMs;
    marked = await fileContainsMark(handle);
  } finally {
    await handle.close();
  }
  if (!marked) return undefined;
  const session = await summarizeSession(path);
  return session ? {session, mtimeMs} : undefined;
}

async function fileContainsMark(handle: Awaited<ReturnType<typeof open>>): Promise<boolean> {
  const scratch = Buffer.allocUnsafe(SCAN_CHUNK_BYTES);
  let carry = Buffer.alloc(0);
  let bytesRead = -1;
  while (bytesRead !== 0) {
    ({bytesRead} = await handle.read(scratch, 0, scratch.length, null));
    if (bytesRead === 0) return false;
    const chunk = bytesRead === scratch.length ? scratch : scratch.subarray(0, bytesRead);
    const window = carry.length === 0 ? chunk : Buffer.concat([carry, chunk]);
    if (MARK_NEEDLES.some(needle => window.includes(needle))) return true;
    carry = Buffer.from(window.subarray(Math.max(0, window.length - MARK_CARRY_BYTES)));
  }
  return false;
}

/** Label fields from the session header and AmphionLive entries, without projecting the transcript. */
async function summarizeSession(path: string): Promise<ListedAmphionLiveSession | undefined> {
  const stream = createReadStream(path, {encoding: 'utf8'});
  const lines = createInterface({input: stream, crlfDelay: Infinity});
  let id = '';
  let cwd = '';
  let sawHeader = false;
  let sawMark = false;
  let startedAt: string | undefined;
  let endedAt: string | undefined;
  let exchanges: number | undefined;
  let spokenCount = 0;
  let preview = '';
  try {
    for await (const line of lines) {
      if (!line) continue;
      if (!sawHeader) {
        sawHeader = true;
        let header: RawEntry;
        try {
          header = JSON.parse(line) as RawEntry;
        } catch {
          return undefined;
        }
        if (header.type !== 'session' || typeof header.id !== 'string') return undefined;
        id = header.id;
        cwd = typeof header.cwd === 'string' ? header.cwd : '';
        continue;
      }
      if (!line.includes(MARK_TYPE) && !line.includes(EXCHANGE_TYPE)) continue;
      let entry: RawEntry;
      try {
        entry = JSON.parse(line) as RawEntry;
      } catch {
        continue;
      }
      if (entry.type !== 'custom') continue;
      if (entry.customType === MARK_TYPE) {
        sawMark = true;
        const data = entry.data ?? {};
        if (data.kind === 'started') startedAt = epochIso(data.at) ?? entry.timestamp;
        if (data.kind === 'ended') {
          endedAt = epochIso(data.at) ?? entry.timestamp;
          if (typeof data.exchanges === 'number') exchanges = data.exchanges;
        }
      } else if (entry.customType === EXCHANGE_TYPE) {
        spokenCount++;
        if (!preview) {
          const userLine = spokenLines(entry.data?.lines).find(spoken => spoken.role === 'user');
          preview = userLine?.text ?? '';
        }
      }
    }
  } finally {
    lines.close();
    stream.destroy();
  }
  if (!sawMark || !id) return undefined;
  return {
    id,
    path: resolve(path),
    label: formatSessionLabel({
      id,
      cwd,
      startedAt,
      endedAt,
      exchanges: exchanges ?? spokenCount,
      preview,
    }),
  };
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  map: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await map(items[index]);
    }
  };
  const workers = Math.min(Math.max(limit, 1), items.length);
  if (workers === 0) return results;
  await Promise.all(Array.from({length: workers}, () => worker()));
  return results;
}

function formatSessionLabel(session: {
  id: string;
  cwd: string;
  startedAt?: string;
  endedAt?: string;
  exchanges: number;
  preview: string;
}): string {
  const when = localStamp(session.startedAt ?? session.endedAt);
  const where = basename(session.cwd) || session.cwd;
  const countLabel = `${session.exchanges} ${session.exchanges === 1 ? 'exchange' : 'exchanges'}`;
  return [when, where, countLabel, oneLine(session.preview, 60), session.id]
    .filter(part => part.length > 0)
    .join('  ');
}

function localStamp(iso: string | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function oneLine(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function transcriptLines(entries: RawEntry[]): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  for (const entry of entries) {
    if (entry.type !== 'custom_message' || entry.customType !== TRANSCRIPT_TYPE) continue;
    const stored = entry.details?.entries;
    if (!Array.isArray(stored)) continue;
    for (const item of stored) {
      if (!item || typeof item !== 'object') continue;
      const record = item as Record<string, unknown>;
      const role =
        record.role === 'assistant' ? 'assistant' : record.role === 'user' ? 'user' : undefined;
      if (!role || typeof record.text !== 'string' || typeof record.timestamp !== 'number')
        continue;
      lines.push({role, text: record.text, timestamp: record.timestamp});
    }
  }
  return lines;
}

function alignTranscript(
  lines: SpokenLine[],
  transcript: TranscriptLine[],
  cursor: number
): {startedAt?: string; cursor: number} {
  let startedAt: number | undefined;
  let next = cursor;
  for (const line of lines) {
    const index = transcript.findIndex(
      (entry, entryIndex) =>
        entryIndex >= next && entry.role === line.role && entry.text === line.text
    );
    if (index < 0) break;
    startedAt ??= transcript[index].timestamp;
    next = index + 1;
  }
  return {
    cursor: next,
    ...(startedAt !== undefined ? {startedAt: new Date(startedAt).toISOString()} : {}),
  };
}

function spokenLines(value: unknown): SpokenLine[] {
  if (!Array.isArray(value)) return [];
  const lines: SpokenLine[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const role =
      record.role === 'assistant' ? 'assistant' : record.role === 'user' ? 'user' : undefined;
    if (!role || typeof record.text !== 'string') continue;
    const echo =
      record.echo === 'request' || record.echo === 'result' || record.echo === 'filler'
        ? record.echo
        : undefined;
    lines.push({role, text: record.text, ...(echo ? {echo} : {})});
  }
  return lines;
}

function messageEvent(at: string, message: Record<string, unknown>): ExportEvent | undefined {
  if (message.role === 'system' || message.role === 'custom') return undefined;
  if (message.role === 'user') return {type: 'user', at, text: textOf(message.content)};
  if (message.role === 'toolResult') {
    return {
      type: 'tool_result',
      at,
      ...(typeof message.toolCallId === 'string' ? {toolCallId: message.toolCallId} : {}),
      name: typeof message.toolName === 'string' ? message.toolName : '',
      isError: message.isError === true,
      text: textOf(message.content),
    };
  }
  if (message.role !== 'assistant') return undefined;
  const usage = message.usage;
  const counts = usage && typeof usage === 'object' ? (usage as Record<string, unknown>) : {};
  return {
    type: 'assistant',
    at,
    ...(typeof message.model === 'string' ? {model: message.model} : {}),
    ...(typeof message.stopReason === 'string' ? {stopReason: message.stopReason} : {}),
    thinking: thinkingOf(message.content),
    text: textOf(message.content),
    toolCalls: toolCallsOf(message.content),
    usage: {
      input: count(counts.input),
      output: count(counts.output),
      reasoning: count(counts.reasoning),
    },
  };
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map(part => {
      if (!part || typeof part !== 'object') return '';
      const record = part as Record<string, unknown>;
      return record.type === 'text' && typeof record.text === 'string' ? record.text : '';
    })
    .filter(part => part.length > 0)
    .join('\n');
}

function thinkingOf(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  const text = content
    .map(part => {
      if (!part || typeof part !== 'object') return '';
      const record = part as Record<string, unknown>;
      return record.type === 'thinking' && typeof record.thinking === 'string'
        ? record.thinking.trim()
        : '';
    })
    .filter(part => part.length > 0)
    .join('\n');
  return text || null;
}

function toolCallsOf(content: unknown): Array<{id?: string; name: string; arguments: unknown}> {
  if (!Array.isArray(content)) return [];
  const calls: Array<{id?: string; name: string; arguments: unknown}> = [];
  for (const part of content) {
    if (!part || typeof part !== 'object') continue;
    const record = part as Record<string, unknown>;
    if (record.type !== 'toolCall' || typeof record.name !== 'string') continue;
    calls.push({
      ...(typeof record.id === 'string' ? {id: record.id} : {}),
      name: record.name,
      arguments: record.arguments,
    });
  }
  return calls;
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function epochIso(value: unknown): string | null {
  return typeof value === 'number' && Number.isFinite(value) ? new Date(value).toISOString() : null;
}
