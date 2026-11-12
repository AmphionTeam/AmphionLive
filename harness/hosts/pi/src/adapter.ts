import type {
  ExtensionAPI,
  ExtensionContext,
  MessageEndEvent,
  MessageStartEvent,
  MessageUpdateEvent,
} from '@earendil-works/pi-coding-agent';
import type {Component, TUI} from '@earendil-works/pi-tui';
import type {
  ApprovalView,
  AudioLevels,
  AgentMessageKind,
  BackendEvent,
  Caption,
  CodexCredential,
  CompletionRequest,
  ContextItem,
  Disposable,
  DraftView,
  ExchangeLine,
  HarnessAdapter,
  HarnessCommand,
  HarnessUi,
  LiveStatus,
  SessionMark,
  SubmitMode,
  Submission,
  TaskId,
  TranscriptEntry,
import {
  CONFIRMATION_ACKNOWLEDGED_PREFIX,
  CONFIRMATION_CANCELLED_EVENT,
  CONFIRMATION_RELEASED_PREFIX,
  CONFIRMATION_REQUESTED_EVENT,
  CONFIRMATION_RESOLVED_PREFIX,
  MAX_CONFIRMATIONS_PER_SESSION,
  MAX_PENDING_CONFIRMATIONS,
  confirmationReply,
  parseConfirmationRequest,
  sameConfirmation,
  type ConfirmationRequest,
} from './confirmation.js';
import {describeStreaming} from './progress.js';
import {pressedKey} from './push-to-talk.js';
import {reasoningSummary} from './reasoning.js';
import {
  PLAIN,
  approvalLines,
  captionLines,
  exchangeLines,
  legacyTurnLines,
  markLine,
  quantizeLevel,
  standbyLine,
  statusLine,
  type Levels,
  type Paint,
} from './view.js';
import type {VoiceLogItem} from './voice-log.js';

const STATUS_KEY = 'livecode';
const WIDGET_KEY = 'livecode';
const TRANSCRIPT_ENTRY_TYPE = 'livecode-transcript';
const EXCHANGE_ENTRY_TYPE = 'livecode-exchange';
const MARK_ENTRY_TYPE = 'livecode-mark';
const VOICE_ENTRY_TYPE = 'livecode-voice';
const AGENT_SETUP_ENTRY_TYPE = 'livecode-agent-setup';
// Written by earlier versions, one entry per spoken turn.
const TURN_ENTRY_TYPE = 'livecode-turn';
// A status explaining why voice stopped clears itself after this long.
const FINAL_STATUS_MS = 10_000;
const COUNTDOWN_TICK_MS = 1000;

/** Appended to Pi's system prompt while a voice session is listening. */
export const VOICE_AGENT_GUIDANCE = `LiveCode voice session: the user is talking to you through a voice assistant that speaks your progress and results aloud.
- During longer work, include brief user-facing progress text in your assistant messages between tool calls, so the user hears what you are doing without watching the screen. Before each new step or after a meaningful finding, write one short sentence saying what you found or what you do next. Do not narrate routine commands.
- Open your final reply with a one- or two-sentence plain-language summary that works when heard. Keep code, paths, and logs below it, only where they help.
- Ask any clarifying question in ordinary assistant text.`;

/** System prompt for summarizing a paste for the voice assistant; Pi's own model writes it. */
export const PASTE_SUMMARY_PROMPT =
  "The user pasted the text below while talking to a voice assistant that helps with coding. Write two or three plain sentences for that assistant: what kind of text it is (an error log, code, a config file, a document, ...), what it is about, and the detail that matters most, such as the error and where it happens. Do not act on it or suggest fixes. No markdown, code, or lists. Write in the language of the text's prose, or in English when it is only code or logs.";
const SUMMARY_MAX_TOKENS = 400;

interface MessageLike {
  role?: string;
  content?: unknown;
  errorMessage?: string;
  stopReason?: string;
}

interface Interrupt {
  taskId: TaskId;
  texts: string[];
  taskId: TaskId;
  texts: string[];
}

interface TurnEntryData {
  role: TranscriptEntry['role'];
  text: string;
}

/** The system prompt and tool declarations the coding agent was given. */
export interface AgentSetup {
  at: number;
  systemPrompt: string;
  tools: Array<{name: string; description: string; parameters: unknown}>;
}

interface ExchangeEntryData {
  lines: ExchangeLine[];
}

/** Maps Pi's extension API and event stream onto the harness-neutral core API. */
export class PiHarnessAdapter implements HarnessAdapter {
  private context: ExtensionContext | undefined;
  private readonly listeners = new Set<(event: BackendEvent) => void>();
  private readonly confirmations = new Map<
    string,
    {request: ConfirmationRequest; timer: NodeJS.Timeout}
  >();
  private readonly seenConfirmationIds = new Set<string>();
  private taskSequence = 0;
  private pendingTaskId: TaskId | undefined;
  private activeTaskId: TaskId | undefined;
  private lastAssistantText = '';
  // A finished reply that is not yet the task's result: Pi may still continue the run.
  private completedReply: string | undefined;
  private streamingMessage: unknown;
  private readonly reporter = new TaskReporter({
    task: () => this.activeTaskId,
    live: () => this.listeners.size > 0,
    emit: event => this.emit(event),
  });
  private taskError: string | undefined;
  private interrupt: Interrupt | undefined;
  private status: LiveStatus | undefined;
  private renderedStatus: string | undefined;
  private statusTimer: NodeJS.Timeout | undefined;
  private levels: Levels | null = null;
  /** How the status line names the push-to-talk key. */
  talkKey = 'F8';
  /**
   * The model that answers `complete`, as `provider/model`; the session's own
   * model when unset. Draft mode sets it from `draft.model` in the config.
   */
  completionModel: string | undefined;
  private unknownCompletionModel: string | undefined;
  // What drafts put in the editor, as last set; the user's own edits are left alone.
  private draftText: string | undefined;
  /** The voice reads out the final reply of runs the user typed; `/live notify on` sets it. */
  reportTypedRuns = false;
  /**
   * Takes what the agent wants said while no voice session listens, so the
   * host can connect one; unset, such messages are not heard.
   */
  onUnheard: ((kind: AgentMessageKind, text: string) => void) | undefined;
  /** Sees every status the session reports, and `undefined` once it is cleared. */
  onStatus: ((status: LiveStatus | undefined) => void) | undefined;
  /** Voice is off but connects when needed; the footer says so. */
  standby = false;
  private standbyTalk = false;
  // A run that began while no voice session listened: the task machinery never saw it.
  private untrackedRun: {reply: string; error?: string} | undefined;
  // Runs the user started by typing rather than through voice.
  private readonly typedTaskIds = new Set<TaskId>();
  // The voice model of the running session, named in the status line.
  private frontendModel: string | undefined;
  private caption: Caption | null = null;
  private approval: ApprovalView | null = null;
  private widgetTui: TUI | undefined;
  private countdown: NodeJS.Timeout | undefined;
  // Voice ran in this Pi session, so the agent's prompt and tools are kept for export.
  private voiceUsed = false;
  private recordedSetup: string | undefined;
  // Off while the frontend leaves approvals to Pi's own confirmation UI.
  private voiceApprovals = true;

  constructor(private readonly pi: ExtensionAPI) {
    this.bindEvents();
  }

  updateContext(context: ExtensionContext): void {
    this.context = context;
  }

  async getCodexCredential(): Promise<CodexCredential> {
    const context = this.requireContext();
      (await readCodexCliCredential());
      throw new Error(
      );
    }
  }

  async readContext(): Promise<ContextItem[]> {
    const messages = this.requireContext().sessionManager.buildSessionProjection()
      .messages as MessageLike[];
    return messages
      .map(message => toContextItem(message))
      .filter((item): item is ContextItem => item !== undefined);
  }

  async submit({text, mode, delegationId, origin}: Submission): Promise<TaskId> {
    if (mode !== 'new' && this.interrupt) {
    }
    if (mode === 'steer' && this.activeTaskId) {
      const taskId = this.activeTaskId;
    }
    // Pi's steer would wait for running tools. Abort the current step instead,
    // then resend the instruction as the same task's next turn.
    if (mode === 'interrupt' && this.activeTaskId) {
      const taskId = this.activeTaskId;
      return taskId;
    }
    const taskId = this.createTaskId();
    this.pendingTaskId = taskId;
      this.deliver(text);
    return taskId;
  }

  async cancel(taskId: TaskId): Promise<void> {
    if (this.interrupt?.taskId === taskId) {
      this.emit({type: 'task.failed', taskId, error: 'Task aborted', aborted: true});
      this.pendingTaskId = undefined;
      this.emit({type: 'task.failed', taskId, error: 'Task aborted', aborted: true});
      this.emit({type: 'task.failed', taskId, error: 'Task aborted', aborted: true});
  }

  async listCommands(): Promise<HarnessCommand[]> {
    return this.pi
      .getCommands()
      .map(({name, description}) => (description ? {name, description} : {name}));
  }

  async runCommand(text: string): Promise<boolean> {
    // Only extension commands run without an agent turn; prompt templates and
    // skills expand into a task and are submitted normally.
    if (this.findCommand(text)?.source !== 'extension') return false;
    this.pi.sendUserMessage(text, {expandPromptTemplates: true});
    return true;
  }

  private findCommand(text: string) {
    const match = /^\/(\S+)/.exec(text.trim());
    return match ? this.pi.getCommands().find(command => command.name === match[1]) : undefined;
  }

  /** Sends a user turn, expanding it when it names a prompt template or skill. */
  private deliver(text: string, deliverAs?: 'steer'): void {
    const options = {
      ...(deliverAs ? {deliverAs} : {}),
      ...(this.findCommand(text) ? {expandPromptTemplates: true} : {}),
    };
    this.pi.sendUserMessage(text, Object.keys(options).length > 0 ? options : undefined);
  }

    this.completedReply = undefined;
    this.reporter.unwatch();
  private resumeInterrupted(): void {
    const interrupt = this.interrupt;
    if (!interrupt) return;
    const text = interrupt.texts.join('\n\n');
    this.pendingTaskId = interrupt.taskId;
      this.deliver(text);
  }

  private clearInterrupt(): void {
    this.interrupt = undefined;
  }

    this.activeTaskId = undefined;
    this.lastAssistantText = '';
      this.pendingTaskId = undefined;
  async answerApproval(requestId: string, approved: boolean): Promise<void> {
    const pending = this.confirmations.get(requestId);
    if (!pending || pending.request.expiresAt <= Date.now()) {
      if (pending) this.removeConfirmation(requestId, true);
      throw new Error('The voice approval request is no longer pending.');
    }

    this.removeConfirmation(requestId, false);
    const decision = approved ? 'approved' : 'denied';
    this.pi.events.emit(
      `${CONFIRMATION_RESOLVED_PREFIX}${requestId}`,
      confirmationReply(pending.request, decision)
    );
  }

  /** The voice never delegated a typed run, so its outcome reaches the voice as a message. */
  /** Keeps the last reply of a run voice was not listening to when it began. */
  private trackUntrackedReply(event: MessageEndEvent): void {
    const run = this.untrackedRun;
    const message = event.message as MessageLike;
    if (!run || message.role !== 'assistant') return;
    const text = textFromContent(message.content);
    if (text.trim()) run.reply = text;
    if (message.errorMessage) run.error = message.errorMessage;
  }

  private reportTypedRun(taskId: TaskId, text: string): void {
    if (!this.reportTypedRuns || !this.typedTaskIds.has(taskId) || !text.trim()) return;
    // Voice joined the run, so its result is already read out as that delegation's.
    if (this.taskDelegations.get(taskId)?.admitted.length) return;
    this.emit({type: 'agent.message', kind: 'result', text});
  }

  /**
   * Has the voice tell the user something the agent asked for; false while no
   * voice session listens, so nothing would be heard.
   */
  sayToUser(kind: AgentMessageKind, text: string): boolean {
    if (this.listeners.size === 0) {
      if (!this.onUnheard) return false;
      this.onUnheard(kind, text);
      return true;
    }
    this.emit({type: 'agent.message', kind, text});
    return true;
  }

  onBackendEvent(listener: (event: BackendEvent) => void): Disposable {
    this.listeners.add(listener);
    this.voiceUsed = true;
    let disposed = false;
    return {
      dispose: () => {
        if (disposed) return;
        disposed = true;
        this.listeners.delete(listener);
        if (this.listeners.size === 0) {
          this.releaseConfirmations();
          this.typedTaskIds.clear();
          this.reporter.unwatch();
        }
      },
    };
  }

  /** Keeps one item of the voice model's conversation in the session log, for export. */
  recordVoiceItem(item: VoiceLogItem): void {
    this.contain(() => this.pi.appendEntry<VoiceLogItem>(VOICE_ENTRY_TYPE, item));
  }

  async recordTranscript(entries: TranscriptEntry[]): Promise<void> {
    if (entries.length === 0) return;
    const content = entries
      .map(entry => `${entry.role === 'user' ? 'User' : 'LiveCode'}: ${entry.text}`)
      .join('\n');
    this.pi.sendMessage(
      {
        customType: TRANSCRIPT_ENTRY_TYPE,
        content,
        display: false,
        details: {entries},
      },
      {triggerTurn: false}
    );
  }

  /** Off, confirmations are left to whatever else answers them in Pi; pending ones are released. */
  setVoiceApprovals(enabled: boolean): void {
    this.voiceApprovals = enabled;
    if (!enabled) this.releaseConfirmations();
  }

  /**
   * One call to the session's current model, outside the agent loop: nothing is added to
   * the conversation and the running task is not touched.
   */
  async summarizeText(text: string, signal: AbortSignal): Promise<string> {
    const context = this.requireContext();
    const model = context.model;
    if (!model) throw new Error('No model is selected in this Pi session.');
    const reply = await context.modelRegistry.complete(
      model,
      {
        systemPrompt: PASTE_SUMMARY_PROMPT,
        messages: [{role: 'user', content: text, timestamp: Date.now()}],
      },
      {maxTokens: SUMMARY_MAX_TOKENS, signal}
    );
    if (reply.stopReason === 'error' || reply.stopReason === 'aborted') {
      throw new Error(reply.errorMessage ?? `summary ${reply.stopReason}`);
    }
    return textFromContent(reply.content);
  }

  /**
   * One completion on `completionModel`, or the session's model, outside the
   * agent loop; draft mode cleans transcriptions up with it.
   */
  async complete(request: CompletionRequest, signal: AbortSignal): Promise<string> {
    const context = this.requireContext();
    let model = context.model;
    if (this.completionModel) {
      const [provider, ...rest] = this.completionModel.split('/');
      const id = rest.join('/');
      const named = provider && id ? context.modelRegistry.find(provider, id) : undefined;
      if (named) {
        model = named;
      } else if (this.unknownCompletionModel !== this.completionModel) {
        // Said once per configured name; drafts are still cleaned up, with the session's model.
        this.unknownCompletionModel = this.completionModel;
        this.ui.notify(
          `The draft model ${this.completionModel} (draft.model in the LiveCode config) is not in this Pi; drafts use the session model.`,
          'warning'
        );
      }
    }
    if (!model) throw new Error('No model is selected in this Pi session.');
    const reply = await context.modelRegistry.complete(
      model,
      {
        systemPrompt: request.system,
        messages: [{role: 'user', content: request.prompt, timestamp: Date.now()}],
      },
      {maxTokens: request.maxTokens, signal}
    );
    if (reply.stopReason === 'error' || reply.stopReason === 'aborted') {
      throw new Error(reply.errorMessage ?? `completion ${reply.stopReason}`);
    }
    return textFromContent(reply.content);
  }

  /**
   * Draft mode's composer: a new draft is added to the editor, a cleaned-up
   * one replaces the transcription it came from where that is still there,
   * and `null` clears the editor only while it holds exactly what drafts put
   * there, so the user's own edits are never lost.
   */
  private applyDraft(draft: DraftView | null): void {
    const context = this.context;
    if (!context?.hasUI || context.mode !== 'tui') return;
    const ui = context.ui;
    const current = ui.getEditorText();
    if (draft === null) {
      if (this.draftText !== undefined && current === this.draftText) ui.setEditorText('');
      this.draftText = undefined;
      return;
    }
    let next: string;
    if (draft.replaces !== undefined) {
      if (!current.includes(draft.replaces)) return;
      next = current.replace(draft.replaces, () => draft.text);
      ui.setEditorText(next);
      // Once the user has edited the draft, a clear leaves the editor to them.
      if (current === this.draftText) this.draftText = next;
      return;
    }
    next = current.trim() ? `${current.replace(/\s+$/, '')}\n${draft.text}` : draft.text;
    ui.setEditorText(next);
    this.draftText = next;
  }

  /**
   * Reports whether the editor holds an unsent draft after each key, in the
   * interactive TUI only. Returns the unsubscribe, or undefined without a TUI.
   */
  watchDraft(listener: (typing: boolean) => void): (() => void) | undefined {
    const context = this.context;
    if (!context?.hasUI || context.mode !== 'tui') return undefined;
    const ui = context.ui;
    return ui.onTerminalInput(data => {
      // Enter sends the editor's text: it empties the editor, but the draft was not dropped.
      if (pressedKey(data) === 'enter') return undefined;
      // The editor applies the key after this handler; read it once it has.
      setImmediate(() => this.contain(() => listener(ui.getEditorText().trim() !== '')));
      return undefined;
    });
  }

  readonly ui: HarnessUi = {
    setStatus: status => {
      clearTimeout(this.statusTimer);
      this.status = status;
      this.renderStatus();
      this.contain(() => this.onStatus?.(status));
      if (status.state !== 'ended' && status.state !== 'unavailable') return;
      if (status.reason) {
        const model = this.frontendModel ? ` (${this.frontendModel})` : '';
        this.contain(() =>
          this.context?.ui.notify(
            `LiveCode${model} ${status.state === 'ended' ? 'ended' : 'unavailable'}: ${status.reason}`,
            status.state === 'ended' ? 'warning' : 'error'
          )
        );
      }
      this.statusTimer = setTimeout(() => this.clearStatus(), FINAL_STATUS_MS);
      this.statusTimer.unref();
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
      this.renderStatus();
    },
    setCaption: caption => {
      this.caption = caption;
      this.renderWidget();
    },
      if (lines.length === 0) return;
    },
    showApproval: approval => {
      this.approval = approval;
      this.renderWidget();
    },
    showSessionMark: mark => {
      if (mark.kind === 'started' && mark.model) {
        this.frontendModel = mark.model;
        this.renderStatus();
      }
      this.contain(() => this.pi.appendEntry<SessionMark>(MARK_ENTRY_TYPE, mark));
    },
    notify: (message, level) => {
      this.contain(() => this.context?.ui.notify(message, level));
    },
    showDraft: draft => {
      this.contain(() => this.applyDraft(draft));
    },
  };

  private paint(): Paint {
    return (this.context?.ui.theme as Paint | undefined) ?? PLAIN;
  }

  private renderStatus(): void {
    const context = this.context;
    if (!context || !this.status) return;
    const text = statusLine(
      this.status,
      this.levels,
      this.paint(),
      this.talkKey,
      this.frontendModel
    );
    // Level polling runs at 10 Hz; skip identical footer updates.
    if (text === this.renderedStatus) return;
    this.renderedStatus = text;
    this.contain(() => context.ui.setStatus(STATUS_KEY, text));
  }

  /** One widget above the editor: the approval card when one is pending, else the caption. */
  private renderWidget(): void {
    const context = this.context;
    if (!context) return;
    const visible = this.approval !== null || this.caption !== null;
    this.syncCountdown();
    if (!visible) {
      if (this.widgetTui) {
        this.widgetTui = undefined;
        this.contain(() => context.ui.setWidget(WIDGET_KEY, undefined));
      }
      return;
    }
    if (this.widgetTui) {
      this.widgetTui.requestRender();
      return;
    }
    this.contain(() =>
      context.ui.setWidget(WIDGET_KEY, (tui: TUI) => {
        this.widgetTui = tui;
        return lines(width => this.widgetLines(width));
      })
    );
  }

  private widgetLines(width: number): string[] {
    const paint = this.paint();
    if (this.approval) return approvalLines(this.approval, width, Date.now(), paint);
    return this.caption ? captionLines(this.caption, width, paint) : [];
  }

  /** Redraws once a second while an approval with a deadline is on screen. */
  private syncCountdown(): void {
    const ticking = this.approval?.expiresAt !== undefined;
    if (ticking && !this.countdown) {
      this.countdown = setInterval(() => this.widgetTui?.requestRender(), COUNTDOWN_TICK_MS);
      this.countdown.unref();
    } else if (!ticking && this.countdown) {
      clearInterval(this.countdown);
      this.countdown = undefined;
    }
  }

  /** Names the voice model a session is starting with, before it confirms one. */
  expectFrontendModel(model: string | undefined): void {
    this.frontendModel = model;
    this.renderStatus();
  }

  clearStatus(): void {
    clearTimeout(this.statusTimer);
    this.status = undefined;
    this.frontendModel = undefined;
    this.renderedStatus = undefined;
    const line = this.standby
      ? standbyLine(this.paint(), this.standbyTalk ? this.talkKey : undefined)
      : undefined;
    this.contain(() => this.context?.ui.setStatus(STATUS_KEY, line));
    this.contain(() => this.onStatus?.(undefined));
  }

  /** The status the session last reported, if it runs. */
  get currentStatus(): LiveStatus | undefined {
    return this.status;
  }

  /** Shows or hides the standby footer while no session runs. */
  setStandby(standby: boolean, pushToTalk: boolean): void {
    this.standby = standby;
    this.standbyTalk = pushToTalk;
    if (!this.status) this.clearStatus();
  }

  clearUi(): void {
    this.levels = null;
    this.caption = null;
    this.approval = null;
    this.renderWidget();
    this.clearStatus();
  }

  private bindEvents(): void {
    this.pi.registerEntryRenderer<ExchangeEntryData>(
      EXCHANGE_ENTRY_TYPE,
      (entry, options, theme) => {
        const data = entry.data?.lines ?? [];
        // Nothing new to show when collapsed: Pi then leaves the entry out.
        if (exchangeLines(data, 80, options.expanded, PLAIN).length === 0) return undefined;
        return lines(width => exchangeLines(data, width, options.expanded, theme as Paint));
      }
    );
    this.pi.registerEntryRenderer<SessionMark>(MARK_ENTRY_TYPE, (entry, _options, theme) => {
      const mark = entry.data;
      return mark ? lines(width => [markLine(mark, width, theme as Paint)]) : undefined;
    });
    this.pi.registerEntryRenderer<TurnEntryData>(TURN_ENTRY_TYPE, (entry, _options, theme) => {
      const data = entry.data;
      return data
        ? lines(width => legacyTurnLines(data.role, data.text, width, theme as Paint))
        : undefined;
    });
    this.pi.on('before_agent_start', event => {
      if (this.listeners.size === 0) return undefined;
    });
      } catch {
        return undefined;
      }
    this.pi.events.on(CONFIRMATION_REQUESTED_EVENT, value => {
      this.contain(() => this.handleConfirmationRequested(value));
    });
    this.pi.events.on(CONFIRMATION_CANCELLED_EVENT, value => {
      this.contain(() => this.handleConfirmationCancelled(value));
    });
    this.pi.on('session_start', (_event, context) => {
      this.contain(() => {
        this.releaseConfirmations();
        this.seenConfirmationIds.clear();
        this.voiceUsed = false;
        this.recordedSetup = undefined;
        this.updateContext(context);
      });
    });
    this.pi.on('turn_start', (_event, context) => {
      this.contain(() => {
        if (this.voiceUsed) this.recordAgentSetup(context);
      });
    });
    this.pi.on('session_shutdown', () => {
      this.contain(() => this.releaseConfirmations());
    });
    this.pi.on('agent_start', (_event, context) => {
      this.contain(() => {
        // Pi restarts the loop within one run; only the run's first start decides.
        if (!this.activeTaskId && !this.untrackedRun && this.listeners.size === 0) {
          this.untrackedRun = {reply: ''};
        }
        if (this.listeners.size === 0) return;
        if (this.untrackedRun) return;
        this.updateContext(context);
        this.taskError = undefined;
        this.resetProgress();
        this.reporter.unwatch();
        // Pi starts the loop again within one run to retry a failed response or
        // to take a message queued as the loop ended; the task goes on.
        if (this.activeTaskId) return;
        const taskId = this.pendingTaskId ?? this.createTaskId();
        if (!this.pendingTaskId) this.typedTaskIds.add(taskId);
        this.pendingTaskId = undefined;
        this.activeTaskId = taskId;
        this.lastAssistantText = '';
        this.completedReply = undefined;
        this.emit({type: 'task.started', taskId});
      });
    });
    this.pi.on('message_start', (event, context) => {
      this.contain(() => {
        if (this.listeners.size === 0) return;
        this.updateContext(context);
        this.handleMessageStart(event);
      });
    });
    this.pi.on('message_end', (event, context) => {
      this.contain(() => {
        this.trackUntrackedReply(event);
        if (this.listeners.size === 0) return;
        this.updateContext(context);
        this.handleMessageEnd(event);
      });
    });
    this.pi.on('message_update', (event, context) => {
      this.contain(() => {
        if (this.listeners.size === 0) return;
        this.updateContext(context);
        this.handleMessageUpdate(event);
      });
    });
    this.pi.on('tool_execution_start', (event, context) => {
      this.contain(() => {
        if (this.listeners.size === 0) return;
        this.updateContext(context);
        this.reporter.toolStarted(event.toolName, event.args, event.toolCallId);
      });
    });
    this.pi.on('tool_execution_end', (event, context) => {
      this.contain(() => {
        if (this.listeners.size === 0) return;
        this.updateContext(context);
        this.reporter.toolEnded(event.toolName, event.isError === true, event.toolCallId);
      });
    });
    this.pi.on('agent_settled', (event, context) => {
      this.contain(() => {
        const untracked = this.untrackedRun;
        this.untrackedRun = undefined;
        if (untracked) {
          if (!event.aborted && this.reportTypedRuns) {
            const text = untracked.error ? `It failed: ${untracked.error}` : untracked.reply;
            if (text.trim()) this.sayToUser('result', text);
          }
        }
        // A voice that connected mid-run still drains what it queued meanwhile.
        if (this.listeners.size === 0) return;
        this.updateContext(context);
        this.reporter.unwatch();
        const taskId = this.activeTaskId;
        this.completedReply = undefined;
          this.lastAssistantText = '';
          this.taskError = undefined;
          return;
        }
          if (event.aborted) {
            this.emit({type: 'task.failed', taskId, error: 'Task aborted', aborted: true});
          } else if (this.taskError) {
            this.emit({type: 'task.failed', taskId, error: this.taskError});
            this.reportTypedRun(taskId, `It failed: ${this.taskError}`);
          } else {
            this.emit({
              type: 'task.finished',
              taskId,
              result: this.lastAssistantText,
            });
            this.reportTypedRun(taskId, this.lastAssistantText);
          }
          this.typedTaskIds.delete(taskId);
          this.activeTaskId = undefined;
        this.lastAssistantText = '';
        this.taskError = undefined;
      });
    });
  }

  private handleConfirmationRequested(value: unknown): void {
    const context = this.context;
    if (
      !context ||
      !this.voiceApprovals ||
      this.listeners.size === 0 ||
      this.confirmations.size >= MAX_PENDING_CONFIRMATIONS ||
      this.seenConfirmationIds.size >= MAX_CONFIRMATIONS_PER_SESSION
    ) {
      return;
    }

    const request = parseConfirmationRequest(value, context);
    if (!request || this.seenConfirmationIds.has(request.requestId)) return;

    this.seenConfirmationIds.add(request.requestId);
    const timer = setTimeout(() => {
      this.removeConfirmation(request.requestId, true);
    }, request.expiresAt - Date.now());
    timer.unref();
    this.confirmations.set(request.requestId, {request, timer});
    this.pi.events.emit(
      `${CONFIRMATION_ACKNOWLEDGED_PREFIX}${request.requestId}`,
      confirmationReply(request)
    );
    this.emit({
      type: 'approval.requested',
      requestId: request.requestId,
      title: request.title,
      summary: request.summary,
      riskCategory: request.riskCategory,
      expiresAt: request.expiresAt,
    });
  }

  private handleConfirmationCancelled(value: unknown): void {
    if (typeof value !== 'object' || value === null) return;
    const requestId = (value as {requestId?: unknown}).requestId;
    if (typeof requestId !== 'string') return;
    const pending = this.confirmations.get(requestId);
    if (!pending || !sameConfirmation(value, pending.request)) return;
    this.removeConfirmation(requestId, true);
  }

  private removeConfirmation(requestId: string, notify: boolean): boolean {
    const pending = this.confirmations.get(requestId);
    if (!pending) return false;
    clearTimeout(pending.timer);
    this.confirmations.delete(requestId);
    if (notify) this.emit({type: 'approval.cancelled', requestId});
    return true;
  }

  private releaseConfirmations(): void {
    const pending = [...this.confirmations.values()];
    this.confirmations.clear();
    for (const {request, timer} of pending) {
      clearTimeout(timer);
      try {
        this.pi.events.emit(
          `${CONFIRMATION_RELEASED_PREFIX}${request.requestId}`,
          confirmationReply(request)
        );
      } catch {
        // Release is best-effort during listener/session teardown.
      }
    }
  }

  /**
   * Sends progress as the message streams: text followed by thinking or a tool
   * call is a progress note, so it is spoken before the tool arguments finish.
   */
  private handleMessageUpdate(event: MessageUpdateEvent): void {
    if (!this.activeTaskId) return;
    const update = event.assistantMessageEvent as {
      type?: string;
      delta?: unknown;
      partial?: unknown;
    };
    if (update.partial) this.streamingMessage = update.partial;
    switch (update.type) {
      case 'start':
        this.streamingMessage = undefined;
        this.reporter.messageStarted(() => describeStreaming(this.streamingMessage));
        break;
      case 'text_delta':
        if (typeof update.delta === 'string') this.reporter.textDelta(update.delta);
        break;
      case 'thinking_start':
        this.reporter.flush();
        break;
      case 'toolcall_start':
        // Thinking is complete by now, so its summary stands in for missing text.
        this.reporter.flush(thinkingSummary(update.partial as MessageLike | undefined));
        break;
    }
  }

  /**
   * A message queued while the agent replied, such as a steer or follow-up,
   * continues the run past that reply; the reply is delivered now, since the
   */
  private handleMessageStart(event: MessageStartEvent): void {
    const message = event.message as MessageLike;
    const taskId = this.activeTaskId;
    const reply = this.completedReply;
    this.completedReply = undefined;
  }

  /** The final assistant message of a task is its result. */
  private handleMessageEnd(event: MessageEndEvent): void {
    if (!this.activeTaskId) return;
    const message = event.message as MessageLike;
    if (message.role === 'assistant') {
      const text = textFromContent(message.content);
      if (text) this.lastAssistantText = text;
      if (message.errorMessage) this.taskError = message.errorMessage;
      // A message that does not go on to call tools ends the reply, unless it broke off.
      const replied =
        text.trim() !== '' &&
        !message.errorMessage &&
        message.stopReason !== 'toolUse' &&
        message.stopReason !== 'aborted' &&
        message.stopReason !== 'error';
      this.completedReply = replied ? text : undefined;
      // A message ending in a tool call is progress; whatever streaming has not sent goes now.
      if (message.stopReason === 'toolUse')
        this.reporter.messageEnded(text, thinkingSummary(message));
      this.reporter.unwatch();
    }
    this.resetProgress();
  }

  private resetProgress(): void {
    this.reporter.reset();
    this.streamingMessage = undefined;
  }

  private emit(event: BackendEvent): void {
    for (const listener of this.listeners) {
      this.contain(() => listener(event));
    }
  }

  /** Appends the agent's current prompt and active tools when they changed since the last entry. */
  private recordAgentSetup(context: ExtensionContext): void {
    const active = new Set(this.pi.getActiveTools());
    const tools = this.pi
      .getAllTools()
      .filter(tool => active.has(tool.name))
      .map(tool => ({
        name: tool.name,
        description: tool.description,
        parameters: plainSchema(tool.parameters),
      }));
    const systemPrompt = context.getSystemPrompt();
    const key = JSON.stringify({systemPrompt, tools});
    if (key === this.recordedSetup) return;
    this.recordedSetup = key;
    this.pi.appendEntry<AgentSetup>(AGENT_SETUP_ENTRY_TYPE, {at: Date.now(), systemPrompt, tools});
  }

  private contain(operation: () => void): void {
    try {
      operation();
    } catch {
      // Adapter-owned callbacks must not reach Pi's interactive error surface.
    }
  }

  private createTaskId(): TaskId {
    this.taskSequence += 1;
    return `pi-task-${this.taskSequence}`;
  }

  private requireContext(): ExtensionContext {
    if (!this.context) throw new Error('Pi session context is not available');
    return this.context;
  }
}

