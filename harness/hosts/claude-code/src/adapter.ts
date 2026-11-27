import type {
  AgentMessageKind,
  AudioLevels,
  BackendEvent,
  Caption,
  CodexCredential,
  CompletionRequest,
  ContextItem,
  Disposable,
  HarnessAdapter,
  HarnessCommand,
  HarnessUi,
  LiveStatus,
  SubmitMode,
  Submission,
  TaskId,
  TranscriptEntry,
} from '@amphionlive/core';
import {voiceDelegationPrompt} from '@amphionlive/core/voice-delegation';
import {readCodexCliCredential} from '@amphionlive/core/codex-auth';
import {TaskReporter, targetOf} from '@amphionlive/core/task-reporter';
import type {VoiceLogItem} from '@amphionlive/recording/voice-log';
import type {ModLink} from './link.js';
import {text} from './messages.js';
import {voiceTranscript, type AgentSetup, type ModSwitches, type StepChunk} from './protocol.js';
import type {SessionLog} from './session-log.js';
import {exchangeLines, footerText, quantizeLevel, type Levels} from './view.js';

/** Added to Claude Code's system prompt while a voice session listens. */
export const VOICE_AGENT_GUIDANCE = `LiveCode voice session: the user is talking to you through a voice assistant that speaks your progress and results aloud.
- During longer work, include brief user-facing progress text in your assistant messages between tool calls, so the user hears what you are doing without watching the screen. Before each new step or after a meaningful finding, write one short sentence saying what you found or what you do next. Do not narrate routine commands.
- Open your final reply with a one- or two-sentence plain-language summary that works when heard. Keep code, paths, and logs below it, only where they help.
- Ask any clarifying question in ordinary assistant text.`;

/** System prompt for summarizing a paste for the voice assistant; Claude Code's own model writes it. */
export const PASTE_SUMMARY_PROMPT =
  "The user pasted the text below while talking to a voice assistant that helps with coding. Write two or three plain sentences for that assistant: what kind of text it is (an error log, code, a config file, a document, ...), what it is about, and the detail that matters most, such as the error and where it happens. Do not act on it or suggest fixes. No markdown, code, or lists. Write in the language of the text's prose, or in English when it is only code or logs.";
const SUMMARY_MAX_TOKENS = 400;

/** How a steer reaches the model: after a tool result, where Claude Code folds queued prompts. */
export function steerContext(texts: readonly string[]): string {
  return `The user said this while you were working; take it into account from here on:\n${texts.join('\n\n')}`;
}

/** A status explaining why voice stopped clears itself after this long. */
const FINAL_STATUS_MS = 10_000;
/** Requests to the mod that should be quick. */
const QUICK_REQUEST_MS = 15_000;

/** A running task being stopped so new instructions can replace its current step. */
interface Interrupt {
  taskId: TaskId;
  texts: string[];
  delegationIds: string[];
}

/** A `new` submission waiting for the work ahead of it to settle. */
interface DeferredSubmission {
  taskId: TaskId;
  text: string;
  delegationIds: string[];
}

/** Instructions waiting to reach the running task. */
interface QueuedSteer {
  text: string;
  delegationIds: string[];
}

/** Delegation ids admitted into a task, and how many earlier replies reported. */
interface TaskDelegations {
  admitted: string[];
  reported: number;
}

/** What the streaming response is writing, for a quiet step's description. */
interface StreamingBlock {
  kind: 'text' | 'thinking' | 'tool';
  name?: string;
  text: string;
}

/**
 * Maps the Claude Code mod's events onto the harness-neutral core API.
 *
 * Claude Code takes a prompt only between turns, so work runs as turns: a new
 * task submits a prompt; a steer waits for the running turn's next tool result,
 * where the model reads it beside that result (as Claude Code folds queued
 * prompts), or for the turn's end, where it starts the task's next turn; an
 * interrupt ends the turn and submits the redirect as the task's next turn.
 */
