import {mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Context} from '@deepseek-ai/cordis';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {liveCommand} from '../harness/hosts/dsh/src/commands.js';
import {runDshExport} from '../harness/hosts/dsh/src/export-command.js';
import {
  AmphionLiveExportJournal,
  liveExportLogCommand,
  readExportLogs,
} from '../harness/hosts/dsh/src/export-log.js';
import {LIVE_EXPORT_COMMAND} from '../harness/hosts/dsh/src/export-log-protocol.js';
import {AmphionLiveController} from '../harness/hosts/dsh/src/controller.js';
import {decodeAmphionLiveNote} from '../harness/hosts/dsh/src/notes.js';
import {parseAmphionLiveNote} from '../harness/hosts/dsh/src/voice-protocol.js';
import type {
  DshAgent,
  DshAnyEvent,
  DshCommandDefinition,
  DshGenerateOptions,
  DshSession,
} from '../harness/hosts/dsh/src/dsh-types.js';
import {isolateAmphionLiveConfig} from './support/config.js';

isolateAmphionLiveConfig();

function session(id: string, live = true): DshSession {
  const events: DshAnyEvent[] = live
    ? [
        {seq: 0, time: 1000, type: 'command/run', data: {commandId: 'mark', name: 'live-note'}},
        {
          seq: 1,
          time: 1000,
          type: 'command/done',
          data: {
            commandId: 'mark',
            kind: 'success',
            text: JSON.stringify({kind: 'mark', data: {kind: 'started', at: 1000}}),
          },
        },
        {
          seq: 2,
          time: 2000,
          type: 'user/message',
          data: {role: 'user', content: [{type: 'text', text: 'hello'}]},
        },
        {
          seq: 3,
          time: 3000,
          type: 'assistant/message',
          data: {message: {role: 'assistant', content: [{type: 'text', text: 'done'}]}},
        },
      ]
    : [];
  return {
    id,
    header: {id, cwd: '/same/path'},
    snapshotEvents: () => events,
    append: (type, data) => {
      const event = {seq: events.length, time: Date.now(), type, data};
      events.push(event);
      return event;
    },
  };
}

function agent(native = session('Session-A')): DshAgent {
  return {id: native.id, session: native} as DshAgent;
}

const signal = () => new AbortController().signal;

