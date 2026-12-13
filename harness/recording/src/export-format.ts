import type {Channel, FrontendNotice} from '@amphionlive/core';
import {MEMORY_TOOL, savedMemoriesBlock} from '@amphionlive/provider-amphionlive1/contract';
import type {VoiceLogItem} from './voice-log.js';

// The codex provider prefixes every delegation context append with this.
const BACKEND_PREFIX = '[BACKEND] ';
// The realtime model delegates natively; fine-tuning formats express that as a tool call.
const DELEGATE_TOOL: FineTuneTool = {
  type: 'function',
  function: {
    name: 'delegate',
    description:
      'Hand a request to the background coding agent. Its progress and result come back as [BACKEND] messages.',
    parameters: {
      type: 'object',
      properties: {text: {type: 'string', description: "The request, in the user's words"}},
      required: ['text'],
    },
  },
};

export interface SpokenLine {
  role: 'user' | 'assistant';
  text: string;
  echo?: 'request' | 'result' | 'filler';
}

/** Audio-aligned voice message, independent of the audio engine implementation. */
export type VoiceMessage =
  | {
      role: 'user';
      type: 'speech';
      t: number;
      text: string;
      audio: {track: 'user'; start: number; end: number};
    }
  | {
      role: 'assistant';
      type: 'speech';
      t: number;
      text: string;
      audio: {track: 'assistant'; start: number; end: number; truncated: boolean} | null;
    }
  | {role: 'assistant'; type: 'delegation'; t: number; id: string; text: string}
  | {
      role: 'system';
      type: 'context';
      t: number;
      channel: Channel;
      delegationId: string | null;
      text: string;
    };

export type ExportEvent =
  | {type: 'spoken'; startedAt: string; endedAt: string | null; lines: SpokenLine[]}
  | {type: 'user'; at: string; text: string}
  | {
      type: 'assistant';
      at: string;
      model?: string;
      stopReason?: string;
      thinking: string | null;
      text: string;
      /** Native tool call id; missing in logs that never stored one. */
      toolCalls: Array<{id?: string; name: string; arguments: unknown}>;
      usage: {input: number; output: number; reasoning: number};
    }
  | {
      type: 'tool_result';
      at: string;
      toolCallId?: string;
      name: string;
      isError: boolean;
      text: string;
    };

/** One side of the voice session as a training message; `t` is seconds on the recording's clock. */
export type TrainingVoiceMessage = (
  | VoiceMessage
  | {
      role: 'user' | 'assistant';
      type: 'speech';
      t?: number;
      text: string;
      echo?: SpokenLine['echo'];
    }
) & {at: string};

/** One message of the coding agent's conversation, in the order it happened. */
export type TrainingAgentMessage = (
  | {role: 'user'; content: string}
  | {
      role: 'assistant';
      model?: string;
      stopReason?: string;
      thinking: string | null;
      content: string;
      toolCalls: Array<{id: string; name: string; arguments: unknown}>;
      usage: {input: number; output: number; reasoning: number};
    }
  | {role: 'tool'; toolCallId: string | null; name: string; isError: boolean; content: string}
) & {at: string; t?: number};

/** The recorded audio of a `/live record` session; every `t` and `audio` span indexes into it. */
export interface RecordingInfo {
  id: string;
  /** Wall-clock time of the tracks' time 0. */
  epochMs: number;
  startedAt: string;
  sampleRate: number;
  durationSeconds: number;
  /** Full-length FLAC tracks next to the export, both starting at time 0. */
  audio: {user: string; assistant: string};
  /** The segmented `sessions.jsonl` sessions written from the same recording. */
  datasetSessions: string[];
}

/**
 * A notice the runtime gave the voice frontend, before any frontend worded it.
 * A recording made with one frontend can be rendered for another from these,
 * such as AmphionLive-1.0's training format.
 */
export interface FrontendNoticeRecord {
  at: string;
  /** Seconds into the recording. */
  t?: number;
  notice: FrontendNotice;
}

export interface ReadExportOptions {
  /** Keep only what happened in this wall-clock range (epoch ms). */
  window?: {from: number; to: number};
  recording?: RecordingInfo;
  /** The voice side as the recorder saw it, with audio spans; replaces the text-only one. */
  voice?: VoiceMessage[];
  /** What the runtime told the voice frontend, as the recorder saw it. */
  notices?: FrontendNoticeRecord[];
}

export interface AmphionLiveExport {
  session: {
    id: string;
    harness?: 'pi' | 'dsh' | 'claude' | 'codex';
    cwd: string;
    path: string;
    model: {provider: string; id: string} | null;
    thinkingLevel: string;
    voice: {
      model: string;
      startedAt?: string;
      endedAt?: string;
      exchanges: number;
      durationMs?: number;
    };
  };
  /** Present for `/live record` sessions. */
  recording?: RecordingInfo;
  /** Present for `/live record` sessions: the notices behind the voice model's backend context. */
  frontend?: {notices: FrontendNoticeRecord[]};
  /** The same session in the shape each model trains on: two interleaved message lists. */
  training: {
    /** The realtime voice model: user speech, its own speech, delegations, and backend context. */
    voice: TrainingVoiceMessage[];
    /** The coding agent: user, assistant (thinking, text, tool calls) and tool results. */
    agent: TrainingAgentMessage[];
  };
  events: ExportEvent[];
  /** Missing historical model inputs or unsupported conversion details. */
  warnings?: string[];
}

