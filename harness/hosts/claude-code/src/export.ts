/**
 * Session exports for Claude Code: AmphionLive's own session log (voice marks,
 * exchanges, the voice model's conversation, the agent's prompt and tools) read
 * together with Claude Code's transcript of the same session, in the shared
 * AmphionLive export format.
 */
import {amphionLiveEnv} from '@amphionlive/core/local-config';
import {existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {readdir, stat} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename, join, resolve} from 'node:path';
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
import type {VoiceLogItem} from '@amphionlive/recording/voice-log';
import type {AgentSetup} from './protocol.js';
import {amphionLiveClaudeDir, type SessionLogEntry} from './session-log.js';
export type {
  FineTuneExport,
  AmphionLiveExport,
  ReadExportOptions,
  RecordingInfo,
} from '@amphionlive/recording/export-format';

const VOICE_MODEL = 'gpt-live-1-codex';

export interface ListedAmphionLiveSession {
  id: string;
  /** AmphionLive's session log. */
  path: string;
  label: string;
}

/** The session has no AmphionLive voice mark, so there is nothing to export. */
export class NotAmphionLiveSessionError extends Error {
  constructor() {
    super('Not a AmphionLive session');
    this.name = 'NotAmphionLiveSessionError';
  }
}

export function defaultExportDir(): string {
  return amphionLiveEnv('AMPHIONLIVE_EXPORT_DIR') ?? join(amphionLiveClaudeDir(), 'exports');
}

/** Sessions AmphionLive talked in, newest first. */
export async function listAmphionLiveSessions(
  dataDir = amphionLiveClaudeDir()
): Promise<ListedAmphionLiveSession[]> {
  const directory = join(dataDir, 'sessions');
  let names: string[];
  try {
    names = (await readdir(directory)).filter(name => name.endsWith('.jsonl'));
  } catch {
    return [];
  }
  const listed: Array<{session: ListedAmphionLiveSession; mtimeMs: number}> = [];
  for (const name of names) {
    const path = join(directory, name);
    try {
      const entries = readSessionLog(path);
      const header = entries.find(entry => entry.type === 'header');
      const marks = entries.filter(
        (entry): entry is Extract<SessionLogEntry, {type: 'mark'}> => entry.type === 'mark'
      );
      if (!header || header.type !== 'header' || marks.length === 0) continue;
      const started = marks.find(entry => entry.mark.kind === 'started');
      const ended = [...marks].reverse().find(entry => entry.mark.kind === 'ended');
      const exchanges = entries.filter(entry => entry.type === 'exchange');
      const preview =
        exchanges
          .flatMap(entry => (entry.type === 'exchange' ? entry.lines : []))
          .find(line => line.role === 'user')?.text ?? '';
      listed.push({
        session: {
          id: header.sessionId,
          path,
          label: [
            localStamp(started?.at ?? ended?.at),
            basename(header.cwd) || header.cwd,
            `${exchanges.length} ${exchanges.length === 1 ? 'exchange' : 'exchanges'}`,
            oneLine(preview, 60),
            header.sessionId,
          ]
            .filter(part => part.length > 0)
            .join('  '),
        },
        mtimeMs: (await stat(path)).mtimeMs,
      });
    } catch {
      // One unreadable log must not hide the sessions that can be exported.
    }
  }
  return listed
    .sort((a, b) => b.mtimeMs - a.mtimeMs || b.session.path.localeCompare(a.session.path))
    .map(item => item.session);
}

/**
 * Writes `<session-id>.json` (a recording: `<recording-id>.json`, beside its
 * audio) and, when the log has any, `<name>.voice.jsonl` and `<name>.agent.jsonl`
 * fine-tuning samples. Returns the export's path.
 */
