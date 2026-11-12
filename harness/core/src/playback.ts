// How long after audible output the speaker still counts as talking.
const SPEAKER_ACTIVITY_HOLD_MS = 500;

/**
 * Silences the speaker when the user talks over a reply, so the rest of the
 * stale reply, queued locally or still arriving, is dropped instead of played.
 * The speaker returns with the first output of the reply to the new input.
 */
export class Playback {
  private inputActive = false;
  private inputGeneration = 0;
  // The input generation the reply now being spoken answers.
  private outputGeneration: number | undefined;
  private speakerActiveUntil = 0;
  private suppressed = false;

  constructor(private readonly setSuppressed: (suppressed: boolean) => void) {}

  /** The speaker played audio just now. */
  audioActivity(): void {
    if (!this.suppressed) this.speakerActiveUntil = Date.now() + SPEAKER_ACTIVITY_HOLD_MS;
  }

  /** User speech was heard; `replyPending` when a reply was requested but may not be heard yet. */
  inputStarted(replyPending: boolean): void {
    if (this.inputActive) return;
    this.inputActive = true;
    this.inputGeneration++;
    if (
      this.outputGeneration !== undefined ||
      replyPending ||
      this.speakerActiveUntil > Date.now() ||
      this.suppressed
    ) {
      this.suppress(true);
    }
  }

  /** The user's turn ended. */
  inputFinished(replyPending: boolean): void {
    this.inputStarted(replyPending);
    this.inputActive = false;
    this.releaseCurrentOutput();
  }

  /** Reply speech arrived. */
  outputAdded(): void {
    this.outputGeneration ??= this.inputGeneration;
    this.releaseCurrentOutput();
  }

  /** The reply turn ended. */
  outputFinished(): void {
    this.outputGeneration = undefined;
  }

  private releaseCurrentOutput(): void {
    if (!this.inputActive && this.outputGeneration === this.inputGeneration) this.suppress(false);
  }

  private suppress(suppressed: boolean): void {
    if (this.suppressed === suppressed) return;
    this.suppressed = suppressed;
    this.speakerActiveUntil = 0;
    this.setSuppressed(suppressed);
  }
}
