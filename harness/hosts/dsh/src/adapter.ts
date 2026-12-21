import {randomUUID} from 'node:crypto';
import {basename} from 'node:path';
import {PASTE_SUMMARY_PROMPT, SUMMARY_MAX_TOKENS} from '@amphionlive/core/user-input';
import {TaskReporter} from '@amphionlive/core/task-reporter';
import type {
  ApprovalView,
  BackendEvent,
  CodexCredential,
  ContextItem,
  Disposable,
  ExchangeLine,
  ExchangeTiming,
  HarnessAdapter,
  HarnessCommand,
  HarnessUi,
  LiveStatus,
  SessionMark,
  SubmitMode,
  Submission,
  TaskId,
  TranscriptEntry,
} from '@amphionlive/core';
import {
  voiceDelegationParts,
  voiceDelegationPrompt,
  type VoiceDelegationParts,
} from '@amphionlive/core/voice-delegation';
import type {Context} from '@deepseek-ai/cordis';
import {CODEX_SIGN_IN_COMMAND, readCodexCliCredential} from '@amphionlive/core/codex-auth';
import type {
  DshAgent,
  DshAssistantStreamRecord,
  DshAnyEvent,
  DshApprovalOutcome,
  DshApprovalRequestEvent,
  DshCommandRuntime,
  DshContentBlock,
  DshEventDataMap,
  DshSession,
  DshUserMessage,
} from './dsh-types.js';
import {eventData} from './dsh-types.js';
import {
  approvalNote,
  exchangeNote,
  markNote,
  noticeNote,
  publishAmphionLiveNote,
  statusNote,
  transcriptNote,
  type AmphionLiveNote,
  LIVE_NOTE_COMMAND,
} from './notes.js';
import type {AmphionLiveVoiceRuntime} from './voice-runtime.js';
import {LIVE_EXPORT_COMMAND} from './export-log-protocol.js';
import {readSessionEvents} from './session-log.js';

/** Appended to the agent's system prompt while a voice session is listening. */
export const VOICE_AGENT_GUIDANCE = `AmphionLive voice session: the user is talking to you through a voice assistant that speaks your progress and results aloud.
- During longer work, include brief user-facing progress text in your assistant messages between tool calls, so the user hears what you are doing without watching the screen. Before each new step or after a meaningful finding, write one short sentence saying what you found or what you do next. Do not narrate routine commands.
- Open your final reply with a one- or two-sentence plain-language summary that works when heard. Keep code, paths, and logs below it, only where they help.
- Ask any clarifying question in ordinary assistant text.`;

// The voice assistant may have spoken before the DSH turn even started.
const MAC_VOICE_GUIDANCE =
  'For an explicit voice request to open a local app or folder on this Mac, use the available DSH tools and follow the current permission policy. For example, use /usr/bin/open -a Calendar to launch Calendar, or /usr/bin/open with a verified, quoted directory path to show it in Finder. Ask which folder if ambiguous. Treat the spoken reply as background. Only report success after checking the tool result, and tell the user if DSH needs their approval.';

/** How long an interrupt waits for the aborted turn to stop before failing the task. */
const INTERRUPT_GIVE_UP_MS = 30_000;
const APPROVAL_VOICE_TIMEOUT_MS = 60_000;
/** Trajectory labels the injected transcript with this kind and shows it as a notice. */
const TRANSCRIPT_SOURCE = {
  kind: 'livecode-transcript',
  form: 'notice',
  summary: 'Voice transcript',
};
/**
 * The voice call transcript a delegation is based on. DSH shows a message with a source other
 * than `user` as a collapsed context row, so the chat shows the user's request alone while the
 * agent still reads the call around it, just before the request.
 */
const VOICE_CONTEXT_SOURCE = {
  kind: 'amphionlive-voice-context',
  form: 'notice',
  summary: 'Voice call context',
};
/** User-message sources that are the conversation itself, not context DSH injects. */
const CONTEXT_SOURCES = new Set(['user', TRANSCRIPT_SOURCE.kind]);

type ApprovalOutcome = 'allowed-once' | 'rejected' | 'handed-off';

/** A running task being aborted so new instructions can replace its current step. */
interface Interrupt {
  taskId: TaskId;
  /** Each submission's whole prompt (call context and request in one message). */
  texts: string[];
  /** The same submissions split for a context row; queued that way when the agent is idle. */
  parts: VoiceDelegationParts[];
  timer: NodeJS.Timeout;
  settled: boolean;
  submissionIds: string[];
}

interface PendingApproval {
  resolve(outcome: DshApprovalOutcome): void;
  delegate(): void;
  timer: NodeJS.Timeout;
}

