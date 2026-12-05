/**
 * AmphionLive voice notes: rows and state the host publishes into a session.
 *
 * External plugins must not append their own session event types: an unknown
 * non-ignorable type poisons the log for every later replay. AmphionLive instead
 * publishes through its own `/live-note` command — the `command/run` and
 * `command/done` lifecycle events are known log-only types, the note travels
 * as the result text, and the client renders it through the commandview slot
 * or folds it into the microphone button's state.
 */
import type {
  ApprovalView,
  ExchangeLine,
  ExchangeTiming,
  LiveStatus,
  SessionMark,
  TranscriptEntry,
} from '@amphionlive/core';
import type {DshAgent, DshCommandRuntime} from './dsh-types.js';

export const LIVE_NOTE_COMMAND = 'live-note';
export const LIVE_NOTE_LINE = `/${LIVE_NOTE_COMMAND}`;

export interface LivecodeStatusNote {
  readonly kind: 'status';
  readonly data: LiveStatus;
}

export interface LivecodeExchangeNote {
  readonly kind: 'exchange';
  readonly data: {
    readonly lines: readonly ExchangeLine[];
    readonly timing?: ExchangeTiming;
  };
}

export interface LivecodeTranscriptNote {
  readonly kind: 'transcript';
  readonly data: {readonly entries: readonly TranscriptEntry[]};
}

export interface LivecodeMarkNote {
  readonly kind: 'mark';
  readonly data: SessionMark;
}

export interface LivecodeNoticeNote {
  readonly kind: 'notice';
  readonly data: {
    readonly message: string;
    readonly level: 'info' | 'warning' | 'error';
  };
}

export interface LivecodeApprovalNote {
  readonly kind: 'approval';
  readonly data: {
    readonly kind: 'pending' | 'cancelled' | 'allowed-once' | 'rejected' | 'handed-off';
    readonly title?: string;
    readonly summary?: string;
    readonly riskCategory?: string;
  };
}

export type LivecodeNote =
  | LivecodeStatusNote
  | LivecodeExchangeNote
  | LivecodeTranscriptNote
  | LivecodeMarkNote
  | LivecodeNoticeNote
  | LivecodeApprovalNote;

const NOTE_KINDS = new Set(['status', 'exchange', 'transcript', 'mark', 'notice', 'approval']);

export function encodeLivecodeNote(note: LivecodeNote): string {
  return JSON.stringify(note);
}

/** Reads a note from /live-note raw input or its persisted result text. */
export function decodeLivecodeNote(text: string | undefined): LivecodeNote | undefined {
  if (text === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as {kind?: unknown}).kind === 'string' &&
      NOTE_KINDS.has((parsed as {kind: string}).kind)
    ) {
      return parsed as LivecodeNote;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

const NEVER_ABORT = new AbortController().signal;

/**
 * Publishes one note by executing the /live-note command against the owning
 * agent. The command appends its own lifecycle events to the session log; the
 * client observes them through the session event stream.
 */
export async function publishLivecodeNote(
  commands: Pick<DshCommandRuntime, 'execute'>,
  agent: DshAgent,
  note: LivecodeNote
): Promise<boolean> {
  const execution = await commands.execute(
    agent,
    `${LIVE_NOTE_LINE} ${encodeLivecodeNote(note)}`,
    [],
    NEVER_ABORT
  );
  return execution !== undefined && execution.result.kind === 'success';
}

export function statusNote(status: LiveStatus): LivecodeNote {
  return {kind: 'status', data: status};
}

export function exchangeNote(lines: ExchangeLine[], timing?: ExchangeTiming): LivecodeNote {
  return {kind: 'exchange', data: timing ? {lines, timing} : {lines}};
}

export function transcriptNote(entries: TranscriptEntry[]): LivecodeNote {
  return {kind: 'transcript', data: {entries}};
}

export function markNote(mark: SessionMark): LivecodeNote {
  return {kind: 'mark', data: mark};
}

export function noticeNote(message: string, level: 'info' | 'warning' | 'error'): LivecodeNote {
  return {kind: 'notice', data: {message, level}};
}

/** A withdrawn approval records how it was settled; without one it was cancelled. */
export function approvalNote(
  approval: ApprovalView | null,
  outcome?: 'allowed-once' | 'rejected' | 'handed-off'
): LivecodeNote {
  return {
    kind: 'approval',
    data: approval
      ? {
          kind: 'pending',
          title: approval.title,
          summary: approval.summary,
          riskCategory: approval.riskCategory,
        }
      : {kind: outcome ?? 'cancelled'},
  };
}
