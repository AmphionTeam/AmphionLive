/**
 * The livecode Trajectory Definition inside dsh's own released rc.2 code: the
 * uiConversation assembler matches a session's events against every
 * registered Definition, and Trajectory lays the result out into the cells
 * its tab renders. The events follow the shapes a recorded /live record
 * session produced.
 */
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {describe, expect, it} from 'vitest';
import {amphionLiveTrajectoryDefinition} from '../harness/hosts/dsh/src/client/trajectory.js';
import {
  encodeAmphionLiveNote,
  exchangeNote,
  markNote,
  noticeNote,
  statusNote,
  transcriptNote,
  type AmphionLiveNote,
} from '../harness/hosts/dsh/src/notes.js';

const rootRequire = createRequire(join(process.cwd(), 'package.json'));

type Json = Record<string, unknown>;

interface Cell {
  kind: string;
  previewMarkdown?: string;
  text?: string;
  messageSource?: {kind: string};
}

/**
 * Evaluates a released ModuleLoader bundle. `expose` names private functions
 * to re-export from the evaluated copy; the installed file is not modified.
 */
function loadBundle(name: string, modules: Json, expose: string[] = []): Json {
  const file = join(
    rootRequire.resolve(`@deepseek-ai/${name}/package.json`),
    '..',
    'lib',
    'client.js'
  );
  const extra = expose.map(fn => `exports.__${fn} = ${fn};`).join(' ');
  const source = readFileSync(file, 'utf8').replace(
    'exports.apply = apply;',
    `exports.apply = apply; ${extra}`
  );
  let exports: Json | undefined;
  const window = {
    __ModuleLoader__: {
      load: (entry: {factory(require: (id: string) => unknown): Json}) => {
        exports = entry.factory(id => {
          if (id in modules) return modules[id];
          if (id.startsWith('react')) return rootRequire(id);
          throw new Error(`unexpected ${name} require ${id}`);
        });
      },
    },
  };
  new Function('window', source)(window);
  if (!exports) throw new Error(`no ModuleLoader entry in ${name}`);
  return exports;
}

/** The Trajectory tab's cells for a session's events, as dsh rc.2 computes them. */
function trajectoryCells(events: Json[]): Cell[] {
  // The assembler only publishes through stores; nothing here subscribes.
  const store = {
    createSnapshotStore: (value: unknown) => ({
      get: () => value,
      getSnapshot: () => value,
      set: (next: unknown) => (value = next),
      subscribe: () => () => {},
    }),
    notifySubscribers: (listeners: Iterable<() => void>) => {
      for (const listener of listeners) listener();
    },
  };
  const cordis = rootRequire('@deepseek-ai/cordis');
  const primitives = new Proxy({}, {get: () => () => null});
  const modules = {
    '@deepseek-ai/cordis': cordis,
    '@deepseek-ai/dsh-client-store': store,
    '@deepseek-ai/dsh-client-ui-primitives': primitives,
    '@deepseek-ai/dsh-client-ui-slots': primitives,
  };
  const conversation = loadBundle('dsh-client-ui-conversation', modules, ['inspectSystemPrompt']);
  const trajectory = loadBundle('dsh-client-ui-trajectory', modules, ['deriveTrajectoryLayout']);

  type Registry = {register(definition: unknown): () => void};
  const owner = {effect: (setup: () => unknown) => setup()};
  const EventRegistry = conversation.ConversationEventRegistry as new (ctx: unknown) => Registry;
  const ViewRegistry = conversation.ConversationViewRegistry as new (ctx: unknown) => Registry;
  const eventRegistry = new EventRegistry(owner);
  const viewRegistry = new ViewRegistry(owner);
  (trajectory.apply as (ctx: unknown) => void)({
    ...owner,
    locale: {register: () => () => {}, bind: () => (key: string) => key},
    slots: {inject() {}, register: () => () => {}},
    uiSession: {provide: () => () => {}},
    sessions: {},
    uiConversation: {
      events: eventRegistry,
      views: viewRegistry,
      groups: {register: () => () => {}},
      inspectSystemPrompt: conversation.__inspectSystemPrompt,
      inspectRequestPrompt: conversation.inspectRequestPrompt,
    },
  });
  eventRegistry.register(amphionLiveTrajectoryDefinition);

  const Assembler = conversation.ConversationNodeAssembler as new (
    events: Registry,
    views: Registry
  ) => {
    replaceWindow(entries: unknown[], hasMore: boolean): void;
    activateTarget(target: string): void;
    flush(): void;
    snapshot(target: string): Json;
  };
  const assembler = new Assembler(eventRegistry, viewRegistry);
  assembler.replaceWindow(
    events.map(event => ({event})),
    false
  );
  assembler.activateTarget('trajectory');
  assembler.flush();
  const snapshot = assembler.snapshot('trajectory');
  const layout = trajectory.__deriveTrajectoryLayout as (
    input: Json,
    t: unknown
  ) => Array<{
    groups: Array<{cells: Cell[]}>;
  }>;
  const turns = layout(
    {
      nodes: snapshot.eventNodes,
      eventLocations: snapshot.eventLocations,
      partial: null,
      runningCalls: [],
      requests: snapshot.requests,
      systemPrompts: snapshot.systemPrompts,
      callSchemas: snapshot.callSchemas,
    },
    (key: string) => key
  );
  return turns.flatMap(turn => turn.groups.flatMap(group => group.cells));
}