export class ClaudeHarnessAdapter implements HarnessAdapter {
  private readonly listeners = new Set<(event: BackendEvent) => void>();
  private taskSequence = 0;
  private pendingTaskId: TaskId | undefined;
  private activeTaskId: TaskId | undefined;
  private turnId: string | undefined;
  // A cancelled task's prompt was already submitted: its turn ends as it starts.
  private cancelOnStart = false;
  private taskError: string | undefined;
  private interrupt: Interrupt | undefined;
  // An interrupt waiting on a task whose turn has not started yet.
  private pendingInterrupt: Interrupt | undefined;
  // Instructions that joined a task whose turn has not started yet.
  private pendingJoins: QueuedSteer[] = [];
  // `new` submissions queued behind a task or a redirect already in flight.
  private deferredSubmissions: DeferredSubmission[] = [];
  // Delegations of a submitted prompt, admitted when its turn starts.
  private submittedDelegations: string[] = [];
  private queuedSteers: QueuedSteer[] = [];
  private readonly taskDelegations = new Map<TaskId, TaskDelegations>();
  private readonly reporter = new TaskReporter({
    task: () => this.activeTaskId,
    live: () => this.listeners.size > 0,
    emit: event => this.emit(event),
  });
  private streaming: StreamingBlock | undefined;
  private stepThinking = '';
  private stepText = '';
  // A turn that began while no voice session listened: the task machinery never saw it.
  private untrackedTurn: string | undefined;
  // Turns the user started by typing rather than through voice.
  private readonly typedTaskIds = new Set<TaskId>();
  private status: LiveStatus | undefined;
  private renderedFooter: string | null | undefined;
  private statusTimer: NodeJS.Timeout | undefined;
  private levels: Levels | null = null;
  private frontendModel: string | undefined;
  private caption: Caption | null = null;
  private standby = false;
  private standbyTalk = false;
  private sessionLog: SessionLog | undefined;
  private switches: ModSwitches = {
    say: false,
    guidance: false,
    typed: false,
    recordSetup: false,
    events: false,
  };
  /** The model that answers `complete`; draft mode sets it from `draft.model` in the config. */
  completionModel = 'haiku';
  private recordedSetup: string | undefined;
  // Voice ran in this session, so the agent's prompt and tools are kept for export.
  private voiceUsed = false;
  private readonly toolListeners = new Set<ToolListener>();
  /** The voice reads out the final reply of turns the user typed; `/live notify on` sets it. */
  reportTypedRuns = false;
  /** Takes what the agent wants said while no voice session listens, so the host can connect one. */
  onUnheard: ((kind: AgentMessageKind, text: string) => void) | undefined;
  /** Sees every status the session reports, and `undefined` once it is cleared. */
  onStatus: ((status: LiveStatus | undefined) => void) | undefined;
  /** Every instruction handed on, as it is handed on; tests and diagnostics read it. */
  onDeliver: ((text: string, as: 'message' | 'steer') => void) | undefined;
  /** Typed text the mod offered to voice; the controller answers whether voice took it. */
  onTypedInput: ((text: string) => boolean) | undefined;
  onDraft: ((typing: boolean) => void) | undefined;

  constructor(
    private readonly link: ModLink,
    private readonly codexCredential: () => Promise<
      Omit<CodexCredential, 'sessionId'> | undefined
    > = readCodexCliCredential
  ) {}

  /** The Claude Code session this host serves; its log keeps LiveCode's side for export. */
  bindSession(log: SessionLog | undefined): void {
    this.sessionLog = log;
  }

  get sessionLogPath(): string | undefined {
    return this.sessionLog?.path;
  }

  async getCodexCredential(): Promise<CodexCredential> {
    const credential = await this.codexCredential();
    if (!credential) {
      throw new Error(
        `ChatGPT voice login is required: run ${CODEX_FILE_LOGIN} (LiveCode reads ~/.codex/auth.json, not the keyring), or configure another voice frontend with /live config.`
      );
    }
    return credential;
  }

  async readContext(): Promise<ContextItem[]> {
    const messages = await this.link.request<Array<{role: string; text: string}>>(
      {kind: 'context'},
      QUICK_REQUEST_MS
    );
    return messages
      .filter(
        (message): message is {role: 'user' | 'assistant'; text: string} =>
          (message.role === 'user' || message.role === 'assistant') && message.text.trim() !== ''
      )
      .map(message => ({role: message.role, content: message.text}));
  }

