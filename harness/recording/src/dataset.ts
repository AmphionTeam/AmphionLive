// Builds dual-channel dataset sessions from recorded AmphionLive runs: synthetic
// runs on the sidecar's virtual clock, and live sessions on real devices.
// Times are seconds on the recording's clock until they are remapped onto the
// session.

export const DATASET_SAMPLE_RATE = 16_000;
export const RECORDED_SAMPLE_RATE = 48_000;
const BYTES_PER_SAMPLE = 2;

export interface SourceRef {
  source_id?: string | null;
  source_tar?: string | null;
  source_key?: string | null;
}

export interface Span {
  start: number;
  end: number;
}

/** Text the voice model received from the backend while the turn ran. */
export interface RecordedContext {
  at: number;
  channel: 'speakable' | 'commentary';
  /** Null for session-level context. */
  delegationId: string | null;
  text: string;
}

/** Work the voice model handed to the agent, and what the agent did with it. */
export interface RecordedDelegation {
  id: string;
  at: number;
  text: string;
  /** The delegation item exactly as the voice model sent it. */
  raw: unknown;
  toolCalls: Array<{
    at: number;
    name: string;
    arguments: unknown;
    isError: boolean | null;
    result: string | null;
  }>;
  /** The agent's final reply; null when it never settled. */
  reply: string | null;
  finishedAt: number | null;
}

/** One exchange as it happened on the recording's clock. */
export interface RecordedTurn {
  source: SourceRef;
  /** The utterance and its text. */
  user: Span & {text: string};
  /** Playback spans after the utterance and before the next one. */
  assistant: Array<Span & {truncated: boolean}>;
  assistantText: string;
  /** What the voice model transcribed of the utterance, kept even when `user.text` is scripted. */
  heardText?: string;
  context: RecordedContext[];
  delegations: RecordedDelegation[];
  /** Synthetic runs: the natural pause before the next utterance. Null otherwise. */
  waitSeconds: number | null;
}

export type SessionMode = 'synthetic' | 'live';

/** The agent harness the session was recorded under. Defaults to 'pi'. */
export type HarnessName = 'pi' | 'dsh' | 'claude' | 'codex';

/**
 * The harness's own session log, written beside the dataset, and which of its
 * events fall within this dataset session: the agent's full trajectory,
 * reasoning and intermediate messages included.
 */
export interface HarnessLogRef {
  file: string;
  first_seq: number;
  last_seq: number;
}

export interface RecordingRef {
  id: string;
  /** Where this session starts on the source recording's clock. */
  start_seconds: number;
}

export interface SessionOptions {
  id: string;
  /** Shared source recording when a live run is split into several sessions. */
  recordingId?: string;
  /** Which harness produced this session; omitted on older datasets (='pi'). */
  harness?: HarnessName;
  harnessLog?: HarnessLogRef;
  /**
   * `synthetic` cuts each gap between turns down to its `waitSeconds`; `live`
   * keeps the recording as it happened.
   */
  mode: SessionMode;
  seed: number | null;
  maxWaitSeconds: number | null;
  maxSessionSeconds: number;
}

export interface DatasetEvent {
  source_id: string | null;
  source_tar: string | null;
  source_key: string | null;
  user: {start: number; end: number; text: string};
  assistant: {
    start: number;
    end: number;
    text: string;
    original_duration: number | null;
    truncated: boolean;
    segments: Span[];
  } | null;
  event_type: 'wait' | 'interrupt' | 'no_response';
  assistant_delay_seconds: number | null;
  user_cut_in_offset_seconds: number | null;
  assistant_stop_after_user_seconds: number | null;
  overlap_seconds: number;
  wait_seconds: number | null;
  context: Array<{
    at: number;
    channel: RecordedContext['channel'];
    delegation_id: string | null;
    text: string;
  }>;
  delegations: Array<{
    id: string;
    at: number;
    text: string;
    raw: unknown;
    tool_calls: Array<{
      at: number;
      name: string;
      arguments: unknown;
      is_error: boolean | null;
      result: string | null;
    }>;
    reply: string | null;
    finished_at: number | null;
  }>;
}

export interface DatasetSession {
  id: string;
  mode: SessionMode;
  /** Recording harness; absent in datasets written before the field existed. */
  harness?: HarnessName;
  harness_log?: HarnessLogRef;
  /** The source clock shared by sessions split from one live recording. */
  recording?: RecordingRef;
  sample_rate: number;
  channels: {user: string; assistant: string};
  duration: number;
  events: DatasetEvent[];
  seed: number | null;
  assistant_delay_seconds: null;
  interrupt_overlap_seconds: null;
  max_wait_seconds: number | null;
  max_session_seconds: number;
  noise_probability: number;
  snr_db: null;
  noise_applied: boolean;
}

/**
 * The session record, and the ranges of the recording to keep. The session
 * starts at the first utterance and ends with the last reply. In synthetic
 * runs each gap between turns is cut down to that turn's `waitSeconds`; both
 * tracks are silent in a gap, so cutting it changes nothing else.
 */
