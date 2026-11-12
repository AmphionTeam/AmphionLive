import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  LiveRecording,
  type RecordingAudio,
  type RecordingSession,
  private readonly recording: LiveRecording;
    readonly outDir = recordingDir()
  ) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    this.recording = new LiveRecording(join(outDir, 'raw', key));
    this.rawDir = this.recording.rawDir;
  }

  /** Subscribes before the session starts, so nothing said is missed. */
  attach(audio: AudioEngine, provider: RealtimeProvider): void {
    this.recording.attach(audio as RecordingAudio, provider, this.harness);
        this.recording.toolStarted(callId, name, parseArguments(data?.arguments));
        if (!callId || !this.recording.toolCall(callId)) return;
        this.recording.toolEnded(
          callId,
          message?.isError === true || data?.error !== undefined,
          resultText(data) ?? resultText(message)
        );
  /** What the session tells its voice frontend, as it tells it. */
  observe(session: RecordingSession): void {
    this.recording.observe(session);
  }

    const epoch = this.recording.epochMs;
      this.recording.removeRaw();
      if (at > endedAt) this.recording.toolEnded(callId, null, null);
    this.recording.timeline.speech = detectSpeech(readFileSync(userTrack));
    const timeline = structuredClone(this.recording.timeline);
        seed: null,
        maxWaitSeconds: null,
        maxSessionSeconds: MAX_SESSION_SECONDS,
      };
        notices: this.recording.notices
          .filter(item => item.at <= stopSeconds)
          .map(({at, notice}) => ({
            at: new Date(epoch + at * 1000).toISOString(),
            t: at,
            notice: notice as FrontendNotice,
          })),
      this.recording.removeRaw();
  }

  /** Drops the recording of a session that never started. */
  discard(): void {
    this.detach();
    this.recording.removeRaw();
    const missing = new Set(this.recording.pendingToolCalls());
      const call = this.recording.toolCall(callId);
    this.recording.detach();
    for (const cleanup of this.cleanups.splice(0)) cleanup();
  }
  const text = (Array.isArray(content) ? content : [])
    .map(asRecord)
    .filter(part => part?.type === 'text' && typeof part.text === 'string')
    .map(part => part!.text as string)
    .join('\n');
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
}
