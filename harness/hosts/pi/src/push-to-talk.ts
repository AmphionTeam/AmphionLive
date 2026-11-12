import {isKeyRelease, isKeyRepeat, matchesKey, parseKey, type KeyId} from '@earendil-works/pi-tui';
import type {TalkGesture} from '@amphionlive/core';

export type KeyEvent = 'press' | 'repeat' | 'release';

// With release events, a press shorter than this is a tap.
const TAP_MS = 500;
// Without them, a key that starts no auto-repeat by now was tapped. Windows
// allows a repeat delay of up to 1 s.
const REPEAT_WAIT_MS = 1100;
// Without release events, the key is up once its auto-repeat stops for this
// many repeat intervals, but never sooner than the minimum gap.
const RELEASE_GAP_INTERVALS = 4;
const MIN_RELEASE_GAP_MS = 200;
const DEFAULT_REPEAT_MS = 50;
// A key held this long is let go, in case its release was never seen.
const MAX_HOLD_MS = 60_000;

/**
 * The key one piece of raw terminal input presses, named as a key id, or
 * undefined for a release, a repeat, or input that names no key.
 */
export function pressedKey(data: string): string | undefined {
  if (isKeyRelease(data) || isKeyRepeat(data)) return undefined;
  const plain = data.startsWith('\x1b[') ? `\x1b${withoutEventType(data.slice(1))}` : data;
  return parseKey(plain);
}

/**
 * Reads one event of `key` from raw terminal input, or `undefined` for other
 * input. Terminals without the Kitty keyboard protocol only ever report presses.
 */
export function talkKeyEvent(data: string, key: KeyId): KeyEvent | undefined {
  const event: KeyEvent = isKeyRelease(data) ? 'release' : isKeyRepeat(data) ? 'repeat' : 'press';
  const plain = data.startsWith('\x1b[') ? `\x1b${withoutEventType(data.slice(1))}` : data;
  return matchesKey(plain, key) ? event : undefined;
}

/**
 * Kitty puts the event type in a CSI sequence's modifier field
 * (`[19;1:3~`), which key matching does not expect; "no modifiers" then
 * drops out entirely. `sequence` starts after the ESC.
 */
function withoutEventType(sequence: string): string {
  return sequence.replace(/^(\[[\d:]*);(\d+):[123]/, (_match, head: string, mods: string) =>
    mods === '1' ? head : `${head};${mods}`
  );
}

type KeyState = 'up' | 'pending' | 'held' | 'stuck';

/**
 * Turns talk-key events into gestures: `down` on the first event, then `up`
 * after a hold or `tap` after a short press. When the terminal reports
 * releases they are used; otherwise a hold is the key's auto-repeat, and the
 * key is up when the repeat stops.
 */
export class TalkKey {
  private state: KeyState = 'up';
  private downAt = 0;
  private lastAt = 0;
  private repeatMs: number | undefined;
  private timer: NodeJS.Timeout | undefined;
  private holdTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly emit: (gesture: TalkGesture) => void,
    /** Whether the terminal reports key releases right now. */
    private readonly releases: () => boolean
  ) {}

  input(event: KeyEvent): void {
    const now = Date.now();
    if (this.releases()) {
      this.exact(event, now);
    } else {
      this.repeated(now);
    }
  }

  /** Forgets the key without emitting a gesture. */
  dispose(): void {
    this.clearTimers();
    this.state = 'up';
  }

  private exact(event: KeyEvent, now: number): void {
    if (event === 'release') {
      const state = this.state;
      this.dispose();
      if (state === 'pending' || state === 'held') {
        this.emit(now - this.downAt < TAP_MS ? 'tap' : 'up');
      }
      return;
    }
    // A fresh press while down means the previous release was lost.
    if (event === 'press' && this.state !== 'up') this.lose();
    if (this.state === 'up') this.press(now);
  }

  private repeated(now: number): void {
    if (this.state === 'up') {
      this.press(now);
      this.wait(REPEAT_WAIT_MS, () => {
        this.dispose();
        this.emit('tap');
      });
      return;
    }
    if (this.state === 'held') this.repeatMs = now - this.lastAt;
    if (this.state === 'pending') this.state = 'held';
    this.lastAt = now;
    this.wait(this.releaseGap(), () => this.lose());
  }

  /** The key is up without a reported release; a stuck key just resets. */
  private lose(): void {
    const state = this.state;
    this.dispose();
    if (state === 'pending' || state === 'held') this.emit('up');
  }

  private releaseGap(): number {
    return Math.max(
      MIN_RELEASE_GAP_MS,
      RELEASE_GAP_INTERVALS * (this.repeatMs ?? DEFAULT_REPEAT_MS)
    );
  }

  private press(now: number): void {
    this.state = 'pending';
    this.downAt = now;
    this.lastAt = now;
    this.repeatMs = undefined;
    this.emit('down');
    this.holdTimer = setTimeout(() => {
      // Perhaps still held: ignore the key until it is next seen up.
      this.state = 'stuck';
      this.emit('up');
      if (!this.releases()) this.wait(this.releaseGap(), () => this.dispose());
    }, MAX_HOLD_MS);
    this.holdTimer.unref();
  }

  private wait(ms: number, then: () => void): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(then, ms);
    this.timer.unref();
  }

  private clearTimers(): void {
    clearTimeout(this.timer);
    clearTimeout(this.holdTimer);
  }
}