/**
 * Maps the dsh Cordis surface (Agent handle, session events, commands,
 * approval waterfall) onto the harness-neutral core API. One instance serves
 * one voice session bound to one agent.
 */
export class DshHarnessAdapter implements HarnessAdapter {
  private readonly listeners = new Set<(event: BackendEvent) => void>();
  private readonly disposers: Array<() => void> = [];
  private readonly approvals = new Map<string, PendingApproval>();
  private taskSequence = 0;
  private pendingTaskId: TaskId | undefined;
  /** The follow-up message that carries the pending task, until a turn admits it. */
  private pendingMessageId: string | undefined;
  /** The call context queued just before that follow-up, if it went as its own message. */
  private pendingContextId: string | undefined;
  /** How the approval being withdrawn was settled, for its history row. */
  private approvalOutcome: ApprovalOutcome | undefined;
  private activeTaskId: TaskId | undefined;
  private lastAssistantText = '';
  private completedReply: string | undefined;
  // Nothing is reported about a step an interrupt is stopping.
  private readonly reporter = new TaskReporter({
    task: () => (this.interrupt ? undefined : this.activeTaskId),
    live: () => this.listeners.size > 0,
    emit: event => this.emit(event),
  });
  private taskError: string | undefined;
  private modelIssue?: 'signIn' | 'credentials';
  private readonly toolNames = new Map<string, string>();
  private interrupt: Interrupt | undefined;
  private readonly submissions = new Map<string, string[]>();
  private readonly admittedDelegations = new Set<string>();
  private replyDelegations: string[] | undefined;
  private disposed = false;
  private guidanceDisposer: (() => void) | undefined;
  private readonly pendingNotes = new Set<Promise<void>>();
  // Off while the frontend leaves approvals to DSH's own approval UI.
  private voiceApprovals = true;

  constructor(
    private readonly ctx: Context,
    private readonly agent: DshAgent,
    private readonly runtime?: AmphionLiveVoiceRuntime,
    private readonly voiceSessionId?: string
  ) {
    this.bindEvents();
  }

  get session(): DshSession {
    return this.agent.session;
  }

  /** Only a classified failure reaches the pet. Provider diagnostics stay in DSH. */
  get desktopModelIssue() {
    return this.modelIssue;
  }

  /** Installs the voice guidance while the session is live; safe to skip. */
  installGuidance(): void {
    try {
      const systemPrompt = this.agent.ctx.get('systemPrompt') as
        | {section(section: {name: string; order: number; text: string}): () => void}
        | undefined;
      this.guidanceDisposer = systemPrompt?.section({
        name: 'amphionlive-voice',
        order: 900,
        text:
          process.platform === 'darwin'
            ? `${VOICE_AGENT_GUIDANCE}\n- ${MAC_VOICE_GUIDANCE}`
            : VOICE_AGENT_GUIDANCE,
      });
    } catch {
      this.guidanceDisposer = undefined;
    }
  }

  async getCodexCredential(): Promise<CodexCredential> {
    const resolved = await readCodexCliCredential();
    if (!resolved) {
      throw new Error(
        'ChatGPT voice login is required for the GPT Live (Codex) voice model. ' +
          'To use another voice model (hosted AmphionLive-1.0, Qwen, OpenAI Realtime and others), ' +
          "switch it in DSH Settings → AmphionLive, the pet's Voice model menu, or /live model and /live config. " +
          'To sign in with ChatGPT instead, install the Codex CLI first if codex is not found ' +
          `(npm install -g @openai/codex), then run: ${CODEX_SIGN_IN_COMMAND}`
      );
    }
    return {...resolved, sessionId: this.agent.session.id};
  }

  /**
   * The conversation as the user had it, like Pi's: what the user said, earlier voice
   * transcripts and the agent's replies. DSH also logs what it injects for the agent as user
   * messages (workspace instructions, runtime and time context, skill catalogs), and those
   * are neither the user's words nor something the voice should answer.
   */
  async readContext(): Promise<ContextItem[]> {
    const items: ContextItem[] = [];
    // Each DSH conversation works in its own directory: the header's cwd until a change.
    let directory = this.agent.session.header?.cwd;
    for (const event of await readSessionEvents(this.agent.session)) {
      if (event.type === 'workspace-root/change' || event.type === 'working-directory/change') {
        directory = (event.data as {cwd?: unknown}).cwd;
        continue;
      }
      const user = eventData(event, 'user/message');
      if (user) {
        if (user.source && !CONTEXT_SOURCES.has(user.source.kind)) continue;
        const content = textFromContent(user.content);
        if (content) items.push({role: 'user', content});
        continue;
      }
      const assistant = eventData(event, 'assistant/message');
      if (assistant) {
        const content = joinAssistantStreamText(assistant.stream);
        if (content) items.push({role: 'assistant', content});
      }
    }
    if (typeof directory !== 'string' || !directory) {
      directory = this.ctx.get('workingDirectory')?.get?.(this.session);
    }
    // Newest, so it outlasts a long conversation in the context budget.
    if (typeof directory === 'string' && directory)
      items.push({role: 'user', content: workspaceLine(directory)});
    return items;
  }