export async function writeAmphionLiveExport(
  sessionLogPath: string,
  exportDir = defaultExportDir(),
  options: ReadExportOptions = {}
): Promise<string> {
  const loaded = readAmphionLiveExport(sessionLogPath, options);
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

/** The export of one session; undefined when AmphionLive never talked in it. */
export function readAmphionLiveExport(
  sessionLogPath: string,
  options: ReadExportOptions = {}
): {exported: AmphionLiveExport; fineTune: FineTuneExport} | undefined {
  const log = readSessionLog(sessionLogPath);
  const header = log.find(
    (entry): entry is Extract<SessionLogEntry, {type: 'header'}> => entry.type === 'header'
  );
  if (!header || !log.some(entry => entry.type === 'mark')) return undefined;

  const warnings: string[] = [];
  const transcriptPath = findTranscript(header.sessionId, header.transcriptPath);
  const transcript = transcriptPath ? readTranscript(transcriptPath) : [];
  if (!transcriptPath)
    warnings.push('Claude Code transcript not found; only the voice side is exported');

  const events: Array<{at: number; event: ExportEvent}> = [];
  let voiceModel = VOICE_MODEL;
  let voiceStartedAt: string | undefined;
  let voiceEndedAt: string | undefined;
  let voiceExchanges: number | undefined;
  let voiceDurationMs: number | undefined;
  for (const entry of log) {
    if (entry.type === 'mark') {
      const mark = entry.mark;
      if (mark.kind === 'started') {
        if (mark.model) voiceModel = mark.model;
        voiceStartedAt = new Date(mark.at).toISOString();
      } else {
        voiceEndedAt = new Date(mark.at).toISOString();
        voiceExchanges = mark.exchanges;
        voiceDurationMs = mark.durationMs;
      }
    } else if (entry.type === 'exchange') {
      events.push({
        at: entry.startedAt ?? entry.at,
        event: {
          type: 'spoken',
          startedAt: new Date(entry.startedAt ?? entry.at).toISOString(),
          endedAt: entry.endedAt !== undefined ? new Date(entry.endedAt).toISOString() : null,
          lines: entry.lines.map(line => ({...line})) as SpokenLine[],
        },
      });
    }
  }
  const toolNames = new Map<string, string>();
  for (const message of transcript) {
    for (const call of message.role === 'assistant' ? toolCallsOf(message.content) : []) {
      if (call.id) toolNames.set(call.id, call.name);
    }
    for (const event of messageEvents(message, toolNames)) events.push({at: message.at, event});
  }
  // Both logs are in time order; a stable sort interleaves them.
  events.sort((a, b) => a.at - b.at);
  let kept = events.map(({event}) => event);

  const {window, recording} = options;
  if (window) {
    const inside = (iso: string) => {
      const time = Date.parse(iso);
      return !Number.isFinite(time) || (time >= window.from && time <= window.to);
    };
    kept = kept.filter(event => inside(event.type === 'spoken' ? event.startedAt : event.at));
  }
  const clock = (iso: string) => {
    const time = Date.parse(iso);
    return recording && Number.isFinite(time)
      ? {t: Math.round(time - recording.epochMs) / 1000}
      : {};
  };
  const model = [...transcript].reverse().find(message => message.model)?.model;
  const exported: AmphionLiveExport = {
    session: {
      id: header.sessionId,
      harness: 'claude',
      cwd: header.cwd,
      path: transcriptPath ?? resolve(sessionLogPath),
      model: model ? {provider: 'anthropic', id: model} : null,
      thinkingLevel: '',
      voice: {
        model: voiceModel,
        ...(voiceStartedAt ? {startedAt: voiceStartedAt} : {}),
        ...(voiceEndedAt ? {endedAt: voiceEndedAt} : {}),
        exchanges: voiceExchanges ?? kept.filter(event => event.type === 'spoken').length,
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
        : spokenVoice(kept, clock),
      agent: buildAgentMessages(kept, clock),
    },
    events: kept,
    ...(warnings.length > 0 ? {warnings} : {}),
  };
  const fineTune: FineTuneExport = {
    voice: voiceSamples(log, window),
    agent: agentSamples(transcript, latestAgentSetup(log, window), window),
  };
  return {exported, fineTune};
}

function readSessionLog(path: string): SessionLogEntry[] {
  const entries: SessionLogEntry[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line) as SessionLogEntry);
    } catch {
      // A torn last line from a crash is skipped.
    }
  }
  return entries;
}

