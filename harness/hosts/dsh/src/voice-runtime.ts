/**
 * The controller-owned voice runtime: the single source of realtime state
 * (lifecycle, status, caption, approval, durable-publish failure), the durable
 * /live-note confirmation stream, and bounded per-watcher frame queues with
 * resync instead of silent loss. One instance lives for the plugin runtime;
 * its hostEpoch identifies it on the wire.
 */
import {amphionLiveEnv} from '@amphionlive/core/local-config';
import {randomUUID} from 'node:crypto';
import type {Context} from '@deepseek-ai/cordis';
import type {ApprovalView, LiveStatus, TalkMode} from '@amphionlive/core';
import {decodeAmphionLiveNote, LIVE_NOTE_COMMAND} from './notes.js';
import type {DshAnyEvent, DshSession} from './dsh-types.js';
import {foldAmphionLiveHistory, VISIBLE_NOTE_KINDS} from './voice-history.js';
import {
  AMPHIONLIVE_HISTORY_DEFAULT_LIMIT,
  AMPHIONLIVE_RECORD_MAX_BYTES,
  parseAmphionLiveNote,
} from './voice-protocol.js';
import type {
  AmphionLiveNoteRecord,
  AmphionLiveUiMode,
  AmphionLiveVoiceFrame,
  AmphionLiveVoiceLifecycle,
  AmphionLiveVoiceView,
} from './voice-protocol.js';

/** Per-watcher durable-note queue: 128 records or 512KiB serialized, then resync. */
const MAX_QUEUED_NOTES = 128;
const MAX_QUEUED_NOTE_BYTES = 512 * 1024;
/** The wire caption keeps at most the newest tail of an overlong update. */
const MAX_CAPTION_CHARS = 16 * 1024;
/** Live approval fields stay bounded so the live frame always validates. */
const MAX_APPROVAL_FIELD_CHARS = 2048;
const MAX_STATUS_REASON_CHARS = 1024;

interface RuntimeState {
  activeSessionId: string | null;
  voiceSessionId: string | null;
  lifecycle: AmphionLiveVoiceLifecycle;
  readsText: boolean;
  status: LiveStatus | null;
  working: boolean;
  caption: {role: 'user' | 'assistant'; text: string; truncated?: boolean} | null;
  approval: ApprovalView | null;
  historyFailed: boolean;
}

const OFF_STATE: RuntimeState = {
  activeSessionId: null,
  voiceSessionId: null,
  lifecycle: 'off',
  readsText: false,
  status: null,
  working: false,
  caption: null,
  approval: null,
  historyFailed: false,
};

interface QueuedFrame {
  readonly frame: AmphionLiveVoiceFrame;
  /** Serialized size of a note record; zero for every other frame kind. */
  readonly noteBytes: number;
}

interface Watcher {
  readonly sessionId: string;
  pending: QueuedFrame[];
  pendingNoteBytes: number;
  pendingNoteCount: number;
  resyncPending: boolean;
  waiter: (() => void) | null;
  closed: boolean;
}

