/**
 * One contract for every HarnessAdapter: the task semantics the core relies on,
 * run against each host through a driver that speaks that host's events. A new
 * host adapter adds a driver here; it does not get its own copy of these cases.
 */
import {afterEach, describe, expect, it, vi} from 'vitest';
import type {BackendEvent, HarnessAdapter} from '@amphionlive/core';
import {PiHarnessAdapter} from '@amphionlive/host-pi';
import {DshHarnessAdapter, liveNoteCommand} from '@amphionlive/host-dsh';
import {ClaudeHarnessAdapter, type HostMessage} from '@amphionlive/host-claude-code';
import {CodexHarnessAdapter} from '@amphionlive/host-codex-cli';
import {createPiFake} from './support/pi-host.js';
import {FakeAgent, FakeCommands, FakeContext, makeEvent, textStream} from './support/dsh-host.js';

interface HostDriver {
  readonly adapter: HarnessAdapter;
  /** The agent begins a run. */
  runStarts(): Promise<void>;
  /** A tool starts and keeps running without output. */
  toolStarts(name: string, args: Record<string, unknown>): Promise<void>;
  /** The run ends normally with this final reply. */
  runFinishes(reply: string): Promise<void>;
  /** The run stops after an abort or cancel. */
  runAborts(): Promise<void>;
  /** Instructions the host delivered to its agent, in order, with how each was delivered. */
  delivered(): Array<{text: string; as: 'message' | 'steer'}>;
  /** How many times the running step was aborted. */
  aborts(): number;
}

function piDriver(): HostDriver {
  const fake = createPiFake();
  const adapter = new PiHarnessAdapter(fake.pi as never);
  adapter.updateContext(fake.context as never);
  return {
    adapter,
    async runStarts() {
      await fake.emit('agent_start', {type: 'agent_start'});
    },
    async toolStarts(name, args) {
      await fake.emit('tool_execution_start', {
        type: 'tool_execution_start',
        toolName: name,
        toolCallId: `call-${name}`,
        args,
      });
    },
    async runFinishes(reply) {
      await fake.emit('message_end', {
        type: 'message_end',
        message: {role: 'assistant', content: [{type: 'text', text: reply}], stopReason: 'stop'},
      });
      await fake.emit('agent_settled', {type: 'agent_settled', aborted: false});
    },
    async runAborts() {
      await fake.emit('agent_settled', {type: 'agent_settled', aborted: true});
      await new Promise(resolve => setImmediate(resolve));
    },
    delivered: () =>
      fake.sentUserMessages.map(({text, options}) => ({
        text,
        as:
          (options as {deliverAs?: string} | undefined)?.deliverAs === 'steer'
            ? 'steer'
            : 'message',
      })),
    aborts: () => fake.context.abort.mock.calls.length,
  };
}

function dshDriver(): HostDriver {
  const root = new FakeContext();
  const agent = new FakeAgent();
  const commands = new FakeCommands();
  commands.register(liveNoteCommand());
  root.services.set('commands', commands);
  const adapter = new DshHarnessAdapter(root as never, agent as never);
  let seq = 0;
  let turn = 0;
  const emit = (type: string, data: unknown) =>
    root.emit('session/event', agent.session, makeEvent(++seq, type, data));
  const delivered: Array<{text: string; as: 'message' | 'steer'}> = [];
  const followup = agent.followup.bind(agent);
  const steer = agent.steer.bind(agent);
  agent.followup = message => {
    delivered.push({text: message.content[0].text ?? '', as: 'message'});
    return followup(message);
  };
  agent.steer = message => {
    delivered.push({text: message.content[0].text ?? '', as: 'steer'});
    return steer(message);
  };
  return {
    adapter,
    async runStarts() {
      agent.status = 'running';
      emit('turn/start', {turn: ++turn});
    },
    async toolStarts(name, args) {
      emit('tool/call', {callId: `call-${name}`, name, arguments: JSON.stringify(args)});
    },
    async runFinishes(reply) {
      emit('assistant/message', {stream: textStream(reply)});
      emit('turn/end', {reason: {kind: 'completed'}});
      agent.status = 'idle';
      agent.ctx.emit('agent/status', {status: 'idle'});
    },
    async runAborts() {
      emit('turn/end', {reason: {kind: 'aborted'}});
      agent.status = 'idle';
      agent.ctx.emit('agent/status', {status: 'idle'});
      await new Promise(resolve => setImmediate(resolve));
    },
    delivered: () => [...delivered],
    aborts: () => agent.cancels.length,
  };
}

