/** Cold history fold: scans a session's durable events once and projects the confirmed /live-note command results into pages. */
import type {DshAnyEvent} from './dsh-types.js';
import {decodeAmphionLiveNote, LIVE_NOTE_COMMAND} from './notes.js';
import {
  AMPHIONLIVE_HISTORY_DEFAULT_LIMIT,
  AMPHIONLIVE_HISTORY_MAX_LIMIT,
  AMPHIONLIVE_PAGE_MAX_BYTES,
  AMPHIONLIVE_RECORD_MAX_BYTES,
  parseAmphionLiveNote,
} from './voice-protocol.js';
import type {
  AmphionLiveHistoryPage,
  AmphionLiveHistoryRequest,
  AmphionLiveNoteRecord,
} from './voice-protocol.js';

interface CommandDone {
  readonly kind?: string;
  readonly text?: string;
}

/**
 * Note kinds that appear on the client timeline. Status transitions live in the
 * realtime view and transcripts are durable-only payloads; neither renders as a
 * history row or counts toward a page.
 */
export const VISIBLE_NOTE_KINDS = new Set(['exchange', 'mark', 'notice', 'approval']);

/** Note events written before the /live-note path: only ignorable log rows fold. */
const LEGACY_NOTE_PREFIX = 'livecode/';
const LEGACY_PLUGIN_PREFIX = 'plugin:livecode/';

function eventTime(event: DshAnyEvent): number {
  const record = event as {time?: number; ts?: number};
  return record.time ?? record.ts ?? 0;
}

