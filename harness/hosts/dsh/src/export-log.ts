import {randomUUID} from 'node:crypto';
import type {Context} from '@deepseek-ai/cordis';
import type {DiagnosticLogger} from '@amphionlive/core';
import type {VoiceLogItem} from '@amphionlive/recording/voice-log';
import type {
  DshAgent,
  DshAnyEvent,
  DshCommandDefinition,
  DshGenerateOptions,
  DshModelMessage,
} from './dsh-types.js';
import {decodeAmphionLiveNote, LIVE_NOTE_COMMAND} from './notes.js';
import {
  decodeExportLog,
  LIVE_EXPORT_COMMAND,
  type AgentExportLog,
  type ExportLog,
} from './export-log-protocol.js';

export {decodeExportLog, LIVE_EXPORT_COMMAND} from './export-log-protocol.js';
export type {
  AgentExportLog,
  AgentResultExportLog,
  ExportLog,
  VoiceExportLog,
} from './export-log-protocol.js';

export function liveExportLogCommand(): DshCommandDefinition {
  return {
    name: LIVE_EXPORT_COMMAND,
    description: 'AmphionLive model conversation records (published automatically)',
    recordInput: false,
    handler: invocation => {
      const log = decodeExportLog(invocation.rawInput);
      return log
        ? {kind: 'success', text: JSON.stringify(log)}
        : {kind: 'error', text: 'Invalid AmphionLive export record'};
    },
  };
}

/** Ignores unrelated command results, including forged result text without a run. */
export function readExportLogs(events: readonly DshAnyEvent[]): ExportLog[] {
  const commands = new Set<string>();
  const logs: ExportLog[] = [];
  for (const event of events) {
    const data = asRecord(event.data);
    if (
      event.type === 'command/run' &&
      data?.name === LIVE_EXPORT_COMMAND &&
      typeof data.commandId === 'string'
    ) {
      commands.add(data.commandId);
    } else if (
      event.type === 'command/done' &&
      typeof data?.commandId === 'string' &&
      commands.delete(data.commandId) &&
      data.kind === 'success'
    ) {
      const log = decodeExportLog(typeof data.text === 'string' ? data.text : undefined);
      if (log) logs.push(log);
    }
  }
  return logs;
}

export function hasAmphionLiveSession(events: readonly DshAnyEvent[]): boolean {
  if (readExportLogs(events).some(log => log.kind === 'voice' && log.item.kind === 'session')) {
    return true;
  }
  const commands = new Set<string>();
  for (const event of events) {
    const data = asRecord(event.data);
    if (
      event.type === 'command/run' &&
      data?.name === LIVE_NOTE_COMMAND &&
      typeof data.commandId === 'string'
    )
      commands.add(data.commandId);
    if (
      event.type !== 'command/done' ||
      typeof data?.commandId !== 'string' ||
      !commands.delete(data.commandId) ||
      data.kind !== 'success'
    )
      continue;
    const note = decodeAmphionLiveNote(typeof data.text === 'string' ? data.text : undefined);
    if (note?.kind === 'mark' && note.data.kind === 'started') return true;
  }
  return false;
}

/** Serializes journal appends per native session; observers never veto agent work. */
export class AmphionLiveExportJournal {
  private readonly pending = new Map<string, Promise<void>>();
  private readonly errors = new Map<string, string[]>();
  private readonly agents = new Map<string, DshAgent>();
  private readonly requests = new Map<string, AgentExportLog>();
  private readonly cleanups: Array<() => void> = [];

  constructor(
    private readonly ctx: Context,
    private readonly log?: DiagnosticLogger
  ) {}