function claudeDriver(): HostDriver {
  const sent: HostMessage[] = [];
  const adapter = new ClaudeHarnessAdapter(
    {
      send: message => sent.push(message),
      request: () => Promise.reject(new Error('no mod in this test')),
    },
    async () => undefined
  );
  const delivered: Array<{text: string; as: 'message' | 'steer'}> = [];
  adapter.onDeliver = (text, as) => delivered.push({text, as});
  let turn = 0;
  let turnId = '';
  return {
    adapter,
    async runStarts() {
      turnId = `turn-${++turn}`;
      adapter.turnStarted(turnId);
    },
    async toolStarts(name, args) {
      adapter.toolStarted(`call-${name}`, name, args);
    },
    async runFinishes(reply) {
      adapter.stepStarted();
      adapter.chunks([{kind: 'text', text: reply}]);
      adapter.stepEnded('end_turn', reply);
      adapter.turnCompleted(turnId, reply, 'answer');
    },
    async runAborts() {
      adapter.turnCompleted(turnId, '', 'aborted');
      await new Promise(resolve => setImmediate(resolve));
    },
    delivered: () => [...delivered],
    aborts: () => sent.filter(message => message.type === 'abort').length,
  };
}

function codexDriver(): HostDriver {
  const adapter = new CodexHarnessAdapter('test-thread');
  const delivered: Array<{text: string; as: 'message' | 'steer'}> = [];
  let aborts = 0;
  const drain = () => {
    for (const item of adapter.takeInstructions()) {
      if (item.mode === 'interrupt' || item.mode === 'cancel') aborts++;
      else delivered.push({text: item.text, as: item.mode === 'new' ? 'message' : 'steer'});
    }
  };
  return {
    adapter,
    async runStarts() {
      drain();
    },
    async toolStarts(name, args) {
      adapter.toolStarted('tool', name, args);
    },
    async runFinishes(reply) {
      adapter.finishTask(adapter.activeTaskId!, reply);
      drain();
    },
    async runAborts() {
      adapter.finishTask(adapter.activeTaskId!, '', true);
      drain();
    },
    delivered: () => {
      drain();
      return delivered;
    },
    aborts: () => {
      drain();
      return aborts;
    },
  };
}

const HOSTS: Array<[string, () => HostDriver]> = [
  ['pi', piDriver],
  ['dsh', dshDriver],
  ['claude', claudeDriver],
  ['codex', codexDriver],
];

afterEach(() => {
  vi.useRealTimers();
});