/** A component whose lines are computed for each render width. */
function lines(render: (width: number) => string[]): Component {
  return {render, invalidate: () => undefined};
}

function toContextItem(message: MessageLike): ContextItem | undefined {
  if (message.role !== 'user' && message.role !== 'assistant') return undefined;
  const content = textFromContent(message.content);
  return content ? {role: message.role, content} : undefined;
}

function textFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(
      (part): part is {type: 'text'; text: string} =>
        typeof part === 'object' &&
        part !== null &&
        (part as {type?: unknown}).type === 'text' &&
        typeof (part as {text?: unknown}).text === 'string'
    )
    .map(part => part.text)
    .join('\n');
}

  const accessToken = auth?.auth.apiKey ?? readBearerToken(auth?.auth.headers?.Authorization);
    readHeader(auth?.auth.headers, 'chatgpt-account-id') ?? extractAccountId(accessToken);
  const headers = Object.fromEntries(
    Object.entries(auth?.auth.headers ?? {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string'
    )
  );
  return {
    accessToken,
    ...(auth?.auth.baseUrl ? {baseUrl: auth.auth.baseUrl} : {}),
    ...(Object.keys(headers).length > 0 ? {headers} : {}),
    ...(auth?.env ? {env: auth.env} : {}),
function readBearerToken(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(value);
  return match?.[1];
}

function readHeader(
  headers: Record<string, string | null> | undefined,
  name: string
): string | undefined {
  if (!headers) return undefined;
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase());
  return entry?.[1] ?? undefined;
}

/** A TypeBox schema as plain JSON Schema, without TypeBox's `~` bookkeeping keys. */
function plainSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plainSchema);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !key.startsWith('~'))
      .map(([key, item]) => [key, plainSchema(item)])
  );
}

/** The provider's summary of a message's thinking, spoken only when the message wrote no text. */
function thinkingSummary(message: MessageLike | undefined): (() => string | undefined) | undefined {
  if (!message) return undefined;
  return () => (textFromContent(message.content).trim() ? undefined : reasoningSummary(message));
}
