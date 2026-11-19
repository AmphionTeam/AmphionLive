/**
 * Small pieces every host adapter needs before a voice session is loaded. This
 * module imports nothing, so a host can use it while it starts.
 */

import type {Submission} from './types.js';

export const MAX_RECENT_VOICE_TURNS = 128;

/** Local hosts consume a voice handoff as one text prompt. */
export function submissionPrompt({text, context, userQuery, queryLanguage}: Submission): string {
  // Preassembled redirects and ordinary host submissions carry no voice envelope.
  if (context === undefined && userQuery === undefined) return text;
  const turns = (context ?? [])
    .slice(-MAX_RECENT_VOICE_TURNS)
    .map(({role, content}) => ({role, content}));
  let budget = 24000;
  let total = turns.reduce((sum, turn) => sum + Math.min(8000, turn.content.length), 0);
  while (turns.length > 12 && total > budget) {
    total -= Math.min(8000, turns.shift()!.content.length);
  }
  // Share space among the retained turns, giving unused space from short answers to longer ones.
  const shortestFirst = [...turns].sort((a, b) => a.content.length - b.content.length);
  for (const [i, turn] of shortestFirst.entries()) {
    const limit = Math.min(8000, Math.floor(budget / (turns.length - i)));
    if (turn.content.length > limit) {
      const left = Math.floor(limit / 2);
      turn.content = turn.content.slice(0, left) + '…' + turn.content.slice(left + 1 - limit);
    }
    budget -= turn.content.length;
  }
  const parts = [text];
  if (turns.length) parts.push('Recent voice conversation (background)\n' + JSON.stringify(turns));
  const query = userQuery?.trim() || text;
  const excerpt = query.length <= 1000 ? query : query.slice(0, 500) + '…' + query.slice(-499);
  const label = userQuery
    ? 'Current user question in their own words (possibly partial)'
    : 'Current request';
  const explicit =
    query.match(
      /(?:^|[.!?;,，。！？；\n])\s*(?:请你?|麻烦你?)?((?:用|以)[\u3400-\u9fff]{1,10}?(?:语|文|话)\s*(?:回答|回复|作答))/u
    ) ??
    query.match(
      /(?:^|[.!?;,，。！？；\n])\s*(?:please\s+)?((?:answer|respond|reply)\s+(?:only\s+)?in\s+(?:(?:simplified|traditional|brazilian|european)\s+)?[a-z]+)/i
    );
  let hint = '';
  if (explicit) {
    hint =
      'Follow this explicit reply instruction from the user: ' +
      JSON.stringify(explicit[1]) +
      '.\n';
  } else if (queryLanguage) {
    hint = `Detected question language: ${queryLanguage}. Use ${queryLanguage} for an ordinary answer. A requested translation or output language takes priority.\n`;
  }
  parts.push(
    'Reply to the person who asked the question below. The task above is a handoff that may have been translated. ' +
      'Choose the language from the grammar of their question below, and honor any explicit request for a different output language. ' +
      'Use that language throughout your response, including when summarizing sources.\n' +
      hint +
      label +
      ':\n' +
      JSON.stringify(excerpt)
  );
  return parts.join('\n\n');
}

const LOCK = Symbol.for('livecode.microphone-owner');

type LockStore = Record<symbol, symbol | undefined>;

/** Another voice session in this process holds the microphone. */
export class MicrophoneBusyError extends Error {
  /** What a status bar says about it. */
  static readonly REASON = 'microphone is held by another LiveCode session';

  constructor() {
    super('Microphone already in use');
    this.name = 'MicrophoneBusyError';
  }
}

/** One voice session per process holds the microphone, whichever host started it. */
export const microphoneLock = {
  acquire(owner: symbol): void {
    const store = globalThis as unknown as LockStore;
    if (store[LOCK] && store[LOCK] !== owner) throw new MicrophoneBusyError();
    store[LOCK] = owner;
  },
  release(owner: symbol): void {
    const store = globalThis as unknown as LockStore;
    if (store[LOCK] === owner) store[LOCK] = undefined;
  },
};

/**
 * How long to wait before trying a failed start once more, or undefined when
 * a retry would not help. Frontends mark transient failures with
 * `retryAfterMs`; a refused login or a missing key carries none.
 */
export function startRetryDelay(error: unknown): number | undefined {
  const delay = (error as {retryAfterMs?: unknown} | null)?.retryAfterMs;
  return typeof delay === 'number' && Number.isFinite(delay) && delay >= 0 ? delay : undefined;
}

/** An error a host may retry after `retryAfterMs`. */
export function transientError(message: string, retryAfterMs: number, cause?: unknown): Error {
  return Object.assign(new Error(message, cause === undefined ? undefined : {cause}), {
    retryAfterMs,
  });
}

/**
 * A failure as one line. It is whole, since the fix is often at its end; a status bar
 * shortens it to its own width.
 */
export function failureReason(error: unknown): string {
  if (error instanceof MicrophoneBusyError) return MicrophoneBusyError.REASON;
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\s+/g, ' ').trim() || 'unknown error';
}