/** A message in the OpenAI chat fine-tuning format. */
export type FineTuneMessage =
  | {role: 'system'; content: string}
  | {
      role: 'user';
      content:
        | string
        | Array<{type: 'text'; text: string} | {type: 'image_url'; image_url: {url: string}}>;
    }
  | {
      role: 'assistant';
      content: string | null;
      /** The model's thinking, as open-weight chat templates name it. */
      reasoning_content?: string;
      tool_calls?: Array<{
        id: string;
        type: 'function';
        function: {name: string; arguments: string};
      }>;
    }
  | {role: 'tool'; tool_call_id: string; content: string};

export interface FineTuneTool {
  type: 'function';
  function: {name: string; description: string; parameters: unknown};
}

/** One conversation, exactly as one model saw it: one line of a fine-tuning JSONL file. */
export interface FineTuneSample {
  messages: FineTuneMessage[];
  tools?: FineTuneTool[];
}

/** The fine-tuning samples of one session export, one list per model. */
export interface FineTuneExport {
  /** One sample per voice session in the log. */
  voice: FineTuneSample[];
  /** The coding agent's conversation on the exported branch. */
  agent: FineTuneSample[];
}

/** Converts the captured input and output of one realtime session to a training sample. */
export function buildVoiceSample(
  setup: Extract<VoiceLogItem, {kind: 'session'}>,
  items: readonly VoiceLogItem[]
): FineTuneSample {
  const messages: FineTuneMessage[] = [{role: 'system', content: setup.instructions}];
  for (const item of setup.initialItems) {
    const text = item.content.map(part => part.text).join('');
    if (text) messages.push({role: 'system', content: text});
  }
  const memories = savedMemoriesBlock(setup.savedMemories ?? []);
  if (memories) messages.push({role: 'system', content: memories});
  let memoryCalls = 0;
  // The tool message answering the latest delegation, open until the next turn.
  let open: {id: string; message: Extract<FineTuneMessage, {role: 'tool'}>} | undefined;
  for (const item of items) {
    if (item.kind === 'speech') {
      open = undefined;
      messages.push({role: item.role, content: item.text});
    } else if (item.kind === 'delegation') {
      messages.push({
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: item.id,
            type: 'function',
            function: {
              name: DELEGATE_TOOL.function.name,
              arguments: JSON.stringify({text: item.text}),
            },
          },
        ],
      });
      open = {id: item.id, message: {role: 'tool', tool_call_id: item.id, content: ''}};
      messages.push(open.message);
    } else if (item.kind === 'memory') {
      // As trained: the call gets no tool message.
      messages.push({
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: `memory_${++memoryCalls}`,
            type: 'function',
            function: {
              name: MEMORY_TOOL.name,
              arguments: JSON.stringify({op: item.op, text: item.text}),
            },
          },
        ],
      });
    } else if (item.kind === 'context') {
      const text = item.delegationId ? `${BACKEND_PREFIX}${item.text}` : item.text;
      if (open && item.delegationId === open.id) {
        open.message.content = open.message.content ? `${open.message.content}\n${text}` : text;
      } else {
        messages.push({role: 'system', content: text});
      }
    }
  }
  // A frontend with a memory tool always starts with a list of saved memories, maybe empty.
  const offersMemory = setup.savedMemories !== undefined || memoryCalls > 0;
  return {
    messages,
    tools: offersMemory
      ? [DELEGATE_TOOL, {type: 'function', function: MEMORY_TOOL}]
      : [DELEGATE_TOOL],
  };
}

/** The voice side from the session log alone: settled lines, with no audio to point at. */
export function spokenVoice(
  events: readonly ExportEvent[],
  clock: (iso: string) => {t?: number}
): TrainingVoiceMessage[] {
  const messages: TrainingVoiceMessage[] = [];
  for (const event of events) {
    if (event.type !== 'spoken') continue;
    for (const line of event.lines) {
      messages.push({
        role: line.role,
        type: 'speech',
        text: line.text,
        ...(line.echo ? {echo: line.echo} : {}),
        at: event.startedAt,
        ...clock(event.startedAt),
      });
    }
  }
  return messages;
}

/** The agent conversation with tool results paired to the calls that asked for them. */
export function buildAgentMessages(
  events: readonly ExportEvent[],
  clock: (iso: string) => {t?: number}
): TrainingAgentMessage[] {
  const messages: TrainingAgentMessage[] = [];
  // Calls still waiting for a result, in the order they were made.
  const pending: Array<{id: string; name: string}> = [];
  let calls = 0;
  for (const event of events) {
    if (event.type === 'user') {
      messages.push({role: 'user', content: event.text, at: event.at, ...clock(event.at)});
    } else if (event.type === 'assistant') {
      const toolCalls = event.toolCalls.map(call => {
        const id = call.id ?? `call_${++calls}`;
        pending.push({id, name: call.name});
        return {id, name: call.name, arguments: call.arguments};
      });
      messages.push({
        role: 'assistant',
        ...(event.model ? {model: event.model} : {}),
        ...(event.stopReason ? {stopReason: event.stopReason} : {}),
        thinking: event.thinking,
        content: event.text,
        toolCalls,
        usage: event.usage,
        at: event.at,
        ...clock(event.at),
      });
    } else if (event.type === 'tool_result') {
      // Pair by the native id; fall back to the oldest open call of that name for logs without
      // ids. A result whose call is outside the kept window stays unpaired.
      let index = event.toolCallId ? pending.findIndex(call => call.id === event.toolCallId) : -1;
      if (index < 0 && !event.toolCallId) {
        index = pending.findIndex(call => call.name === event.name);
      }
      const [call] = index >= 0 ? pending.splice(index, 1) : [];
      messages.push({
        role: 'tool',
        toolCallId: call?.id ?? null,
        name: event.name,
        isError: event.isError,
        content: event.text,
        at: event.at,
        ...clock(event.at),
      });
    }
  }
  return messages;
}
