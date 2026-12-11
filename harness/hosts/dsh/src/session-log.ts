/**
 * Writes a dsh session's own event log beside a dataset, in the JSONL shape
 * dsh's session export uses: a header line, then one line per event. It is the
 * agent's full trajectory: reasoning, intermediate messages, tool calls with
 * their raw payloads, and AmphionLive's notes and injected transcript.
 */
import {mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import type {DshAnyEvent, DshModelMessage, DshSession} from './dsh-types.js';

/** Detaches the exact log prefix so encoding cannot admit later agent work. */
export function freezeDshSession(session: DshSession, endedAt?: number): DshSession {
  const events = structuredClone([...session.snapshotEvents()]);
  const header = session.header ? structuredClone(session.header) : undefined;
  // Final log-only notes can land after the audio closes. Keep them, but a live
  // projection is valid for the cutoff only if no later model input changed it.
  const projectionCurrent =
    endedAt === undefined ||
    !events.some(
      event =>
        event.time !== undefined &&
        event.time > endedAt &&
        ('surfaceOp' in event ||
          [
            'system/message',
            'developer/message',
            'user/message',
            'assistant/message',
            'tool/result',
            'image/offload',
          ].includes(event.type))
    );
  const messages =
    projectionCurrent && session.deriveMessages
      ? structuredClone([...session.deriveMessages()])
      : undefined;
  const projected = new Map<number, DshModelMessage | null>();
  if (projectionCurrent && session.deriveEventMessage) {
    for (const event of events) {
      const message = session.deriveEventMessage(event);
      projected.set(event.seq, message ? structuredClone(message) : null);
    }
  }
  const nodes =
    projectionCurrent && session.surface ? structuredClone([...session.surface.nodes]) : undefined;
  return {
    id: session.id,
    ...(header ? {header} : {}),
    append: () => {
      throw new Error('A frozen export session is read-only');
    },
    snapshotEvents: () => events,
    ...(messages ? {deriveMessages: () => messages} : {}),
    ...(projected.size
      ? {deriveEventMessage: (event: DshAnyEvent) => projected.get(event.seq) ?? null}
      : {}),
    ...(nodes ? {surface: {nodes}} : {}),
  };
}

/** Writes the session's committed events to `path`; returns the events written. */
export function writeSessionLog(
  session: DshSession,
  path: string,
  events: readonly DshAnyEvent[] = session.snapshotEvents()
): readonly DshAnyEvent[] {
  const header = {type: 'session', ...(session.header ?? {}), id: session.id};
  const content = [header, ...events].map(line => JSON.stringify(line)).join('\n') + '\n';
  const directory = dirname(path);
  mkdirSync(directory, {recursive: true});
  const temporary = mkdtempSync(join(directory, '.amphionlive-session-'));
  try {
    const file = join(temporary, 'session.jsonl');
    writeFileSync(file, content, {mode: 0o600, flag: 'wx'});
    renameSync(file, path);
  } finally {
    rmSync(temporary, {recursive: true, force: true});
  }
  return events;
}

/**
 * The seq range of events stamped in `[fromMs, toMs)`, or undefined when none
 * fall inside it. Events without a time are left out of every range.
 */
export function seqRange(
  events: readonly DshAnyEvent[],
  fromMs: number,
  toMs: number
): {first_seq: number; last_seq: number} | undefined {
  let first: number | undefined;
  let last: number | undefined;
  for (const event of events) {
    if (event.time === undefined || event.time < fromMs || event.time >= toMs) continue;
    first ??= event.seq;
    last = event.seq;
  }
  return first === undefined || last === undefined ? undefined : {first_seq: first, last_seq: last};
}
