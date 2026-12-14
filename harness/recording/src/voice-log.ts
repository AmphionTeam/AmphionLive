import type {
  AudioEngine,
  Channel,
  Delivery,
  Disposable,
  FrontendNotice,
  RealtimeEvent,
  RealtimeItem,
  RealtimeProvider,
  SessionOptions,
} from '@amphionlive/core';

/**
 * One thing the realtime voice model was given or said, in epoch ms. Together
 * they are its whole conversation: the session setup, both sides' speech, its
 * delegations and memory edits, and the context the client appended.
 */
export type VoiceLogItem =
  | {
      kind: 'session';
      at: number;
      model: string;
      voice: string;
      instructions: string;
      initialItems: RealtimeItem[];
      /** The saved memories it started with; absent for a frontend without a memory tool. */
      savedMemories?: string[];
    }
  /** `at` is when the turn's first transcript fragment arrived. */
  | {kind: 'speech'; at: number; role: 'user' | 'assistant'; text: string}
  | {kind: 'delegation'; at: number; id: string; text: string}
  /** A `memory` tool call; it gets no result. */
  | {kind: 'memory'; at: number; op: 'add' | 'remove'; text: string}
  /** Appended to one delegation, or to the session when `delegationId` is absent. */
  | {kind: 'context'; at: number; delegationId?: string; channel: Channel; text: string};

/** Wraps a provider so everything its model sees and says is passed to `record`. */
export function withVoiceLog(
  provider: RealtimeProvider,
  record: (item: VoiceLogItem) => void
): RealtimeProvider {
  const turnStarts: Partial<Record<'user' | 'assistant', number>> = {};
  let subscription: Disposable | undefined;
  const observe = (event: RealtimeEvent) => {
    const now = Date.now();
    if (event.type === 'input_transcript.added') {
      turnStarts.user ??= now;
    } else if (event.type === 'output_transcript.added') {
      turnStarts.assistant ??= now;
    } else if (event.type === 'turn.done') {
      const at = turnStarts[event.role] ?? now;
      delete turnStarts[event.role];
      const text = event.transcript.trim();
      if (text) record({kind: 'speech', at, role: event.role, text});
    } else if (event.type === 'delegation.created') {
      record({kind: 'delegation', at: now, id: event.delegationId, text: event.text});
    } else if (event.type === 'memory.requested') {
      record({kind: 'memory', at: now, op: event.op, text: event.text});
    }
  };

  return {
    get protocol() {
      return provider.protocol;
    },
    async connect(options: SessionOptions, audio: AudioEngine): Promise<void> {
      const at = Date.now();
      subscription ??= provider.onEvent(observe);
      await provider.connect(options, audio);
      record({
        kind: 'session',
        at,
        model: options.model,
        voice: options.voice,
        instructions: options.instructions,
        initialItems: options.initialItems,
        ...(options.savedMemories && provider.protocol?.memory !== false
          ? {savedMemories: [...options.savedMemories]}
          : {}),
      });
    },
    onEvent: listener => provider.onEvent(listener),
    deliver(notice: FrontendNotice): Delivery {
      const delivery = provider.deliver(notice);
      const at = Date.now();
      for (const {delegationId, channel, text} of delivery.context) {
        record({kind: 'context', at, ...(delegationId ? {delegationId} : {}), channel, text});
      }
      return delivery;
    },
    setInputPaused(paused: boolean): void {
      provider.setInputPaused?.(paused);
    },
    async close(): Promise<void> {
      subscription?.dispose();
      subscription = undefined;
      await provider.close();
    },
  };
}
