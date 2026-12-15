/** The Trajectory Definition that projects /live-note results into context rows. */
import {describe, expect, it} from 'vitest';
import {
  amphionLiveTrajectoryDefinition as definition,
  trajectoryNoteText,
  type TrajectoryViewNode,
} from '../harness/hosts/dsh/src/client/trajectory.js';
import {
  approvalNote,
  encodeAmphionLiveNote,
  exchangeNote,
  markNote,
  statusNote,
  transcriptNote,
  type AmphionLiveNote,
} from '../harness/hosts/dsh/src/notes.js';

interface Event {
  type: string;
  seq: number;
  time: number;
  data: unknown;
}

/** Feeds events through the Definition the way uiConversation's assembler does. */
function project(events: Event[]): TrajectoryViewNode[] {
  const contexts = new Map<string, {id: string; start?: {event: Event}; state: unknown}>();
  for (const event of events) {
    const match = definition.match(event);
    if (match === null) continue;
    const key = `${definition.kind}:${match.id}`;
    let context = contexts.get(key);
    if (context === undefined) {
      context = {id: match.id, state: undefined};
      contexts.set(key, context);
    }
    const snapshot = () => ({key, kind: definition.kind, ...context!}) as never;
    if (match.role === 'start') {
      context.start = {event};
      context.state = definition.start(snapshot(), {event});
    } else if (context.state !== undefined) {
      context.state = definition.update(snapshot(), {event});
    }
  }
  return [...contexts.entries()].flatMap(([key, context]) => {
    const node = definition.buildViewNode({key, kind: definition.kind, ...context} as never);
    return node === null ? [] : [node];
  });
}

let seq = 0;
function command(
  name: string,
  done: {kind?: string; text?: string},
  commandId = `cmd-${seq}`
): Event[] {
  return [
    {type: 'command/run', seq: ++seq, time: seq * 10, data: {commandId, name}},
    {type: 'command/done', seq: ++seq, time: seq * 10, data: {commandId, kind: 'success', ...done}},
  ];
}

function note(value: AmphionLiveNote, commandId?: string): Event[] {
  return command('live-note', {text: encodeAmphionLiveNote(value)}, commandId);
}

describe('livecode Trajectory Definition', () => {
  it('renders a confirmed exchange as a amphionlive-voice context row at its done event', () => {
    const events = note(
      exchangeNote([
        {role: 'user', text: 'Why is staging red?'},
        {role: 'assistant', text: 'A stale lock file.', echo: 'result'},
      ]),
      'cmd-a'
    );
    const [node] = project(events);

    expect(node).toEqual({
      key: 'amphionlive-voice-note:cmd-a',
      kind: 'amphionlive-voice-note',
      id: 'cmd-a',
      target: 'trajectory',
      anchorSeq: events[1].seq,
      location: {kind: 'unresolved'},
      data: {
        kind: 'node',
        node: {
          kind: 'context',
          seq: events[1].seq,
          time: events[1].time,
          content: [
            {type: 'text', text: 'User: Why is staging red?\nAmphionLive: A stale lock file.'},
          ],
          source: {
            kind: 'amphionlive-voice',
            form: 'notice',
            summary: 'User: Why is staging red?',
          },
          producer: {role: 'inject', label: 'amphionlive-voice'},
          form: 'notice',
        },
      },
    });
  });

  it('leaves out other commands, failed notes, status, and transcripts', () => {
    const events = [
      ...command('compact', {text: encodeAmphionLiveNote(markNote({kind: 'started', at: 1}))}),
      ...command('live-note', {
        kind: 'error',
        text: encodeAmphionLiveNote(markNote({kind: 'started', at: 1})),
      }),
      ...command('live-note', {text: 'not json'}),
      ...note(statusNote({state: 'listening'})),
      ...note(transcriptNote([{role: 'user', text: 'hi', timestamp: 1}])),
    ];

    expect(project(events)).toEqual([]);
    // A note command that has not settled yet shows nothing either.
    const [run] = note(markNote({kind: 'started', at: 1}));
    expect(project([run])).toEqual([]);
  });

  it('describes session marks and approvals', () => {
    expect(trajectoryNoteText(markNote({kind: 'started', at: 1, model: 'gpt-live-1-codex'}))).toBe(
      'AmphionLive voice started (gpt-live-1-codex)'
    );
    expect(
      trajectoryNoteText(markNote({kind: 'ended', at: 9, exchanges: 3, durationMs: 41_600}))
    ).toBe('AmphionLive voice ended · 3 exchanges · 42s');
    expect(
      trajectoryNoteText(
        approvalNote({
          title: 'Run rm -rf build',
          summary: 'Deletes the build directory',
          riskCategory: 'destructive',
          approveWord: 'approve',
          denyWord: 'deny',
        })
      )
    ).toBe('Approval asked by voice: Run rm -rf build\nDeletes the build directory');
    expect(trajectoryNoteText(approvalNote(null))).toBe('Voice approval cancelled');
  });
});
