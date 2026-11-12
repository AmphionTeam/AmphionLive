import type {
  ExportEvent,
  FineTuneExport,
  FineTuneMessage,
  FineTuneSample,
  LiveCodeExport,
  ReadExportOptions,
  SpokenLine,
export type {
  FineTuneExport,
  FineTuneMessage,
  FineTuneSample,
  FineTuneTool,
  LiveCodeExport,
  ReadExportOptions,
  RecordingInfo,
  TrainingAgentMessage,
  TrainingVoiceMessage,
import type {AgentSetup} from './adapter.js';
import type {VoiceLogItem} from './voice-log.js';

// Pi's bundled CLI does not hand its own modules to extensions, so a static import
// here would load a second copy of Pi on every startup (about 25 s on WSL /mnt/g).
const loadPi = () => import('@earendil-works/pi-coding-agent');
const VOICE_TYPE = 'livecode-voice';
const AGENT_SETUP_TYPE = 'livecode-agent-setup';
  role: 'user' | 'assistant';
  text: string;
  timestamp: number;
}

  return (await loadExport(sessionPath, options))?.exported;
}

async function loadExport(
  sessionPath: string,
  options: ReadExportOptions
): Promise<{exported: LiveCodeExport; fineTune: FineTuneExport} | undefined> {
  const {SessionManager, buildContextEntries, buildSessionProjection, convertToLlm} =
    await loadPi();
  if (!context.some(entry => entry.type === 'custom' && entry.customType === MARK_TYPE))
    return undefined;
  const messagesById = new Map(
    projected.entries.map(entry => [entry.sourceEntry.id, entry.messages])
  );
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
  const exported: LiveCodeExport = {
      model: projected.model
        ? {provider: projected.model.provider, id: projected.model.modelId}
        : null,
    ...(options.notices ? {frontend: {notices: options.notices}} : {}),
      agent: buildAgentMessages(events, clock),
  return {exported, fineTune};
}

/** One fine-tuning sample per realtime session: what the voice model was given and said. */
function voiceSamples(entries: RawEntry[], window?: {from: number; to: number}): FineTuneSample[] {
  const sessions: VoiceLogItem[][] = [];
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
      role: 'tool',
      tool_call_id: typeof message.toolCallId === 'string' ? message.toolCallId : '',
      content: textOf(message.content),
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
 * Beside it, `<name>.voice.jsonl` and `<name>.agent.jsonl` hold the fine-tuning
 * samples of each model, when the log has any.
export async function writeLiveCodeExport(
  sessionPath: string,
): Promise<string> {
  const loaded = await loadExport(sessionPath, options);
  if (!loaded) throw new NotLiveCodeSessionError();
  const {exported, fineTune} = loaded;
  const name = options.recording?.id ?? exported.session.id;
  const destination = join(exportDir, `${name}.json`);
  for (const [model, samples] of Object.entries(fineTune)) {
    if (samples.length === 0) continue;
    const lines = samples.map((sample: FineTuneSample) => JSON.stringify(sample)).join('\n');
    writeFileSync(join(exportDir, `${name}.${model}.jsonl`), `${lines}\n`);
  }
    .join('  ');
      const role =
        record.role === 'assistant' ? 'assistant' : record.role === 'user' ? 'user' : undefined;
      if (!role || typeof record.text !== 'string' || typeof record.timestamp !== 'number')
        continue;
      (entry, entryIndex) =>
        entryIndex >= next && entry.role === line.role && entry.text === line.text
  return {
    cursor: next,
    ...(startedAt !== undefined ? {startedAt: new Date(startedAt).toISOString()} : {}),
  };
    const role =
      record.role === 'assistant' ? 'assistant' : record.role === 'user' ? 'user' : undefined;
      record.echo === 'request' || record.echo === 'result' || record.echo === 'filler'
        ? record.echo
        : undefined;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
      return record.type === 'thinking' && typeof record.thinking === 'string'
        ? record.thinking.trim()
        : '';