/** Claude Code's transcript of a session: where the session said, or under `projects/`. */
export function findTranscript(sessionId: string, known?: string): string | undefined {
  if (known && existsSync(known)) return known;
  const root = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects');
  let projects: string[];
  try {
    projects = readdirSync(root);
  } catch {
    return undefined;
  }
  for (const project of projects) {
    const candidate = join(root, project, `${sessionId}.jsonl`);
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

/** One message of Claude Code's transcript, assistant blocks of one response joined. */
export interface TranscriptMessage {
  role: 'user' | 'assistant';
  at: number;
  /** Rows the engine or a plugin added; the model reads them, the person never typed them. */
  meta: boolean;
  content: Array<Record<string, unknown>>;
  model?: string;
  stopReason?: string;
  usage?: Record<string, unknown>;
}

/** The main conversation of a transcript file, in order; subagents' rows are left out. */
export function readTranscript(path: string): TranscriptMessage[] {
  const messages: TranscriptMessage[] = [];
  let lastAssistantId: string | undefined;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if ((row.type !== 'user' && row.type !== 'assistant') || row.isSidechain === true) continue;
    const message = asRecord(row.message);
    if (!message) continue;
    const at = Date.parse(String(row.timestamp ?? ''));
    const content =
      typeof message.content === 'string'
        ? [{type: 'text', text: message.content}]
        : Array.isArray(message.content)
          ? (message.content.filter(asRecord) as Array<Record<string, unknown>>)
          : [];
    if (row.type === 'assistant') {
      const id = typeof message.id === 'string' ? message.id : undefined;
      const previous = messages.at(-1);
      if (id && id === lastAssistantId && previous?.role === 'assistant') {
        previous.content.push(...content);
        if (typeof message.stop_reason === 'string') previous.stopReason = message.stop_reason;
        if (asRecord(message.usage)) previous.usage = asRecord(message.usage);
        continue;
      }
      lastAssistantId = id;
      messages.push({
        role: 'assistant',
        at: Number.isFinite(at) ? at : messages.at(-1)?.at ?? 0,
        meta: false,
        content,
        ...(typeof message.model === 'string' ? {model: message.model} : {}),
        ...(typeof message.stop_reason === 'string' ? {stopReason: message.stop_reason} : {}),
        ...(asRecord(message.usage) ? {usage: asRecord(message.usage)} : {}),
      });
      continue;
    }
    lastAssistantId = undefined;
    messages.push({
      role: 'user',
      at: Number.isFinite(at) ? at : messages.at(-1)?.at ?? 0,
      meta: row.isMeta === true,
      content,
    });
  }
  return messages;
}

function messageEvents(
  message: TranscriptMessage,
  toolNames: ReadonlyMap<string, string>
): ExportEvent[] {
  const at = new Date(message.at).toISOString();
  if (message.role === 'user') {
    const results = message.content.filter(block => block.type === 'tool_result');
    if (results.length > 0) {
      return results.map(result => {
        const id = typeof result.tool_use_id === 'string' ? result.tool_use_id : undefined;
        return {
          type: 'tool_result' as const,
          at,
          ...(id ? {toolCallId: id} : {}),
          name: (id && toolNames.get(id)) || '',
          isError: result.is_error === true,
          text: resultText(result.content),
        };
      });
    }
    return message.meta ? [] : [{type: 'user', at, text: textOf(message.content)}];
  }
  const usage = message.usage ?? {};
  return [
    {
      type: 'assistant',
      at,
      ...(message.model ? {model: message.model} : {}),
      ...(message.stopReason ? {stopReason: message.stopReason} : {}),
      thinking: thinkingOf(message.content),
      text: textOf(message.content),
      toolCalls: toolCallsOf(message.content),
      usage: {
        input: count(usage.input_tokens),
        output: count(usage.output_tokens),
        reasoning: 0,
      },
    },
  ];
}

/** One fine-tuning sample per realtime session: what the voice model was given and said. */
function voiceSamples(
  log: SessionLogEntry[],
  window?: {from: number; to: number}
): FineTuneSample[] {
  const sessions: VoiceLogItem[][] = [];
  for (const entry of log) {
    if (entry.type !== 'voice') continue;
    if (entry.item.kind === 'session') sessions.push([entry.item]);
    else sessions.at(-1)?.push(entry.item);
  }
  return sessions
    .filter(([setup]) => !window || (setup.at >= window.from && setup.at <= window.to))
    .map(items => {
      const [setup, ...rest] = items as [
        Extract<VoiceLogItem, {kind: 'session'}>,
        ...VoiceLogItem[],
      ];
      rest.sort((a, b) => a.at - b.at);
      return buildVoiceSample(setup, rest);
    })
    .filter(sample => sample.messages.some(message => message.role !== 'system'));
}

function latestAgentSetup(
  log: SessionLogEntry[],
  window?: {from: number; to: number}
): AgentSetup | undefined {
  let setup: AgentSetup | undefined;
  for (const entry of log) {
    if (entry.type !== 'agent-setup') continue;
    if (window && entry.setup.at > window.to) break;
    setup = entry.setup;
  }
  return setup;
}

/** The agent's conversation as the model read it, up to the end of the window. */
function agentSamples(
  transcript: TranscriptMessage[],
  setup: AgentSetup | undefined,
  window?: {from: number; to: number}
): FineTuneSample[] {
  const messages: FineTuneMessage[] = setup ? [{role: 'system', content: setup.systemPrompt}] : [];
  for (const message of transcript) {
    if (window && message.at > window.to) break;
    messages.push(...fineTuneMessages(message));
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

function fineTuneMessages(message: TranscriptMessage): FineTuneMessage[] {
  if (message.role === 'assistant') {
    const text = textOf(message.content);
    const thinking = thinkingOf(message.content);
    const calls = toolCallsOf(message.content).map((call, index) => ({
      id: call.id ?? `call_${index + 1}`,
      type: 'function' as const,
      function: {name: call.name, arguments: JSON.stringify(call.arguments ?? {})},
    }));
    return [
      {
        role: 'assistant',
        content: text || (calls.length > 0 ? null : ''),
        ...(thinking ? {reasoning_content: thinking} : {}),
        ...(calls.length > 0 ? {tool_calls: calls} : {}),
      },
    ];
  }
  const out: FineTuneMessage[] = [];
  type Part = Exclude<Extract<FineTuneMessage, {role: 'user'}>['content'], string>[number];
  const parts: Part[] = [];
  for (const block of message.content) {
    if (block.type === 'tool_result') {
      out.push({
        role: 'tool',
        tool_call_id: typeof block.tool_use_id === 'string' ? block.tool_use_id : '',
        content: resultText(block.content),
      });
    } else if (block.type === 'text' && typeof block.text === 'string') {
      parts.push({type: 'text', text: block.text});
    } else if (block.type === 'image') {
      const source = asRecord(block.source);
      if (source?.type === 'base64' && typeof source.data === 'string') {
        const url = `data:${String(source.media_type ?? 'image/png')};base64,${source.data}`;
        parts.push({type: 'image_url', image_url: {url}});
      }
    }
  }
  if (parts.length > 0) {
    const texts = parts.flatMap(part => (part.type === 'text' ? [part.text] : []));
    out.push(
      texts.length === parts.length
        ? {role: 'user', content: texts.join('\n')}
        : {role: 'user', content: parts}
    );
  }
  return out;
}

function textOf(content: Array<Record<string, unknown>>): string {
  return content
    .map(block => (block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .filter(text => text.length > 0)
    .join('\n');
}

function thinkingOf(content: Array<Record<string, unknown>>): string | null {
  const text = content
    .map(block =>
      block.type === 'thinking' && typeof block.thinking === 'string' ? block.thinking.trim() : ''
    )
    .filter(part => part.length > 0)
    .join('\n');
  return text || null;
}

function toolCallsOf(
  content: Array<Record<string, unknown>>
): Array<{id?: string; name: string; arguments: unknown}> {
  return content
    .filter(block => block.type === 'tool_use' && typeof block.name === 'string')
    .map(block => ({
      ...(typeof block.id === 'string' ? {id: block.id} : {}),
      name: block.name as string,
      arguments: block.input,
    }));
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map(part => {
      const record = asRecord(part);
      return record?.type === 'text' && typeof record.text === 'string' ? record.text : '';
    })
    .filter(text => text.length > 0)
    .join('\n');
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function localStamp(at: number | undefined): string {
  if (at === undefined) return '';
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function oneLine(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