  async submit(input: Submission): Promise<TaskId> {
    const {text: request, mode, delegationId, origin} = input;
    const text = voiceDelegationPrompt(input);
    const ids = delegationId ? [delegationId] : [];
    // Anything said while a step is being stopped joins the redirecting turn.
    if (mode !== 'new' && this.interrupt) {
      const interrupt = this.interrupt;
      if (delegationId)
        this.emitSubmitted(interrupt.taskId, delegationId, 'steer', request, origin);
      interrupt.delegationIds.push(...ids);
      interrupt.texts.push(text);
      return interrupt.taskId;
    }
    // An interrupt on a task that has not started supersedes what already joined it.
    if (mode === 'interrupt' && this.pendingTaskId && !this.activeTaskId) {
      const taskId = this.pendingTaskId;
      if (delegationId) this.emitSubmitted(taskId, delegationId, 'interrupt', request, origin);
      this.pendingJoins = [];
      const pending = this.pendingInterrupt ?? {taskId, texts: [], delegationIds: []};
      pending.delegationIds.push(...ids);
      pending.texts.push(text);
      this.pendingInterrupt = pending;
      return taskId;
    }
    if (mode !== 'new' && this.pendingInterrupt) {
      const pending = this.pendingInterrupt;
      if (delegationId) this.emitSubmitted(pending.taskId, delegationId, 'steer', request, origin);
      pending.delegationIds.push(...ids);
      pending.texts.push(text);
      return pending.taskId;
    }
    // A task was accepted but its turn has not started; the instruction joins it.
    if (mode !== 'new' && this.pendingTaskId && !this.activeTaskId) {
      const taskId = this.pendingTaskId;
      if (delegationId) this.emitSubmitted(taskId, delegationId, 'steer', request, origin);
      this.pendingJoins.push({text, delegationIds: ids});
      return taskId;
    }
    if (mode === 'steer' && this.activeTaskId) {
      const taskId = this.activeTaskId;
      if (delegationId) this.emitSubmitted(taskId, delegationId, 'steer', request, origin);
      this.queueSteer({text, delegationIds: ids});
      return taskId;
    }
    // Claude Code's steer waits for running tools; end the turn instead and resend.
    if (mode === 'interrupt' && this.activeTaskId) {
      const taskId = this.activeTaskId;
      if (delegationId) this.emitSubmitted(taskId, delegationId, 'interrupt', request, origin);
      this.startInterrupt(taskId, [text], ids);
      return taskId;
    }
    const taskId = this.createTaskId();
    if (delegationId) this.emitSubmitted(taskId, delegationId, 'new', request, origin);
    if (
      this.activeTaskId ||
      this.interrupt ||
      this.pendingTaskId ||
      this.deferredSubmissions.length > 0
    ) {
      this.deferredSubmissions.push({taskId, text, delegationIds: ids});
      return taskId;
    }
    this.deliver(taskId, text, ids);
    return taskId;
  }

  async cancel(taskId: TaskId): Promise<void> {
    if (this.interrupt?.taskId === taskId) {
      this.interrupt = undefined;
      this.emit({type: 'task.failed', taskId, error: 'Task aborted', aborted: true});
      return;
    }
    if (taskId === this.pendingTaskId && !this.activeTaskId) {
      this.pendingTaskId = undefined;
      this.pendingJoins = [];
      this.pendingInterrupt = undefined;
      this.submittedDelegations = [];
      this.emit({type: 'task.failed', taskId, error: 'Task aborted', aborted: true});
      // The prompt is already on its way; its turn is ended as it starts.
      this.cancelOnStart = true;
      return;
    }
    const deferred = this.deferredSubmissions.findIndex(item => item.taskId === taskId);
    if (deferred >= 0) {
      this.deferredSubmissions.splice(deferred, 1);
      this.emit({type: 'task.failed', taskId, error: 'Task aborted', aborted: true});
      return;
    }
    if (taskId !== this.activeTaskId) return;
    this.abortTurn();
  }

  async listCommands(): Promise<HarnessCommand[]> {
    const commands = await this.link.request<HarnessCommand[]>(
      {kind: 'commands'},
      QUICK_REQUEST_MS
    );
    return commands.map(({name, description}) => (description ? {name, description} : {name}));
  }