  /** One standalone call on the selected DSH model, outside the agent turn and its history. */
  async summarizeText(text: string, signal: AbortSignal): Promise<string> {
    const llm = this.ctx.get('llm');
    let route = this.agent.model?.current?.() ?? undefined;
    if (!route) {
      const selection = this.ctx.get('sessionProjections')?.stateOf(this.session, 'modelSelection');
      route =
        selection?.next ??
        selection?.pending ??
        selection?.lastUsed ??
        this.ctx.get('agentDefaultModel')?.currentSelection();
    }
    if (!llm || !route) throw new Error('No DSH model is available for the paste summary.');
    const blocks = new Map<number, string>();
    const stream = llm.stream({
      provider: route.provider,
      model: route.model,
      system: PASTE_SUMMARY_PROMPT,
      messages: [{role: 'user', content: [{type: 'text', text}]}],
      maxTokens: SUMMARY_MAX_TOKENS,
      signal,
    });
    for await (const chunk of stream) {
      signal.throwIfAborted();
      if (chunk.type === 'text-delta' && chunk.index !== undefined) {
        blocks.set(chunk.index, (blocks.get(chunk.index) ?? '') + (chunk.text ?? ''));
      } else if (
        chunk.type === 'block-end' &&
        chunk.block?.type === 'text' &&
        chunk.index !== undefined
      ) {
        blocks.set(chunk.index, chunk.block.text ?? '');
      } else if (chunk.type === 'finish') {
        if (chunk.reason?.kind === 'stop' || chunk.reason?.kind === 'max-tokens')
          return [...blocks.values()].join('');
        throw new Error(`Paste summary ended with ${chunk.reason?.kind}.`);
      }
    }
    throw new Error('Paste summary ended without a finish frame.');
  }

  async submit(input: Submission): Promise<TaskId> {
    const {text: request, mode, delegationId, origin} = input;
    const text = voiceDelegationPrompt(input);
    const parts = voiceDelegationParts(input);
    if (this.disposed) throw new Error('Agent adapter disposed');
    if (mode !== 'new' && this.interrupt) {
      const interrupt = this.interrupt;
      interrupt.texts.push(text);
      interrupt.parts.push(parts);
      if (delegationId) interrupt.submissionIds.push(delegationId);
      this.emitSubmission(interrupt.taskId, request, 'steer', delegationId, origin);
      return interrupt.taskId;
    }
    const current = this.pendingTaskId ?? this.activeTaskId;
    if (mode === 'steer' && current) {
      // Both wait for the same step boundary, so the context row lands just before the request.
      const context = parts.context
        ? createUserMessage(parts.context, VOICE_CONTEXT_SOURCE)
        : undefined;
      const message = createUserMessage(parts.request);
      if (delegationId) this.submissions.set(message.id, [delegationId]);
      this.emitSubmission(current, request, mode, delegationId, origin);
      if (context) this.agent.inject(context);
      this.agent.steer(message);
      return current;
    }
    if (mode === 'interrupt' && current) {
      const interrupt: Interrupt = {
        taskId: current,
        texts: [text],
        parts: [parts],
        submissionIds: delegationId ? [delegationId] : [],
        settled: this.activeTaskId !== current,
        timer: setTimeout(
          () => this.contain(() => this.abandonInterrupt(interrupt)),
          INTERRUPT_GIVE_UP_MS
        ),
      };
      this.interrupt = interrupt;
      interrupt.timer.unref();
      try {
        this.agent.cancel({kind: 'user'});
      } catch (error) {
        this.clearInterrupt();
        throw error;
      }
      // Only a cancel that went through supersedes the queued instructions.
      this.clearPending();
      this.submissions.clear();
      this.admittedDelegations.clear();
      this.emitSubmission(current, request, mode, delegationId, origin);
      void this.agent
        .whenIdle()
        .then(() => {
          if (this.interrupt === interrupt) this.resumeInterrupted();
        })
        .catch(() => this.contain(() => this.abandonInterrupt(interrupt)));
      return current;
    }
    const taskId = this.createTaskId();
    this.emitSubmission(taskId, request, 'new', delegationId, origin);
    this.queueFollowup(taskId, [text], [parts], delegationId ? [delegationId] : []);
    return taskId;
  }

