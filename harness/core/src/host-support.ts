/**
 * Small pieces every host adapter needs before a voice session is loaded. This
 * module imports nothing, so a host can use it while it starts.
 */

import type {Submission} from './types.js';

/** Text-only host APIs carry the recent voice turns as quoted background to the current request. */
export function submissionPrompt({text, context}: Submission): string {
  if (!context?.length) return text;
  const turns = context.slice(-12).map(({role, content}) => ({
    role,
    content: content.slice(-1000),
  }));
  return `Recent voice conversation (background)\n${JSON.stringify(turns)}\n\nCurrent request\n${text}`;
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