function utf8Bytes(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

function clampText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function clampApproval(approval: ApprovalView): ApprovalView {
  return {
    ...approval,
    title: clampText(approval.title, MAX_APPROVAL_FIELD_CHARS),
    summary: clampText(approval.summary, MAX_APPROVAL_FIELD_CHARS),
    riskCategory: clampText(approval.riskCategory, MAX_APPROVAL_FIELD_CHARS),
    approveWord: clampText(approval.approveWord, MAX_APPROVAL_FIELD_CHARS),
    denyWord: clampText(approval.denyWord, MAX_APPROVAL_FIELD_CHARS),
  };
}

function clampStatus(status: LiveStatus): LiveStatus {
  if (status.reason === undefined || status.reason.length <= MAX_STATUS_REASON_CHARS) {
    return status;
  }
  return {...status, reason: clampText(status.reason, MAX_STATUS_REASON_CHARS)};
}

/** Confirmed durable notes are folded identically in cold pages and live frames. */
function confirmRecord(
  event: DshAnyEvent,
  name: string | undefined
): AmphionLiveNoteRecord | undefined {
  const data = event.data as {commandId?: string; kind?: string; text?: string};
  if (name !== LIVE_NOTE_COMMAND || data.commandId === undefined) return undefined;
  const time = (event as {time?: number; ts?: number}).time ?? (event as {ts?: number}).ts ?? 0;
  if (data.kind !== 'success') {
    return {commandId: data.commandId, seq: event.seq, time, warning: 'failed'};
  }
  const loose = decodeAmphionLiveNote(data.text);
  const note = loose === undefined ? undefined : parseAmphionLiveNote(loose);
  if (note === undefined) {
    return {commandId: data.commandId, seq: event.seq, time, warning: 'unreadable'};
  }
  if (!VISIBLE_NOTE_KINDS.has(note.kind)) return undefined;
  return {commandId: data.commandId, seq: event.seq, time, note};
}

/**
 * The oversize placeholder matches the cold-history warning shape: one live
 * record never exceeds the record budget and never forces an endless resync.
 */
function boundedRecord(record: AmphionLiveNoteRecord): {
  record: AmphionLiveNoteRecord;
  bytes: number;
} {
  let bytes = utf8Bytes(JSON.stringify(record));
  if (bytes <= AMPHIONLIVE_RECORD_MAX_BYTES) return {record, bytes};
  const placeholder: AmphionLiveNoteRecord = {
    commandId: record.commandId,
    seq: record.seq,
    time: record.time,
    warning: 'oversize',
    bytes,
  };
  bytes = utf8Bytes(JSON.stringify(placeholder));
  return {record: placeholder, bytes};
}

export class AmphionLiveVoiceRuntime {
  readonly hostEpoch = randomUUID();
  private revision = 0;
  private state: RuntimeState = {...OFF_STATE};
  private uiMode: AmphionLiveUiMode = 'pet';
  private externalSurface = false;
  private petHidden = false;
  private desktopConnected = false;
  private talkMode: TalkMode = 'open';
  private textEnabled = true;
  readonly pttKey: string;
  controlGeneration = 0;
  private lastSessionId: string | null = null;
  private readonly watchers = new Set<Watcher>();
  private readonly watchersBySession = new Map<string, Set<Watcher>>();
  /** In-flight /live-note commandIds per session; a done confirms exactly once. */
  private readonly pendingRuns = new Map<string, Set<string>>();
  private readonly disposeListener: () => void;
  private disposed = false;

  constructor(ctx: Context) {
    this.pttKey = pttKeyFromEnv(amphionLiveEnv('AMPHIONLIVE_PTT_KEY'));
    this.disposeListener = ctx.on('session/event', (session, event) =>
      this.onSessionEvent(session, event)
    );
  }

  /** Marks a start attempt: connecting owned by `sessionId`, returns its voice session id. */
  begin(sessionId: string): string {
    // Publish ownership and the new generation together: an off→off frame would
    // make the client mistake its own startup for an unrelated invalidation.
    this.controlGeneration += 1;
    const voiceSessionId = `voice-${randomUUID()}`;
    this.state = {
      ...OFF_STATE,
      lifecycle: 'connecting',
      activeSessionId: sessionId,
      voiceSessionId,
      status: {state: 'connecting'},
    };
    this.lastSessionId = null;
    // A hidden pet comes back for the voice it presents.
    this.petHidden = false;
    this.bump();
    return voiceSessionId;
  }

  /** The confirmed start: voice is on; an already-published status wins over the default. */
  live(voiceSessionId: string, readsText = false): void {
    if (!this.owned(voiceSessionId) || this.state.lifecycle !== 'connecting') return;
    const status = this.state.status;
    this.state = {
      ...this.state,
      lifecycle: 'on',
      readsText,
      status: status === null || status.state === 'connecting' ? {state: 'listening'} : status,
    };
    this.bump();
  }

  stopping(voiceSessionId: string): void {
    if (!this.owned(voiceSessionId)) return;
    if (this.state.lifecycle === 'off') return;
    this.state = {...this.state, lifecycle: 'stopping', status: {state: 'stopping'}};
    this.bump();
  }

  /**
   * Full stop: releases ownership and clears the volatile face. An unavailable
   * reason survives as the last status; a normal end reports an explicit
   * ended state, and a durable-publish failure stays visible to the owner.
   */
  end(voiceSessionId: string): void {
    if (!this.owned(voiceSessionId)) return;
    this.lastSessionId = this.state.activeSessionId;
    const status =
      this.state.status?.state === 'unavailable'
        ? this.state.status
        : ({state: 'ended'} as LiveStatus);
    this.state = {
      ...OFF_STATE,
      status,
      historyFailed: this.state.historyFailed,
    };
    this.bump();
  }

  /** A failed start converges to off with its reason visible to the owning session. */
  fail(voiceSessionId: string, reason: string): void {
    if (!this.owned(voiceSessionId)) return;
    this.lastSessionId = this.state.activeSessionId;
    this.state = {
      ...OFF_STATE,
      status: {state: 'unavailable', reason: clampText(reason, MAX_STATUS_REASON_CHARS)},
      historyFailed: this.state.historyFailed,
    };
    this.bump();
  }

  /** Every actual status reaches the live view; quiet filtering is a durable concern only. */
  setStatus(voiceSessionId: string, status: LiveStatus): void {
    if (!this.owned(voiceSessionId)) return;
    this.state = {
      ...this.state,
      status: clampStatus(status),
      working: status.working === true,
    };
    this.bump();
  }

  setCaption(
    voiceSessionId: string,
    caption: {role: 'user' | 'assistant'; text: string} | null
  ): void {
    if (!this.owned(voiceSessionId)) return;
    const bounded =
      caption !== null && caption.text.length > MAX_CAPTION_CHARS
        ? {
            role: caption.role,
            text: `…${caption.text.slice(caption.text.length - (MAX_CAPTION_CHARS - 1))}`,
            truncated: true,
          }
        : caption;
    this.state = {...this.state, caption: bounded};
    this.bump();
  }

  setApproval(voiceSessionId: string, approval: ApprovalView | null): void {
    if (!this.owned(voiceSessionId)) return;
    this.state = {...this.state, approval: approval === null ? null : clampApproval(approval)};
    this.bump();
  }

  /** A durable publish failed; the view says so instead of implying persistence. */
  setHistoryFailed(voiceSessionId: string): void {
    if (!this.owned(voiceSessionId) || this.state.historyFailed) return;
    this.state = {...this.state, historyFailed: true};
    this.bump();
  }

  setTalkMode(mode: TalkMode): void {
    this.talkMode = mode;
    this.bump();
  }

  invalidateControls(): number {
    this.controlGeneration += 1;
    this.bump();
    return this.controlGeneration;
  }

  get typedInput(): boolean {
    return this.textEnabled;
  }

  setTypedInput(enabled: boolean): void {
    if (this.textEnabled === enabled) return;
    this.textEnabled = enabled;
    this.bump();
  }

  setDesktopConnected(connected: boolean): void {
    if (this.disposed || connected === this.desktopConnected) return;
    this.desktopConnected = connected;
    this.bump();
  }

  setExternalSurface(enabled: boolean): void {
    if (this.externalSurface === enabled) return;
    this.externalSurface = enabled;
    this.bump();
  }

  getUiMode(): AmphionLiveUiMode {
    return this.uiMode;
  }

  /** Hides the pet until it is shown again or voice starts; the host keeps it across pet restarts. */
  setPetHidden(hidden: boolean): void {
    if (this.disposed || this.petHidden === hidden) return;
    this.petHidden = hidden;
    this.bump();
  }

  setUiMode(mode: AmphionLiveUiMode): void {
    if (this.disposed || this.uiMode === mode) return;
    this.uiMode = mode;
    this.bump();
  }

  private owned(voiceSessionId: string): boolean {
    return !this.disposed && this.state.voiceSessionId === voiceSessionId;
  }

  private bump(): void {
    this.revision += 1;
    for (const watcher of this.watchers) {
      this.pushFrame(watcher, {
        type: 'live',
        schemaVersion: 1,
        hostEpoch: this.hostEpoch,
        revision: this.revision,
        view: this.viewFor(watcher.sessionId),
      });
    }
  }

  /**
   * The per-watcher view: the session that owns the running voice sees the full
   * state; every other session sees only lifecycle and owner identity — never
   * its captions, exchanges, or approval content.
   */
  viewFor(selectedSessionId: string): AmphionLiveVoiceView {
    const state = this.state;
    const privateFace =
      state.activeSessionId !== null
        ? state.activeSessionId === selectedSessionId
        : this.lastSessionId === selectedSessionId;
    return {
      selectedSessionId,
      activeSessionId: state.activeSessionId,
      voiceSessionId: state.voiceSessionId,
      lifecycle: state.lifecycle,
      ...(privateFace && state.lifecycle === 'on' && state.readsText && this.textEnabled
        ? {acceptsText: true}
        : {}),
      status: privateFace ? state.status : null,
      talkMode: this.talkMode,
      pttKey: this.pttKey,
      controlGeneration: this.controlGeneration,
      working: privateFace ? state.working : false,
      caption: privateFace ? state.caption : null,
      approval: privateFace ? state.approval : null,
      historyFailed: privateFace ? state.historyFailed : false,
      uiMode: this.uiMode,
      externalSurface: this.externalSurface,
      desktopConnected: this.desktopConnected,
      petHidden: this.petHidden,
    };
  }

  private runsFor(sessionId: string, create = false): Set<string> | undefined {
    let set = this.pendingRuns.get(sessionId);
    if (set === undefined && create) {
      set = new Set();
      this.pendingRuns.set(sessionId, set);
    }
    return set;
  }

  /**
   * Rebuilds the in-flight /live-note set for a session from its durable
   * prefix: a run whose done already landed is settled, every later done
   * pairs against a seeded commandId exactly once.
   */
  private seedPendingRuns(sessionId: string, events: readonly DshAnyEvent[]): void {
    const open = new Set<string>();
    for (const event of events) {
      const data = event.data as {commandId?: string; name?: string};
      if (data.commandId === undefined) continue;
      if (event.type === 'command/run' && data.name === LIVE_NOTE_COMMAND) {
        open.add(data.commandId);
      } else if (event.type === 'command/done') {
        open.delete(data.commandId);
      }
    }
    const runs = this.runsFor(sessionId, true)!;
    for (const commandId of open) runs.add(commandId);
  }

  private onSessionEvent(session: DshSession, event: DshAnyEvent): void {
    const watchers = this.watchersBySession.get(session.id);
    if (event.type === 'command/run') {
      const data = event.data as {commandId?: string; name?: string};
      if (data.commandId === undefined || data.name !== LIVE_NOTE_COMMAND) return;
      this.runsFor(session.id, watchers !== undefined && watchers.size > 0)?.add(data.commandId);
      return;
    }
    if (event.type !== 'command/done') return;
    const data = event.data as {commandId?: string};
    if (data.commandId === undefined) return;
    const known = this.pendingRuns.get(session.id)?.delete(data.commandId) === true;
    if (!known) return;
    if (watchers === undefined || watchers.size === 0) return;
    const record = confirmRecord(event, LIVE_NOTE_COMMAND);
    if (record === undefined) return;
    for (const watcher of watchers) {
      this.pushNote(watcher, record);
    }
  }

  private pushFrame(watcher: Watcher, frame: AmphionLiveVoiceFrame): void {
    if (watcher.closed) return;
    if (frame.type === 'live') {
      const index = watcher.pending.findIndex(pending => pending.frame.type === 'live');
      if (index >= 0) watcher.pending[index] = {frame, noteBytes: 0};
      else watcher.pending.push({frame, noteBytes: 0});
    } else {
      watcher.pending.push({frame, noteBytes: 0});
    }
    watcher.waiter?.();
  }

  private pushNote(watcher: Watcher, record: AmphionLiveNoteRecord): void {
    if (watcher.closed || watcher.resyncPending) return;
    const bounded = boundedRecord(record);
    watcher.pendingNoteBytes += bounded.bytes;
    watcher.pendingNoteCount += 1;
    if (
      watcher.pendingNoteCount > MAX_QUEUED_NOTES ||
      watcher.pendingNoteBytes > MAX_QUEUED_NOTE_BYTES
    ) {
      watcher.pending = watcher.pending.filter(entry => entry.frame.type !== 'note');
      watcher.pendingNoteBytes = 0;
      watcher.pendingNoteCount = 0;
      watcher.resyncPending = true;
      this.pushFrame(watcher, {
        type: 'resync',
        schemaVersion: 1,
        hostEpoch: this.hostEpoch,
      });
      return;
    }
    watcher.pending.push({
      frame: {
        type: 'note',
        schemaVersion: 1,
        hostEpoch: this.hostEpoch,
        record: bounded.record,
      },
      noteBytes: bounded.bytes,
    });
    watcher.waiter?.();
  }

  /**
   * One watcher: registers before the snapshot so events racing the open queue
   * into its mailbox and dedupe against the watermark; abort ends the stream.
   */
  watch(session: DshSession, signal: AbortSignal): AsyncIterable<AmphionLiveVoiceFrame> {
    const watcher: Watcher = {
      sessionId: session.id,
      pending: [],
      pendingNoteBytes: 0,
      pendingNoteCount: 0,
      resyncPending: false,
      waiter: null,
      closed: false,
    };
    this.watchers.add(watcher);
    let bySession = this.watchersBySession.get(session.id);
    if (bySession === undefined) this.watchersBySession.set(session.id, (bySession = new Set()));
    bySession.add(watcher);
    const events = session.snapshotEvents();
    const throughSeq = events.length === 0 ? -1 : events[events.length - 1].seq;
    this.seedPendingRuns(session.id, events);
    watcher.pending = watcher.pending.filter(
      entry => entry.frame.type !== 'note' || entry.frame.record.seq > throughSeq
    );
    watcher.pendingNoteBytes = watcher.pending.reduce((sum, entry) => sum + entry.noteBytes, 0);
    watcher.pendingNoteCount = watcher.pending.reduce(
      (sum, entry) => sum + (entry.frame.type === 'note' ? 1 : 0),
      0
    );
    const snapshot: AmphionLiveVoiceFrame = {
      type: 'snapshot',
      schemaVersion: 1,
      hostEpoch: this.hostEpoch,
      revision: this.revision,
      view: this.viewFor(session.id),
      throughSeq,
      history: foldAmphionLiveHistory(events, {
        limit: AMPHIONLIVE_HISTORY_DEFAULT_LIMIT,
        throughSeq,
      }),
    };
    watcher.pending.unshift({frame: snapshot, noteBytes: 0});
    const take = () => this.take(watcher, signal);
    const remove = () => this.removeWatcher(watcher);
    return (async function* () {
      try {
        for (;;) {
          const frame = await take();
          if (frame === undefined) return;
          yield frame;
        }
      } finally {
        remove();
      }
    })();
  }

  private take(watcher: Watcher, signal: AbortSignal): Promise<AmphionLiveVoiceFrame | undefined> {
    if (watcher.pending.length > 0) return Promise.resolve(this.dequeue(watcher));
    if (watcher.closed || signal.aborted) return Promise.resolve(undefined);
    return new Promise(resolve => {
      const onAbort = () => {
        watcher.waiter = null;
        resolve(undefined);
      };
      watcher.waiter = () => {
        signal.removeEventListener('abort', onAbort);
        watcher.waiter = null;
        resolve(watcher.pending.length > 0 ? this.dequeue(watcher) : undefined);
      };
      signal.addEventListener('abort', onAbort, {once: true});
    });
  }

  private dequeue(watcher: Watcher): AmphionLiveVoiceFrame {
    const entry = watcher.pending.shift()!;
    if (entry.frame.type === 'note') {
      watcher.pendingNoteBytes = Math.max(0, watcher.pendingNoteBytes - entry.noteBytes);
      watcher.pendingNoteCount = Math.max(0, watcher.pendingNoteCount - 1);
    }
    return entry.frame;
  }

  private removeWatcher(watcher: Watcher): void {
    watcher.closed = true;
    this.watchers.delete(watcher);
    const set = this.watchersBySession.get(watcher.sessionId);
    set?.delete(watcher);
    if (set?.size === 0) {
      this.watchersBySession.delete(watcher.sessionId);
      this.pendingRuns.delete(watcher.sessionId);
    }
    watcher.waiter?.();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disposeListener();
    for (const watcher of [...this.watchers]) this.removeWatcher(watcher);
  }
}

/**
 * The talk key: a function key F1–F12, in any case ("f9" as Pi writes it). Anything
 * else keeps F8 with a warning, so a key meant for another host never unloads AmphionLive.
 */
export function pttKeyFromEnv(value: string | undefined): string {
  if (value === undefined) return 'F8';
  const key = value.trim().toUpperCase();
  if (/^F(?:[1-9]|1[0-2])$/.test(key)) return key;
  console.warn(
    `[amphionlive] AMPHIONLIVE_PTT_KEY=${JSON.stringify(value)} is not a function key F1–F12; using F8.`
  );
  return 'F8';
}
