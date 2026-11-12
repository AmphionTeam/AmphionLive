  CodexCredential,
  ContextItem,
  Disposable,
  ExchangeLine,
  HarnessAdapter,
  HarnessCommand,
  HarnessUi,
  LiveStatus,
  SessionMark,
  SubmitMode,
  Submission,
export const VOICE_AGENT_GUIDANCE = `LiveCode voice session: the user is talking to you through a voice assistant that speaks your progress and results aloud.
- During longer work, include brief user-facing progress text in your assistant messages between tool calls, so the user hears what you are doing without watching the screen. Before each new step or after a meaningful finding, write one short sentence saying what you found or what you do next. Do not narrate routine commands.
- Open your final reply with a one- or two-sentence plain-language summary that works when heard. Keep code, paths, and logs below it, only where they help.
- Ask any clarifying question in ordinary assistant text.`;
/** A running task being aborted so new instructions can replace its current step. */
interface Interrupt {
  taskId: TaskId;
  texts: string[];
  timer: NodeJS.Timeout;
  private taskSequence = 0;
  private pendingTaskId: TaskId | undefined;
  private activeTaskId: TaskId | undefined;
  // Nothing is reported about a step an interrupt is stopping.
  private readonly reporter = new TaskReporter({
    task: () => (this.interrupt ? undefined : this.activeTaskId),
    live: () => this.listeners.size > 0,
    emit: event => this.emit(event),
  });
  // Off while the frontend leaves approvals to DSH's own approval UI.
  private voiceApprovals = true;
    const resolved = await readCodexCliCredential();
        `ChatGPT voice login is required. Sign in with your ChatGPT account first: ${CODEX_SIGN_IN_COMMAND}`
  async submit({text, mode, delegationId, origin}: Submission): Promise<TaskId> {
      .map(({name, description}) => (description ? {name, description} : {name}));
  }

  async runCommand(text: string): Promise<boolean> {
  /** Off, approvals go down the chain to DSH's own UI; LiveCode only reports them. */
  setVoiceApprovals(enabled: boolean): void {
    this.voiceApprovals = enabled;
    if (!enabled) this.releaseApprovals();
  }

  async answerApproval(requestId: string, approved: boolean): Promise<void> {
      throw new Error('The voice approval request is no longer pending.');
    }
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
          this.reporter.unwatch();
  async recordTranscript(entries: TranscriptEntry[]): Promise<void> {
    if (entries.length === 0) return;
      .map(entry => `${entry.role === 'user' ? 'User' : 'LiveCode'}: ${entry.text}`)
      .join('\n');
    this.reporter.dispose();
    this.reporter.reset();
    this.reporter.unwatch();
    this.reporter.messageEnded(text);
    this.reporter.unwatch();
    this.reporter.reset();
    this.reporter.toolStarted(call.name, parseArguments(call.arguments), call.callId);
    this.reporter.toolEnded(name, Boolean(result.message.isError || result.error), callId);
    this.reporter.unwatch();
    if (!taskId) return;
    if (this.interrupt?.taskId === taskId) {
      this.activeTaskId = undefined;
      this.lastAssistantText = '';
      this.taskError = undefined;
      setTimeout(() => this.contain(() => this.resumeInterrupted()), 0);
      return;
    }
      this.emit({type: 'task.failed', taskId, error: 'Task aborted', aborted: true});
    this.lastAssistantText = '';
    this.taskError = undefined;
      this.reporter.watch(() => 'Waiting for the model');
      this.reporter.messageStarted();
      this.reporter.flush();
        if (typeof chunk.text === 'string') this.reporter.textDelta(chunk.text);
        this.reporter.flush();
    if (!this.voiceApprovals) return this.observeApproval(request, requestId, next);
  /**
   * Leaves the approval to whoever answers it further down the chain, while the
   * voice frontend hears that one is pending and when it is settled.
   */
  private async observeApproval(
    requestId: string,
    });
    try {
      return await next();
    } finally {
  }

  /** Continues an interrupted task with the instructions that interrupted it. */
  private resumeInterrupted(): void {
    const interrupt = this.interrupt;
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
