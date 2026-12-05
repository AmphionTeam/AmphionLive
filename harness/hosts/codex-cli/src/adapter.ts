import type {
  AgentMessageKind,
  BackendEvent,
  Caption,
  CodexCredential,
  ContextItem,
  Disposable,
  HarnessCommand,
  HarnessUi,
  LiveStatus,
  Submission,
  TaskId,
  TranscriptEntry,
} from '@amphionlive/core';
import {voiceDelegationPrompt} from '@amphionlive/core/voice-delegation';
import type {ControlledHarness} from '@amphionlive/controller';
import {readCodexCliCredential} from '@amphionlive/core/codex-auth';
import {TaskReporter} from '@amphionlive/core/task-reporter';
import type {VoiceLogItem} from '@amphionlive/recording/voice-log';

export interface ToolListener {
  started(id: string, name: string, input: unknown): void;
  ended(id: string, isError: boolean, text: string | null): void;
}
export interface Instruction {
  taskId: string;
  mode: 'new' | 'append' | 'interrupt' | 'cancel';
  text: string;
  images?: Submission['images'];
}
interface Work {
  id: string;
  input: Submission;
  started: boolean;
  cancelled: boolean;
  abortSent: boolean;
  redirect?: Submission[];
}

/** Cooperative handoff through MCP results and official lifecycle-hook context.
 * This class never starts another coding client or invokes private Codex methods.
 */
export class CodexHarnessAdapter implements ControlledHarness {
  private readonly listeners = new Set<(event: BackendEvent) => void>();
  private readonly tools = new Set<ToolListener>();
  private readonly changes = new Set<() => void>();
  private readonly queue: Work[] = [];
  private outbox: Instruction[] = [];
  private active: Work | undefined;
  private sequence = 0;
  private status: LiveStatus | undefined;
  private readonly context: ContextItem[] = [];
  private readonly messages: Array<{level: string; text: string}> = [];
  private readonly toolNames = new Map<string, string>();
  private readonly reporter = new TaskReporter({
    task: () => (this.active?.started && !this.active.abortSent ? this.active.id : undefined),
    live: () => this.listeners.size > 0,
    emit: event => this.emit(event),
  });
  caption: Caption | null = null;
  completionModel: string | undefined;
  reportTypedRuns = false;
  noticesEnabled = false;
  onUnheard: ((kind: AgentMessageKind, text: string) => void) | undefined;
  onStatus: ((status: LiveStatus | undefined) => void) | undefined;
  onRecord: ((entry: Record<string, unknown>) => void) | undefined;
  onCommand: ((args: string) => Promise<void>) | undefined;
  sessionLogPath: string | undefined;

