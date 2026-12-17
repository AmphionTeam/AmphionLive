import {amphionLiveEnv} from '@amphionlive/core/local-config';
import {randomUUID} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {dshHome} from './dsh-home.js';
import {expandHome} from './export.js';
import {
  LiveRecording,
  type RecordingAudio,
  type RecordingSession,
} from '@amphionlive/recording/live-recording';
import type {
  AudioEngine,
  FrontendNotice,
  HarnessAdapter,
  RealtimeProvider,
} from '@amphionlive/core';
import type {Context, DshAgent, DshAnyEvent, DshSession} from './dsh-types.js';
import {freezeDshSession, seqRange, writeSessionLog} from './session-log.js';

const MAX_SESSION_SECONDS = 120;

export interface DshRecordingFinishOptions {
  /** Frozen native log after final voice notes and export captures have drained. */
  session?: DshSession;
  /** The actual stop time, captured before notes drain or encoding starts. */
  endedAt?: number;
  voiceSessionId?: string;
  /** Missing model records remain visible alongside the recording export. */
  warnings?: readonly string[];
}

export interface DshRecordingResult {
  sessions: number;
  /** Full-track encoding and session export continue after the dataset notice. */
  exported?: Promise<{path: string; warnings: string[]}>;
}

/** Where `/live record` writes datasets: `AMPHIONLIVE_RECORD_DIR`, or under the DSH home (`DSH_HOME`, else `~/.dsh`). */
export function recordingDir(): string {
  const configured = amphionLiveEnv('AMPHIONLIVE_RECORD_DIR');
  return configured ? expandHome(configured) : join(dshHome(), 'amphionlive-recordings');
}

/**
 * Records one live voice session as dual-channel dataset sessions. The sidecar
 * records both tracks; this collects what happened around them (transcripts,
 * playback spans, delegations and the agent's work) on the same clock.
 *
 * The dsh port reads tool activity from the durable `session/event` stream
 * instead of Pi's `tool_execution_start/end` hooks. Tool result text is taken
 * from the live event when the payload carries it and backfilled from the
 * session's event snapshot at finish time otherwise.
 */
export class DshLiveRecorder {
  readonly id: string;
  /** Raw tracks while the session runs; removed only after all exports succeed. */
  readonly rawDir: string;
  private readonly recording: LiveRecording;
  private readonly toolResultTimes = new Map<string, number>();
  private readonly cleanups: Array<() => void> = [];

