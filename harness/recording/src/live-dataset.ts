// Turns a live recording into dataset turns. Unlike synthetic runs, nobody
// knows when the user spoke, so utterances come from the user track itself and
// are matched to the voice model's transcripts.

import type {RecordedContext, RecordedDelegation, RecordedTurn, Span} from './dataset.js';

const RECORDED_SAMPLE_RATE = 48_000;
const FRAME_SECONDS = 0.02;

export interface SpeechOptions {
  /** Frame RMS above which a frame is speech. The track is after AGC. */
  threshold: number;
  /** Pauses shorter than this stay inside one span. */
  bridgeSeconds: number;
  /** Spans shorter than this are noise. */
  minSeconds: number;
  /** Added before and after each span: onsets and trailing syllables fall below the threshold. */
  leadSeconds: number;
  tailSeconds: number;
}

const DEFAULT_SPEECH: SpeechOptions = {
  threshold: 0.01,
  bridgeSeconds: 0.3,
  minSeconds: 0.15,
  leadSeconds: 0.05,
  tailSeconds: 0.15,
};

/** Speech spans on a recorded track (s16le mono, 48 kHz), from frame energy. */
export function detectSpeech(pcm: Buffer, options: Partial<SpeechOptions> = {}): Span[] {
  const {threshold, bridgeSeconds, minSeconds, leadSeconds, tailSeconds} = {
    ...DEFAULT_SPEECH,
    ...options,
  };
  const frame = Math.round(FRAME_SECONDS * RECORDED_SAMPLE_RATE);
  const frames = Math.floor(pcm.length / 2 / frame);
  const spans: Span[] = [];
  for (let index = 0; index < frames; index++) {
    let energy = 0;
    for (let sample = 0; sample < frame; sample++) {
      const value = pcm.readInt16LE((index * frame + sample) * 2) / 32_768;
      energy += value * value;
    }
    if (Math.sqrt(energy / frame) < threshold) continue;
    const start = index * FRAME_SECONDS;
    const end = start + FRAME_SECONDS;
    const last = spans.at(-1);
    if (last && start - last.end < bridgeSeconds) last.end = end;
    else spans.push({start, end});
  }
  const duration = frames * FRAME_SECONDS;
  const padded: Span[] = [];
  for (const span of spans.filter(candidate => candidate.end - candidate.start >= minSeconds)) {
    const start = Math.max(0, span.start - leadSeconds);
    const end = Math.min(duration, span.end + tailSeconds);
    const last = padded.at(-1);
    if (last && start <= last.end) last.end = end;
    else padded.push({start, end});
  }
  return padded.map(span => ({start: round(span.start), end: round(span.end)}));
}

/** Everything observed during a live session, on the recording's clock. */
export interface LiveTimeline {
  /** Speech on the user track. */
  speech: Span[];
  /** The voice model's transcript of each user turn, when it settled. */
  userTranscripts: Array<{at: number; text: string}>;
  playbacks: Array<Span & {truncated: boolean}>;
  /** The voice model's transcript of each reply, when it settled. */
  replies: Array<{at: number; text: string}>;
  context: RecordedContext[];
  delegations: RecordedDelegation[];
}

// Speech this close together belongs to one utterance.
const UTTERANCE_GAP_SECONDS = 1.5;
// A user transcript settles shortly after the speech it transcribes.
const TRANSCRIPT_LAG_SECONDS = 0.5;

/** A completed playback can leave echo on the user track after AEC. */
function possibleEcho(span: Span, playbacks: readonly (Span & {truncated: boolean})[]): boolean {
  return playbacks.some(
    playback => !playback.truncated && playback.start <= span.start && span.end <= playback.end
  );
}

/**
 * One turn per user transcript. Its utterance is the run of speech that ended
 * just before the transcript settled; everything from that utterance until
 * the next belongs to the turn. Transcripts with no speech under them are
 * dropped, and so is speech no transcript claims, echo included.
 */