export function buildSession(
  turns: RecordedTurn[],
  options: SessionOptions
): {session: DatasetSession; keep: Span[]} {
  if (turns.length === 0) throw new Error('A session needs at least one turn');
  // Range `i` holds turn `i`; a live session is one range that holds them all.
  const keep: Span[] = [];
  if (options.mode === 'live') {
    keep.push({start: snap(turns[0].user.start), end: snap(Math.max(...turns.map(recordedEnd)))});
  } else {
    for (const [index, turn] of turns.entries()) {
      const previous = turns[index - 1];
      const start = previous
        ? Math.max(turnEnd(previous), turn.user.start - (previous.waitSeconds ?? 0))
        : turn.user.start;
      keep.push({start: snap(start), end: snap(turnEnd(turn))});
    }
  }
  const offsets: number[] = [];
  let duration = 0;
  for (const range of keep) {
    offsets.push(duration - range.start);
    duration += range.end - range.start;
  }
  const offsetOf = (index: number) => offsets[Math.min(index, offsets.length - 1)];

  const events = turns.map((turn, index): DatasetEvent => {
    const at = (time: number) => round(time + offsetOf(index));
    const spoken = turn.assistant;
    const first = spoken[0];
    const last = spoken.at(-1);
    const truncated = spoken.some(span => span.truncated);
    // The next utterance began while this reply was still playing.
    const next = turns[index + 1];
    const cutIn = first && last && next && next.user.start < last.end ? next.user.start : null;
    const assistant =
      first && last
        ? {
            start: at(first.start),
            end: at(last.end),
            text: turn.assistantText,
            original_duration: truncated ? null : round(last.end - first.start),
            truncated,
            segments: spoken.map(span => ({start: at(span.start), end: at(span.end)})),
          }
        : null;
    return {
      source_id: turn.source.source_id ?? null,
      source_tar: turn.source.source_tar ?? null,
      source_key: turn.source.source_key ?? null,
      user: {start: at(turn.user.start), end: at(turn.user.end), text: turn.user.text},
      assistant,
      event_type: !assistant ? 'no_response' : cutIn !== null ? 'interrupt' : 'wait',
      assistant_delay_seconds: first ? round(first.start - turn.user.end) : null,
      user_cut_in_offset_seconds: first && cutIn !== null ? round(cutIn - first.start) : null,
      assistant_stop_after_user_seconds: last && cutIn !== null ? round(last.end - cutIn) : null,
      overlap_seconds:
        last && cutIn !== null
          ? round(last.end - cutIn)
          : first
            ? round(Math.max(0, turn.user.end - first.start))
            : 0,
      wait_seconds:
        index < turns.length - 1 && turn.waitSeconds !== null ? round(turn.waitSeconds) : null,
      context: turn.context.map(item => ({
        at: at(item.at),
        channel: item.channel,
        delegation_id: item.delegationId,
        text: item.text,
      })),
      delegations: turn.delegations.map(delegation => ({
        id: delegation.id,
        at: at(delegation.at),
        text: delegation.text,
        raw: delegation.raw,
        tool_calls: delegation.toolCalls.map(call => ({
          at: at(call.at),
          name: call.name,
          arguments: call.arguments,
          is_error: call.isError,
          result: call.result,
        })),
        reply: delegation.reply,
        finished_at: delegation.finishedAt === null ? null : at(delegation.finishedAt),
      })),
    };
  });

  return {
    session: {
      id: options.id,
      mode: options.mode,
      ...(options.harness ? {harness: options.harness} : {}),
      ...(options.harnessLog ? {harness_log: options.harnessLog} : {}),
      ...(options.mode === 'live' && options.recordingId
        ? {recording: {id: options.recordingId, start_seconds: keep[0].start}}
        : {}),
      sample_rate: DATASET_SAMPLE_RATE,
      channels: {user: `${options.id}.user.flac`, assistant: `${options.id}.assistant.flac`},
      duration: round(duration),
      events,
      seed: options.seed,
      assistant_delay_seconds: null,
      interrupt_overlap_seconds: null,
      max_wait_seconds: options.maxWaitSeconds,
      max_session_seconds: options.maxSessionSeconds,
      noise_probability: 0,
      snr_db: null,
      noise_applied: false,
    },
    keep,
  };
}

/** How long the trimmed session would be; used to decide when a session is full. */
export function sessionDuration(turns: RecordedTurn[]): number {
  return buildSession(turns, {
    id: '',
    mode: 'synthetic',
    seed: null,
    maxWaitSeconds: null,
    maxSessionSeconds: 0,
  }).session.duration;
}

/** Cuts a recorded track (s16le mono, 48 kHz) down to the kept ranges. */
export function splicePcm(pcm: Buffer, keep: Span[]): Buffer {
  const offset = (time: number) =>
    Math.max(0, Math.round(time * RECORDED_SAMPLE_RATE) * BYTES_PER_SAMPLE);
  return Buffer.concat(
    keep.map(range => {
      const start = offset(range.start);
      const end = offset(range.end);
      const output = Buffer.alloc(end - start);
      pcm.copy(output, 0, Math.min(pcm.length, start), Math.min(pcm.length, end));
      return output;
    })
  );
}

/** A seeded uniform generator, so a run's pauses can be reproduced. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function turnEnd(turn: RecordedTurn): number {
  return Math.max(turn.user.end, turn.assistant.at(-1)?.end ?? 0);
}

/** Live agent work and delivered context can outlast the last spoken reply. */
function recordedEnd(turn: RecordedTurn): number {
  return Math.max(
    turnEnd(turn),
    ...turn.context.map(item => item.at),
    ...turn.delegations.flatMap(delegation => [
      delegation.at,
      delegation.finishedAt ?? 0,
      ...delegation.toolCalls.map(call => call.at),
    ])
  );
}

/** Snaps to the 16 kHz grid so cuts land on whole output samples. */
function snap(time: number): number {
  return Math.round(time * DATASET_SAMPLE_RATE) / DATASET_SAMPLE_RATE;
}

function round(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}