  constructor(
    private readonly ctx: Context,
    private readonly agent: DshAgent,
    private readonly harness: HarnessAdapter,
    readonly outDir = recordingDir()
  ) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const key = `${stamp}_${randomUUID()}`;
    this.id = `livecode_live_dsh_${key}`;
    this.recording = new LiveRecording(join(outDir, 'raw', key));
    this.rawDir = this.recording.rawDir;
  }

  /** Subscribes before the session starts, so nothing said is missed. */
  attach(audio: AudioEngine, provider: RealtimeProvider): void {
    this.recording.attach(audio as RecordingAudio, provider, this.harness);
    // dsh reports tool activity as durable session events; other sessions'
    // events are filtered out here, same as the adapter's own listener.
    const sessionId = this.agent.session.id;
    const off = this.ctx.on('session/event', (session, event) => {
      if (session.id !== sessionId) return;
      if (event.type === 'tool/call') {
        const data = asRecord(event.data);
        const callId = typeof data?.callId === 'string' ? data.callId : undefined;
        const name = typeof data?.name === 'string' ? data.name : undefined;
        if (!callId || !name) return;
        // dsh carries arguments as raw JSON text; parse it so the dataset
        // matches the Pi side's object shape. Malformed JSON stays a string.
        this.recording.toolStarted(callId, name, parseArguments(data?.arguments));
      } else if (event.type === 'tool/result') {
        const data = asRecord(event.data);
        const message = asRecord(data?.message);
        const callId = typeof message?.toolCallId === 'string' ? message.toolCallId : undefined;
        if (!callId || !this.recording.toolCall(callId)) return;
        this.toolResultTimes.set(callId, event.time ?? Date.now());
        this.recording.toolEnded(
          callId,
          message?.isError === true || data?.error !== undefined,
          resultText(data) ?? resultText(message)
        );
      }
    });
    this.cleanups.push(off);
  }

  /** What the session tells its voice frontend, as it tells it. */
  observe(session: RecordingSession): void {
    this.recording.observe(session);
  }

  /**
   * Writes the dataset after audio closes, then exports the full recording in
   * the background. Every write uses one native snapshot and fixed stop time.
   * Failed dataset or export writes leave the raw tracks available for recovery.
   */
  async finish(options: DshRecordingFinishOptions = {}): Promise<DshRecordingResult> {
    this.detach();
    const endedAt = options.endedAt ?? Date.now();
    const session = freezeDshSession(options.session ?? this.agent.session, endedAt);
    const events = session.snapshotEvents();
    const userTrack = join(this.rawDir, 'user.pcm');
    const epoch = this.recording.epochMs;
    if (epoch === undefined || !existsSync(userTrack)) {
      this.recording.removeRaw();
      return {sessions: 0};
    }
    for (const [callId, at] of this.toolResultTimes) {
      if (at > endedAt) this.recording.toolEnded(callId, null, null);
    }
    this.backfillToolResults(events, endedAt);
    const {
      buildLiveTurns,
      buildVoiceMessages,
      detectSpeech,
      groupTurns,
      writeDatasetSession,
      writeRecordingTracks,
    } = await import('@amphionlive/recording');
    this.recording.timeline.speech = detectSpeech(readFileSync(userTrack));
    const timeline = structuredClone(this.recording.timeline);
    const stopSeconds = Math.max(0, (endedAt - epoch) / 1000);
    timeline.speech = timeline.speech
      .filter(span => span.start <= stopSeconds)
      .map(span => ({...span, end: Math.min(span.end, stopSeconds)}));
    timeline.userTranscripts = timeline.userTranscripts.filter(item => item.at <= stopSeconds);
    timeline.playbacks = timeline.playbacks
      .filter(span => span.start <= stopSeconds)
      .map(span => ({
        ...span,
        end: Math.min(span.end, stopSeconds),
        truncated: span.truncated || span.end > stopSeconds,
      }));
    timeline.replies = timeline.replies.filter(item => item.at <= stopSeconds);
    timeline.context = timeline.context.filter(item => item.at <= stopSeconds);
    timeline.delegations = timeline.delegations.filter(item => item.at <= stopSeconds);
    for (const delegation of timeline.delegations) {
      delegation.toolCalls = delegation.toolCalls.filter(call => call.at <= stopSeconds);
      if (delegation.finishedAt !== null && delegation.finishedAt > stopSeconds) {
        delegation.reply = null;
        delegation.finishedAt = null;
      }
    }
    const groups = groupTurns(buildLiveTurns(timeline), MAX_SESSION_SECONDS);
    const logFile = `${this.id}.dsh-session.jsonl`;
    writeSessionLog(session, join(this.outDir, logFile), events);
    const datasetSessions: string[] = [];
    for (const [index, turns] of groups.entries()) {
      // Work after the final reply still belongs to this recording, but agent
      // messages admitted while encoding must never extend its fixed boundary.
      const next = groups[index + 1]?.[0].user.start;
      const range = seqRange(
        events,
        epoch + (index === 0 ? 0 : turns[0].user.start * 1000),
        Math.min(next === undefined ? endedAt + 1 : epoch + next * 1000, endedAt + 1)
      );
      const id = `${this.id}_${String(index).padStart(4, '0')}`;
      const datasetOptions = {
        id,
        recordingId: this.id,
        mode: 'live' as const,
        harness: 'dsh' as const,
        ...(range ? {harnessLog: {file: logFile, ...range}} : {}),
        seed: null,
        maxWaitSeconds: null,
        maxSessionSeconds: MAX_SESSION_SECONDS,
      };
      await writeDatasetSession(turns, datasetOptions, this.rawDir, this.outDir);
      datasetSessions.push(id);
    }
    const exported = (async () => {
      const {writeDshAmphionLiveExport} = await import('./export.js');
      const tracks = await writeRecordingTracks(this.rawDir, this.outDir, this.id);
      const result = await writeDshAmphionLiveExport(session, this.outDir, {
        window: {from: epoch, to: endedAt},
        recording: {
          id: this.id,
          epochMs: epoch,
          startedAt: new Date(epoch).toISOString(),
          ...tracks,
          datasetSessions,
        },
        voice: buildVoiceMessages(timeline),
        notices: this.recording.notices
          .filter(item => item.at <= stopSeconds)
          .map(({at, notice}) => ({
            at: new Date(epoch + at * 1000).toISOString(),
            t: at,
            notice: notice as FrontendNotice,
          })),
        ...(options.voiceSessionId ? {voiceSessionId: options.voiceSessionId} : {}),
        ...(options.warnings?.length ? {warnings: options.warnings} : {}),
      });
      this.recording.removeRaw();
      return result;
    })();
    // A caller attaches its notice handler after finish resolves; keep failures
    // observed during that handoff without changing the returned rejection.
    void exported.catch(() => undefined);
    return {sessions: groups.length, exported};
  }

  /** Drops the recording of a session that never started. */
  discard(): void {
    this.detach();
    this.recording.removeRaw();
  }

  /**
   * Fills tool results the live `tool/result` payload did not carry from the
   * session's durable event log, matched by callId.
   */
  private backfillToolResults(events: readonly DshAnyEvent[], endedAt: number): void {
    const missing = new Set(this.recording.pendingToolCalls());
    if (!missing.size) return;
    for (const event of events) {
      if (event.type !== 'tool/result' || (event.time !== undefined && event.time > endedAt))
        continue;
      const data = asRecord(event.data);
      const message = asRecord(data?.message);
      const callId = typeof message?.toolCallId === 'string' ? message.toolCallId : undefined;
      if (!callId || !missing.has(callId)) continue;
      const call = this.recording.toolCall(callId);
      const result = resultText(data) ?? resultText(message);
      if (call && result !== null) {
        call.result = result;
        missing.delete(callId);
      }
    }
  }

  private detach(): void {
    this.recording.detach();
    for (const cleanup of this.cleanups.splice(0)) cleanup();
  }
}

/** The text parts of a tool result payload, as the agent saw them. */
function resultText(value: unknown): string | null {
  const content = asRecord(value)?.content;
  const text = (Array.isArray(content) ? content : [])
    .map(asRecord)
    .filter(part => part?.type === 'text' && typeof part.text === 'string')
    .map(part => part!.text as string)
    .join('\n');
  if (text) return text;
  if (typeof asRecord(value)?.text === 'string') return asRecord(value)?.text as string;
  // Non-text results (images, structured output) keep their payload, as on Pi.
  return Array.isArray(content) && content.length ? JSON.stringify(content) : null;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
}

/** dsh sends tool arguments as raw JSON text; keep the text when it is not JSON. */
function parseArguments(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}