  /**
   * Built-in, plugin and MCP commands run without an agent turn; skills and the
   * user's own commands expand into a prompt and are submitted as tasks.
   */
  async runCommand(text: string): Promise<boolean> {
    const match = /^\/(\S+)\s*([\s\S]*)$/.exec(text.trim());
    if (!match) return false;
    const [, name, args] = match;
    let commands: Array<HarnessCommand & {source?: string}>;
    try {
      commands = await this.link.request({kind: 'commands'}, QUICK_REQUEST_MS);
    } catch {
      return false;
    }
    const command = commands.find(candidate => candidate.name === name);
    if (!command || command.source === 'user') return false;
    this.link.send({type: 'command', command: name, args: args.trim()});
    return true;
  }

  /** Claude Code's permission prompts stay in its own dialog; voice never answers them. */
  async answerApproval(): Promise<void> {
    throw new Error('LiveCode does not answer Claude Code permission prompts.');
  }

  onBackendEvent(listener: (event: BackendEvent) => void): Disposable {
    this.listeners.add(listener);
    this.voiceUsed = true;
    this.syncSwitches();
    let disposed = false;
    return {
      dispose: () => {
        if (disposed) return;
        disposed = true;
        this.listeners.delete(listener);
        if (this.listeners.size > 0) return;
        this.typedTaskIds.clear();
        this.reporter.unwatch();
        // Work still running belongs to no task now; its turn ends untracked.
        this.activeTaskId = undefined;
        this.pendingTaskId = undefined;
        this.submittedDelegations = [];
        this.taskDelegations.clear();
        this.interrupt = undefined;
        this.pendingInterrupt = undefined;
        this.pendingJoins = [];
        this.deferredSubmissions = [];
        this.queuedSteers = [];
        this.syncSwitches();
      },
    };
  }

  async recordTranscript(entries: TranscriptEntry[]): Promise<void> {
    if (entries.length === 0) return;
    this.link.send({type: 'transcript', text: voiceTranscript(entries)});
    this.sessionLog?.append({type: 'transcript', at: Date.now(), entries});
  }

