import type {VoiceLogItem} from '@amphionlive/recording/voice-log';
import type {DshGenerateOptions, DshModelMessage, DshModelTool} from './dsh-types.js';

/** A known, log-only command carrier; never a message on the agent surface. */
export const LIVE_EXPORT_COMMAND = 'live-export-log';

export interface VoiceExportLog {
  kind: 'voice';
  voiceSessionId: string;
  item: VoiceLogItem;
}

export interface AgentExportLog {
  kind: 'agent';
  at: number;
  requestId: string;
  requestSeq: number;
  turn?: number;
  step?: number;
  provider: string;
  model: string;
  system?: string;
  messages: readonly DshModelMessage[];
  tools?: readonly DshModelTool[];
  toolHistory?: DshGenerateOptions['toolHistory'];
  reasoningEffort?: string;
}

export interface AgentResultExportLog {
  kind: 'agent-result';
  at: number;
  requestId: string;
  responseSeq: number;
  outcome: 'committed' | 'attempt';
}

export type ExportLog = VoiceExportLog | AgentExportLog | AgentResultExportLog;

export function decodeExportLog(text?: string): ExportLog | undefined {
  if (text === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== 'object') return undefined;
    const log = value as Partial<ExportLog>;
    if (log.kind === 'voice') {
      const item = log.item;
      if (typeof log.voiceSessionId !== 'string' || !item || !Number.isFinite(item.at)) {
        return undefined;
      }
      if (item.kind === 'session') {
        return typeof item.model === 'string' &&
          typeof item.instructions === 'string' &&
          typeof item.voice === 'string' &&
          Array.isArray(item.initialItems) &&
          (item.savedMemories === undefined ||
            (Array.isArray(item.savedMemories) &&
              item.savedMemories.every(memory => typeof memory === 'string')))
          ? (value as VoiceExportLog)
          : undefined;
      }
      if (item.kind === 'speech') {
        return (item.role === 'user' || item.role === 'assistant') && typeof item.text === 'string'
          ? (value as VoiceExportLog)
          : undefined;
      }
      if (item.kind === 'delegation') {
        return typeof item.id === 'string' && typeof item.text === 'string'
          ? (value as VoiceExportLog)
          : undefined;
      }
      if (item.kind === 'memory') {
        return (item.op === 'add' || item.op === 'remove') && typeof item.text === 'string'
          ? (value as VoiceExportLog)
          : undefined;
      }
      if (item.kind === 'context') {
        return (item.channel === 'speakable' || item.channel === 'commentary') &&
          typeof item.text === 'string' &&
          (item.delegationId === undefined || typeof item.delegationId === 'string')
          ? (value as VoiceExportLog)
          : undefined;
      }
    } else if (log.kind === 'agent') {
      return Number.isFinite(log.at) &&
        typeof log.requestId === 'string' &&
        typeof log.provider === 'string' &&
        typeof log.model === 'string' &&
        Array.isArray(log.messages) &&
        log.messages.every(
          message =>
            message &&
            typeof message === 'object' &&
            ['system', 'developer', 'user', 'assistant', 'tool'].includes(message.role) &&
            Array.isArray(message.content)
        )
        ? (value as AgentExportLog)
        : undefined;
    } else if (log.kind === 'agent-result') {
      return Number.isFinite(log.at) &&
        typeof log.requestId === 'string' &&
        Number.isInteger(log.responseSeq) &&
        (log.outcome === 'committed' || log.outcome === 'attempt')
        ? (value as AgentResultExportLog)
        : undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}