  /**
   * Queues a task's instructions as the agent's next turn. An idle agent with no other turn
   * queued claims its whole next-step inbox (transcript notes included) with that turn, so the
   * call context goes just before the request, as a context row, and the request as the user's
   * message. Otherwise the context could reach a turn that is not this task's, so it all goes
   * in the one message, as in the other hosts.
   */
  private queueFollowup(
    taskId: TaskId,
    texts: readonly string[],
    parts: readonly VoiceDelegationParts[],
    submissionIds: readonly string[]
  ): void {
    const contexts = parts.flatMap(part => (part.context ? [part.context] : []));
    const inbox = this.agent.inbox;
    const split = contexts.length > 0 && this.agent.status === 'idle' && !inbox?.nextTurn.length;
    const context = split
      ? createUserMessage(contexts.join('\n\n'), VOICE_CONTEXT_SOURCE)
      : undefined;
    // Without context of its own, a part's request is the whole of it.
    const message = createUserMessage(
      parts
        .map((part, index) => (split || !part.context ? part.request : texts[index]))
        .join('\n\n')
    );
    this.pendingTaskId = taskId;
    this.pendingMessageId = message.id;
    this.pendingContextId = context?.id;
    if (submissionIds.length) this.submissions.set(message.id, [...submissionIds]);
    if (context) this.agent.inject(context);
    this.agent.followup(message);
  }

  private emitSubmission(
    taskId: TaskId,
    text: string,
    mode: SubmitMode,
    delegationId?: string,
    origin?: 'transcript'
  ): void {
    if (delegationId)
      this.emit({
        type: 'task.submitted',
        taskId,
        delegationId,
        mode,
        text,
        ...(origin ? {origin} : {}),
      });
  }

  async cancel(taskId: TaskId): Promise<void> {
    const interrupted = this.interrupt?.taskId === taskId;
    const pending = taskId === this.pendingTaskId;
    if (taskId !== this.activeTaskId && !pending && !interrupted) return;
    if (interrupted) this.clearInterrupt();
    const queuedOnly = pending && taskId !== this.activeTaskId && this.onlyPendingQueued();
    if (pending) this.clearPending();
    this.submissions.clear();
    // A voice task still waiting behind someone else's turn leaves that turn running.
    if (queuedOnly) this.agent.inbox.clear();
    else this.agent.cancel({kind: 'user'});
    if (taskId !== this.activeTaskId) {
      this.emit({type: 'task.failed', taskId, error: 'Task aborted', aborted: true});
    }
  }

  async listCommands(): Promise<HarnessCommand[]> {
    return this.commands()
      .list(this.agent)
      .filter(({name}) => name !== LIVE_NOTE_COMMAND && name !== LIVE_EXPORT_COMMAND)
      .map(({name, description}) => (description ? {name, description} : {name}));
  }

  async runCommand(text: string): Promise<boolean> {
    const match = /^\/(\S+)/.exec(text.trim());
    if (!match || match[1] === LIVE_NOTE_COMMAND || match[1] === LIVE_EXPORT_COMMAND) return false;
    if (!this.commands().find(this.agent, match[1])) return false;
    const execution = await this.commands().execute(
      this.agent,
      text.trim(),
      [],
      new AbortController().signal
    );
    return execution !== undefined;
  }

  private commands(): DshCommandRuntime {
    return this.ctx.get('commands') as DshCommandRuntime;
  }

  /** Off, approvals go down the chain to DSH's own UI; AmphionLive only reports them. */
  setVoiceApprovals(enabled: boolean): void {
    this.voiceApprovals = enabled;
    if (!enabled) this.releaseApprovals();
  }

  async answerApproval(requestId: string, approved: boolean): Promise<void> {
    const pending = this.approvals.get(requestId);
    if (!pending) {
      throw new Error('The voice approval request is no longer pending.');
    }
    this.approvals.delete(requestId);
    clearTimeout(pending.timer);
    pending.resolve(approved ? 'allowed-once' : 'rejected');
    this.approvalOutcome = approved ? 'allowed-once' : 'rejected';
    this.emit({type: 'approval.cancelled', requestId});
    this.approvalOutcome = undefined;
  }

  onBackendEvent(listener: (event: BackendEvent) => void): Disposable {
    this.listeners.add(listener);
    let disposed = false;
    return {
      dispose: () => {
        if (disposed) return;
        disposed = true;
        this.listeners.delete(listener);
        if (this.listeners.size === 0) {
          this.releaseApprovals();
          this.reporter.unwatch();
        }
      },
    };
  }

