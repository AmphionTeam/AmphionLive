/**
 * Puts AmphionLive voice notes into dsh's Trajectory tab. Notes stay log-only
 * `/live-note` command results, so the agent never sees them; this Definition
 * projects each confirmed one as a Trajectory context row, the only external
 * node shape the tab renders (unknown node kinds are dropped silently).
 */
import {decodeAmphionLiveNote, LIVE_NOTE_COMMAND, type AmphionLiveNote} from '../notes.js';

/** The source label Trajectory shows on AmphionLive rows. */
export const AMPHIONLIVE_TRAJECTORY_SOURCE = 'amphionlive-voice';

interface ConversationEvent {
  readonly type: string;
  readonly seq: number;
  readonly time?: number;
  readonly data: unknown;
}

interface ConversationMatch {
  readonly event: ConversationEvent;
  readonly location?: unknown;
}

interface ConversationContext<S> {
  readonly key: string;
  readonly kind: string;
  readonly id: string;
  readonly start?: ConversationMatch;
  readonly state: S | undefined;
}

/** A /live-note command: its run, then its result once it settles. */
interface NoteState {
  readonly live: boolean;
  readonly note?: {readonly seq: number; readonly time: number; readonly text: string};
}

export interface TrajectoryContextNode {
  readonly kind: 'context';
  readonly seq: number;
  readonly time: number;
  readonly content: readonly {readonly type: 'text'; readonly text: string}[];
  readonly source: {readonly kind: string; readonly form: 'notice'; readonly summary: string};
  readonly producer: {readonly role: 'inject'; readonly label: string};
  readonly form: 'notice';
}

export interface TrajectoryViewNode {
  readonly key: string;
  readonly kind: string;
  readonly id: string;
  readonly target: 'trajectory';
  readonly anchorSeq: number;
  readonly location: unknown;
  readonly data: {readonly kind: 'node'; readonly node: TrajectoryContextNode};
}

export interface AmphionLiveTrajectoryDefinition {
  readonly kind: string;
  readonly target: 'trajectory';
  match(event: ConversationEvent): {id: string; role: 'start' | 'update'} | null;
  start(context: ConversationContext<NoteState>, match: ConversationMatch): NoteState;
  update(context: ConversationContext<NoteState>, match: ConversationMatch): NoteState;
  buildViewNode(context: ConversationContext<NoteState>): TrajectoryViewNode | null;
}

function commandData(event: ConversationEvent): {
  commandId?: unknown;
  name?: unknown;
  kind?: unknown;
  text?: unknown;
} {
  return typeof event.data === 'object' && event.data !== null ? event.data : {};
}

function seconds(ms: number): string {
  return `${Math.round(ms / 1000)}s`;
}

const APPROVAL_SETTLED = {
  cancelled: 'Voice approval cancelled',
  'allowed-once': 'Voice approval allowed once',
  rejected: 'Voice approval rejected',
  'handed-off': 'No voice answer in time; approve in the DSH dialog',
} as const;

/** The row text for a note, or undefined for notes Trajectory leaves out. */
export function trajectoryNoteText(note: AmphionLiveNote): string | undefined {
  switch (note.kind) {
    case 'exchange':
      return note.data.lines
        .map(line => `${line.role === 'user' ? 'User' : 'AmphionLive'}: ${line.text}`)
        .join('\n');
    case 'mark':
      return note.data.kind === 'started'
        ? `AmphionLive voice started${note.data.model ? ` (${note.data.model})` : ''}`
        : `AmphionLive voice ended · ${note.data.exchanges} exchanges · ${seconds(note.data.durationMs)}${note.data.reason ? ` · ${note.data.reason}` : ''}`;
    case 'approval':
      return note.data.kind === 'pending'
        ? `Approval asked by voice: ${note.data.title ?? ''}${note.data.summary ? `\n${note.data.summary}` : ''}`
        : APPROVAL_SETTLED[note.data.kind];
    case 'notice':
      return `AmphionLive ${note.data.level}: ${note.data.message}`;
    case 'status':
    case 'transcript':
      // Status churn is realtime-only; the transcript reaches Trajectory as agent input.
      return undefined;
  }
}

function noticeSummary(text: string): string {
  const firstLine =
    text
      .split('\n')
      .map(line => line.trim())
      .find(Boolean) ?? 'AmphionLive voice';
  return firstLine.length > 120 ? `${firstLine.slice(0, 119)}…` : firstLine;
}

export const amphionLiveTrajectoryDefinition: AmphionLiveTrajectoryDefinition = {
  kind: 'amphionlive-voice-note',
  target: 'trajectory',
  // Every command is matched, since a done event carries no name; the run says
  // whether the command is /live-note.
  match: event => {
    if (event.type !== 'command/run' && event.type !== 'command/done') return null;
    const {commandId} = commandData(event);
    if (typeof commandId !== 'string') return null;
    return {id: commandId, role: event.type === 'command/run' ? 'start' : 'update'};
  },
  start: (_context, match) => ({live: commandData(match.event).name === LIVE_NOTE_COMMAND}),
  update: (context, match) => {
    const state = context.state ?? {live: false};
    if (!state.live || match.event.type !== 'command/done') return state;
    const done = commandData(match.event);
    if (done.kind !== 'success' || typeof done.text !== 'string') return state;
    const note = decodeAmphionLiveNote(done.text);
    const text = note && trajectoryNoteText(note);
    if (text === undefined || text === '') return state;
    return {
      live: true,
      note: {seq: match.event.seq, time: match.event.time ?? 0, text},
    };
  },
  buildViewNode: context => {
    const note = context.state?.note;
    if (note === undefined) return null;
    return {
      key: context.key,
      kind: context.kind,
      id: context.id,
      target: 'trajectory',
      anchorSeq: note.seq,
      location: context.start?.location ?? {kind: 'unresolved'},
      data: {
        kind: 'node',
        node: {
          kind: 'context',
          seq: note.seq,
          time: note.time,
          content: [{type: 'text', text: note.text}],
          source: {
            kind: AMPHIONLIVE_TRAJECTORY_SOURCE,
            form: 'notice',
            summary: noticeSummary(note.text),
          },
          producer: {role: 'inject', label: AMPHIONLIVE_TRAJECTORY_SOURCE},
          form: 'notice',
        },
      },
    };
  },
};
