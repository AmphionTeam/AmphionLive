import {beforeEach, describe, expect, it, vi} from 'vitest';
import {Orchestrator, type BackendEvent} from '@amphionlive/core';
import {DelegationTracker} from '@amphionlive/recording';
import {FakeAudioEngine, FakeProvider} from './support/testkit/index.js';
import {decodeAmphionLiveNote, DshHarnessAdapter, liveNoteCommand} from '@amphionlive/host-dsh';
import {workspaceLine} from '../harness/hosts/dsh/src/adapter.js';
import {CODEX_SIGN_IN_COMMAND} from '@amphionlive/core/codex-auth';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {
  DshAnyEvent,
  DshApprovalRequestEvent,
  DshAssistantStreamFrame,
  AmphionLiveNote,
} from '@amphionlive/host-dsh';
import {FakeAgent, FakeCommands, FakeContext, makeEvent, textStream} from './support/dsh-host.js';

/** Collects the live-note payloads a real client would fold out of the log. */
function sessionNotes(events: readonly DshAnyEvent[]): AmphionLiveNote[] {
  const names = new Map<string, string>();
  const notes: AmphionLiveNote[] = [];
  for (const event of events) {
    if (event.type === 'command/run') {
      const data = event.data as {commandId?: string; name?: string};
      if (data.commandId && data.name) names.set(data.commandId, data.name);
    } else if (event.type === 'command/done') {
      const data = event.data as {commandId?: string; kind?: string; text?: string};
      if (data.commandId && names.get(data.commandId) === 'live-note' && data.kind === 'success') {
        const note = decodeAmphionLiveNote(data.text);
        if (note) notes.push(note);
      }
    }
  }
  return notes;
}

function makeRequest(requestId: string): DshApprovalRequestEvent {
  return {
    callId: requestId,
    toolName: 'bash',
    reason: 'Allow bash?',
    signal: new AbortController().signal,
    agent: {id: 'agent-1'} as DshApprovalRequestEvent['agent'],
  };
}

