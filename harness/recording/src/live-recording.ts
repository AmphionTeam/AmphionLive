// What every host records around the two audio tracks of a live session.
// The engine does not depend on the core, so the shapes it listens to are
// written out structurally; the core's provider, harness and session fit them.
import {rmdirSync, rmSync} from 'node:fs';
import {dirname} from 'node:path';
import type {RecordedDelegation} from './dataset.js';
import {DelegationTracker} from './delegation-tracker.js';
import type {LiveTimeline} from './live-dataset.js';
import type {PlaybackEvent} from '@amphionlive/audio-io';

interface Subscription {
  dispose(): void;
}

type Channel = 'speakable' | 'commentary';

/** The audio engine as recording sees it. */
export interface RecordingAudio {
  readonly recordingEpochMs?: number;
  onTransportEvent(listener: (event: {type: string; message?: unknown}) => void): Subscription;
  onPlaybackEvent?(listener: (event: PlaybackEvent) => void): Subscription;
}

/** The voice model's events recording keeps. */
export type RecordedProviderEvent =
  | {type: 'turn.done'; role: 'user' | 'assistant'; transcript: string}
  | {type: 'delegation.created'; delegationId: string; text: string}
  | {type: string};

export interface RecordingProvider {
  onEvent(listener: (event: RecordedProviderEvent) => void): Subscription;
}

/** The harness's task events recording keeps. */
export type RecordedBackendEvent =
  | {
      type: 'task.submitted';
      taskId: string;
      delegationId: string;
      mode: string;
      text: string;
      origin?: 'transcript';
    }
  | {type: 'task.started'; taskId: string}
  | {type: 'task.finished'; taskId: string; result: string}
  | {type: 'task.replied'; taskId: string; result: string; delegationIds?: string[]}
  | {type: 'task.failed'; taskId: string}
  | {type: string};

export interface RecordingHarness {
  onBackendEvent(listener: (event: RecordedBackendEvent) => void): Subscription;
}

/** What the session told its voice frontend, as it happened. */
export interface RecordingSession {
  onNotice?(
    listener: (
      notice: unknown,
      delivery: {context: Array<{delegationId?: string; channel: Channel; text: string}>}
    ) => void
  ): Subscription;
}

/** A notice on the recording's clock, before any frontend worded it. */
export interface RecordedNotice {
  at: number;
  notice: unknown;
}

export type RecordedToolCall = RecordedDelegation['toolCalls'][number];

/**
 * Collects what happens around a live session's audio, on the recording's own
 * clock: transcripts, playback spans, delegations with the agent's tool calls,
 * the context the voice model was given, and the notices the runtime sent it.
 * A host adds its tool events and writes the result.
 */
export class LiveRecording {
  readonly timeline: LiveTimeline = {
    speech: [],
    userTranscripts: [],
    playbacks: [],
    replies: [],
    context: [],
    delegations: [],
  };
  /** Kept apart from the timeline so a frontend's own wording can be rebuilt from them. */
  readonly notices: RecordedNotice[] = [];
  private audio: RecordingAudio | undefined;
  private readonly delegations = new DelegationTracker();
  private readonly rawDelegations = new Map<string, unknown>();
  private readonly toolCalls = new Map<string, RecordedToolCall>();
  private readonly cleanups: Array<() => void> = [];

  /** `rawDir` holds the raw tracks while the session runs. */
  constructor(readonly rawDir: string) {
    this.delegations.useRaw(delegationId => this.rawDelegations.get(delegationId));
    this.timeline.delegations = this.delegations.records;
  }

  /** The wall-clock time of the tracks' time 0, once recording has begun. */
  get epochMs(): number | undefined {
    return this.audio?.recordingEpochMs;
  }

  /** Subscribes before the session starts, so nothing said is missed. */
  attach(audio: RecordingAudio, provider: RecordingProvider, harness: RecordingHarness): void {
    this.audio = audio;
    const subscriptions: Subscription[] = [
      audio.onTransportEvent(event => {
        const message = event.type === 'data' ? asRecord(event.message) : undefined;
        const item = asRecord(message?.item);
        if (message?.type === 'delegation.created' && typeof item?.id === 'string') {
          this.rawDelegations.set(item.id, item);
        }
      }),
      provider.onEvent(event => this.providerEvent(event)),
      harness.onBackendEvent(event => this.backendEvent(event)),
    ];
    if (audio.onPlaybackEvent) {
      subscriptions.push(
        audio.onPlaybackEvent(event => {
          if (event.state === 'started') {
            this.timeline.playbacks.push({start: event.at, end: event.at, truncated: false});
          } else {
            const span = this.timeline.playbacks.at(-1);
            if (span) Object.assign(span, {end: event.at, truncated: event.truncated});
          }
        })
      );
    }
    for (const subscription of subscriptions) this.cleanups.push(() => subscription.dispose());
  }