  /**
   * Keeps the conversation as a note for the voice window, and hands it to the
   * agent as context for its next step without starting a turn, as Pi's
   * transcript message does.
   */
  async recordTranscript(entries: TranscriptEntry[]): Promise<void> {
    if (entries.length === 0) return;
    const text = entries
      .map(entry => `${entry.role === 'user' ? 'User' : 'AmphionLive'}: ${entry.text}`)
      .join('\n');
    try {
      this.agent.inject(createUserMessage(text, TRANSCRIPT_SOURCE));
    } catch {
      // A disposed agent has no next step to give the transcript to.
    }
    await this.publishTracked(transcriptNote(entries));
  }

  /**
   * Conversation states that flip back and forth while a session runs.
   * Publishing every transition would fill the transcript with status rows, so
   * only the first entry into this set — and flag changes inside it — publish.
   */
  private static readonly QUIET_STATES = new Set(['listening', 'hearing', 'speaking']);

  private lastStatusQuiet = false;
  private lastStatusFlags = '';
  private lastStatusKey = '';

  /**
   * Routes a status change into a published status note. Quiet-state churn is
   * suppressed; a talk or working flag change always publishes so the client's
   * microphone button tracks the live state.
   */
  private publishStatus(status: LiveStatus): void {
    const flags = `${status.talk ?? 'open'}|${status.working === true}`;
    const quiet = DshHarnessAdapter.QUIET_STATES.has(status.state);
    const key = `${status.state}|${flags}`;
    if (key === this.lastStatusKey) return;
    const publishable = !quiet || !this.lastStatusQuiet || flags !== this.lastStatusFlags;
    this.lastStatusQuiet = quiet;
    this.lastStatusFlags = flags;
    this.lastStatusKey = key;
    if (publishable) this.publish(statusNote(status));
  }

  /**
   * Publishes one voice note through the session's command lifecycle events.
   * Every publish is tracked: stop drains pending writes before the adapter
   * detaches, and a failed publish surfaces on the live view rather than
   * publishing a follow-up notice about the notice.
   */
  private publish(note: AmphionLiveNote): void {
    void this.publishTracked(note);
  }