describe.each(HOSTS)('HarnessAdapter contract: %s', (_name, createDriver) => {
  function setup() {
    const host = createDriver();
    const events: BackendEvent[] = [];
    host.adapter.onBackendEvent(event => events.push(event));
    const ofTask = (taskId: string) =>
      events.filter(event => 'taskId' in event && event.taskId === taskId).map(event => event.type);
    return {host, events, ofTask};
  }

  it('reports a new task from start to its final reply under one task id', async () => {
    const {host, events, ofTask} = setup();
    const taskId = await host.adapter.submit({
      text: 'fix the bug',
      mode: 'new',
      delegationId: 'delegation-1',
    });
    await host.runStarts();
    await host.runFinishes('Fixed it.');

    expect(host.delivered()).toEqual([{text: 'fix the bug', as: 'message'}]);
    // DSH cannot tell a final message from one a tool call follows, so it may speak it first.
    expect(ofTask(taskId).filter(type => type !== 'update')).toEqual([
      'task.submitted',
      'task.started',
      'task.finished',
    ]);
    expect(events.at(-1)).toEqual({type: 'task.finished', taskId, result: 'Fixed it.'});
  });

  it('steers the running task without stopping its step', async () => {
    const {host} = setup();
    const taskId = await host.adapter.submit({text: 'work', mode: 'new'});
    await host.runStarts();

    await expect(host.adapter.submit({text: 'also add tests', mode: 'steer'})).resolves.toBe(
      taskId
    );
    expect(host.aborts()).toBe(0);
    expect(host.delivered().at(-1)).toEqual({text: 'also add tests', as: 'steer'});
  });

  it('interrupts the running step and resumes the same task with the new instruction', async () => {
    const {host, events} = setup();
    const taskId = await host.adapter.submit({text: 'work', mode: 'new'});
    await host.runStarts();

    await expect(host.adapter.submit({text: 'do this instead', mode: 'interrupt'})).resolves.toBe(
      taskId
    );
    expect(host.aborts()).toBe(1);
    await host.runAborts();
    expect(host.delivered().at(-1)).toEqual({text: 'do this instead', as: 'message'});
    // The aborted step is not reported as the task's end.
    expect(events.some(event => event.type === 'task.failed')).toBe(false);

    await host.runStarts();
    await host.runFinishes('Done the new way.');
    expect(events.at(-1)).toEqual({type: 'task.finished', taskId, result: 'Done the new way.'});
  });

  it('joins instructions that arrive while an interrupt waits into one resubmission', async () => {
    const {host} = setup();
    await host.adapter.submit({text: 'work', mode: 'new'});
    await host.runStarts();
    await host.adapter.submit({text: 'first', mode: 'interrupt'});
    await host.adapter.submit({text: 'second', mode: 'interrupt'});
    await host.runAborts();

    expect(host.delivered().at(-1)).toEqual({text: 'first\n\nsecond', as: 'message'});
  });

  it('cancels only its own task and reports it as stopped', async () => {
    const {host, events} = setup();
    const taskId = await host.adapter.submit({text: 'work', mode: 'new'});
    await host.runStarts();

    await host.adapter.cancel('some-other-task');
    expect(host.aborts()).toBe(0);
    await host.adapter.cancel(taskId);
    expect(host.aborts()).toBe(1);
    await host.runAborts();
    expect(events.at(-1)).toMatchObject({type: 'task.failed', taskId, aborted: true});

    const next = await host.adapter.submit({text: 'something else', mode: 'steer'});
    expect(next).not.toBe(taskId);
  });

  it('describes a step that runs silently for 12 seconds, then every 30 seconds', async () => {
    vi.useFakeTimers();
    const {host, events} = setup();
    const taskId = await host.adapter.submit({text: 'run the tests', mode: 'new'});
    await host.runStarts();
    await host.toolStarts('bash', {command: 'pnpm test'});

    await vi.advanceTimersByTimeAsync(11_999);
    expect(events.filter(event => event.type === 'update')).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    const first = events.filter(event => event.type === 'update');
    expect(first).toEqual([
      expect.objectContaining({
        type: 'update',
        taskId,
        source: 'activity',
        activity: {tool: 'bash', seconds: 12, repeat: false},
      }),
    ]);
    expect((first[0] as {text: string}).text).toMatch(/\(12s on this step\)$/);

    await vi.advanceTimersByTimeAsync(30_000);
    const updates = events.filter(event => event.type === 'update');
    expect(updates).toHaveLength(2);
    expect((updates[1] as {text: string}).text).toMatch(/\(42s on this step\)$/);
    expect(updates[1]).toMatchObject({activity: {tool: 'bash', seconds: 42, repeat: true}});
  });

  it('says nothing about the interrupted step while the interrupt waits', async () => {
    vi.useFakeTimers();
    const {host, events} = setup();
    await host.adapter.submit({text: 'run the tests', mode: 'new'});
    await host.runStarts();
    await host.toolStarts('bash', {command: 'pnpm test'});
    await host.adapter.submit({text: 'stop, lint instead', mode: 'interrupt'});
    const before = events.length;

    await vi.advanceTimersByTimeAsync(60_000);
    expect(
      events.slice(before).filter(event => event.type === 'update' || event.type === 'progress')
    ).toEqual([]);
  });
});
