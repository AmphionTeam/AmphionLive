import {amphionLiveEnv} from '@amphionlive/core/local-config';
import {createReadStream, existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {basename, join} from 'node:path';
import {
  buildVoiceSample,
  buildAgentMessages,
  spokenVoice,
} from '@amphionlive/recording/export-format';
import type {
  ExportEvent,
  FineTuneMessage,
  FineTuneSample,
  AmphionLiveExport,
  ReadExportOptions,
} from '@amphionlive/recording/export-format';
import type {VoiceLogItem} from '@amphionlive/recording/voice-log';
import {object, string, number} from './bridge.js';
import {dataDir} from './session-log.js';
export type {RecordingInfo} from '@amphionlive/recording/export-format';

async function* lines(path: string): AsyncGenerator<Record<string, unknown>> {
  const input = createReadStream(path, {encoding: 'utf8'});
  const reader = createInterface({input, crlfDelay: Infinity});
  try {
    for await (const line of reader) if (line.trim()) yield object(JSON.parse(line));
  } finally {
    reader.close();
    input.destroy();
  }
}

/** Models sometimes emit invalid JSON arguments; keep the raw text instead of losing the export. */
function parseArguments(args: string, warnings: string[]): unknown {
  try {
    return JSON.parse(args);
  } catch {
    const warning = 'Some tool-call arguments were not valid JSON and are kept as raw text.';
    if (!warnings.includes(warning)) warnings.push(warning);
    return args;
  }
}

/** Streaming reads preserve the native rollout; exports never modify or synthesize source logs. */
export async function writeAmphionLiveExport(
  path: string,
  outDir = amphionLiveEnv('AMPHIONLIVE_EXPORT_DIR') ?? join(dataDir(), 'exports'),
  options: ReadExportOptions = {}
): Promise<string> {
  let header: Record<string, unknown> | undefined;
  let nativePath: string | undefined;
  const events: ExportEvent[] = [];
  const samples: FineTuneSample[] = [];
  let setup: Extract<VoiceLogItem, {kind: 'session'}> | undefined;
  let voiceItems: VoiceLogItem[] = [];
  const inWindow = (at: number) =>
    !options.window || (at >= options.window.from && at <= options.window.to);
  for await (const entry of lines(path)) {
    if (entry.type === 'header') header = entry;
    if (entry.type === 'native-path') nativePath = string(entry.path);
    if (entry.type === 'voice' && object(entry.item).kind === 'session') {
      if (setup && voiceItems.length) samples.push(buildVoiceSample(setup, voiceItems));
      setup = entry.item as Extract<VoiceLogItem, {kind: 'session'}>;
      voiceItems = [];
    }
    if (!inWindow(number(entry.at))) continue;
    if (entry.type === 'exchange')
      events.push({
        type: 'spoken',
        startedAt: new Date(number(entry.startedAt ?? entry.at)).toISOString(),
        endedAt: typeof entry.endedAt === 'number' ? new Date(entry.endedAt).toISOString() : null,
        lines: entry.lines as Extract<ExportEvent, {type: 'spoken'}>['lines'],
      });
    if (entry.type === 'voice') {
      const item = entry.item as VoiceLogItem;
      if (item.kind !== 'session') voiceItems.push(item);
    }
  }
  if (!header) throw new Error('Codex AmphionLive log has no header');
  if (setup && voiceItems.length) samples.push(buildVoiceSample(setup, voiceItems));
  const messages: FineTuneMessage[] = [];
  const warnings: string[] = [];
  const toolNames = new Map<string, string>();
  if (!nativePath || !existsSync(nativePath))
    throw new Error('Native Codex rollout is unavailable; cannot export the coding conversation');
  for await (const row of lines(nativePath)) {
    const at = string(row.timestamp);
    if (!inWindow(Date.parse(at)) || row.type !== 'response_item') continue;
    const item = object(row.payload);
    if (item.type === 'message') {
      const content = item.content as Array<Record<string, unknown>>;
      const text = content
        .filter(part => part.type === 'input_text' || part.type === 'output_text')
        .map(part => string(part.text))
        .join('');
      if (item.role === 'user') {
        const images = content
          .filter(part => part.type === 'input_image')
          .map(part => ({type: 'image_url' as const, image_url: {url: string(part.image_url)}}));
        messages.push({
          role: 'user',
          content: images.length ? [{type: 'text', text}, ...images] : text,
        });
        events.push({type: 'user', at, text});
      } else if (item.role === 'assistant') {
        messages.push({role: 'assistant', content: text});
        events.push({
          type: 'assistant',
          at,
          text,
          thinking: null,
          toolCalls: [],
          usage: {input: 0, output: 0, reasoning: 0},
        });
      } else if (item.role === 'developer' || item.role === 'system')
        messages.push({role: 'system', content: text});
    } else if (item.type === 'function_call' || item.type === 'custom_tool_call') {
      const id = string(item.call_id);
      const name = string(item.name);
      toolNames.set(id, name);
      const args =
        item.type === 'function_call'
          ? string(item.arguments)
          : JSON.stringify({input: string(item.input)});
      messages.push({
        role: 'assistant',
        content: null,
        tool_calls: [{id, type: 'function', function: {name, arguments: args}}],
      });
      events.push({
        type: 'assistant',
        at,
        text: '',
        thinking: null,
        toolCalls: [{id, name, arguments: parseArguments(args, warnings)}],
        usage: {input: 0, output: 0, reasoning: 0},
      });
      if (
        item.type === 'custom_tool_call' &&
        !warnings.includes('Custom tool inputs are wrapped as {input} in the chat training format.')
      )
        warnings.push('Custom tool inputs are wrapped as {input} in the chat training format.');
    } else if (item.type === 'function_call_output' || item.type === 'custom_tool_call_output') {
      const id = string(item.call_id);
      const content = typeof item.output === 'string' ? item.output : JSON.stringify(item.output);
      // A recording window can begin after its tool call; never emit an orphan tool result.
      if (toolNames.has(id)) {
        messages.push({role: 'tool', tool_call_id: id, content});
        events.push({
          type: 'tool_result',
          at,
          toolCallId: id,
          name: toolNames.get(id)!,
          isError: false,
          text: content,
        });
      }
    }
  }
  events.sort(
    (a, b) =>
      Date.parse(a.type === 'spoken' ? a.startedAt : a.at) -
      Date.parse(b.type === 'spoken' ? b.startedAt : b.at)
  );
  const clock = (at: string) =>
    options.recording ? {t: (Date.parse(at) - options.recording.epochMs) / 1000} : {};
  warnings.push(
    'The rollout does not preserve every model request tool schema or per-message token usage. Agent JSONL is a conversation projection, not exact model-request replay; zero usage means unavailable.'
  );
  const exported: AmphionLiveExport = {
    session: {
      id: string(header.threadId),
      harness: 'codex',
      cwd: string(header.cwd),
      path: nativePath,
      model: null,
      thinkingLevel: '',
      voice: {
        model: setup?.model ?? 'unknown',
        exchanges: events.filter(event => event.type === 'spoken').length,
      },
    },
    ...(options.recording ? {recording: options.recording} : {}),
    ...(options.notices ? {frontend: {notices: options.notices}} : {}),
    training: {
      voice: options.voice
        ? options.voice.map(message => ({
            ...message,
            at: new Date((options.recording?.epochMs ?? 0) + message.t * 1000).toISOString(),
          }))
        : spokenVoice(events, clock),
      agent: buildAgentMessages(events, clock),
    },
    events,
    warnings,
  };
  mkdirSync(outDir, {recursive: true, mode: 0o700});
  const name =
    options.recording?.id ??
    `${basename(path, '.jsonl')}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const destination = join(outDir, `${name}.json`);
  writeFileSync(destination, `${JSON.stringify(exported, null, 2)}\n`, {flag: 'wx', mode: 0o600});
  for (const [kind, value] of Object.entries({
    voice: samples,
    agent: messages.length ? [{messages}] : [],
  })) {
    writeFileSync(
      join(outDir, `${name}.${kind}.jsonl`),
      value.map(sample => JSON.stringify(sample)).join('\n') + '\n',
      {flag: 'wx', mode: 0o600}
    );
  }
  return destination;
}
