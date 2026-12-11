import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';
import {readDshAmphionLiveExport, writeDshAmphionLiveExport} from '../harness/hosts/dsh/src/export.js';
import {LIVE_EXPORT_COMMAND} from '../harness/hosts/dsh/src/export-log.js';
import type {DshAnyEvent, DshModelMessage, DshSession} from '../harness/hosts/dsh/src/dsh-types.js';
import {encodeAmphionLiveNote, exchangeNote, markNote} from '../harness/hosts/dsh/src/notes.js';
import type {VoiceLogItem} from '@amphionlive/recording/voice-log';

type Json = Record<string, unknown>;

function history(id = 'Session-MixedCase') {
  const events: DshAnyEvent[] = [];
  let command = 0;
  const push = (type: string, time: number, data: unknown, extra: Json = {}) => {
    const event = {type, seq: events.length, time, data, ...extra};
    events.push(event);
    return event;
  };
  const commandResult = (name: string, time: number, text: string) => {
    const commandId = `cmd-${++command}`;
    push('command/run', time, {commandId, name});
    return push('command/done', time, {commandId, kind: 'success', text});
  };
  const note = (time: number, text: string) => commandResult('live-note', time, text);
  const log = (time: number, value: Json) =>
    commandResult(LIVE_EXPORT_COMMAND, time, JSON.stringify(value));
  const voice = (voiceSessionId: string, item: VoiceLogItem, time = item.at) =>
    log(time, {
      kind: 'voice',
      voiceSessionId,
      item,
    });
  const session: DshSession = {
    id,
    header: {version: 4, createdAt: 1_000, cwd: '/synthetic/project', isSeeded: false},
    append(type, data) {
      return push(type, 1_000, data);
    },
    snapshotEvents: () => events,
  };
  return {events, push, note, log, voice, session};
}

function setup(at: number): Extract<VoiceLogItem, {kind: 'session'}> {
  return {
    kind: 'session',
    at,
    model: 'gpt-live-1-codex',
    voice: 'cove',
    instructions: 'Actual voice instructions',
    initialItems: [
      {
        type: 'message',
        role: 'developer',
        content: [{type: 'input_text', text: 'Earlier context'}],
      },
    ],
  };
}

function message(role: DshModelMessage['role'], id: string, text: string): DshModelMessage {
  return {
    role,
    id,
    content: [{type: 'text', text}],
    source: {kind: role === 'assistant' ? 'model' : 'user'},
  };
}

function liveHistory() {
  const result = history();
  result.note(
    1_100,
    encodeAmphionLiveNote(markNote({kind: 'started', at: 1_100, model: 'gpt-live-1-codex'}))
  );
  return result;
}

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map(directory => rm(directory, {recursive: true, force: true}))
  );
});