describe('DSH export command', () => {
  let outDir: string;
  let ctx: Context;
  let owner: DshAgent;
  let notify: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    outDir = mkdtempSync(join(tmpdir(), 'amphionlive-export-command-'));
    ctx = new Context();
    owner = agent();
    notify = vi.fn(async () => {});
    ctx.provide('sessions', {});
  });
  afterEach(() => rmSync(outDir, {recursive: true, force: true}));

  it('preserves session ID case in /live export and passes cancellation', async () => {
    const exportSession = vi.fn(async () => ({kind: 'success' as const, text: 'done'}));
    const invocation = {
      agent: owner,
      commandId: 'cmd',
      rawInput: 'ExPoRt Session-AbC',
      signal: signal(),
    };
    await liveCommand({exportSession} as unknown as AmphionLiveController).handler(invocation);
    expect(exportSession).toHaveBeenCalledWith(owner, 'Session-AbC', invocation.signal);
  });

  it('exports current without activating a saved agent or a picker', async () => {
    const result = await runDshExport(ctx, owner, 'current', signal(), {outDir, notify});
    expect(result.kind).toBe('success');
    expect(readFileSync(join(outDir, 'Session-A.json'), 'utf8')).toContain('"harness": "dsh"');
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('Session-A.json'), 'warning');
  });

  it('cancels before reading or writing when aborted while the journal drains', async () => {
    const cancellation = new AbortController();
    const snapshot = vi.spyOn(owner.session, 'snapshotEvents');
    const journal = {
      flush: async () => cancellation.abort(),
    } as unknown as AmphionLiveExportJournal;
    const result = await runDshExport(ctx, owner, 'current', cancellation.signal, {
      outDir,
      notify,
      journal,
    });
    expect(result).toMatchObject({kind: 'success', text: 'AmphionLive export cancelled.'});
    expect(snapshot).not.toHaveBeenCalled();
    expect(readdirSync(outDir)).toEqual([]);
  });

  it('releases a cold observation if cancellation arrives while it loads', async () => {
    const cancellation = new AbortController();
    const cold = session('Cold-B');
    const dispose = vi.fn();
    ctx.provide('sessionQuery', {
      observeSession: async () => {
        cancellation.abort();
        return {header: cold.header, events: cold.snapshotEvents(), dispose};
      },
    });
    const result = await runDshExport(ctx, owner, cold.id, cancellation.signal, {outDir, notify});
    expect(result).toMatchObject({kind: 'success', text: 'AmphionLive export cancelled.'});
    expect(dispose).toHaveBeenCalledOnce();
    expect(readdirSync(outDir)).toEqual([]);
  });

  it('includes journal capture failures in manual export metadata and the notice', async () => {
    const journal = new AmphionLiveExportJournal(ctx);
    ctx.provide('commands', {
      execute: async () => {
        throw new Error('capture storage unavailable');
      },
    });
    journal.recordVoice(owner, 'voice-1', {
      kind: 'speech',
      at: 2000,
      role: 'user',
      text: 'missing line',
    });
    await journal.flush();
    const result = await runDshExport(ctx, owner, 'current', signal(), {outDir, notify, journal});
    expect(result.kind).toBe('success');
    const json = JSON.parse(readFileSync(join(outDir, 'Session-A.json'), 'utf8'));
    expect(json.warnings).toContain('Model capture failed: capture storage unavailable');
    expect(notify).toHaveBeenLastCalledWith(
      expect.stringContaining('capture storage unavailable'),
      'warning'
    );
    expect(journal.getErrors(owner.session.id)).toEqual(['capture storage unavailable']);
    await journal.dispose();
  });

  it('uses cold observations and releases each lease; continues past failed sessions', async () => {
    const cold = session('Cold-B');
    const dispose = vi.fn();
    const observeSession = vi.fn(async (id: string) => {
      if (id === 'Broken-C') throw new Error('saved session unreadable');
      const native = id === 'Plain-D' ? session(id, false) : cold;
      return {header: native.header, events: native.snapshotEvents(), dispose};
    });
    ctx.provide('sessionQuery', {
      listSessions: async () =>
        ['Cold-B', 'Broken-C', 'Plain-D'].map(id => ({header: {id}, live: false, persisted: true})),
      observeSession,
    });
    const result = await runDshExport(ctx, owner, 'all', signal(), {outDir, notify});
    expect(result).toMatchObject({
      kind: 'error',
      text: expect.stringContaining('2 written, 1 skipped, 1 failed'),
    });
    expect(readdirSync(outDir)).toContain('Cold-B.json');
    expect(dispose).toHaveBeenCalledTimes(2);
    expect(observeSession).toHaveBeenCalledWith(
      'Cold-B',
      expect.objectContaining({projectionMode: 'none'})
    );
  });

  it('uses unique labels when sessions share a cwd', async () => {
    const cold = session('Cold-B');
    ctx.provide('sessionQuery', {
      listSessions: async () => [{header: {id: cold.id, cwd: '/same/path'}}],
      observeSession: async () => ({
        header: cold.header,
        events: cold.snapshotEvents(),
        dispose() {},
      }),
    });
    const ask = vi.fn(
      async (request: {questions: Array<{id: string; options: Array<{label: string}>}>}) => ({
        answers: [{id: request.questions[0].id, selected: [request.questions[0].options[2].label]}],
      })
    );
    ctx.provide('userQuestions', {ask});
    await runDshExport(ctx, owner, '', signal(), {outDir, notify});
    const options = ask.mock.calls[0][0].questions[0].options;
    expect(new Set(options.map(option => option.label)).size).toBe(options.length);
    expect(readdirSync(outDir)).toContain('Cold-B.json');
    expect(readdirSync(outDir)).not.toContain('Session-A.json');
  });

  it('cancels without writing when the picker has no selection', async () => {
    ctx.provide('userQuestions', {ask: async () => ({answers: []})});
    const result = await runDshExport(ctx, owner, '', signal(), {outDir, notify});
    expect(result).toMatchObject({kind: 'success', text: 'AmphionLive export cancelled.'});
    expect(readdirSync(outDir)).toEqual([]);
  });

  it('keeps long export diagnostics visible within the voice Remote note limit', async () => {
    const notes: string[] = [];
    const error = 'x'.repeat(20_000);
    ctx.provide('commands', {
      execute: async (_agent: DshAgent, line: string) => {
        if (line.startsWith(`/${LIVE_EXPORT_COMMAND}`)) throw new Error(error);
        const note = decodeAmphionLiveNote(line.slice('/live-note'.length));
        expect(parseAmphionLiveNote(note)).toBeDefined();
        if (note?.kind === 'notice') notes.push(note.data.message);
        return {result: {kind: 'success'}};
      },
    });
    ctx.provide('agents', {get: () => owner});
    const controller = new AmphionLiveController(ctx, {exportDir: outDir});
    controller.installExportLogging();
    ctx.waterfall(
      {},
      'llm/stream',
      {sessionId: owner.id, provider: 'test', model: 'test', messages: []},
      () => (async function* () {})()
    );
    const text = await controller.exportSession(owner, 'current', signal());
    expect(text.kind).toBe('success');
    expect(notes.length).toBeGreaterThan(1);
    expect(notes.join('')).toContain(error);
    expect(notes[0]).toContain('Session-A.json');
    await controller.dispose();
  });

  it('reports failed writes in a visible notice', async () => {
    const file = join(outDir, 'file');
    writeFileSync(file, 'cannot create directory here');
    const result = await runDshExport(ctx, owner, 'current', signal(), {outDir: file, notify});
    expect(result.kind).toBe('error');
    expect(notify).toHaveBeenLastCalledWith(expect.stringContaining('1 failed'), 'error');
  });
});

