import {amphionLiveEnv} from '@amphionlive/core/local-config';
import {existsSync, readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import type {ExtensionAPI} from '@earendil-works/pi-coding-agent';
import {
  LiveRecording,
  type RecordingAudio,
  type RecordingSession,
} from '@amphionlive/recording/live-recording';
import type {VoiceMessage} from '@amphionlive/recording';
import type {
  AudioEngine,
  FrontendNotice,
  HarnessAdapter,
  RealtimeProvider,
} from '@amphionlive/core';
import {writeAmphionLiveExport, type RecordingInfo} from './export.js';

const MAX_SESSION_SECONDS = 120;

/** Where `/live record` writes datasets: `AMPHIONLIVE_RECORD_DIR`, or under Pi's agent dir. */
export function recordingDir(): string {
  return (
    amphionLiveEnv('AMPHIONLIVE_RECORD_DIR') ??
    join(homedir(), '.pi', 'agent', 'amphionlive-recordings')
  );
}

/** A harness that can say where its session log lives, so the agent's side can be exported. */
export interface RecordingHarness extends HarnessAdapter {
  sessionFile(): string | undefined;
}

/** What `finish()` wrote. */
export interface RecordingResult {
  /** Segmented `sessions.jsonl` sessions. */
  sessions: number;
  /**
   * The session export (`<id>.json` beside the full-length tracks), still being
   * written. Resolves to its path; a failure leaves the dataset sessions intact.
   */
  exported?: Promise<string>;
}

/**
 * Records one live voice session. The sidecar records both tracks; this
 * collects what happened around them (transcripts, playback spans, delegations
 * and the agent's work) on the same clock. It writes segmented dual-channel
 * dataset sessions, and one session export with the full-length tracks.
 */
export class LiveRecorder {
  readonly id: string;
  /** Raw tracks while the session runs; removed once the dataset is written. */
  readonly rawDir: string;
  private readonly recording: LiveRecording;
  private readonly cleanups: Array<() => void> = [];
  /** Pi's log for the session being recorded, taken at the start so a later switch cannot change it. */
  private readonly sessionFile: string | undefined;

  constructor(
    private readonly pi: ExtensionAPI,
    private readonly harness: RecordingHarness,
    readonly outDir = recordingDir()
  ) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    this.id = `livecode_live_${stamp}`;
    this.recording = new LiveRecording(join(outDir, 'raw', stamp));
    this.rawDir = this.recording.rawDir;
    this.sessionFile = harness.sessionFile();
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
   * Writes the dataset once the session has closed its audio, then starts the
   * session export. The raw tracks stay behind if writing the dataset fails.
   */
  async finish(): Promise<RecordingResult> {
    this.detach();
    const userTrack = join(this.rawDir, 'user.pcm');
    const epochMs = this.recording.epochMs;
    if (epochMs === undefined || !existsSync(userTrack)) {
      this.recording.removeRaw();
      return {sessions: 0};
    }
    const timeline = this.recording.timeline;
    const {buildLiveTurns, buildVoiceMessages, detectSpeech, groupTurns, writeDatasetSession} =
      await import('@amphionlive/recording');
    timeline.speech = detectSpeech(readFileSync(userTrack));
    const groups = groupTurns(buildLiveTurns(timeline), MAX_SESSION_SECONDS);
    const ids: string[] = [];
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
      ids.push(options.id);
    }
    if (groups.length === 0) {
      this.recording.removeRaw();
      return {sessions: 0};
    }
    // Encoding both full tracks and reading Pi's log takes seconds, so the caller
    // can report the dataset first. The raw tracks are removed once the export is done.
    const exported = this.writeExport(epochMs, ids, buildVoiceMessages(timeline)).finally(() =>
      this.recording.removeRaw()
    );
    return {sessions: groups.length, exported};
  }

  /** The session export beside full-length tracks on the same clock. */
  private async writeExport(
    epochMs: number,
    datasetSessions: string[],
    voice: VoiceMessage[]
  ): Promise<string> {
    const {writeRecordingTracks} = await import('@amphionlive/recording');
    const tracks = await writeRecordingTracks(this.rawDir, this.outDir, this.id);
    // Ask again when Pi had no session file when recording started.
    const sessionFile = this.sessionFile ?? this.harness.sessionFile();
    if (!sessionFile) {
      throw new Error(`Pi has no session file, so only the audio was saved (${this.id}.*.flac)`);
    }
    const recording: RecordingInfo = {
      id: this.id,
      epochMs,
      startedAt: new Date(epochMs).toISOString(),
      sampleRate: tracks.sampleRate,
      durationSeconds: tracks.durationSeconds,
      audio: tracks.audio,
      datasetSessions,
    };
    return writeAmphionLiveExport(sessionFile, this.outDir, {
      window: {from: epochMs, to: Date.now() + 1000},
      recording,
      voice,
      notices: this.recording.notices.map(({at, notice}) => ({
        at: new Date(epochMs + at * 1000).toISOString(),
        t: at,
        notice: notice as FrontendNotice,
      })),
    });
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
