import type {HostMessage, HostRequest} from './protocol.js';

/** The host's side of the wire to the Claude Code mod. */
export interface ModLink {
  /** Sends one message; it never fails the caller. */
  send(message: Exclude<HostMessage, {type: 'request'}>): void;
  /** Asks the mod for something only it can do; rejects on a failed reply or a timeout. */
  request<T>(request: HostRequest, timeoutMs?: number): Promise<T>;
}

/** Writes host messages as JSON lines and pairs request ids with their replies. */
export class LineLink implements ModLink {
  private sequence = 0;
  /** Lines waiting while the link is held, so nothing goes out before the ready line. */
  private held: string[] | undefined;
  private readonly pending = new Map<
    number,
    {resolve: (value: unknown) => void; reject: (error: Error) => void; timer?: NodeJS.Timeout}
  >();

  constructor(private readonly write: (line: string) => void) {}

  send(message: Exclude<HostMessage, {type: 'request'}>): void {
    this.writeMessage(message);
  }

  request<T>(request: HostRequest, timeoutMs?: number): Promise<T> {
    const id = ++this.sequence;
    return new Promise<T>((resolve, reject) => {
      const entry: {
        resolve: (value: unknown) => void;
        reject: (error: Error) => void;
        timer?: NodeJS.Timeout;
      } = {resolve: value => resolve(value as T), reject};
      if (timeoutMs !== undefined) {
        entry.timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`Claude Code did not answer ${request.kind} in time`));
        }, timeoutMs);
        entry.timer.unref?.();
      }
      this.pending.set(id, entry);
      this.writeMessage({type: 'request', id, request});
    });
  }

  /** The mod answered request `id`. */
  reply(id: number, ok: boolean, value: unknown, error?: string): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    if (ok) entry.resolve(value);
    else entry.reject(new Error(error ?? 'Claude Code could not do it'));
  }

  /** Keeps messages back until {@link release}; the ready line must be the first out. */
  hold(): void {
    this.held ??= [];
  }

  /** Lets messages out again, `first` ahead of the ones held back. */
  release(first?: HostMessage): void {
    const held = this.held;
    this.held = undefined;
    if (first) this.writeMessage(first);
    for (const line of held ?? []) this.writeLine(line);
  }

  /** Fails every open request, as when the mod went away. */
  close(reason: string): void {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
  }

  private writeMessage(message: HostMessage): void {
    const line = `${JSON.stringify(message)}\n`;
    if (this.held) this.held.push(line);
    else this.writeLine(line);
  }

  private writeLine(line: string): void {
    try {
      this.write(line);
    } catch {
      // The mod is gone; nothing is left to tell.
    }
  }
}