  constructor(readonly threadId: string) {}
  get currentStatus(): LiveStatus | undefined {
    return this.status;
  }
  get activeTaskId(): string | undefined {
    return this.active?.id;
  }
  get cancellationPending(): boolean {
    return this.active?.abortSent === true;
  }
  get hasInstructions(): boolean {
    return this.outbox.length > 0;
  }
  get hasMessages(): boolean {
    return this.messages.length > 0;
  }
  async getCodexCredential(): Promise<CodexCredential> {
    const credential = await readCodexCliCredential();
    if (!credential)
      throw new Error(
        `ChatGPT voice login is required: run ${CODEX_FILE_LOGIN} (AmphionLive reads auth.json in CODEX_HOME, not the keyring), or configure another voice frontend with $live config.`
      );
    return credential;
  }
  async readContext(): Promise<ContextItem[]> {
    return [...this.context];
  }
  remember(role: 'user' | 'assistant', text: string): void {
    this.context.push({role, content: text});
    if (this.context.length > 40) this.context.shift();
  }
  async submit(input: Submission): Promise<TaskId> {
    const active = this.active;
    if (active && input.mode !== 'new' && !active.cancelled) {
      this.submitted(active.id, input);
      if (active.redirect) active.redirect.push(input);
      else if (input.mode === 'interrupt') {
        active.redirect = [input];
        this.abort(active, 'interrupt');
      } else this.deliver(active.id, input, 'append');
      return active.id;
    }
    const work: Work = {
      id: `codex-task-${++this.sequence}`,
      input,
      started: false,
      cancelled: false,
      abortSent: false,
    };
    this.submitted(work.id, input);
    if (active) this.queue.push(work);
    else this.start(work);
    return work.id;
  }
  async cancel(id: TaskId): Promise<void> {
    const queued = this.queue.findIndex(work => work.id === id);
    if (queued !== -1) {
      this.queue.splice(queued, 1);
      this.emit({type: 'task.failed', taskId: id, error: 'Task aborted', aborted: true});
    } else if (this.active?.id === id) {
      this.active.cancelled = true;
      this.active.redirect = undefined;
      this.abort(this.active, 'cancel');
    }
  }
  abortAll(): void {
    this.reporter.dispose();
    const work = [...this.queue.splice(0), ...(this.active ? [this.active] : [])];
    this.active = undefined;
    this.outbox = [];
    for (const item of work)
      this.emit({type: 'task.failed', taskId: item.id, error: 'Task aborted', aborted: true});
    this.changed();
  }
  /** Acknowledge only after the coding agent has stopped/finished that logical task. */
  finishTask(id: string, text: string, aborted = false, error?: string): void {
    const work = this.active;
    if (!work || work.id !== id) throw new Error('Task is unavailable or already resolved');
    if (work.redirect && !work.cancelled && !aborted)
      throw new Error('A replacement must wait for the old task to stop');
    this.reporter.dispose();
    this.active = undefined;
    this.outbox = this.outbox.filter(item => item.taskId !== id);
    if (work.redirect && !work.cancelled) {
      this.start({
        id,
        input: {
          mode: 'new',
          text: work.redirect.map(item => item.text).join('\n\n'),
          images: work.redirect.flatMap(item => item.images ?? []),
        },
        started: false,
        cancelled: false,
        abortSent: false,
      });
      return;
    }
    if (aborted || work.cancelled)
      this.emit({type: 'task.failed', taskId: id, error: 'Task aborted', aborted: true});
    else if (error) this.emit({type: 'task.failed', taskId: id, error});
    else {
      this.remember('assistant', text);
      this.emit({type: 'task.finished', taskId: id, result: text});
    }
    const next = this.queue.shift();
    if (next) this.start(next);
    this.changed();
  }
  takeInstructions(): Instruction[] {
    const instructions = this.outbox.splice(0);
    if (instructions.some(item => item.mode === 'new') && this.active && !this.active.started) {
      this.active.started = true;
      this.emit({type: 'task.started', taskId: this.active.id});
    }
    return instructions;
  }
  toolStarted(id: string, name: string, input: unknown): void {
    this.toolNames.set(id, name);
    this.reporter.toolStarted(name, input, id);
    for (const listener of this.tools) listener.started(id, name, input);
  }
  toolEnded(id: string, failed: boolean, text: string): void {
    const name = this.toolNames.get(id);
    if (name) {
      this.reporter.toolEnded(name, failed, id);
      this.toolNames.delete(id);
    }
    for (const listener of this.tools) listener.ended(id, failed, text);
  }
  onToolEvent(listener: ToolListener): Disposable {
    this.tools.add(listener);
    return {dispose: () => this.tools.delete(listener)};
  }
  onBackendEvent(listener: (event: BackendEvent) => void): Disposable {
    this.listeners.add(listener);
    return {dispose: () => this.listeners.delete(listener)};
  }
  onChange(listener: () => void): () => void {
    this.changes.add(listener);
    return () => this.changes.delete(listener);
  }
  takeMessages(): Array<{level: string; text: string}> {
    return this.messages.splice(0);
  }
  async listCommands(): Promise<HarnessCommand[]> {
    return [];
  }
  async runCommand(text: string): Promise<boolean> {
    if (!/^\/live(?:\s|$)/.test(text)) return false;
    if (!this.onCommand) throw new Error('AmphionLive command handler is unavailable');
    await this.onCommand(text.replace(/^\/live\s*/, ''));
    return true;
  }
  async answerApproval(): Promise<void> {
    throw new Error('Use the native Codex approval dialog; this plugin cannot resolve it.');
  }
  async recordTranscript(entries: TranscriptEntry[]): Promise<void> {
    this.record({type: 'transcript', entries});
  }
  recordVoiceItem(item: VoiceLogItem): void {
    this.record({type: 'voice', item});
  }
  sayToUser(kind: AgentMessageKind, text: string): boolean {
    if (this.listeners.size) this.emit({type: 'agent.message', kind, text});
    else if (this.onUnheard) this.onUnheard(kind, text);
    else return false;
    return true;
  }
  watchDraft(): undefined {
    return undefined;
  }
  expectFrontendModel(): void {}
  setStandby(): void {}
  clearStatus(): void {
    this.status = undefined;
    this.onStatus?.(undefined);
    this.changed();
  }
  clearUi(): void {
    this.caption = null;
    this.clearStatus();
  }
  readonly ui: HarnessUi = {
    setStatus: status => {
      this.status = status;
      this.onStatus?.(status);
      this.changed();
    },
    setAudioLevels: () => undefined,
    setCaption: caption => {
      this.caption = caption;
    },
    showExchange: (lines, timing) => {
      this.record({type: 'exchange', lines, ...timing});
      for (const line of lines.filter(line => !line.echo))
        this.message('info', `${line.role}: ${line.text}`);
    },
    showApproval: () => undefined,
    showSessionMark: mark => this.record({type: 'mark', mark}),
    notify: (text, level) => this.message(level, text),
  };
  dispose(): void {
    this.reporter.dispose();
    this.listeners.clear();
    this.tools.clear();
    this.changes.clear();
  }
  private start(work: Work): void {
    this.active = work;
    this.deliver(work.id, work.input, 'new');
  }
  private deliver(taskId: string, input: Submission, mode: 'new' | 'append'): void {
    this.outbox.push({
      taskId,
      mode,
      text: voiceDelegationPrompt(input),
      ...(input.images?.length ? {images: input.images} : {}),
    });
    this.changed();
  }
  private abort(work: Work, mode: 'cancel' | 'interrupt'): void {
    if (work.abortSent) return;
    this.reporter.dispose();
    work.abortSent = true;
    this.outbox = this.outbox.filter(item => item.taskId !== work.id);
    this.outbox.push({
      taskId: work.id,
      mode,
      text: 'Stop this logical task at the next safe tool boundary. Report task_result with aborted=true before doing replacement work.',
    });
    this.changed();
  }
  private submitted(taskId: string, input: Submission): void {
    if (input.delegationId)
      this.emit({
        type: 'task.submitted',
        taskId,
        delegationId: input.delegationId,
        mode: input.mode,
        text: input.text,
        ...(input.origin ? {origin: input.origin} : {}),
      });
  }
  private emit(event: BackendEvent): void {
    for (const listener of this.listeners) listener(event);
  }
  private record(entry: Record<string, unknown>): void {
    this.onRecord?.({at: Date.now(), ...entry});
  }
  private message(level: string, text: string): void {
    this.messages.push({level, text});
    if (this.messages.length > 100) this.messages.shift();
    this.changed();
  }
  private changed(): void {
    for (const listener of this.changes) listener();
  }
}

/** The Codex CLI sign-in that stores its login where AmphionLive reads it. */
const CODEX_FILE_LOGIN = 'codex -c \'cli_auth_credentials_store="file"\' login';
