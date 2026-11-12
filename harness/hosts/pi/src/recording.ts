import {existsSync, readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import type {ExtensionAPI} from '@earendil-works/pi-coding-agent';
import {
  LiveRecording,
  type RecordingAudio,
  type RecordingSession,

const MAX_SESSION_SECONDS = 120;

/** Where `/live record` writes datasets: `LIVECODE_RECORD_DIR`, or under Pi's agent dir. */
export function recordingDir(): string {
  return process.env.LIVECODE_RECORD_DIR ?? join(homedir(), '.pi', 'agent', 'livecode-recordings');
}

/**
 */
export class LiveRecorder {
  readonly id: string;
  /** Raw tracks while the session runs; removed once the dataset is written. */
  readonly rawDir: string;
  private readonly recording: LiveRecording;
  private readonly cleanups: Array<() => void> = [];

  constructor(
    private readonly pi: ExtensionAPI,
    readonly outDir = recordingDir()
  ) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    this.id = `livecode_live_${stamp}`;
    this.recording = new LiveRecording(join(outDir, 'raw', stamp));
    this.rawDir = this.recording.rawDir;
  }

  /** Subscribes before the session starts, so nothing said is missed. */
  attach(audio: AudioEngine, provider: RealtimeProvider): void {
    this.recording.attach(audio as RecordingAudio, provider, this.harness);
    this.cleanups.push(
      this.pi.on('tool_execution_start', event => {
        this.recording.toolStarted(event.toolCallId, event.toolName, event.args);
      }),
      this.pi.on('tool_execution_end', event => {
        this.recording.toolEnded(event.toolCallId, event.isError, resultText(event.result));
      })
    );
  }

  /** What the session tells its voice frontend, as it tells it. */
  observe(session: RecordingSession): void {
    this.recording.observe(session);
  }

  /**
   */
    this.detach();
    const userTrack = join(this.rawDir, 'user.pcm');
    const epochMs = this.recording.epochMs;
      this.recording.removeRaw();
    }
    const timeline = this.recording.timeline;
    timeline.speech = detectSpeech(readFileSync(userTrack));
    const groups = groupTurns(buildLiveTurns(timeline), MAX_SESSION_SECONDS);
    for (const [index, turns] of groups.entries()) {
      const options = {
        id: `${this.id}_${String(index).padStart(4, '0')}`,
        recordingId: this.id,
        mode: 'live' as const,
        harness: 'pi' as const,
        seed: null,
        maxWaitSeconds: null,
        maxSessionSeconds: MAX_SESSION_SECONDS,
      };
      await writeDatasetSession(turns, options, this.rawDir, this.outDir);
    }
      this.recording.removeRaw();
    const exported = this.writeExport(epochMs, ids, buildVoiceMessages(timeline)).finally(() =>
      this.recording.removeRaw()
      notices: this.recording.notices.map(({at, notice}) => ({
        at: new Date(epochMs + at * 1000).toISOString(),
        t: at,
        notice: notice as FrontendNotice,
      })),
  }

  /** Drops the recording of a session that never started. */
  discard(): void {
    this.detach();
    this.recording.removeRaw();
  }

  private detach(): void {
    this.recording.detach();
    for (const cleanup of this.cleanups.splice(0)) cleanup();
  }
}

/** The text parts of a tool result, as the agent saw them. */
function resultText(result: unknown): string | null {
  const content = asRecord(result)?.content;
  const text = (Array.isArray(content) ? content : [])
    .map(asRecord)
    .filter(part => part?.type === 'text' && typeof part.text === 'string')
    .map(part => part!.text as string)
    .join('\n');
  return text || (result === undefined ? null : JSON.stringify(result));
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
}
