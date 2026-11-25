import type {
  ApprovalView,
  AudioLevels,
  BackendEvent,
  Caption,
  CodexCredential,
  CompletionRequest,
  ContextItem,
  Disposable,
  DraftView,
  ExchangeLine,
  ExchangeTiming,
  HarnessAdapter,
  HarnessCommand,
  HarnessUi,
  ImageInput,
  LiveStatus,
  MemoryStore,
  SessionMark,
  Submission,
  SubmitMode,
  TaskId,
  TranscriptEntry,
} from '@amphionlive/core';

/** Records everything the core asks of a harness; tests drive backend events by hand. */
export class FakeHarness implements HarnessAdapter {
  public contextItems: ContextItem[] = [];
  public submitted: Array<{text: string; mode: SubmitMode; taskId: TaskId}> = [];
  /** Context carried with each submit that supplied one. */
  public submittedContexts: ContextItem[][] = [];
  /** Images carried with each submit that supplied some. */
  public submittedImages: ImageInput[][] = [];
  public cancelled: TaskId[] = [];
  public approvalAnswers: Array<{requestId: string; approved: boolean}> = [];
  public transcripts: TranscriptEntry[][] = [];
  public statuses: LiveStatus[] = [];
  public levels: Array<AudioLevels | null> = [];
  public captions: Array<Caption | null> = [];
  public exchanges: ExchangeLine[][] = [];
  public exchangeTimings: Array<ExchangeTiming | undefined> = [];
  public approvalViews: Array<ApprovalView | null> = [];
  public marks: SessionMark[] = [];
  public notices: Array<{message: string; level: string}> = [];
  /** Every draft shown, and `null` each time the composer is released. */
  public drafts: Array<DraftView | null> = [];
  public failRecordTranscript = false;
  /** Optional ports; a test sets the ones it exercises. */
  public summarizeText?: (text: string, signal: AbortSignal) => Promise<string>;
  public complete?: (request: CompletionRequest, signal: AbortSignal) => Promise<string>;
  public memory?: MemoryStore;
  public setVoiceApprovals?: (enabled: boolean) => void;
  public commands: HarnessCommand[] = [];
  public ranCommands: string[] = [];
  private listeners: Array<(event: BackendEvent) => void> = [];
  private taskSequence = 0;
  private activeTaskId: TaskId | undefined;

  readonly ui: HarnessUi = {
    setStatus: status => {
      this.statuses.push(status);
    },
    setAudioLevels: levels => {
      this.levels.push(levels);
    },
    setCaption: caption => {
      this.captions.push(caption);
    },
    showExchange: (lines, timing) => {
      this.exchanges.push(lines);
      this.exchangeTimings.push(timing);
    },
    showApproval: approval => {
      this.approvalViews.push(approval);
    },
    showSessionMark: mark => {
      this.marks.push(mark);
    },
    notify: (message, level) => {
      this.notices.push({message, level});
    },
    showDraft: draft => {
      this.drafts.push(draft);
    },
  };

  constructor(private readonly credential: CodexCredential = {accessToken: 'fake-token'}) {}

  async getCodexCredential(): Promise<CodexCredential> {
    return this.credential;
  }

  async readContext(): Promise<ContextItem[]> {
    return this.contextItems;
  }

  async submit({text, mode, delegationId, origin, context, images}: Submission): Promise<TaskId> {
    if (context) this.submittedContexts.push(context);
    if (images) this.submittedImages.push(images);
    if (mode === 'new' || !this.activeTaskId) {
      this.taskSequence += 1;
      this.activeTaskId = `task-${this.taskSequence}`;
    }
    this.submitted.push({text, mode, taskId: this.activeTaskId});
    if (delegationId)
      this.emit({
        type: 'task.submitted',
        taskId: this.activeTaskId,
        delegationId,
        mode,
        text,
        ...(origin ? {origin} : {}),
      });
    return this.activeTaskId;
  }

  async listCommands(): Promise<HarnessCommand[]> {
    return this.commands;
  }

  async runCommand(text: string): Promise<boolean> {
    const name = text.slice(1).split(/\s/, 1)[0];
    if (!this.commands.some(command => command.name === name)) return false;
    this.ranCommands.push(text);
    return true;
  }

  async cancel(taskId: TaskId): Promise<void> {
    this.cancelled.push(taskId);
    if (taskId === this.activeTaskId) this.activeTaskId = undefined;
  }

  async answerApproval(requestId: string, approved: boolean): Promise<void> {
    this.approvalAnswers.push({requestId, approved});
  }

  onBackendEvent(listener: (event: BackendEvent) => void): Disposable {
    this.listeners.push(listener);
    return {
      dispose: () => {
        this.listeners = this.listeners.filter(candidate => candidate !== listener);
      },
    };
  }

  async recordTranscript(entries: TranscriptEntry[]): Promise<void> {
    if (this.failRecordTranscript) throw new Error('transcript persistence failed');
    this.transcripts.push(entries.map(entry => ({...entry})));
  }

  emit(event: BackendEvent): void {
    if (
      (event.type === 'task.finished' || event.type === 'task.failed') &&
      event.taskId === this.activeTaskId
    ) {
      this.activeTaskId = undefined;
    }
    for (const listener of this.listeners) listener(event);
  }

  get listenerCount(): number {
    return this.listeners.length;
  }
}