describe('DSH model export journal', () => {
  let ctx: Context;
  let native: DshSession;
  let owner: DshAgent;
  let journal: AmphionLiveExportJournal;
  let definition: DshCommandDefinition;
  let sequence: number;
  let execute: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    ctx = new Context();
    native = session('Journal-A');
    owner = agent(native);
    sequence = 0;
    definition = liveExportLogCommand();
    execute = vi.fn(async (target: DshAgent, line: string) => {
      const commandId = `journal-${sequence++}`;
      target.session.append('command/run', {commandId, name: LIVE_EXPORT_COMMAND});
      const result = await definition.handler({
        agent: target,
        commandId,
        rawInput: line.slice(`/${LIVE_EXPORT_COMMAND}`.length),
        signal: signal(),
      });
      target.session.append('command/done', {commandId, ...result});
      return {result};
    });
    ctx.provide('commands', {execute});
    ctx.provide('agents', {get: (id: string) => (id === owner.id ? owner : undefined)});
    journal = new AmphionLiveExportJournal(ctx);
    journal.install();
  });
  afterEach(async () => journal.dispose());

  const request = (sessionId: string): DshGenerateOptions => ({
    provider: 'test',
    model: 'test-model',
    sessionId,
    messages: [
      {role: 'system', content: [{type: 'text', text: 'real system prompt'}]},
      {role: 'user', content: [{type: 'text', text: 'do it'}]},
    ],
    tools: [{name: 'read', description: 'Read a file', parameters: {type: 'object'}}],
  });

  it('passes the same stream through and persists detached allowed inputs plus committed response link', async () => {
    journal.track(owner);
    const input = request(native.id);
    const original = (async function* () {
      yield {type: 'text-delta', text: 'done'};
    })();
    const next = vi.fn(() => original);
    const iterable = ctx.waterfall({}, 'llm/stream', input, next);
    expect(iterable).toBe(original);
    expect(next).toHaveBeenCalledTimes(1);
    (input.messages[1].content[0] as {text: string}).text = 'changed after stream';
    const response = native.append('assistant/message', {
      message: {role: 'assistant', content: [{type: 'text', text: 'done'}]},
    });
    ctx.emit('session/event', native, response);
    await journal.flush(native.id);
    const logs = readExportLogs(native.snapshotEvents());
    expect(logs[0]).toMatchObject({
      kind: 'agent',
      messages: [{role: 'system'}, {content: [{text: 'do it'}]}],
    });
    expect(logs[1]).toMatchObject({
      kind: 'agent-result',
      responseSeq: response.seq,
      outcome: 'committed',
    });
    expect(definition.recordInput).toBe(false);
  });

  it('writes to the current agent after the same saved session is resumed', async () => {
    const old = owner;
    journal.track(old);
    native = session(old.session.id);
    owner = agent(native);
    ctx.waterfall({}, 'llm/stream', request(native.id), () => (async function* () {})());
    await journal.flush(native.id);
    expect(execute).toHaveBeenCalledWith(
      owner,
      expect.stringContaining('"kind":"agent"'),
      [],
      expect.any(AbortSignal)
    );
    expect(readExportLogs(old.session.snapshotEvents())).toEqual([]);
    expect(readExportLogs(native.snapshotEvents())).toHaveLength(1);
  });

  it('excludes auxiliary calls and unrelated sessions', async () => {
    const next = vi.fn(() => (async function* () {})());
    ctx.waterfall({}, 'llm/stream', {...request(native.id), purpose: 'compaction'}, next);
    ctx.waterfall({}, 'llm/stream', request('different'), next);
    await journal.flush();
    expect(next).toHaveBeenCalledTimes(2);
    expect(execute).not.toHaveBeenCalled();
  });

  it('contains publication failures and reports them without interrupting generation', async () => {
    journal.track(owner);
    execute.mockRejectedValue(new Error('log storage unavailable'));
    const next = vi.fn(() => (async function* () {})());
    ctx.waterfall({}, 'llm/stream', request(native.id), next);
    await journal.flush();
    expect(next).toHaveBeenCalledTimes(1);
    expect(journal.takeErrors(native.id)).toEqual(['log storage unavailable']);
  });

  it('waits for final queued records before disposal', async () => {
    let release!: () => void;
    execute.mockImplementation(async () => {
      await new Promise<void>(resolve => {
        release = resolve;
      });
      return {result: {kind: 'success'}};
    });
    journal.recordVoice(owner, 'voice-1', {kind: 'speech', at: 2000, role: 'user', text: 'hello'});
    const disposing = journal.dispose();
    await Promise.resolve();
    expect(release).toBeTypeOf('function');
    release();
    await disposing;
    expect(journal.takeErrors(native.id)).toEqual([]);
  });
});
