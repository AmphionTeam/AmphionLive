import {amphionLiveEnv} from '@amphionlive/core/local-config';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  LiveRecording,
  type RecordingAudio,
  type RecordingSession,
} from '@amphionlive/recording/live-recording';
import type {VoiceMessage} from '@amphionlive/recording';
import type {AudioEngine, Disposable, FrontendNotice, RealtimeProvider} from '@amphionlive/core';
import type {ClaudeHarnessAdapter} from './adapter.js';
import {writeAmphionLiveExport, type RecordingInfo} from './export.js';
import {amphionLiveClaudeDir} from './session-log.js';

const MAX_SESSION_SECONDS = 120;

/** Where `/live record` writes datasets: `AMPHIONLIVE_RECORD_DIR`, or under AmphionLive's Claude Code dir. */
export function recordingDir(): string {
  return amphionLiveEnv('AMPHIONLIVE_RECORD_DIR') ?? join(amphionLiveClaudeDir(), 'recordings');
}

/** What `finish()` wrote. */
export interface RecordingResult {
  /** Segmented `sessions.jsonl` sessions. */
  sessions: number;
  /** The session export beside the full-length tracks, still being written; resolves to its path. */
  exported?: Promise<string>;
}

/**
 * Records one live voice session. The sidecar records both tracks; this
 * collects what happened around them (transcripts, playback spans, delegations
 * and the agent's tool calls) on the same clock, then writes segmented
 * dual-channel dataset sessions and one session export with the full tracks.
 */
export class LiveRecorder {
  readonly id: string;
  /** Raw tracks while the session runs; removed once the dataset is written. */
  readonly rawDir: string;
  private readonly recording: LiveRecording;
  private toolEvents: Disposable | undefined;
  /** AmphionLive's log of the session being recorded, taken at the start. */
  private readonly sessionLog: string | undefined;

  constructor(
    private readonly harness: ClaudeHarnessAdapter,
    readonly outDir = recordingDir()
  ) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    this.id = `livecode_live_${stamp}`;
    this.recording = new LiveRecording(join(outDir, 'raw', stamp));
    this.rawDir = this.recording.rawDir;
    this.sessionLog = harness.sessionLogPath;
  }

  /** Subscribes before the session starts, so nothing said is missed. */
  attach(audio: AudioEngine, provider: RealtimeProvider): void {
    this.recording.attach(audio as RecordingAudio, provider, this.harness);
    this.toolEvents = this.harness.onToolEvent({
      started: (id, name, input) => this.recording.toolStarted(id, name, input),
      ended: (id, isError, text) => this.recording.toolEnded(id, isError, text),
    });
  }

  /** What the session tells its voice frontend, as it tells it. */
  observe(session: RecordingSession): void {
    this.recording.observe(session);
  }

  /** Writes the dataset once the session has closed its audio, then starts the session export. */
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
        harness: 'claude' as const,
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
    const exported = this.writeExport(epochMs, ids, buildVoiceMessages(timeline)).finally(() =>
      this.recording.removeRaw()
    );
    return {sessions: groups.length, exported};
  }

  private async writeExport(
    epochMs: number,
    datasetSessions: string[],
    voice: VoiceMessage[]
  ): Promise<string> {
    const {writeRecordingTracks} = await import('@amphionlive/recording');
    const tracks = await writeRecordingTracks(this.rawDir, this.outDir, this.id);
    const sessionLog = this.sessionLog ?? this.harness.sessionLogPath;
    if (!sessionLog) {
      throw new Error(
        `No Claude Code session was known, so only the audio was saved (${this.id}.*.flac)`
      );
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
    return writeAmphionLiveExport(sessionLog, this.outDir, {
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
    this.toolEvents?.dispose();
    this.toolEvents = undefined;
  }
}