  /** What the session tells its frontend is part of the model's input. */
  observe(session: RecordingSession): void {
    const subscription = session.onNotice?.((notice, delivery) => {
      const at = this.clock();
      if (at === undefined) return;
      this.notices.push({at, notice: structuredClone(notice)});
      // A draft shown is no result yet: the delegation is sent, or dropped, later.
      const shown = notice as {type?: unknown; outcome?: unknown};
      const deferred = shown.type === 'draft' && shown.outcome === 'shown';
      for (const {delegationId, channel, text} of delivery.context) {
        this.timeline.context.push({at, channel, delegationId: delegationId ?? null, text});
        if (delegationId && !deferred) this.delegations.ack(delegationId, channel, text, at);
      }
    });
    if (subscription) this.cleanups.push(() => subscription.dispose());
  }

  /** A tool call the agent made, filed under the delegation it works for. */
  toolStarted(callId: string, name: string, args: unknown): void {
    const delegation = this.delegations.toolTarget();
    const at = this.clock();
    if (!delegation || at === undefined) return;
    const call: RecordedToolCall = {at, name, arguments: args, isError: null, result: null};
    this.toolCalls.set(callId, call);
    delegation.toolCalls.push(call);
  }

  toolEnded(callId: string, isError: boolean | null, result: string | null): void {
    const call = this.toolCalls.get(callId);
    if (call) Object.assign(call, {isError, result});
  }

  /** The tool call recorded under this id, for a host that fills in results later. */
  toolCall(callId: string): RecordedToolCall | undefined {
    return this.toolCalls.get(callId);
  }

  /** Calls whose result is still unknown. */
  pendingToolCalls(): string[] {
    return [...this.toolCalls].filter(([, call]) => call.result === null).map(([id]) => id);
  }

  /** Seconds on the recording's clock; undefined until recording has begun. */
  clock(): number | undefined {
    const epoch = this.audio?.recordingEpochMs;
    return epoch === undefined ? undefined : (Date.now() - epoch) / 1000;
  }

  detach(): void {
    for (const cleanup of this.cleanups.splice(0)) cleanup();
  }

  /** Removes the raw tracks, and `raw/` itself once no other recording uses it. */
  removeRaw(): void {
    rmSync(this.rawDir, {recursive: true, force: true});
    try {
      rmdirSync(dirname(this.rawDir));
    } catch {
      // Not empty: another recording is still running or kept its raw audio.
    }
  }

  private providerEvent(event: RecordedProviderEvent): void {
    const at = this.clock();
    if (at === undefined) return;
    if (isEvent(event, 'turn.done') && event.transcript.trim()) {
      const line = {at, text: event.transcript.trim()};
      if (event.role === 'user') this.timeline.userTranscripts.push(line);
      else this.timeline.replies.push(line);
    } else if (isEvent(event, 'delegation.created')) {
      this.delegations.created(event.delegationId, event.text, at);
    }
  }

  private backendEvent(event: RecordedBackendEvent): void {
    const at = this.clock();
    if (isEvent(event, 'task.submitted')) {
      this.delegations.submitted(event, at);
    } else if (isEvent(event, 'task.started')) {
      this.delegations.started(event.taskId);
    } else if (isEvent(event, 'task.finished')) {
      this.delegations.outcome(event.taskId, 'finished', event.result, at);
    } else if (isEvent(event, 'task.replied')) {
      this.delegations.outcome(event.taskId, 'replied', event.result, at, event.delegationIds);
    } else if (isEvent(event, 'task.failed')) {
      this.delegations.outcome(event.taskId, 'failed', null, at);
    }
  }
}

function isEvent<T extends {type: string}, K extends string>(
  event: T,
  type: K
): event is Extract<T, {type: K}> {
  return event.type === type;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
}