  private publishTracked(note: AmphionLiveNote): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const voiceSessionId = this.voiceSessionId;
    const pending = this.containAsync(async () => {
      try {
        const ok = await publishAmphionLiveNote(this.commands(), this.agent, note);
        if (!ok) this.reportPublishFailure(voiceSessionId);
      } catch {
        this.reportPublishFailure(voiceSessionId);
      }
    });
    this.pendingNotes.add(pending);
    void pending.finally(() => this.pendingNotes.delete(pending));
    return pending;
  }

  /** Settles every in-flight durable publish; safe to call repeatedly. */
  async flushNotes(): Promise<void> {
    for (;;) {
      const pending = [...this.pendingNotes];
      if (pending.length === 0) return;
      await Promise.allSettled(pending);
    }
  }

  private reportPublishFailure(voiceSessionId: string | undefined): void {
    if (voiceSessionId !== undefined) this.runtime?.setHistoryFailed(voiceSessionId);
  }

  private containAsync(operation: () => Promise<void>): Promise<void> {
    return Promise.resolve()
      .then(operation)
      .catch(() => {});
  }

  readonly ui: HarnessUi = {
    setStatus: status => {
      if (this.voiceSessionId !== undefined) {
        this.runtime?.setStatus(this.voiceSessionId, status);
      }
      this.publishStatus(status);
    },
    setAudioLevels: () => {},
    setCaption: caption => {
      if (this.voiceSessionId !== undefined) {
        this.runtime?.setCaption(this.voiceSessionId, caption);
      }
    },
    showExchange: (lines: ExchangeLine[], timing?: ExchangeTiming) => {
      this.publish(exchangeNote(lines, timing));
    },
    showApproval: (approval: ApprovalView | null) => {
      if (this.voiceSessionId !== undefined) {
        this.runtime?.setApproval(this.voiceSessionId, approval);
      }
      this.publish(approvalNote(approval, this.approvalOutcome));
    },
    showSessionMark: (mark: SessionMark) => {
      this.publish(markNote(mark));
    },
    notify: (message, level) => {
      this.publish(noticeNote(message, level));
    },
  };

  /** Tears down listeners, pending approvals, and the prompt section. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.releaseApprovals();
    this.reporter.dispose();
    this.clearInterrupt();
    this.guidanceDisposer?.();
    this.guidanceDisposer = undefined;
    for (const dispose of this.disposers.splice(0)) {
      this.contain(dispose);
    }
    this.listeners.clear();
  }

  private bindEvents(): void {
    this.disposers.push(
      this.ctx.on('session/event', (session, event) => {
        if (session.id !== this.agent.session.id) return;
        this.contain(() => this.handleSessionEvent(event));
      })
    );
    const scoped = this.agent.ctx;
    this.disposers.push(
      scoped.on('agent/status', ({status}) => {
        this.contain(() => this.handleAgentStatus(status));
      }),
      scoped.on('agent/assistant-stream', ({frame}) => {
        this.contain(() => this.handleAssistantStream(frame));
      }),
      scoped.on('agent/error', ({error}) => {
        this.contain(() => {
          this.taskError = error instanceof Error ? error.message : String(error);
        });
      }),
      scoped.on('agent/disposed', () => {
        this.contain(() => {
          if (this.activeTaskId) {
            const taskId = this.activeTaskId;
            this.activeTaskId = undefined;
            this.emit({type: 'task.failed', taskId, error: 'Agent disposed', aborted: true});
          }
          this.releaseApprovals();
        });
      }),
      scoped.on('approval/request', (request, next) => this.handleApproval(request, next))
    );
  }

  private handleSessionEvent(event: DshAnyEvent): void {
    const turnStart = eventData(event, 'turn/start');
    if (turnStart) return this.handleTurnStart();
    const userMessage = eventData(event, 'user/message');
    if (userMessage) return this.handleUserMessage(userMessage.id);
    const assistant = eventData(event, 'assistant/message');
    if (assistant) return this.handleAssistantMessage(assistant.stream);
    const attempt = eventData(event, 'assistant/attempt');
    if (attempt) return this.handleAssistantAttempt(attempt.stream);
    const toolCall = eventData(event, 'tool/call');
    if (toolCall) return this.handleToolCall(toolCall);
    const toolResult = eventData(event, 'tool/result');
    if (toolResult) return this.handleToolResult(toolResult);
    const turnEnd = eventData(event, 'turn/end');
    if (turnEnd) return this.handleTurnEnd(turnEnd.reason);
  }

  private handleTurnStart(): void {
    if (this.listeners.size === 0) return;
    this.modelIssue = undefined;
    const taskId = this.pendingTaskId ?? this.createTaskId();
    this.clearPending();
    this.activeTaskId = taskId;
    this.lastAssistantText = '';
    this.completedReply = undefined;
    this.replyDelegations = undefined;
    this.admittedDelegations.clear();
    this.taskError = undefined;
    this.reporter.reset();
    this.reporter.unwatch();
    this.emit({type: 'task.started', taskId});
  }

  /**
   * A user message admitted mid-task — queued input or a steer the loop
   * claimed — continues the task past the reply it just finished.
   */
  private handleUserMessage(id: string): void {
    // A running turn that admits the pending follow-up now works on the voice task.
    if (this.pendingTaskId && id === this.pendingMessageId && !this.interrupt) {
      this.adoptPending();
      for (const delegationId of this.submissions.get(id) ?? [])
        this.admittedDelegations.add(delegationId);
      this.submissions.delete(id);
      return;
    }
    const taskId = this.activeTaskId;
    if (!taskId || this.interrupt) return;
    const reply = this.completedReply;
    const delegationIds = this.replyDelegations;
    this.completedReply = undefined;
    this.replyDelegations = undefined;
    if (reply) {
      this.emit({
        type: 'task.replied',
        taskId,
        result: reply,
        ...(delegationIds?.length ? {delegationIds} : {}),
      });
      for (const delegationId of delegationIds ?? []) this.admittedDelegations.delete(delegationId);
    }
    for (const delegationId of this.submissions.get(id) ?? [])
      this.admittedDelegations.add(delegationId);
    this.submissions.delete(id);
  }

  private handleAssistantMessage(stream: readonly DshAssistantStreamRecord[]): void {
    if (!this.activeTaskId || this.interrupt) return;
    const text = joinAssistantStreamText(stream);
    if (text) this.lastAssistantText = text;
    this.completedReply = text || undefined;
    this.replyDelegations = text ? [...this.admittedDelegations] : undefined;
    this.reporter.messageEnded(text);
  }

  /** A settled but unsent attempt (failed, retried, or cancelled) is not a result. */
  private handleAssistantAttempt(stream: readonly DshAssistantStreamRecord[]): void {
    const text = joinAssistantStreamText(stream);
    if (text) this.lastAssistantText = text;
    this.reporter.unwatch();
    this.reporter.reset();
  }

  private handleToolCall(call: {callId: string; name: string; arguments: string}): void {
    this.toolNames.set(call.callId, call.name);
    this.reporter.toolStarted(call.name, parseArguments(call.arguments), call.callId);
  }

  private handleToolResult(result: {
    message: {toolCallId: string; isError?: boolean};
    error?: {name: string; code: string; reason?: string};
  }): void {
    const callId = result.message.toolCallId;
    const name = this.toolNames.get(callId) ?? 'Tool';
    this.toolNames.delete(callId);
    this.reporter.toolEnded(name, Boolean(result.message.isError || result.error), callId);
  }

  private handleTurnEnd(reason: DshEventDataMap['turn/end']['reason']): void {
    const taskId = this.activeTaskId;
    this.reporter.unwatch();
    this.completedReply = undefined;
    this.toolNames.clear();
    if (!taskId) return;
    if (this.interrupt?.taskId === taskId) {
      this.interrupt.settled = true;
      this.activeTaskId = undefined;
      this.lastAssistantText = '';
      this.taskError = undefined;
      setTimeout(() => this.contain(() => this.resumeInterrupted()), 0);
      return;
    }
    this.activeTaskId = undefined;
    if (reason?.kind === 'aborted') {
      this.emit({type: 'task.failed', taskId, error: 'Task aborted', aborted: true});
    } else if (reason?.kind === 'blocked') {
      this.emit({type: 'task.failed', taskId, error: 'Turn was blocked'});
    } else if (reason?.kind === 'error' || this.taskError) {
      if (reason?.kind === 'error' && this.admittedDelegations.size > 0) {
        if (reason.error.code === 'ACCOUNT_SIGN_IN_REQUIRED') this.modelIssue = 'signIn';
        if (reason.error.code === 'MISSING_CREDENTIAL') this.modelIssue = 'credentials';
      }
      this.emit({
        type: 'task.failed',
        taskId,
        error:
          this.taskError ??
          (reason?.kind === 'error' ? reason.error.message : 'Turn ended in error'),
      });
    } else {
      this.emit({type: 'task.finished', taskId, result: this.lastAssistantText});
    }
    this.lastAssistantText = '';
    this.taskError = undefined;
  }

  private handleAgentStatus(status: 'idle' | 'running'): void {
    if (status === 'idle' && this.interrupt) {
      this.resumeInterrupted();
    } else if (status === 'running' && this.activeTaskId === undefined) {
      this.reporter.watch(() => 'Waiting for the model');
    }
  }

  private handleAssistantStream(frame: {
    type: string;
    chunk?: {type: string; text?: string};
  }): void {
    if (!this.activeTaskId || this.interrupt) return;
    if (frame.type === 'start') {
      this.reporter.messageStarted();
      return;
    }
    if (frame.type === 'end') {
      this.reporter.flush();
      return;
    }
    const chunk = frame.chunk;
    if (!chunk) return;
    switch (chunk.type) {
      case 'text-delta':
        if (typeof chunk.text === 'string') this.reporter.textDelta(chunk.text);
        break;
      case 'reasoning-delta':
      case 'tool-call-delta':
        this.reporter.flush();
        break;
    }
  }

  /**
   * Claims the approval for the voice session or delegates down the chain.
   * While the request is pending the voice model hears it once.
   */
  private async handleApproval(
    request: DshApprovalRequestEvent,
    next: () => Promise<DshApprovalOutcome>
  ): Promise<DshApprovalOutcome> {
    if (this.listeners.size === 0 || this.disposed) return next();
    const requestId = request.callId ?? `amphionlive-approval-${++this.taskSequence}`;
    if (this.approvals.has(requestId)) return next();
    if (!this.voiceApprovals) return this.observeApproval(request, requestId, next);

    return await new Promise<DshApprovalOutcome>((resolve, reject) => {
      const expiresAt = Date.now() + APPROVAL_VOICE_TIMEOUT_MS;
      const pending: PendingApproval = {
        resolve,
        delegate: () => {
          this.approvals.delete(requestId);
          next().then(resolve, reject);
        },
        timer: setTimeout(() => {
          const entry = this.approvals.get(requestId);
          if (!entry) return;
          this.approvals.delete(requestId);
          entry.delegate();
          // The core keeps an approval until told otherwise.
          this.approvalOutcome = 'handed-off';
          this.emit({type: 'approval.cancelled', requestId});
          this.approvalOutcome = undefined;
        }, APPROVAL_VOICE_TIMEOUT_MS),
      };
      pending.timer.unref();
      this.approvals.set(requestId, pending);
      request.signal?.addEventListener(
        'abort',
        () => {
          const entry = this.approvals.get(requestId);
          if (!entry) return;
          clearTimeout(entry.timer);
          this.approvals.delete(requestId);
          entry.resolve('cancelled');
          this.emit({type: 'approval.cancelled', requestId});
        },
        {once: true}
      );
      this.emit({
        type: 'approval.requested',
        requestId,
        title: request.toolName,
        summary: request.displayReason?.en ?? request.reason ?? `Allow ${request.toolName}?`,
        riskCategory: 'other',
        expiresAt,
      });
    });
  }

  /**
   * Leaves the approval to whoever answers it further down the chain, while the
   * voice frontend hears that one is pending and when it is settled.
   */
  private async observeApproval(
    request: DshApprovalRequestEvent,
    requestId: string,
    next: () => Promise<DshApprovalOutcome>
  ): Promise<DshApprovalOutcome> {
    this.emit({
      type: 'approval.requested',
      requestId,
      title: request.toolName,
      summary: request.displayReason?.en ?? request.reason ?? `Allow ${request.toolName}?`,
      riskCategory: 'other',
    });
    try {
      return await next();
    } finally {
      this.emit({type: 'approval.cancelled', requestId});
    }
  }

  /** Releases every pending approval back to the remaining answerers. */
  private releaseApprovals(): void {
    for (const [requestId, pending] of [...this.approvals]) {
      clearTimeout(pending.timer);
      this.approvals.delete(requestId);
      pending.delegate();
      this.emit({type: 'approval.cancelled', requestId});
    }
  }

  /** Continues an interrupted task with the instructions that interrupted it. */
  private resumeInterrupted(): void {
    const interrupt = this.interrupt;
    if (!interrupt || !interrupt.settled || this.agent.status !== 'idle' || this.disposed) return;
    this.clearInterrupt();
    this.queueInterrupted(interrupt);
  }

  private queueInterrupted(interrupt: Interrupt): void {
    this.queueFollowup(interrupt.taskId, interrupt.texts, interrupt.parts, interrupt.submissionIds);
  }

  /** Starts the pending task inside the turn that admitted its message. */
  private adoptPending(): void {
    const taskId = this.pendingTaskId!;
    this.clearPending();
    this.activeTaskId = taskId;
    this.lastAssistantText = '';
    this.completedReply = undefined;
    this.replyDelegations = undefined;
    this.admittedDelegations.clear();
    this.taskError = undefined;
    this.reporter.reset();
    this.emit({type: 'task.started', taskId});
  }

  private clearPending(): void {
    this.pendingTaskId = undefined;
    this.pendingMessageId = undefined;
    this.pendingContextId = undefined;
  }

  /** Whether the agent's queue holds nothing but the pending voice message. */
  private onlyPendingQueued(): boolean {
    const inbox = this.agent.inbox;
    const queued = [...(inbox?.nextTurn ?? []), ...(inbox?.nextStep ?? [])];
    return (
      this.pendingMessageId !== undefined &&
      queued.some(message => message.id === this.pendingMessageId) &&
      queued.every(
        message => message.id === this.pendingMessageId || message.id === this.pendingContextId
      )
    );
  }

  /**
   * Stops waiting for a turn that ignores its cancel: the new instructions queue
   * behind it instead of being dropped, and the stuck turn's result is not read out.
   * Like the wait itself, this says nothing about the interrupted step.
   */
  private abandonInterrupt(interrupt: Interrupt): void {
    if (this.interrupt !== interrupt) return;
    this.resumeInterrupted();
    if (this.interrupt !== interrupt) return;
    this.clearInterrupt();
    if (this.activeTaskId === interrupt.taskId) this.activeTaskId = undefined;
    this.reporter.unwatch();
    this.queueInterrupted(interrupt);
  }

  private clearInterrupt(): void {
    if (this.interrupt) clearTimeout(this.interrupt.timer);
    this.interrupt = undefined;
  }

  private emit(event: BackendEvent): void {
    for (const listener of this.listeners) {
      this.contain(() => listener(event));
    }
  }

  private contain(operation: () => void): void {
    try {
      operation();
    } catch {
      return undefined;
    }
  }

  private createTaskId(): TaskId {
    this.taskSequence += 1;
    return `dsh-task-${this.taskSequence}`;
  }
}

/** One user-role message with a fresh identity, matching createUserMessage. */
/** Tells the voice which project the conversation is in, so requests about it are delegated. */
export function workspaceLine(directory: string): string {
  return `(This conversation works in the project ${JSON.stringify(basename(directory) || directory)}, at ${directory}. The coding agent can read and change its files.)`;
}

function createUserMessage(
  text: string,
  source: DshUserMessage['source'] = {kind: 'user'}
): DshUserMessage {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{type: 'text', text}],
    source,
  };
}

/** Every text fragment of a compact assistant stream, in order. */
function joinAssistantStreamText(stream: readonly DshAssistantStreamRecord[]): string {
  const parts: string[] = [];
  for (const record of stream) {
    if (record.type === 'text-chunks') parts.push(record.texts.join(''));
    else if (record.type === 'chunk' && record.chunk.type === 'text-delta') {
      parts.push(record.chunk.text ?? '');
    }
  }
  return parts.join('');
}

function textFromContent(content: readonly DshContentBlock[]): string {
  return content
    .filter(
      (part): part is DshContentBlock & {type: 'text'; text: string} =>
        part.type === 'text' && typeof part.text === 'string'
    )
    .map(part => part.text)
    .join('\n');
}

function parseArguments(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}