/** A recorded voice session: /live record, one delegated task, /live stop. */
function recordedSession(): Json[] {
  const events: Json[] = [];
  let time = 1_000;
  const push = (type: string, data: Json, extra: Json = {}) => {
    events.push({type, seq: events.length, time: (time += 10), data, ...extra});
  };
  let commands = 0;
  const command = (name: string, text: string, args?: string) => {
    const commandId = `cmd-${++commands}`;
    push('command/run', {commandId, name, ...(args ? {args} : {}), source: {kind: 'user'}});
    push('command/done', {commandId, kind: 'success', text});
  };
  const note = (value: AmphionLiveNote) => command('live-note', encodeAmphionLiveNote(value));
  const message = (id: string, text: string, source: Json) =>
    push(
      'user/message',
      {id, role: 'user', content: [{type: 'text', text}], source},
      {surfaceOp: 'append'}
    );

  command('live', 'Voice set to maple.', 'voice');
  note(statusNote({state: 'connecting'}));
  note(markNote({kind: 'started', at: time, model: 'gpt-live-1-codex'}));
  note(noticeNote('Recording this AmphionLive session to ~/.dsh/amphionlive-recordings', 'info'));
  command('live', 'AmphionLive voice on, recording this session as a dataset.', 'record');
  push('turn/start', {turn: 1});
  push('step/start', {turn: 1, step: 1});
  push(
    'system/message',
    {
      turn: 1,
      step: 1,
      message: {
        role: 'system',
        content: [{type: 'text', text: 'You are an agent.'}],
        source: {kind: 'system'},
        id: 'sys',
      },
    },
    {surfaceOp: 'append'}
  );
  message('u1', 'Look at the README in this workspace', {kind: 'user'});
  note(
    exchangeNote([
      {role: 'user', text: 'Look at the README in this workspace', echo: 'request'},
      {role: 'assistant', text: 'On it.'},
    ])
  );
  push(
    'assistant/message',
    {
      turn: 1,
      step: 1,
      message: {
        role: 'assistant',
        id: 'a1',
        source: {kind: 'model', provider: 'test', model: 'test'},
        content: [
          {type: 'tool-call', id: 'call-1', name: 'read', arguments: '{"file_path":"README.md"}'},
        ],
      },
      stream: [],
    },
    {surfaceOp: 'append'}
  );
  push('tool/call', {
    turn: 1,
    step: 1,
    callId: 'call-1',
    name: 'read',
    arguments: '{"file_path":"README.md"}',
  });
  push(
    'tool/result',
    {
      turn: 1,
      step: 1,
      message: {
        role: 'tool',
        id: 'r1',
        source: {kind: 'tool', callId: 'call-1'},
        toolCallId: 'call-1',
        content: [{type: 'text', text: '# Project'}],
        isError: false,
      },
    },
    {surfaceOp: 'append', sourceEventSeqs: [events.length - 1]}
  );
  push('step/end', {turn: 1, step: 1});
  push('step/start', {turn: 1, step: 2});
  push(
    'assistant/message',
    {
      turn: 1,
      step: 2,
      message: {
        role: 'assistant',
        id: 'a2',
        source: {kind: 'model', provider: 'test', model: 'test'},
        content: [{type: 'text', text: 'It is a project.'}],
      },
      stream: [],
    },
    {surfaceOp: 'append'}
  );
  push('step/end', {turn: 1, step: 2});
  push('turn/end', {turn: 1, reason: {kind: 'completed'}});
  note(statusNote({state: 'speaking', working: false}));
  command('live', 'AmphionLive voice stopped.', 'stop');
  note(
    transcriptNote([{role: 'user', text: 'Look at the README in this workspace', timestamp: time}])
  );
  note(markNote({kind: 'ended', at: time, exchanges: 1, durationMs: 42_000}));
  // The injected transcript joins the log once the agent's next step claims it.
  message('t1', 'User: Look at the README in this workspace', {
    kind: 'livecode-transcript',
    form: 'notice',
  });
  return events;
}

describe('livecode rows in the released dsh rc.2 Trajectory', () => {
  it('lays voice notes out as amphionlive-voice context cells beside the agent work', () => {
    const cells = trajectoryCells(recordedSession());
    const rows = cells.map(cell => [
      cell.kind,
      cell.messageSource?.kind ?? '',
      cell.previewMarkdown ?? cell.text ?? '',
    ]);

    expect(rows).toEqual([
      ['system', '', 'layout.initialSystemPrompt'],
      ['context', 'amphionlive-voice', 'AmphionLive voice started (gpt-live-1-codex)'],
      [
        'context',
        'amphionlive-voice',
        'AmphionLive info: Recording this AmphionLive session to ~/.dsh/amphionlive-recordings',
      ],
      ['user', 'user', 'Look at the README in this workspace'],
      ['context', 'amphionlive-voice', 'User: Look at the README in this workspace\nAmphionLive: On it.'],
      ['message', '', 'layout.toolCallOnly'],
      ['tool', '', '{"file_path":"README.md"}'],
      ['message', '', 'It is a project.'],
      ['context', 'amphionlive-voice', 'AmphionLive voice ended · 1 exchanges · 42s'],
      ['context', 'livecode-transcript', 'User: Look at the README in this workspace'],
    ]);
  });
});