describe('DshHarnessAdapter', () => {
  let root: FakeContext;
  let agent: FakeAgent;
  let commands: FakeCommands;
  let adapter: DshHarnessAdapter;
  let events: BackendEvent[];

  const emitSession = (event: DshAnyEvent) => {
    root.emit('session/event', agent.session, event);
  };

  beforeEach(() => {
    vi.useRealTimers();
    root = new FakeContext();
    agent = new FakeAgent();
    commands = new FakeCommands();
    commands.register(liveNoteCommand());
    root.services.set('commands', commands);
    adapter = new DshHarnessAdapter(root as never, agent as never);
    events = [];
    adapter.onBackendEvent(event => events.push(event));
  });

  it('explains how to switch voice models or install Codex when the ChatGPT login is missing', async () => {
    const codexHome = mkdtempSync(join(tmpdir(), 'amphionlive-dsh-codex-'));
    vi.stubEnv('CODEX_HOME', codexHome);
    try {
      const error = await adapter.getCodexCredential().then(
        () => undefined,
        (reason: unknown) => reason as Error
      );
      expect(error).toBeInstanceOf(Error);
      for (const text of [
        'ChatGPT voice login is required',
        'DSH Settings',
        '/live model',
        'npm install -g @openai/codex',
        CODEX_SIGN_IN_COMMAND,
      ]) {
        expect(error?.message).toContain(text);
      }
    } finally {
      vi.unstubAllEnvs();
      rmSync(codexHome, {recursive: true, force: true});
    }
  });

  it.each([
    ['ACCOUNT_SIGN_IN_REQUIRED', 'signIn', '帮我打开日历'],
    ['MISSING_CREDENTIAL', 'credentials', 'Open the Downloads folder in Finder'],
  ])('reports %s for the delegated turn and clears it on retry', async (code, issue, text) => {
    await adapter.submit({mode: 'new', text, delegationId: 'd1'});
    const message = agent.followups[0];
    expect(message.content).toEqual([{type: 'text', text}]);
    emitSession(makeEvent(1, 'turn/start', {turn: 1}));
    emitSession(makeEvent(2, 'user/message', message));
    const reason = {kind: 'error', error: {code, message: 'provider diagnostic'}};
    emitSession(makeEvent(3, 'turn/end', {reason}));
    expect(adapter.desktopModelIssue).toBe(issue);
    emitSession(makeEvent(4, 'turn/start', {turn: 2}));
    expect(adapter.desktopModelIssue).toBeUndefined();
    emitSession(makeEvent(5, 'turn/end', {reason}));
    expect(adapter.desktopModelIssue).toBeUndefined();
  });

  it('submits a new instruction as a user followup', async () => {
    const taskId = await adapter.submit({text: 'fix the bug', mode: 'new'});
    expect(taskId).toMatch(/^dsh-task-/);
    expect(agent.followups).toHaveLength(1);
    const message = agent.followups[0];
    expect(message.role).toBe('user');
    expect(message.source.kind).toBe('user');
    expect(message.content[0]).toEqual({type: 'text', text: 'fix the bug'});
  });

  it('delivers steer input through agent.steer on the running task', async () => {
    const taskId = await adapter.submit({text: 'work', mode: 'new'});
    emitSession(makeEvent(1, 'turn/start', {turn: 1}));
    const steerId = await adapter.submit({text: 'also do this', mode: 'steer'});
    expect(steerId).toBe(taskId);
    expect(agent.steers).toHaveLength(1);
    expect(agent.steers[0].content[0]).toEqual({type: 'text', text: 'also do this'});
  });

  it('resubmits an interrupt as the same task after the turn ends', async () => {
    const taskId = await adapter.submit({text: 'work', mode: 'new'});
    emitSession(makeEvent(1, 'turn/start', {turn: 1}));
    const interruptId = await adapter.submit({text: 'stop that, do this', mode: 'interrupt'});
    expect(interruptId).toBe(taskId);
    expect(agent.cancels).toEqual([{kind: 'user'}]);

    emitSession(makeEvent(2, 'turn/end', {reason: {kind: 'aborted'}}));
    agent.ctx.emit('agent/status', {status: 'idle'});
    await vi.waitFor(() => expect(agent.followups).toHaveLength(2));
    expect(agent.followups[1].content[0]).toEqual({
      type: 'text',
      text: 'stop that, do this',
    });

    emitSession(makeEvent(3, 'turn/start', {turn: 2}));
    emitSession(makeEvent(4, 'turn/end', {reason: {kind: 'completed'}}));
    expect(events.map(e => e.type)).toEqual(['task.started', 'task.started', 'task.finished']);
  });

  it('joins further interrupt texts into one resubmission', async () => {
    await adapter.submit({text: 'work', mode: 'new'});
    emitSession(makeEvent(1, 'turn/start', {turn: 1}));
    await adapter.submit({text: 'first', mode: 'interrupt'});
    await adapter.submit({text: 'second', mode: 'interrupt'});
    emitSession(makeEvent(2, 'turn/end', {reason: {kind: 'aborted'}}));
    agent.ctx.emit('agent/status', {status: 'idle'});
    await vi.waitFor(() => expect(agent.followups).toHaveLength(2));
    expect(agent.followups[1].content[0]).toEqual({
      type: 'text',
      text: 'first\n\nsecond',
    });
  });

  it('shows the delegation alone in the chat and gives the agent the voice call as a context row just before it', async () => {
    const context = [
      {role: 'user' as const, content: '看看这个文件夹里有什么文件'},
      {role: 'assistant' as const, content: '好，我看看。'},
    ];
    const request = '看看这个文件夹里有什么文件';
    const voiceContext = {
      kind: 'amphionlive-voice-context',
      form: 'notice',
      summary: 'Voice call context',
    };
    // Idle: the context row and the request are claimed together, context first.
    await adapter.submit({
      text: request,
      mode: 'new',
      context,
      currentUserTurn: 0,
      delegationId: 'd1',
    });
    expect(agent.followups.at(-1)!.content).toEqual([{type: 'text', text: request}]);
    expect(agent.injected.at(-1)!.source).toEqual(voiceContext);
    expect(agent.injected.at(-1)!.content[0].text).toMatch(
      /^Voice call events \(oldest first\)[^]*Turn 1 · User[^]*Turn 2 · Voice assistant replied[^]*The next user message is the delegation, based on turn 1\.\n\nUse the language of turn 1/
    );
    // A steer waits for the same step boundary as its context row.
    emitSession(makeEvent(1, 'turn/start', {turn: 1}));
    emitSession(makeEvent(2, 'user/message', agent.followups.at(-1)!));
    agent.status = 'running';
    const injectedBefore = agent.injected.length;
    await adapter.submit({text: '再列一下隐藏文件', mode: 'steer', context, delegationId: 'd2'});
    expect(agent.steers.at(-1)!.content).toEqual([{type: 'text', text: '再列一下隐藏文件'}]);
    expect(agent.injected).toHaveLength(injectedBefore + 1);
    expect(agent.injected.at(-1)!.source).toEqual(voiceContext);
    // A slash command and a delegation without call context go as they are.
    await adapter.submit({text: 'just this', mode: 'steer', delegationId: 'd3'});
    expect(agent.steers.at(-1)!.content).toEqual([{type: 'text', text: 'just this'}]);
    expect(agent.injected).toHaveLength(injectedBefore + 1);
  });

  it('shows a pasted text as the user wrote it and gives the agent the ones it does not name', async () => {
    const earlier = 'Pasted text #1 (sent earlier in this conversation):\nnotes.md';
    await adapter.submit({
      text: '(pasted text #2, below)\n\nPasted text #2:\nTraceback: KeyError\n\n' + earlier,
      mode: 'new',
      delegationId: 'd1',
      pasted: {request: 'Traceback: KeyError', earlier},
    });
    expect(agent.followups.at(-1)!.content).toEqual([{type: 'text', text: 'Traceback: KeyError'}]);
    expect(agent.injected.at(-1)!.content[0].text).toBe(earlier);
    // Named pastes only: nothing for a context row, the text is in the message.
    emitSession(makeEvent(1, 'turn/start', {turn: 1}));
    emitSession(makeEvent(2, 'user/message', agent.followups.at(-1)!));
    agent.status = 'running';
    const injectedBefore = agent.injected.length;
    await adapter.submit({
      text: 'Fix (pasted text #3, below)\n\nPasted text #3:\nx = 1',
      mode: 'steer',
      delegationId: 'd2',
      pasted: {request: 'Fix x = 1'},
    });
    expect(agent.steers.at(-1)!.content).toEqual([{type: 'text', text: 'Fix x = 1'}]);
    expect(agent.injected).toHaveLength(injectedBefore);
  });

  it('splits beside queued transcript notes but not behind another queued turn', async () => {
    const context = [{role: 'user' as const, content: 'Run the tests'}];
    const note = {
      id: 'note',
      role: 'user' as const,
      content: [],
      source: {kind: 'livecode-transcript'},
    };
    // Next-step notes are claimed with the next turn, before the context row: still split.
    Object.assign(agent, {inbox: {nextStep: [note], nextTurn: [], clear() {}}});
    await adapter.submit({
      text: 'Run the tests',
      mode: 'new',
      context,
      currentUserTurn: 0,
      delegationId: 'd1',
    });
    expect(agent.injected).toHaveLength(1);
    expect(agent.followups.at(-1)!.content[0].text).toBe('Run the tests');
    // Another queued turn would be claimed with the context row instead: one message.
    await adapter.cancel(events.find(event => event.type === 'task.submitted')!.taskId);
    Object.assign(agent, {inbox: {nextStep: [], nextTurn: [note], clear() {}}});
    await adapter.submit({
      text: 'Run the tests',
      mode: 'new',
      context,
      currentUserTurn: 0,
      delegationId: 'd2',
    });
    expect(agent.injected).toHaveLength(1);
    expect(agent.followups.at(-1)!.content[0].text).toContain('Handle turn 1.');
  });

  it('keeps the call context in the request when another turn could claim a separate context row first', async () => {
    agent.status = 'running';
    const context = [{role: 'user' as const, content: 'Run the tests'}];
    await adapter.submit({
      text: 'Run the tests',
      mode: 'new',
      context,
      currentUserTurn: 0,
      delegationId: 'd1',
    });
    expect(agent.injected).toHaveLength(0);
    const text = agent.followups.at(-1)!.content[0].text!;
    expect(text).toContain('Delegation · Based on turn 1');
    expect(text).toContain('Handle turn 1.');
  });

  it('recovers an acknowledged correction through the core, DSH adapter, and recorder lifecycle', async () => {
    vi.useFakeTimers();
    const provider = new FakeProvider();
    const tracker = new DelegationTracker();
    provider.onEvent(event => {
      if (event.type === 'delegation.created')
        tracker.created(event.delegationId, event.text, Date.now() / 1000);
    });
    const subscription = adapter.onBackendEvent(event => {
      const at = Date.now() / 1000;
      if (event.type === 'task.submitted') tracker.submitted(event, at);
      if (event.type === 'task.started') tracker.started(event.taskId);
      if (event.type === 'task.finished')
        tracker.outcome(event.taskId, 'finished', event.result, at);
      if (event.type === 'task.failed') tracker.outcome(event.taskId, 'failed', null, at);
    });
    const orchestrator = new Orchestrator(adapter, provider, new FakeAudioEngine());
    const correction = '我说错了，我想找 Hugging Face 上今天的热门项目';
    try {
      await orchestrator.start();
      provider.delegate('github', '找 GitHub 热门项目');
      await vi.advanceTimersByTimeAsync(0);
      agent.status = 'running';
      emitSession(makeEvent(1, 'turn/start', {turn: 1}));
      emitSession(makeEvent(2, 'user/message', agent.followups[0]));
      provider.emit({type: 'turn.done', role: 'user', transcript: correction});
      provider.emit({type: 'turn.done', role: 'assistant', transcript: '好的，我这就去查。'});
      await vi.advanceTimersByTimeAsync(800);
      expect(agent.cancels).toEqual([{kind: 'user'}]);
      expect(agent.followups).toHaveLength(1);
      expect(tracker.records[0]).toMatchObject({
        id: 'github',
        reply: null,
        finishedAt: expect.any(Number),
      });
      expect(tracker.records[1]).toMatchObject({text: correction, raw: null, finishedAt: null});
      emitSession(makeEvent(3, 'assistant/message', {stream: textStream('Stale GitHub result')}));
      emitSession(makeEvent(4, 'turn/end', {reason: {kind: 'aborted'}}));
      agent.status = 'idle';
      agent.ctx.emit('agent/status', {status: 'idle'});
      await vi.advanceTimersByTimeAsync(0);
      // The chat shows the correction as the user's message; the call goes before it as a
      // context row, which DSH folds away.
      expect(agent.followups[1].content).toEqual([{type: 'text', text: correction}]);
      expect(agent.followups[1].source).toEqual({kind: 'user'});
      const context = agent.injected.at(-1)!;
      expect(context.source).toEqual({
        kind: 'amphionlive-voice-context',
        form: 'notice',
        summary: 'Voice call context',
      });
      const call = context.content[0].text!;
      expect(call).toContain('Turn 1 · User (ASR transcript, may be inaccurate)');
      expect(call).toContain('The next user message is the delegation, based on turn 1.');
      expect(call).toContain('Use the language of turn 1');
      expect(call).not.toContain('Handle turn');
      agent.status = 'running';
      emitSession(makeEvent(5, 'turn/start', {turn: 2}));
      emitSession(makeEvent(6, 'user/message', agent.followups[1]));
      emitSession(makeEvent(7, 'assistant/message', {stream: textStream('Hugging Face result')}));
      emitSession(makeEvent(8, 'turn/end', {reason: {kind: 'completed'}}));
      provider.delegate('late-correction', `interrupt: ${correction}`);
      await vi.advanceTimersByTimeAsync(0);
      expect(agent.followups).toHaveLength(2);
      expect(tracker.records[1].reply).toBe('Hugging Face result');
      expect(provider.sessionContexts.some(item => item.text.includes('Hugging Face result'))).toBe(
        true
      );
      expect(provider.sessionContexts.some(item => item.text.includes('Stale GitHub result'))).toBe(
        false
      );
      expect(
        provider.delegationContexts.some(item =>
          item.delegationId.startsWith('amphionlive-redirect-')
        )
      ).toBe(false);
    } finally {
      await orchestrator.stop();
      subscription.dispose();
      adapter.dispose();
      vi.useRealTimers();
    }
  });

  it('keeps a redirect until a delayed abort settles without queuing a steer', async () => {
    vi.useFakeTimers();
    const taskId = await adapter.submit({text: 'work', mode: 'new'});
    emitSession(makeEvent(1, 'turn/start', {turn: 1}));
    agent.status = 'running';
    await adapter.submit({text: 'redirect', mode: 'interrupt'});
    await vi.advanceTimersByTimeAsync(6000);
    expect(agent.steers).toHaveLength(0);
    expect(agent.followups).toHaveLength(1);
    await adapter.submit({text: 'and test it', mode: 'steer'});
    emitSession(makeEvent(2, 'turn/end', {reason: {kind: 'aborted'}}));
    agent.status = 'idle';
    agent.ctx.emit('agent/status', {status: 'idle'});
    await vi.advanceTimersByTimeAsync(1);
    expect(agent.followups).toHaveLength(2);
    expect(agent.followups[1].content[0].text).toBe('redirect\n\nand test it');
    emitSession(makeEvent(3, 'turn/start', {turn: 2}));
    emitSession(makeEvent(4, 'assistant/message', {stream: textStream('Redirected.')}));
    emitSession(makeEvent(5, 'turn/end', {reason: {kind: 'completed'}}));
    expect(events.filter(event => event.type === 'task.failed')).toEqual([]);
    expect(events.at(-1)).toEqual({type: 'task.finished', taskId, result: 'Redirected.'});
    adapter.dispose();
    vi.useRealTimers();
  });

  it('queues the redirect behind a turn that never stops instead of dropping it', async () => {
    vi.useFakeTimers();
    agent.whenIdle = () => new Promise<void>(() => {});
    const taskId = await adapter.submit({text: 'work', mode: 'new'});
    emitSession(makeEvent(1, 'turn/start', {turn: 1}));
    agent.status = 'running';
    await adapter.submit({text: 'redirect', mode: 'interrupt'});
    await vi.advanceTimersByTimeAsync(30_000);
    expect(events.filter(event => event.type === 'update' || event.type === 'task.failed')).toEqual(
      []
    );
    expect(agent.followups.map(message => message.content)).toEqual([
      [{type: 'text', text: 'work'}],
      [{type: 'text', text: 'redirect'}],
    ]);
    // The stuck turn's own end is not read out as the redirect's result.
    emitSession(makeEvent(2, 'turn/end', {reason: {kind: 'completed'}}));
    expect(events.filter(event => event.type === 'task.finished')).toEqual([]);
    emitSession(makeEvent(3, 'turn/start', {turn: 2}));
    expect(events.at(-1)).toEqual({type: 'task.started', taskId});
    adapter.dispose();
    vi.useRealTimers();
  });

  it('starts a voice task inside the running turn that admits it', async () => {
    emitSession(makeEvent(1, 'turn/start', {turn: 1}));
    agent.status = 'running';
    const taskId = await adapter.submit({text: 'also run the tests', mode: 'new'});
    const message = agent.followups.at(-1)!;
    emitSession(makeEvent(2, 'user/message', message));
    expect(events.at(-1)).toEqual({type: 'task.started', taskId});
    emitSession(makeEvent(3, 'turn/end', {reason: {kind: 'completed'}}));
    expect(events.at(-1)).toMatchObject({type: 'task.finished', taskId});
  });

  it('cancels a voice task still queued behind a typed turn without stopping that turn', async () => {
    emitSession(makeEvent(1, 'turn/start', {turn: 1}));
    agent.status = 'running';
    const taskId = await adapter.submit({text: 'queued', mode: 'new'});
    let cleared = 0;
    (agent as {inbox: unknown}).inbox = {
      nextTurn: [agent.followups.at(-1)!],
      nextStep: [],
      clear: () => cleared++,
    };
    await adapter.cancel(taskId);
    expect(cleared).toBe(1);
    expect(agent.cancels).toEqual([]);
    expect(events.at(-1)).toMatchObject({type: 'task.failed', taskId, aborted: true});
  });

  it('keeps the queued task when the interrupting cancel throws', async () => {
    const taskId = await adapter.submit({text: 'work', mode: 'new', delegationId: 'd1'});
    agent.cancel = () => {
      throw new Error('agent disposing');
    };
    await expect(
      adapter.submit({text: 'redirect', mode: 'interrupt', delegationId: 'd2'})
    ).rejects.toThrow('agent disposing');
    expect(events.filter(event => event.type === 'task.submitted')).toHaveLength(1);
    emitSession(makeEvent(1, 'turn/start', {turn: 1}));
    expect(events.at(-1)).toEqual({type: 'task.started', taskId});
  });

  it('cancels only its own task', async () => {
    await adapter.submit({text: 'work', mode: 'new'});
    emitSession(makeEvent(1, 'turn/start', {turn: 1}));
    await adapter.cancel('dsh-task-999');
    expect(agent.cancels).toHaveLength(0);
    await adapter.cancel('dsh-task-1');
    expect(agent.cancels).toEqual([{kind: 'user'}]);
  });

  it('cancels a pending redirect without resuming it on a late abort', async () => {
    vi.useFakeTimers();
    const taskId = await adapter.submit({text: 'work', mode: 'new', delegationId: 'd1'});
    emitSession(makeEvent(1, 'turn/start', {turn: 1}));
    agent.status = 'running';
    await adapter.submit({text: 'redirect', mode: 'interrupt', delegationId: 'd2'});
    await adapter.cancel(taskId);
    emitSession(makeEvent(2, 'turn/end', {reason: {kind: 'aborted'}}));
    agent.status = 'idle';
    agent.ctx.emit('agent/status', {status: 'idle'});
    await vi.advanceTimersByTimeAsync(6000);
    expect(agent.followups).toHaveLength(1);
    expect(events.filter(event => event.type === 'task.failed')).toEqual([
      {type: 'task.failed', taskId, error: 'Task aborted', aborted: true},
    ]);
    adapter.dispose();
    vi.useRealTimers();
  });

  it('reports an accepted instruction before synchronous agent work starts', async () => {
    vi.spyOn(agent, 'followup').mockImplementation(() => {
      emitSession(makeEvent(1, 'turn/start', {turn: 1}));
      return {id: 'inbox-1'};
    });
    const taskId = await adapter.submit({text: 'work', mode: 'new', delegationId: 'd1'});
    expect(events.slice(0, 2)).toEqual([
      {type: 'task.submitted', taskId, delegationId: 'd1', mode: 'new', text: 'work'},
      {type: 'task.started', taskId},
    ]);
  });

  it('names admitted delegations on an intermediate reply, excluding queued instructions', async () => {
    const taskId = await adapter.submit({text: 'GitHub trending', mode: 'new', delegationId: 'd1'});
    emitSession(makeEvent(1, 'turn/start', {turn: 1}));
    emitSession(makeEvent(2, 'user/message', agent.followups[0]));
    await adapter.submit({text: 'also check licenses', mode: 'steer', delegationId: 'd2'});
    emitSession(makeEvent(3, 'assistant/message', {stream: textStream('GitHub results.')}));
    emitSession(makeEvent(4, 'user/message', agent.steers[0]));
    expect(events.filter(event => event.type === 'task.replied')).toEqual([
      {type: 'task.replied', taskId, result: 'GitHub results.', delegationIds: ['d1']},
    ]);
  });

  it('keeps pre-start steering on the accepted task', async () => {
    const taskId = await adapter.submit({text: 'work', mode: 'new', delegationId: 'd1'});
    expect(await adapter.submit({text: 'and test it', mode: 'steer', delegationId: 'd2'})).toBe(
      taskId
    );
    emitSession(makeEvent(1, 'turn/start', {turn: 1}));
    expect(events.find(event => event.type === 'task.started')).toEqual({
      type: 'task.started',
      taskId,
    });
  });

  it('reports cancellation of a task that never started', async () => {
    const taskId = await adapter.submit({text: 'work', mode: 'new', delegationId: 'd1'});
    await adapter.cancel(taskId);
    expect(events.at(-1)).toEqual({
      type: 'task.failed',
      taskId,
      error: 'Task aborted',
      aborted: true,
    });
  });

  it('lists and runs registered commands, declining unknown lines', async () => {
    commands.register({
      name: 'live',
      description: 'voice control',
      handler: async () => ({kind: 'success'}),
    });
    for (const name of ['live-note', 'live-export-log']) {
      commands.register({
        name,
        description: 'internal record',
        handler: async () => ({kind: 'success'}),
      });
      expect(await adapter.runCommand(`/${name} internal-record`)).toBe(false);
    }
    expect(await adapter.listCommands()).toEqual([{name: 'live', description: 'voice control'}]);
    expect(await adapter.runCommand('/live start')).toBe(true);
    expect(commands.executed).toEqual(['/live start']);
    expect(await adapter.runCommand('/unknown thing')).toBe(false);
    expect(await adapter.runCommand('plain text')).toBe(false);
  });

  it('maps a full turn onto task.started/update/task.finished', async () => {
    const taskId = await adapter.submit({text: 'work', mode: 'new'});
    emitSession(makeEvent(1, 'turn/start', {turn: 1}));
    emitSession(makeEvent(2, 'assistant/message', {stream: textStream('All done.')}));
    emitSession(makeEvent(3, 'turn/end', {reason: {kind: 'completed'}}));
    const types = events.map(e => e.type);
    expect(types[0]).toBe('task.started');
    expect(types.at(-1)).toBe('task.finished');
    const finished = events.at(-1) as Extract<BackendEvent, {type: 'task.finished'}>;
    expect(finished.taskId).toBe(taskId);
    expect(finished.result).toBe('All done.');
  });

  it('emits task.replied when a queued message continues the task', async () => {
    const taskId = await adapter.submit({text: 'work', mode: 'new'});
    emitSession(makeEvent(1, 'turn/start', {turn: 1}));
    emitSession(makeEvent(2, 'assistant/message', {stream: textStream('First reply.')}));
    emitSession(
      makeEvent(3, 'user/message', {content: [{type: 'text', text: 'follow-up'}], id: 'm1'})
    );
    emitSession(makeEvent(4, 'assistant/message', {stream: textStream('Second reply.')}));
    emitSession(makeEvent(5, 'turn/end', {reason: {kind: 'completed'}}));

    const replied = events.find(e => e.type === 'task.replied') as
      | Extract<BackendEvent, {type: 'task.replied'}>
      | undefined;
    expect(replied?.taskId).toBe(taskId);
    expect(replied?.result).toBe('First reply.');
    const finished = events.at(-1) as Extract<BackendEvent, {type: 'task.finished'}>;
    expect(finished.result).toBe('Second reply.');
  });

  it('reports tool calls as progress and describes them as activity', async () => {
    vi.useFakeTimers();
    const taskId = await adapter.submit({text: 'work', mode: 'new'});
    emitSession(makeEvent(1, 'turn/start', {turn: 1}));
    emitSession(
      makeEvent(2, 'tool/call', {
        callId: 'c1',
        name: 'bash',
        arguments: '{"command":"ls -la"}',
      })
    );
    expect(events.some(e => e.type === 'progress' && e.text === 'Using tool: bash')).toBe(true);

    vi.advanceTimersByTime(13_000);
    const activity = events.find(e => e.type === 'update' && e.source === 'activity') as
      | Extract<BackendEvent, {type: 'update'}>
      | undefined;
    expect(activity?.text).toContain('Running bash: ls -la');
    expect(activity?.taskId).toBe(taskId);

    emitSession(
      makeEvent(3, 'tool/result', {
        message: {role: 'tool', toolCallId: 'c1', isError: false},
      })
    );
    expect(events.some(e => e.type === 'progress' && e.text === 'Tool bash finished')).toBe(true);
  });

  it('marks an aborted turn as a failed task', async () => {
    await adapter.submit({text: 'work', mode: 'new'});
    emitSession(makeEvent(1, 'turn/start', {turn: 1}));
    emitSession(makeEvent(2, 'turn/end', {reason: {kind: 'aborted'}}));
    const failed = events.at(-1) as Extract<BackendEvent, {type: 'task.failed'}>;
    expect(failed.type).toBe('task.failed');
    expect(failed.aborted).toBe(true);
  });

  it('streams text-delta progress once a complete opening exists', async () => {
    const taskId = await adapter.submit({text: 'work', mode: 'new'});
    emitSession(makeEvent(1, 'turn/start', {turn: 1}));
    agent.ctx.emit('agent/assistant-stream', {
      frame: {
        type: 'chunk',
        chunk: {type: 'text-delta', text: 'One. Two. And more'},
      } as DshAssistantStreamFrame,
    });
    const update = events.find(e => e.type === 'update') as
      | Extract<BackendEvent, {type: 'update'}>
      | undefined;
    expect(update?.taskId).toBe(taskId);
    expect(update?.text).toBe('One. Two.');
  });

  it('emits approval.requested and resolves allow as allowed-once', async () => {
    const outcome = agent.ctx.approvalOutcome(makeRequest('req-1'), async () => 'unavailable');
    expect(events.some(e => e.type === 'approval.requested' && e.requestId === 'req-1')).toBe(true);
    await adapter.answerApproval('req-1', true);
    await expect(outcome).resolves.toBe('allowed-once');
  });

  it('leaves an approval to DSH while voice approvals are off, and reports it meanwhile', async () => {
    adapter.setVoiceApprovals(false);
    let answer: (outcome: 'allowed-once') => void = () => undefined;
    const next = vi.fn(() => new Promise<'allowed-once'>(resolve => (answer = resolve)));
    const outcome = agent.ctx.approvalOutcome(makeRequest('req-s'), next);

    expect(next).toHaveBeenCalledOnce();
    expect(events.filter(e => e.type.startsWith('approval'))).toEqual([
      expect.objectContaining({type: 'approval.requested', requestId: 'req-s', title: 'bash'}),
    ]);
    await expect(adapter.answerApproval('req-s', true)).rejects.toThrow('no longer pending');
    answer('allowed-once');
    await expect(outcome).resolves.toBe('allowed-once');
    expect(events.at(-1)).toEqual({type: 'approval.cancelled', requestId: 'req-s'});
  });

  it('resolves a denied voice approval as rejected', async () => {
    const outcome = agent.ctx.approvalOutcome(makeRequest('req-2'), async () => 'unavailable');
    await adapter.answerApproval('req-2', false);
    await expect(outcome).resolves.toBe('rejected');
  });

  it('withdraws a voice approval that times out', async () => {
    vi.useFakeTimers();
    const outcome = agent.ctx.approvalOutcome(makeRequest('req-t'), async () => 'unavailable');
    const requested = events.find(e => e.type === 'approval.requested');
    expect(requested).toMatchObject({expiresAt: Date.now() + 60_000});
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(outcome).resolves.toBe('unavailable');
    expect(events.at(-1)).toEqual({type: 'approval.cancelled', requestId: 'req-t'});
    vi.useRealTimers();
  });

  it('withdraws a voice approval whose request is aborted', async () => {
    const controller = new AbortController();
    const outcome = agent.ctx.approvalOutcome(
      {...makeRequest('req-a'), signal: controller.signal},
      async () => 'unavailable'
    );
    controller.abort();
    await expect(outcome).resolves.toBe('cancelled');
    expect(events.at(-1)).toEqual({type: 'approval.cancelled', requestId: 'req-a'});
  });

  it('rejects answering an unknown approval request', async () => {
    await expect(adapter.answerApproval('nope', true)).rejects.toThrow('no longer pending');
  });

  it('delegates approvals back to the chain on dispose', async () => {
    const outcome = agent.ctx.approvalOutcome(makeRequest('req-3'), async () => 'cancelled');
    adapter.dispose();
    await expect(outcome).resolves.toBe('cancelled');
    expect(events.some(e => e.type === 'approval.cancelled' && e.requestId === 'req-3')).toBe(true);
  });

  it('delegates approvals when no backend listener is attached', async () => {
    adapter.dispose();
    adapter = new DshHarnessAdapter(root as never, agent as never);
    const outcome = agent.ctx.approvalOutcome(makeRequest('req-4'), async () => 'unavailable');
    await expect(outcome).resolves.toBe('unavailable');
  });

  it('records transcripts as durable livecode/transcript notes', async () => {
    await adapter.recordTranscript([
      {role: 'user', text: 'hello', timestamp: 1},
      {role: 'assistant', text: 'hi', timestamp: 2},
    ]);
    await vi.waitFor(() => {
      const notes = sessionNotes(agent.session.events);
      const transcript = notes.find(note => note.kind === 'transcript');
      expect(transcript?.data.entries.map(e => `${e.role}:${e.text}`)).toEqual([
        'user:hello',
        'assistant:hi',
      ]);
    });
    expect(
      agent.session.events.every(e => e.type === 'command/run' || e.type === 'command/done')
    ).toBe(true);
  });

  it('hands the transcript to the agent as next-step context without starting a turn', async () => {
    await adapter.recordTranscript([
      {role: 'user', text: 'hello', timestamp: 1},
      {role: 'assistant', text: 'hi', timestamp: 2},
    ]);
    expect(agent.injected).toHaveLength(1);
    expect(agent.injected[0]).toMatchObject({
      role: 'user',
      content: [{type: 'text', text: 'User: hello\nAmphionLive: hi'}],
      source: {kind: 'livecode-transcript', form: 'notice', summary: 'Voice transcript'},
    });
    expect(agent.followups).toEqual([]);
    expect(agent.steers).toEqual([]);
  });

  it('publishes UI surface state as livecode notes', async () => {
    adapter.ui.showExchange([
      {role: 'user', text: 'do it'},
      {role: 'assistant', text: 'done'},
    ]);
    adapter.ui.setStatus({state: 'listening'});
    adapter.ui.notify('something happened', 'warning');
    await vi.waitFor(() => {
      const kinds = sessionNotes(agent.session.events).map(note => note.kind);
      expect(kinds).toContain('exchange');
      expect(kinds).toContain('status');
      expect(kinds).toContain('notice');
    });
  });

  it('suppresses quiet-state churn but durably publishes talk and working changes', async () => {
    const settle = () => new Promise(resolve => setTimeout(resolve, 0));
    adapter.ui.setStatus({state: 'listening'});
    adapter.ui.setStatus({state: 'speaking'});
    adapter.ui.setStatus({state: 'listening'});
    await settle();
    expect(sessionNotes(agent.session.events)).toHaveLength(1);
    adapter.ui.setStatus({state: 'listening', talk: 'held'});
    await settle();
    const statuses = sessionNotes(agent.session.events).filter(n => n.kind === 'status');
    expect(statuses).toHaveLength(2);
    expect(statuses.at(-1)?.data.talk).toBe('held');
    adapter.ui.setStatus({state: 'listening', talk: 'held'});
    await settle();
    expect(sessionNotes(agent.session.events).filter(n => n.kind === 'status')).toHaveLength(2);
    for (const talk of ['turn', 'idle'] as const) {
      adapter.ui.setStatus({state: 'listening', talk});
      await settle();
    }
    adapter.ui.setStatus({state: 'listening', talk: 'idle', working: true});
    await settle();
    const final = sessionNotes(agent.session.events).filter(n => n.kind === 'status');
    expect(final.map(note => note.data.talk)).toEqual([undefined, 'held', 'turn', 'idle', 'idle']);
    expect(final.at(-1)?.data.working).toBe(true);
  });

  it('projects user and assistant session events into context items', async () => {
    agent.session.events.push(
      makeEvent(1, 'user/message', {content: [{type: 'text', text: 'build it'}]}),
      makeEvent(2, 'assistant/message', {stream: textStream('built')}),
      makeEvent(3, 'tool/call', {callId: 'c', name: 'bash', arguments: '{}'})
    );
    expect(await adapter.readContext()).toEqual([
      {role: 'user', content: 'build it'},
      {role: 'assistant', content: 'built'},
    ]);
  });

  it("tells the voice the conversation's current workspace", async () => {
    (agent.session as {header?: object}).header = {cwd: '/work/old'};
    agent.session.events.push(
      makeEvent(1, 'user/message', {content: [{type: 'text', text: 'hi'}]}),
      makeEvent(2, 'working-directory/change', {cwd: '/work/AmphionLive'})
    );
    expect(await adapter.readContext()).toEqual([
      {role: 'user', content: 'hi'},
      {role: 'user', content: workspaceLine('/work/AmphionLive')},
    ]);
    expect(workspaceLine('/work/AmphionLive')).toContain('"AmphionLive"');
  });

  it('tracks DSH 0.3 workspace-root/change events and prefers async readEvents()', async () => {
    const snapshotEvents = vi.spyOn(agent.session, 'snapshotEvents');
    (agent.session as {header?: object}).header = {cwd: '/work/old'};
    const asyncEvents = [
      makeEvent(1, 'user/message', {content: [{type: 'text', text: 'check repo'}]}),
      makeEvent(2, 'workspace-root/change', {cwd: '/work/new-root'}),
    ];
    (agent.session as {readEvents?: () => Promise<readonly DshAnyEvent[]>}).readEvents = vi.fn(
      async () => asyncEvents
    );
    expect(await adapter.readContext()).toEqual([
      {role: 'user', content: 'check repo'},
      {role: 'user', content: workspaceLine('/work/new-root')},
    ]);
    expect(snapshotEvents).not.toHaveBeenCalled();
  });

  it('falls back to DSH 0.3 workingDirectory service when no header or event cwd exists', async () => {
    root.services.set('workingDirectory', {get: () => '/work/from-service'});
    agent.session.events.push(
      makeEvent(1, 'user/message', {content: [{type: 'text', text: 'hi'}]})
    );
    expect(await adapter.readContext()).toEqual([
      {role: 'user', content: 'hi'},
      {role: 'user', content: workspaceLine('/work/from-service')},
    ]);
  });

  it('prefers agent.model.current(), then modelSelection.next, then legacy pending for summarizeText', async () => {
    const requests: Array<{provider: string; model: string}> = [];
    root.services.set('llm', {
      stream(options: {provider: string; model: string}) {
        requests.push({provider: options.provider, model: options.model});
        return (async function* () {
          yield {type: 'text-delta', index: 0, text: 'brief'};
          yield {type: 'finish', reason: {kind: 'stop'}};
        })();
      },
    });
    const stateOf = vi.fn(() => ({
      next: {provider: 'p-next', model: 'm-next'},
      pending: {provider: 'p-pending', model: 'm-pending'},
      lastUsed: {provider: 'p-last', model: 'm-last'},
    }));
    root.services.set('sessionProjections', {stateOf});

    // 1. DSH 0.3 agent.model.current() avoids calling deprecated sessionProjections.stateOf
    (agent as {model?: {current(): {provider: string; model: string}}}).model = {
      current: () => ({provider: 'p-agent', model: 'm-agent'}),
    };
    expect(await adapter.summarizeText('code', new AbortController().signal)).toBe('brief');
    expect(requests.at(-1)).toEqual({provider: 'p-agent', model: 'm-agent'});
    expect(stateOf).not.toHaveBeenCalled();

    // 2. Falls back to DSH 0.3 modelSelection.next when agent.model is absent
    delete (agent as {model?: unknown}).model;
    expect(await adapter.summarizeText('code', new AbortController().signal)).toBe('brief');
    expect(requests.at(-1)).toEqual({provider: 'p-next', model: 'm-next'});

    // 3. Falls back to legacy DSH 0.2 modelSelection.pending when next is absent
    stateOf.mockReturnValueOnce({
      pending: {provider: 'p-legacy', model: 'm-legacy'},
      lastUsed: {provider: 'p-last', model: 'm-last'},
    } as never);
    expect(await adapter.summarizeText('code', new AbortController().signal)).toBe('brief');
    expect(requests.at(-1)).toEqual({provider: 'p-legacy', model: 'm-legacy'});
  });

  it('leaves what DSH injects for the agent out of the voice context', async () => {
    const said = (text: string, kind: string) =>
      ({content: [{type: 'text', text}], source: {kind}}) as never;
    agent.session.events.push(
      makeEvent(1, 'user/message', said('The approval policy changed.', 'user-approval')),
      makeEvent(2, 'user/message', said('看看这个项目的测试', 'user')),
      makeEvent(3, 'user/message', said('<system-reminder>AGENTS.md …', 'agent-instructions')),
      makeEvent(4, 'user/message', said('Current runtime context …', 'runtime-context')),
      makeEvent(5, 'assistant/message', {stream: textStream('测试都通过了')}),
      makeEvent(6, 'user/message', said('User: 好的', 'livecode-transcript'))
    );
    expect(await adapter.readContext()).toEqual([
      {role: 'user', content: '看看这个项目的测试'},
      {role: 'assistant', content: '测试都通过了'},
      {role: 'user', content: 'User: 好的'},
    ]);
  });
});