  install(): void {
    this.cleanups.push(
      this.ctx.on('llm/stream', (options, next) => {
        if (options.purpose || !options.sessionId) return next();
        const agent =
          this.ctx.agents.get?.(options.sessionId) ?? this.agents.get(options.sessionId);
        if (!agent) return next();
        if (
          !this.agents.has(agent.session.id) &&
          !hasAmphionLiveSession(agent.session.snapshotEvents())
        ) {
          return next();
        }
        this.track(agent);
        try {
          const events = agent.session.snapshotEvents();
          const step = [...events].reverse().find(event => event.type === 'step/start');
          const position = asRecord(step?.data);
          const input = captureInput(options);
          const item: AgentExportLog = {
            kind: 'agent',
            at: Date.now(),
            requestId: randomUUID(),
            requestSeq: events.at(-1)?.seq ?? -1,
            ...(typeof position?.turn === 'number' ? {turn: position.turn} : {}),
            ...(typeof position?.step === 'number' ? {step: position.step} : {}),
            ...input,
          };
          this.requests.set(agent.session.id, item);
          this.publish(agent, item);
        } catch (error) {
          this.failed(agent.session.id, error);
        }
        return next();
      })
    );
    this.cleanups.push(
      this.ctx.on('session/event', (session, event) => {
        if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') return;
        const request = this.requests.get(session.id);
        if (!request || event.seq <= request.requestSeq) return;
        const position = asRecord(event.data);
        if (request.turn !== undefined && position?.turn !== request.turn) return;
        if (request.step !== undefined && position?.step !== request.step) return;
        this.requests.delete(session.id);
        const agent = this.ctx.agents.get?.(session.id) ?? this.agents.get(session.id);
        if (agent)
          this.publish(agent, {
            kind: 'agent-result',
            at: event.time ?? Date.now(),
            requestId: request.requestId,
            responseSeq: event.seq,
            outcome: event.type === 'assistant/message' ? 'committed' : 'attempt',
          });
      })
    );
  }

  track(agent: DshAgent): void {
    this.agents.set(agent.session.id, agent);
  }

  recordVoice(agent: DshAgent, voiceSessionId: string, item: VoiceLogItem): void {
    this.track(agent);
    this.publish(agent, {kind: 'voice', voiceSessionId, item});
  }

  async flush(sessionId?: string): Promise<void> {
    if (sessionId !== undefined) {
      await this.pending.get(sessionId);
    } else {
      await Promise.all([...this.pending.values()]);
    }
  }

  getErrors(sessionId: string): readonly string[] {
    return this.errors.get(sessionId) ?? [];
  }

  takeErrors(sessionId: string): string[] {
    const errors = this.errors.get(sessionId) ?? [];
    this.errors.delete(sessionId);
    return errors;
  }

  async dispose(): Promise<void> {
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    await this.flush();
    this.agents.clear();
    this.requests.clear();
  }

  private publish(agent: DshAgent, item: ExportLog): void {
    const id = agent.session.id;
    // Capture immutable input now; the serialized queue can run after the model call.
    let text: string;
    try {
      text = JSON.stringify(item);
    } catch (error) {
      this.failed(id, error);
      return;
    }
    const pending = (this.pending.get(id) ?? Promise.resolve())
      .then(async () => {
        const execution = await this.ctx.commands.execute(
          agent,
          `/${LIVE_EXPORT_COMMAND} ${text}`,
          [],
          new AbortController().signal
        );
        if (!execution || execution.result.kind !== 'success') {
          throw new Error(execution?.result.text ?? 'Export log command is unavailable');
        }
      })
      .catch(error => this.failed(id, error));
    this.pending.set(id, pending);
    void pending.then(() => {
      if (this.pending.get(id) === pending) this.pending.delete(id);
    });
  }

  private failed(id: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    const errors = this.errors.get(id) ?? [];
    errors.push(message);
    this.errors.set(id, errors);
    this.log?.(`export journal ${id}: ${message}`);
  }
}

function captureInput(
  options: DshGenerateOptions
): Pick<
  AgentExportLog,
  'provider' | 'model' | 'messages' | 'system' | 'tools' | 'toolHistory' | 'reasoningEffort'
> {
  return JSON.parse(
    JSON.stringify({
      provider: options.provider,
      model: options.model,
      messages: options.messages.map(modelMessage),
      ...(options.system !== undefined ? {system: options.system} : {}),
      ...(options.tools !== undefined ? {tools: options.tools} : {}),
      ...(options.toolHistory !== undefined ? {toolHistory: options.toolHistory} : {}),
      ...(options.reasoningEffort !== undefined ? {reasoningEffort: options.reasoningEffort} : {}),
    })
  );
}

/** Replay state, routing metadata and signals never enter training records. */
function modelMessage(message: DshModelMessage): DshModelMessage {
  const source = message.source;
  return {
    ...(message.id !== undefined ? {id: message.id} : {}),
    role: message.role,
    content: message.content,
    ...(source
      ? {
          source: {
            ...(typeof source.kind === 'string' ? {kind: source.kind} : {}),
            ...(typeof source.provider === 'string' ? {provider: source.provider} : {}),
            ...(typeof source.model === 'string' ? {model: source.model} : {}),
          },
        }
      : {}),
    ...(message.toolCallId !== undefined ? {toolCallId: message.toolCallId} : {}),
    ...(message.isError !== undefined ? {isError: message.isError} : {}),
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : undefined;
}