export function buildLiveTurns(timeline: LiveTimeline): RecordedTurn[] {
  const byTime = <T extends {at: number}>(items: T[]) => [...items].sort((a, b) => a.at - b.at);
  const speech = [...timeline.speech].sort((a, b) => a.start - b.start);
  const utterances: Array<Span & {text: string}> = [];
  let claimed = -Infinity;
  for (const transcript of byTime(timeline.userTranscripts)) {
    const available = speech.filter(
      span => span.end > claimed && span.end <= transcript.at + TRANSCRIPT_LAG_SECONDS
    );
    // Prefer the real utterance to echo of its acknowledgement. Overlap alone
    // cannot prove echo: keep it when a transcript has no other speech to claim,
    // and always keep speech over a truncated reply (barge-in).
    const clean = available.filter(span => !possibleEcho(span, timeline.playbacks));
    const candidates = clean.length ? clean : available;
    const last = candidates.at(-1);
    if (!last) continue;
    let first = last;
    for (let index = candidates.length - 2; index >= 0; index--) {
      if (first.start - candidates[index].end > UTTERANCE_GAP_SECONDS) break;
      first = candidates[index];
    }
    utterances.push({start: first.start, end: last.end, text: transcript.text});
    claimed = available.at(-1)!.end;
  }

  const turnOf = (at: number) => {
    let found = -1;
    for (const [index, utterance] of utterances.entries()) if (utterance.start <= at) found = index;
    return found;
  };
  const playbacks = [...timeline.playbacks].sort((a, b) => a.start - b.start);
  const turns: RecordedTurn[] = utterances.map(utterance => ({
    source: {},
    user: utterance,
    assistant: [],
    assistantText: '',
    context: [],
    delegations: [],
    waitSeconds: null,
  }));
  for (const span of playbacks) turns[turnOf(span.start)]?.assistant.push(span);
  const replies: string[][] = turns.map(() => []);
  for (const reply of byTime(timeline.replies)) {
    // A reply settles as its audio ends, possibly after the next utterance
    // began, so it belongs with the playback it transcribes.
    const spoken = playbacks.filter(span => span.start <= reply.at).at(-1);
    replies[turnOf(spoken ? spoken.start : reply.at)]?.push(reply.text);
  }
  for (const [index, texts] of replies.entries()) turns[index].assistantText = texts.join(' ');
  for (const item of byTime(timeline.context)) turns[turnOf(item.at)]?.context.push(item);
  for (const delegation of byTime(timeline.delegations)) {
    turns[turnOf(delegation.at)]?.delegations.push(delegation);
  }
  return turns;
}

/**
 * The voice model's side of a session as one interleaved message list, the
 * shape a frontend model trains on: what the user said, what the model said
 * (and handed to the backend), and what the backend told it in between.
 * `t` is seconds on the recording's clock; `audio` points into the tracks.
 */
export type VoiceMessage =
  | {
      role: 'user';
      type: 'speech';
      t: number;
      text: string;
      audio: {track: 'user'; start: number; end: number};
    }
  | {
      role: 'assistant';
      type: 'speech';
      t: number;
      text: string;
      /** Null when the transcript has no playback span, such as a reply that never played. */
      audio: {track: 'assistant'; start: number; end: number; truncated: boolean} | null;
    }
  | {role: 'assistant'; type: 'delegation'; t: number; id: string; text: string}
  | {
      role: 'system';
      type: 'context';
      t: number;
      channel: RecordedContext['channel'];
      delegationId: string | null;
      text: string;
    };

export function buildVoiceMessages(timeline: LiveTimeline): VoiceMessage[] {
  const messages: VoiceMessage[] = [];
  for (const turn of buildLiveTurns(timeline)) {
    messages.push({
      role: 'user',
      type: 'speech',
      t: turn.user.start,
      text: turn.user.text,
      audio: {track: 'user', start: turn.user.start, end: turn.user.end},
    });
  }
  for (const delegation of timeline.delegations) {
    messages.push({
      role: 'assistant',
      type: 'delegation',
      t: delegation.at,
      id: delegation.id,
      text: delegation.text,
    });
  }
  for (const item of timeline.context) {
    messages.push({
      role: 'system',
      type: 'context',
      t: item.at,
      channel: item.channel,
      delegationId: item.delegationId,
      text: item.text,
    });
  }
  const playbacks = [...timeline.playbacks].sort((a, b) => a.start - b.start);
  const used = new Set<Span>();
  for (const reply of [...timeline.replies].sort((a, b) => a.at - b.at)) {
    // A reply settles as its audio ends, so it transcribes the latest span that began before it.
    const span = playbacks.filter(candidate => candidate.start <= reply.at).at(-1);
    const audio = span && !used.has(span) ? span : undefined;
    if (audio) used.add(audio);
    messages.push({
      role: 'assistant',
      type: 'speech',
      t: audio ? audio.start : reply.at,
      text: reply.text,
      audio: audio
        ? {track: 'assistant', start: audio.start, end: audio.end, truncated: audio.truncated}
        : null,
    });
  }
  return messages.sort((a, b) => a.t - b.t);
}

/** Splits turns into sessions no longer than `maxSeconds`, never inside a turn. */
export function groupTurns(turns: RecordedTurn[], maxSeconds: number): RecordedTurn[][] {
  const groups: RecordedTurn[][] = [];
  for (const turn of turns) {
    const group = groups.at(-1);
    if (group && Math.max(...[...group, turn].map(turnEnd)) - group[0].user.start <= maxSeconds) {
      group.push(turn);
    } else {
      groups.push([turn]);
    }
  }
  return groups;
}

function turnEnd(turn: RecordedTurn): number {
  return Math.max(turn.user.end, turn.assistant.at(-1)?.end ?? 0);
}

function round(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}