describe('DSH AmphionLive export', () => {
  it('requires a voice mark or captured setup, not a similarly named command result', () => {
    const {session, push} = history();
    push('command/done', 1_100, {
      commandId: 'unknown',
      kind: 'success',
      text: encodeAmphionLiveNote(markNote({kind: 'started', at: 1_100})),
    });
    expect(readDshAmphionLiveExport(session)).toBeUndefined();
  });

  it('writes native tool ids, raw arguments, reasoning and results into comparable training messages', () => {
    const h = liveHistory();
    h.voice('voice-1', setup(1_000));
    h.voice('voice-1', {kind: 'speech', at: 1_200, role: 'user', text: 'Read the file'});
    h.note(
      1_240,
      encodeAmphionLiveNote(
        exchangeNote(
          [
            {role: 'user', text: 'Read the file', echo: 'request'},
            {role: 'assistant', text: 'On it.'},
          ],
          {startedAt: 1_200, endedAt: 1_230}
        )
      )
    );
    const user = message('user', 'u1', 'Read the file');
    h.push('user/message', 1_250, user, {surfaceOp: 'append'});
    h.log(1_260, {
      kind: 'agent',
      at: 1_260,
      requestId: 'r1',
      requestSeq: h.events.length - 1,
      provider: 'test',
      model: 'test-model',
      system: 'Native agent instructions',
      messages: [user],
      tools: [{name: 'read', description: 'Read a file', parameters: {type: 'object'}}],
    });
    const assistant: DshModelMessage = {
      role: 'assistant',
      id: 'a1',
      source: {kind: 'model', provider: 'test', model: 'test-model'},
      content: [
        {type: 'reasoning', text: 'Check the file'},
        {type: 'tool-call', id: 'native-call', name: 'read', arguments: '{invalid-json'},
      ],
    };
    const response = h.push(
      'assistant/message',
      1_300,
      {turn: 1, step: 1, message: assistant, stream: [], usage: {inputTokens: 5, outputTokens: 2}},
      {surfaceOp: 'append'}
    );
    h.log(1_310, {
      kind: 'agent-result',
      requestId: 'r1',
      responseSeq: response.seq,
      at: 1_310,
      outcome: 'committed',
    });
    h.push('tool/call', 1_310, {callId: 'native-call', name: 'read', arguments: '{invalid-json'});
    h.push(
      'tool/result',
      1_350,
      {
        message: {
          role: 'tool',
          id: 't1',
          toolCallId: 'native-call',
          source: {kind: 'tool', callId: 'native-call'},
          content: [{type: 'text', text: '# Contents'}],
        },
      },
      {surfaceOp: 'append'}
    );
    const exported = readDshAmphionLiveExport(h.session)!;
    expect(exported.exported.session).toMatchObject({
      id: 'Session-MixedCase',
      harness: 'dsh',
      model: {provider: 'test', id: 'test-model'},
    });
    expect(exported.exported.training.agent).toEqual([
      {role: 'user', content: 'Read the file', at: new Date(1_250).toISOString()},
      {
        role: 'assistant',
        model: 'test-model',
        thinking: 'Check the file',
        content: '',
        toolCalls: [{id: 'native-call', name: 'read', arguments: '{invalid-json'}],
        usage: {input: 5, output: 2, reasoning: 0},
        at: new Date(1_300).toISOString(),
      },
      {
        role: 'tool',
        name: 'read',
        toolCallId: 'native-call',
        isError: false,
        content: '# Contents',
        at: new Date(1_350).toISOString(),
      },
    ]);
    expect(exported.fineTune.agent[0].messages).toEqual([
      {role: 'system', content: 'Native agent instructions'},
      {role: 'user', content: 'Read the file'},
      {
        role: 'assistant',
        content: null,
        reasoning_content: 'Check the file',
        tool_calls: [
          {
            id: 'native-call',
            type: 'function',
            function: {name: 'read', arguments: '{invalid-json'},
          },
        ],
      },
    ]);
  });

  it('groups multiple realtime sessions and keeps setup before the recording epoch', () => {
    const h = history();
    h.voice('older', setup(800));
    h.voice('older', {kind: 'speech', at: 900, role: 'user', text: 'Old conversation'});
    h.voice('recorded', setup(1_000));
    h.voice(
      'recorded',
      {kind: 'speech', at: 1_250, role: 'user', text: 'Recorded conversation'},
      2_000
    );
    h.voice('recorded', {kind: 'delegation', at: 1_300, id: 'delegation-1', text: 'Do the work'});
    h.voice('recorded', {
      kind: 'context',
      at: 1_350,
      delegationId: 'delegation-1',
      channel: 'commentary',
      text: 'Working',
    });
    h.voice('recorded', {kind: 'speech', at: 1_400, role: 'assistant', text: 'Done'});
    h.voice('recorded', {kind: 'speech', at: 1_600, role: 'user', text: 'After stop'});
    const all = readDshAmphionLiveExport(h.session)!;
    expect(all.fineTune.voice).toHaveLength(2);
    const recorded = readDshAmphionLiveExport(h.session, {
      voiceSessionId: 'recorded',
      window: {from: 1_200, to: 1_500},
      recording: {
        id: 'recording',
        epochMs: 1_200,
        startedAt: new Date(1_200).toISOString(),
        sampleRate: 16_000,
        durationSeconds: 0.3,
        audio: {user: 'recording.user.flac', assistant: 'recording.assistant.flac'},
        datasetSessions: ['recording_0000'],
      },
      voice: [
        {
          role: 'user',
          type: 'speech',
          t: 0.05,
          text: 'Recorded conversation',
          audio: {track: 'user', start: 0.02, end: 0.07},
        },
      ],
    })!;
    expect(recorded.fineTune.voice).toHaveLength(1);
    expect(recorded.fineTune.voice[0].messages).toEqual([
      {role: 'system', content: 'Actual voice instructions'},
      {role: 'system', content: 'Earlier context'},
      {role: 'user', content: 'Recorded conversation'},
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'delegation-1',
            type: 'function',
            function: {name: 'delegate', arguments: '{"text":"Do the work"}'},
          },
        ],
      },
      {role: 'tool', tool_call_id: 'delegation-1', content: '[BACKEND] Working'},
      {role: 'assistant', content: 'Done'},
    ]);
    expect(recorded.exported.training.voice[0]).toMatchObject({
      at: new Date(1_250).toISOString(),
      t: 0.05,
    });
  });

  it('folds native positional replacements instead of concatenating compacted history', () => {
    const h = liveHistory();
    const u = h.push('user/message', 1_200, message('user', 'u1', 'Old user'), {
      surfaceOp: 'append',
    });
    const a = h.push(
      'assistant/message',
      1_300,
      {message: message('assistant', 'a1', 'Old reply')},
      {surfaceOp: 'append'}
    );
    h.push('user/message', 1_400, message('user', 'summary', 'Compacted summary'), {
      surfaceOp: {op: 'replace', startSeq: u.seq, endSeq: a.seq},
      sourceEventSeqs: [u.seq, a.seq],
    });
    h.push(
      'assistant/message',
      1_500,
      {message: message('assistant', 'a2', 'New reply')},
      {surfaceOp: 'append'}
    );
    const read = readDshAmphionLiveExport(h.session)!;
    expect(read.exported.training.agent.map(item => item.content)).toEqual([
      'Compacted summary',
      'New reply',
    ]);
    expect(read.fineTune.agent[0].messages).toEqual([
      {role: 'user', content: 'Compacted summary'},
      {role: 'assistant', content: 'New reply'},
    ]);
    expect(read.warnings).toContain(
      'Exact agent requests were not captured; agent JSONL uses the current native model surface.'
    );
  });

  it('does not train abandoned attempts or attach a retry response to the previous request', () => {
    const h = liveHistory();
    const user = message('user', 'u1', 'Work');
    h.push('user/message', 1_200, user, {surfaceOp: 'append'});
    h.log(1_210, {
      kind: 'agent',
      at: 1_210,
      requestId: 'failed',
      requestSeq: h.events.length - 1,
      provider: 'test',
      model: 'test',
      messages: [user],
    });
    h.push('assistant/attempt', 1_250, {
      turn: 1,
      step: 1,
      stream: [{type: 'text-chunks', texts: ['Failed prefix']}],
    });
    h.log(1_260, {
      kind: 'agent',
      at: 1_260,
      requestId: 'retry',
      requestSeq: h.events.length - 1,
      provider: 'test',
      model: 'test',
      messages: [user],
    });
    h.push(
      'assistant/message',
      1_300,
      {message: message('assistant', 'a1', 'Committed reply')},
      {surfaceOp: 'append'}
    );
    const read = readDshAmphionLiveExport(h.session)!;
    expect(read.fineTune.agent).toHaveLength(1);
    expect(read.fineTune.agent[0].messages.at(-1)).toEqual({
      role: 'assistant',
      content: 'Committed reply',
    });
    expect(JSON.stringify(read.exported)).not.toContain('Failed prefix');
  });

  it('omits historical interrupted replies from training and preserves the native log', async () => {
    const h = liveHistory();
    h.push('user/message', 1_200, message('user', 'u1', 'Work'), {surfaceOp: 'append'});
    const interrupted = h.push(
      'assistant/message',
      1_300,
      {message: message('assistant', 'partial', 'Interrupted prefix'), interrupted: true},
      {surfaceOp: 'append'}
    );
    const read = readDshAmphionLiveExport(h.session)!;
    expect(read.fineTune.agent).toEqual([]);
    expect(read.exported.training.agent.map(item => item.content)).toEqual(['Work']);
    expect(read.exported.events).toContainEqual(
      expect.objectContaining({type: 'assistant', text: 'Interrupted prefix'})
    );
    expect(read.warnings).toContain(
      'Historical interrupted replies are retained in the log but excluded from agent JSONL.'
    );
    const directory = await mkdtemp(join(tmpdir(), 'amphionlive-dsh-export-test-'));
    directories.push(directory);
    await writeDshAmphionLiveExport(h.session, directory);
    expect(await readdir(directory)).not.toContain(`${h.session.id}.agent.jsonl`);
    const raw = (await readFile(join(directory, `${h.session.id}.dsh-session.jsonl`), 'utf8'))
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    expect(raw.slice(1)).toContainEqual(interrupted);
  });

  it('does not remove an interrupted history prefix to invent a later training context', () => {
    const h = liveHistory();
    h.push('user/message', 1_200, message('user', 'u1', 'Work'), {surfaceOp: 'append'});
    h.push(
      'assistant/message',
      1_300,
      {message: message('assistant', 'partial', 'Interrupted prefix'), interrupted: true},
      {surfaceOp: 'append'}
    );
    h.push('user/message', 1_400, message('user', 'u2', 'Continue'), {surfaceOp: 'append'});
    h.push(
      'assistant/message',
      1_500,
      {message: message('assistant', 'a1', 'Complete answer')},
      {surfaceOp: 'append'}
    );
    const read = readDshAmphionLiveExport(h.session)!;
    expect(read.fineTune.agent).toEqual([]);
    expect(read.exported.training.agent.map(item => item.content)).toEqual([
      'Work',
      'Continue',
      'Complete answer',
    ]);
    expect(read.warnings).toContain(
      'Historical interrupted replies are retained in the log but excluded from agent JSONL.'
    );
  });

  it('limits recording events while retaining earlier agent context in exact input samples', () => {
    const h = liveHistory();
    const early = message('user', 'early', 'Earlier instructions');
    h.push('user/message', 1_200, early, {surfaceOp: 'append'});
    const recent = message('user', 'recent', 'Recording request');
    h.push('user/message', 1_600, recent, {surfaceOp: 'append'});
    h.log(1_650, {
      kind: 'agent',
      at: 1_650,
      requestId: 'r1',
      requestSeq: h.events.length - 1,
      provider: 'test',
      model: 'test',
      messages: [early, recent],
    });
    h.push(
      'assistant/message',
      1_700,
      {message: message('assistant', 'a1', 'Recorded answer')},
      {surfaceOp: 'append'}
    );
    h.push('user/message', 1_900, message('user', 'later', 'After stop'), {surfaceOp: 'append'});
    const read = readDshAmphionLiveExport(h.session, {window: {from: 1_500, to: 1_800}})!;
    expect(read.exported.training.agent.map(item => item.content)).toEqual([
      'Recording request',
      'Recorded answer',
    ]);
    expect(read.fineTune.agent[0].messages).toEqual([
      {role: 'user', content: 'Earlier instructions'},
      {role: 'user', content: 'Recording request'},
      {role: 'assistant', content: 'Recorded answer'},
    ]);
  });

  it('omits unrepresentable model inputs with a warning while keeping native records', async () => {
    const h = liveHistory();
    const user = message('user', 'u1', 'Work');
    h.log(1_210, {
      kind: 'agent',
      at: 1_210,
      requestId: 'attachment',
      requestSeq: h.events.length - 1,
      provider: 'test',
      model: 'test',
      messages: [{...user, content: [{type: 'file', attachment: {path: 'synthetic.txt'}}]}],
    });
    h.push(
      'assistant/message',
      1_250,
      {message: message('assistant', 'a1', 'Read it')},
      {surfaceOp: 'append'}
    );
    h.log(1_260, {
      kind: 'agent',
      at: 1_260,
      requestId: 'deferred',
      requestSeq: h.events.length - 1,
      provider: 'test',
      model: 'test',
      messages: [user],
      tools: [{name: 'read', parameters: {}, deferLoading: true}],
    });
    h.push(
      'assistant/message',
      1_300,
      {message: message('assistant', 'a2', 'Done')},
      {surfaceOp: 'append'}
    );
    const read = readDshAmphionLiveExport(h.session)!;
    expect(read.fineTune.agent).toEqual([]);
    expect(read.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('unresolved attachments'),
        expect.stringContaining('Deferred'),
      ])
    );
    const directory = await mkdtemp(join(tmpdir(), 'amphionlive-dsh-export-test-'));
    directories.push(directory);
    await writeDshAmphionLiveExport(h.session, directory);
    const raw = await readFile(join(directory, `${h.session.id}.dsh-session.jsonl`), 'utf8');
    expect(raw).toContain('synthetic.txt');
    expect(raw).toContain('deferLoading');
  });

  it.each([
    {
      tools: [{name: 'read', parameters: {}, deferLoading: true}],
      updates: [],
    },
    {
      tools: [],
      updates: [
        {messageId: 'developer-1', additions: [{name: 'read', parameters: {}, deferLoading: true}]},
      ],
    },
    {
      tools: [],
      updates: [{messageId: 'developer-1', additions: [{name: 'read', parameters: {}}]}],
    },
  ])('omits deferred or dynamic historical tool declarations: %j', toolHistory => {
    const h = liveHistory();
    h.log(1_210, {
      kind: 'agent',
      at: 1_210,
      requestId: 'tool-history',
      requestSeq: h.events.length - 1,
      provider: 'test',
      model: 'test',
      messages: [message('user', 'u1', 'Read it')],
      tools: [{name: 'read', parameters: {}}],
      toolHistory,
    });
    h.push(
      'assistant/message',
      1_300,
      {message: message('assistant', 'a1', 'Done')},
      {surfaceOp: 'append'}
    );
    const read = readDshAmphionLiveExport(h.session)!;
    expect(read.fineTune.agent).toEqual([]);
    expect(read.warnings).toContain(
      'Deferred or dynamic tool history cannot be represented faithfully in chat JSONL.'
    );
  });

  it('writes all companions, removes obsolete empty samples and preserves raw attempts', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'amphionlive-dsh-export-test-'));
    directories.push(directory);
    const h = liveHistory();
    h.voice('voice', setup(1_100));
    h.voice('voice', {kind: 'speech', at: 1_200, role: 'user', text: 'Hello'});
    h.push('assistant/attempt', 1_250, {stream: ['raw failed attempt']});
    await writeFile(join(directory, `${h.session.id}.agent.jsonl`), 'obsolete\n');
    const result = await writeDshAmphionLiveExport(h.session, directory);
    expect(result.path).toBe(join(directory, `${h.session.id}.json`));
    const files = await readdir(directory);
    expect(files.sort()).toEqual(
      [
        `${h.session.id}.dsh-session.jsonl`,
        `${h.session.id}.json`,
        `${h.session.id}.voice.jsonl`,
      ].sort()
    );
    const raw = (await readFile(join(directory, `${h.session.id}.dsh-session.jsonl`), 'utf8'))
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    expect(raw[0]).toMatchObject({type: 'session', id: h.session.id, version: 4});
    expect(raw.slice(1)).toEqual(h.events);
    const json = JSON.parse(await readFile(result.path, 'utf8'));
    expect(json.session.harness).toBe('dsh');
  });

  it('rejects path identities before creating output outside the target directory', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'amphionlive-dsh-export-test-'));
    directories.push(directory);
    const h = history('../escape');
    h.voice('voice', setup(1_100));
    await expect(writeDshAmphionLiveExport(h.session, directory)).rejects.toThrow(
      'Invalid DSH export filename identity'
    );
    expect(await readdir(directory)).toEqual([]);
  });
});