function utf8Bytes(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

function oversizedRecord(record: AmphionLiveNoteRecord, bytes: number): AmphionLiveNoteRecord {
  return {
    commandId: record.commandId,
    seq: record.seq,
    time: record.time,
    warning: 'oversize',
    bytes,
  };
}

function warnedRecord(
  event: DshAnyEvent,
  commandId: string,
  warning: 'unreadable' | 'failed'
): AmphionLiveNoteRecord {
  return {commandId, seq: event.seq, time: eventTime(event), warning};
}

/**
 * Reads the visible note carried by one confirmed /live-note result. Anything
 * unparseable surfaces as an unreadable warning entry, never a guessed payload.
 */
function noteFromDone(event: DshAnyEvent, data: CommandDone): AmphionLiveNoteRecord | undefined {
  const commandId = data as {commandId?: string};
  const id = commandId.commandId ?? '';
  if (data.kind !== 'success') return warnedRecord(event, id, 'failed');
  const note = decodeAmphionLiveNote(data.text);
  if (note === undefined) return warnedRecord(event, id, 'unreadable');
  if (!VISIBLE_NOTE_KINDS.has(note.kind)) return undefined;
  const strict = parseAmphionLiveNote(note);
  if (strict === undefined) return warnedRecord(event, id, 'unreadable');
  return {commandId: id, seq: event.seq, time: eventTime(event), note: strict};
}

function legacyNoteRecord(
  event: DshAnyEvent,
  kind: string,
  payload: unknown
): AmphionLiveNoteRecord | undefined {
  if (!VISIBLE_NOTE_KINDS.has(kind)) return undefined;
  const note = parseAmphionLiveNote({kind, data: payload});
  if (note === undefined) {
    return {
      commandId: `legacy-${event.seq}`,
      seq: event.seq,
      time: eventTime(event),
      warning: 'unreadable',
    };
  }
  return {commandId: `legacy-${event.seq}`, seq: event.seq, time: eventTime(event), note};
}

/**
 * Legacy notes are read, never rewritten: the repaired `plugin:livecode/<kind>`
 * events fold directly; the original `livecode/<kind>` and bare `plugin:livecode`
 * rows fold only when the durable event is marked ignorable.
 */
function legacyRecord(event: DshAnyEvent): AmphionLiveNoteRecord | undefined {
  const ignorable = (event as {ignorable?: boolean}).ignorable === true;
  if (event.type.startsWith(LEGACY_PLUGIN_PREFIX)) {
    return legacyNoteRecord(event, event.type.slice(LEGACY_PLUGIN_PREFIX.length), event.data);
  }
  if (event.type.startsWith(LEGACY_NOTE_PREFIX)) {
    if (!ignorable) return undefined;
    return legacyNoteRecord(event, event.type.slice(LEGACY_NOTE_PREFIX.length), event.data);
  }
  if (event.type === 'plugin:livecode') {
    if (!ignorable) return undefined;
    const data = event.data as {kind?: string; data?: unknown};
    return legacyNoteRecord(event, data?.kind ?? '', data?.data);
  }
  return undefined;
}

/** The exact serialized size of one page as it goes on the wire. */
function pageBytes(
  records: readonly AmphionLiveNoteRecord[],
  throughSeq: number,
  beforeSeq: number | undefined,
  complete: boolean
): number {
  return utf8Bytes(
    JSON.stringify({
      records,
      throughSeq,
      ...(beforeSeq !== undefined ? {beforeSeq} : {}),
      complete,
    })
  );
}

/**
 * Pairs command/run names with command/done results by commandId and keeps the
 * success payloads of /live-note only, in ascending seq order. Events newer
 * than `throughSeq` (exclusive watermark beyond which the caller already has
 * live coverage) and at or after `beforeSeq` (exclusive paging cursor) are
 * skipped. Empty history reports throughSeq -1 — never the last page's seq.
 */
export function foldAmphionLiveHistory(
  events: readonly DshAnyEvent[],
  request: AmphionLiveHistoryRequest
): AmphionLiveHistoryPage {
  const limit = Math.min(
    Math.max(Math.trunc(request.limit ?? AMPHIONLIVE_HISTORY_DEFAULT_LIMIT), 1),
    AMPHIONLIVE_HISTORY_MAX_LIMIT
  );
  const through =
    request.throughSeq !== undefined
      ? request.throughSeq
      : events.length === 0
        ? -1
        : events[events.length - 1].seq;
  if (through === -1 || events.length === 0) {
    return {records: [], throughSeq: through === -1 ? -1 : through, complete: true};
  }
  const names = new Map<string, string | undefined>();
  const candidates: AmphionLiveNoteRecord[] = [];
  for (const event of events) {
    if (event.seq > through) break;
    if (request.beforeSeq !== undefined && event.seq >= request.beforeSeq) continue;
    if (event.type === 'command/run') {
      const data = event.data as {commandId?: string; name?: string};
      if (data.commandId !== undefined) names.set(data.commandId, data.name);
      continue;
    }
    if (event.type === 'command/done') {
      const data = event.data as {commandId?: string} & CommandDone;
      if (data.commandId === undefined) continue;
      const name = names.get(data.commandId);
      names.delete(data.commandId);
      if (name !== LIVE_NOTE_COMMAND) continue;
      const record = noteFromDone(event, data);
      if (record !== undefined) candidates.push(record);
      continue;
    }
    const legacy = legacyRecord(event);
    if (legacy !== undefined) candidates.push(legacy);
  }
  const page: AmphionLiveNoteRecord[] = [];
  let exhausted = candidates.length;
  for (let index = candidates.length - 1; index >= 0 && page.length < limit; index--) {
    let record = candidates[index];
    let bytes = utf8Bytes(JSON.stringify(record));
    if (bytes > AMPHIONLIVE_RECORD_MAX_BYTES) {
      record = oversizedRecord(record, bytes);
      bytes = utf8Bytes(JSON.stringify(record));
    }
    const projected = pageBytes([record, ...page], through, record.seq, false);
    if (projected > AMPHIONLIVE_PAGE_MAX_BYTES && page.length > 0) break;
    if (projected > AMPHIONLIVE_PAGE_MAX_BYTES) {
      record = oversizedRecord(record, Math.max(bytes, AMPHIONLIVE_PAGE_MAX_BYTES));
    }
    page.unshift(record);
    exhausted = index;
  }
  const complete = exhausted === 0;
  return {
    records: page,
    throughSeq: through,
    ...(page.length > 0 ? {beforeSeq: page[0].seq} : {}),
    complete,
  };
}