  /** One completion on the session's model, outside the conversation. */
  async summarizeText(text: string, signal: AbortSignal): Promise<string> {
    const summary = this.link.request<string>({
      kind: 'summarize',
      system: PASTE_SUMMARY_PROMPT,
      text,
      maxTokens: SUMMARY_MAX_TOKENS,
    });
    return new Promise<string>((resolve, reject) => {
      const aborted = () => reject(new Error('summary aborted'));
      if (signal.aborted) return aborted();
      signal.addEventListener('abort', aborted, {once: true});
      summary.then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted));
    });
  }

  /** One completion on `completionModel`, outside the conversation; draft mode cleans transcriptions up with it. */
  async complete(request: CompletionRequest, signal: AbortSignal): Promise<string> {
    if (signal.aborted) throw new Error('completion aborted');
    const reply = this.link.request<string>({
      kind: 'complete',
      system: request.system,
      prompt: request.prompt,
      maxTokens: request.maxTokens,
      model: this.completionModel,
    });
    return new Promise<string>((resolve, reject) => {
      const aborted = () => reject(new Error('completion aborted'));
      if (signal.aborted) return aborted();
      signal.addEventListener('abort', aborted, {once: true});
      reply.then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted));
    });
  }

  /** Keeps one item of the voice model's conversation in LiveCode's session log, for export. */
  recordVoiceItem(item: VoiceLogItem): void {
    this.sessionLog?.append({type: 'voice', at: Date.now(), item});
  }

  /** Has the voice tell the user something; false while no voice can hear it. */
  sayToUser(kind: AgentMessageKind, text: string): boolean {
    if (this.listeners.size === 0) {
      if (!this.onUnheard) return false;
      this.onUnheard(kind, text);
      return true;
    }
    this.emit({type: 'agent.message', kind, text});
    return true;
  }

  /** Sees every main-loop tool call; the recorder keeps them on the audio clock. */
  onToolEvent(listener: ToolListener): Disposable {
    this.toolListeners.add(listener);
    return {dispose: () => this.toolListeners.delete(listener)};
  }

  readonly ui: HarnessUi = {
    setStatus: status => {
      clearTimeout(this.statusTimer);
      this.status = status;
      this.renderFooter();
      this.contain(() => this.onStatus?.(status));
      if (status.state !== 'ended' && status.state !== 'unavailable') return;
      if (status.reason) {
        const model = this.frontendModel ? ` (${this.frontendModel})` : '';
        this.link.send({
          type: 'notify',
          text: text(status.state === 'ended' ? 'status.ended' : 'status.unavailable', {
            model,
            reason: status.reason,
          }),
          level: status.state === 'ended' ? 'warning' : 'error',
        });
      }
      this.statusTimer = setTimeout(() => this.clearStatus(), FINAL_STATUS_MS);
      this.statusTimer.unref?.();
    },
    setAudioLevels: (levels: AudioLevels | null) => {
      const next = levels && {
        microphone: quantizeLevel(levels.microphonePeak),
        speaker: quantizeLevel(levels.speakerPeak),
      };
      if (next?.microphone === this.levels?.microphone && next?.speaker === this.levels?.speaker) {
        return;
      }
      this.levels = next;
      this.renderFooter();
    },
    setCaption: caption => {
      this.caption = caption;
      this.renderFooter();
    },
    showExchange: (lines, timing) => {
      if (lines.length === 0) return;
      // The person reads a settled round in the conversation; the model reads it at the end.
      for (const text of exchangeLines(lines)) this.link.send({type: 'log', text});
      this.sessionLog?.append({
        type: 'exchange',
        at: Date.now(),
        lines,
        ...(timing ? {startedAt: timing.startedAt, endedAt: timing.endedAt} : {}),
      });
    },
    // No approval ever reaches voice (see answerApproval).
    showApproval: () => undefined,
    showSessionMark: mark => {
      if (mark.kind === 'started' && mark.model) this.frontendModel = mark.model;
      this.sessionLog?.append({type: 'mark', at: Date.now(), mark});
    },
    notify: (message, level) => {
      this.link.send({type: 'notify', text: message, level});
    },
    // The mod edits the composer; it keeps what the person typed themselves.
    showDraft: draft => {
      this.link.send({
        type: 'compose',
        draft: draft && {text: draft.text, ...(draft.replaces ? {replaces: draft.replaces} : {})},
      });
    },
  };

  /** Names the voice model a session is starting with, before it confirms one. */
  expectFrontendModel(model: string | undefined): void {
    this.frontendModel = model;
  }

  /** The status the session last reported, if it runs. */
  get currentStatus(): LiveStatus | undefined {
    return this.status;
  }

  clearStatus(): void {
    clearTimeout(this.statusTimer);
    this.status = undefined;
    this.frontendModel = undefined;
    this.renderFooter();
    this.contain(() => this.onStatus?.(undefined));
  }

  /** Voice is off but connects when needed; the footer says so. */
  setStandby(standby: boolean, pushToTalk: boolean): void {
    this.standby = standby;
    this.standbyTalk = pushToTalk;
    if (!this.status) this.clearStatus();
  }

  /** The switches that change what the mod does on its side. */
  setSwitches(switches: Partial<Pick<ModSwitches, 'say' | 'typed'>>): void {
    this.switches = {...this.switches, ...switches};
    this.syncSwitches();
  }

  clearUi(): void {
    this.levels = null;
    this.caption = null;
    this.clearStatus();
  }

  // ---- Events from the mod --------------------------------------------------

  turnStarted(turnId: string): void {
    this.turnId = turnId;
    if (this.cancelOnStart) {
      // The prompt of a task cancelled before it started: its turn reports nothing.
      this.cancelOnStart = false;
      this.untrackedTurn = turnId;
      this.link.send({type: 'abort', turnId});
      return;
    }
    if (!this.activeTaskId && this.listeners.size === 0) {
      this.untrackedTurn = turnId;
      return;
    }
    if (this.listeners.size === 0) return;
    this.taskError = undefined;
    this.resetProgress();
    this.reporter.unwatch();
    const taskId = this.pendingTaskId ?? this.createTaskId();
    if (!this.pendingTaskId) this.typedTaskIds.add(taskId);
    this.pendingTaskId = undefined;
    this.activeTaskId = taskId;
    this.admit(taskId, this.submittedDelegations.splice(0));
    this.emit({type: 'task.started', taskId});
    if (this.pendingInterrupt) {
      const pending = this.pendingInterrupt;
      this.pendingInterrupt = undefined;
      this.pendingJoins = [];
      this.startInterrupt(taskId, pending.texts, pending.delegationIds);
      return;
    }
    for (const join of this.pendingJoins.splice(0)) this.queueSteer(join);
  }

  stepStarted(): void {
    if (!this.activeTaskId) return;
    this.resetProgress();
    this.reporter.messageStarted(() => this.describeStreaming());
  }

  chunks(chunks: readonly StepChunk[]): void {
    if (!this.activeTaskId) return;
    for (const chunk of chunks) {
      switch (chunk.kind) {
        case 'text':
          if (this.streaming?.kind !== 'text') this.streaming = {kind: 'text', text: ''};
          this.streaming.text += chunk.text;
          this.stepText += chunk.text;
          this.reporter.textDelta(chunk.text);
          break;
        case 'thinking':
          if (this.streaming?.kind !== 'thinking') {
            this.streaming = {kind: 'thinking', text: ''};
            this.reporter.flush();
          }
          this.streaming.text += chunk.text;
          this.stepThinking += chunk.text;
          break;
        case 'tool':
          this.streaming = {kind: 'tool', name: chunk.name, text: ''};
          // The thinking is complete by now; it stands in for missing text.
          this.reporter.flush(this.thinkingSummary());
          break;
        case 'input':
          if (this.streaming?.kind === 'tool') this.streaming.text += chunk.json;
          break;
      }
    }
  }

  stepEnded(stopReason: string | null, answer: string, setup?: AgentSetup): void {
    if (setup) this.recordAgentSetup(setup);
    if (!this.activeTaskId) return;
    if (stopReason === 'tool_use') this.reporter.messageEnded(answer, this.thinkingSummary());
    this.reporter.unwatch();
    this.resetProgress();
  }

  toolStarted(id: string, name: string, input: unknown): void {
    for (const listener of this.toolListeners)
      this.contain(() => listener.started(id, name, input));
    if (!this.activeTaskId) return;
    this.reporter.toolStarted(name, input, id);
  }

  /** A main-loop tool finished; returns the steers the model reads with its result. */
  toolEnded(id: string, name: string, isError: boolean, text: string | null): string[] {
    for (const listener of this.toolListeners)
      this.contain(() => listener.ended(id, isError, text));
    const taskId = this.activeTaskId;
    if (!taskId) return [];
    this.reporter.toolEnded(name, isError, id);
    const steers = this.queuedSteers.splice(0);
    if (steers.length === 0) return [];
    this.admit(
      taskId,
      steers.flatMap(steer => steer.delegationIds)
    );
    return [steerContext(steers.map(steer => steer.text))];
  }

  turnCompleted(turnId: string, answer: string, reason: string): void {
    const aborted = reason === 'aborted';
    if (reason === 'error' || reason === 'refusal') {
      this.taskError =
        reason === 'refusal'
          ? 'The model declined to continue'
          : 'The agent stopped on an API error';
    }
    if (this.untrackedTurn === turnId) {
      this.untrackedTurn = undefined;
      if (!aborted && this.reportTypedRuns) {
        const text = this.taskError ? `It failed: ${this.taskError}` : answer;
        if (text.trim()) this.sayToUser('result', text);
      }
      this.taskError = undefined;
      // A cancelled task's turn may have held up the work queued behind it.
      if (this.listeners.size > 0) this.drainDeferred();
      return;
    }
    if (turnId !== this.turnId) return;
    this.turnId = undefined;
    if (this.listeners.size === 0) return;
    this.reporter.unwatch();
    this.resetProgress();
    const taskId = this.activeTaskId;
    if (this.interrupt) {
      this.taskError = undefined;
      this.resumeInterrupted();
      return;
    }
    if (taskId) {
      if (!aborted && !this.taskError && this.queuedSteers.length > 0) {
        this.continueWithSteers(taskId, answer);
        return;
      }
      if (aborted) {
        this.emit({type: 'task.failed', taskId, error: 'Task aborted', aborted: true});
      } else if (this.taskError) {
        this.emit({type: 'task.failed', taskId, error: this.taskError});
        this.reportTypedRun(taskId, `It failed: ${this.taskError}`);
      } else {
        this.emit({type: 'task.finished', taskId, result: answer});
        this.reportTypedRun(taskId, answer);
      }
      this.typedTaskIds.delete(taskId);
      this.taskDelegations.delete(taskId);
      this.activeTaskId = undefined;
      // Instructions for a task that stopped are not carried into the next one.
      this.queuedSteers = [];
    }
    this.taskError = undefined;
    this.drainDeferred();
  }

  /** Typed text, offered to voice first; true when voice took it. */
  typedInput(text: string): boolean {
    return this.onTypedInput?.(text) ?? false;
  }

  draft(typing: boolean): void {
    this.contain(() => this.onDraft?.(typing));
  }

  /** Reports whether the person has an unsent draft, as the mod tells it. */
  watchDraft(listener: (typing: boolean) => void): () => void {
    this.onDraft = listener;
    return () => {
      if (this.onDraft === listener) this.onDraft = undefined;
    };
  }

  // ---- Task machinery --------------------------------------------------------

  private deliver(taskId: TaskId, text: string, delegationIds: string[]): void {
    this.pendingTaskId = taskId;
    this.submittedDelegations = [...delegationIds];
    this.contain(() => this.onDeliver?.(text, 'message'));
    this.link.send({type: 'submit', text});
  }

  private queueSteer(steer: QueuedSteer): void {
    this.queuedSteers.push(steer);
    this.contain(() => this.onDeliver?.(steer.text, 'steer'));
  }

  private abortTurn(): void {
    if (this.turnId) this.link.send({type: 'abort', turnId: this.turnId});
  }

  /**
   * Stops the current step and holds the redirect until the turn has ended.
   * The task stops reporting at once, so the stopped step's progress and result
   * are never spoken; steers it had not yet read are superseded.
   */
  private startInterrupt(taskId: TaskId, texts: string[], delegationIds: string[]): void {
    this.activeTaskId = undefined;
    this.resetProgress();
    this.reporter.unwatch();
    const record = this.taskDelegations.get(taskId);
    if (record) record.reported = record.admitted.length;
    this.queuedSteers = [];
    this.interrupt = {taskId, texts: [...texts], delegationIds: [...delegationIds]};
    this.abortTurn();
  }

  /** Continues an interrupted task with the instructions that interrupted it. */
  private resumeInterrupted(): void {
    const interrupt = this.interrupt;
    if (!interrupt) return;
    this.interrupt = undefined;
    this.deliver(interrupt.taskId, interrupt.texts.join('\n\n'), interrupt.delegationIds);
  }

  /**
   * Steers the finished turn never read start the task's next turn; the reply
   * so far answers the instructions it had.
   */
  private continueWithSteers(taskId: TaskId, answer: string): void {
    const record = this.taskDelegations.get(taskId);
    const delegationIds = record ? record.admitted.slice(record.reported) : [];
    if (record) record.reported = record.admitted.length;
    this.emit({
      type: 'task.replied',
      taskId,
      result: answer,
      ...(delegationIds.length > 0 ? {delegationIds} : {}),
    });
    this.activeTaskId = undefined;
    const steers = this.queuedSteers.splice(0);
    this.deliver(
      taskId,
      steers.map(steer => steer.text).join('\n\n'),
      steers.flatMap(steer => steer.delegationIds)
    );
  }

  private drainDeferred(): void {
    if (this.activeTaskId || this.pendingTaskId || this.interrupt) return;
    const next = this.deferredSubmissions.shift();
    if (!next) return;
    this.deliver(next.taskId, next.text, next.delegationIds);
  }

  private admit(taskId: TaskId, delegationIds: string[]): void {
    if (delegationIds.length === 0) return;
    const record = this.taskDelegations.get(taskId) ?? {admitted: [], reported: 0};
    record.admitted.push(...delegationIds);
    this.taskDelegations.set(taskId, record);
  }

  private reportTypedRun(taskId: TaskId, text: string): void {
    if (!this.reportTypedRuns || !this.typedTaskIds.has(taskId) || !text.trim()) return;
    // Voice joined the run, so its result is already read out as that delegation's.
    if (this.taskDelegations.get(taskId)?.admitted.length) return;
    this.emit({type: 'agent.message', kind: 'result', text});
  }

  private emitSubmitted(
    taskId: TaskId,
    delegationId: string,
    mode: SubmitMode,
    text: string,
    origin?: 'transcript'
  ): void {
    this.emit({
      type: 'task.submitted',
      taskId,
      delegationId,
      mode,
      text,
      ...(origin ? {origin} : {}),
    });
  }

  private resetProgress(): void {
    this.reporter.reset();
    this.streaming = undefined;
    this.stepThinking = '';
    this.stepText = '';
  }

  /** Claude's thinking reaches Claude Code summarized, so it may be spoken when no text was written. */
  private thinkingSummary(): () => string | undefined {
    return () => (this.stepText.trim() ? undefined : this.stepThinking.trim() || undefined);
  }

  /** What the streaming response is producing right now. */
  private describeStreaming(): string {
    const block = this.streaming;
    switch (block?.kind) {
      case 'tool': {
        const target = partialTarget(block.text);
        const lines = block.text ? block.text.split('\\n').length : 0;
        return `Writing a ${block.name ?? 'tool'} call${target ? ` for ${target}` : ''}${lines > 1 ? `, about ${lines} lines so far` : ''}`;
      }
      case 'text': {
        const lines = block.text ? block.text.split('\n').length : 0;
        return `Writing its reply${lines > 1 ? `, about ${lines} lines so far` : ''}`;
      }
      case 'thinking':
        return 'Thinking';
      default:
        return 'Waiting for the model';
    }
  }

  private recordAgentSetup(setup: AgentSetup): void {
    if (!this.voiceUsed) return;
    const key = JSON.stringify({systemPrompt: setup.systemPrompt, tools: setup.tools});
    if (key === this.recordedSetup) return;
    this.recordedSetup = key;
    this.sessionLog?.append({type: 'agent-setup', at: setup.at, setup});
  }

  private syncSwitches(): void {
    const listening = this.listeners.size > 0;
    this.link.send({
      type: 'switches',
      switches: {
        ...this.switches,
        guidance: listening,
        typed: this.switches.typed && listening,
        recordSetup: this.voiceUsed,
        // Typed work is reported by voice while the agent may speak, so its turns are
        // needed too; once voice was used, the session log keeps the agent's setup.
        events: listening || this.switches.say || this.voiceUsed,
      },
    });
  }

  private renderFooter(): void {
    const text = footerText({
      ...(this.status ? {status: this.status} : {}),
      ...(this.standby ? {standby: {talk: this.standbyTalk}} : {}),
      levels: this.levels,
      caption: this.caption,
    });
    // Level polling runs at 10 Hz; skip identical updates.
    if (text === this.renderedFooter) return;
    this.renderedFooter = text;
    this.link.send({type: 'footer', text});
  }

  private emit(event: BackendEvent): void {
    for (const listener of this.listeners) this.contain(() => listener(event));
  }

  private contain(operation: () => void): void {
    try {
      operation();
    } catch {
      // A listener's failure must not break the session.
    }
  }

  private createTaskId(): TaskId {
    this.taskSequence += 1;
    return `claude-task-${this.taskSequence}`;
  }
}

export interface ToolListener {
  started(id: string, name: string, input: unknown): void;
  ended(id: string, isError: boolean, text: string | null): void;
}

/** The target of a tool call whose arguments are still streaming as JSON. */
function partialTarget(json: string): string | undefined {
  try {
    return targetOf(JSON.parse(json));
  } catch {
    const match = /"(?:file_path|path|command|pattern|query|url)"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(
      json
    );
    const value = match?.[1]?.replace(/\\n[\s\S]*$/, '').trim();
    return value ? (value.length > 80 ? `${value.slice(0, 79)}…` : value) : undefined;
  }
}

/** The Codex CLI sign-in that stores its login where LiveCode reads it. */
const CODEX_FILE_LOGIN = 'codex -c \'cli_auth_credentials_store="file"\' login';
