import {EventEmitter} from 'node:events';
import {mkdir, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
// @ts-expect-error: plain JavaScript
import {createLocalAgents} from '../harness/hosts/web/local-agents.mjs';
import {finishLocalTask} from '../harness/hosts/web/task-card.js';

type Message = Record<string, any>;

it('accepts one automatic voice result per local task, even when terminal events are replayed', () => {
  const tasks = new Map<string, object>([['build', {title: 'Build a page', live: true}]]);
  expect(finishLocalTask(tasks, 'build')).toMatchObject({title: 'Build a page', live: false});
  expect(finishLocalTask(tasks, 'build')).toBeNull();
  expect(finishLocalTask(tasks, 'side-question')).toMatchObject({live: false});
  expect(finishLocalTask(tasks, 'side-question')).toBeNull();
});

/** A child process whose stdin lines go to `answer`, which writes records back with `send`. */
class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  got: Message[] = [];
  constructor(readonly file: string, readonly args: string[], readonly cwd: string,
    answer: (child: FakeChild, message: Message) => void) {
    super();
    let buffer = '';
    this.stdin.setEncoding('utf8');
    this.stdin.on('data', (chunk: string) => {
      buffer += chunk;
      for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
        const message = JSON.parse(buffer.slice(0, at));
        buffer = buffer.slice(at + 1);
        this.got.push(message);
        answer(this, message);
      }
    });
    this.stdin.on('finish', () => this.emit('exit', 0));
  }
  send(record: Message) {
    this.stdout.write(`${JSON.stringify(record)}\n`);
  }
  kill() {
    this.emit('exit', null);
  }
}

/**
 * DSH headless: the task on stdin; when it ends, a run's JSON events, then exit 0. A side task (a request while another
 * task runs) answers STEER when it is about making something blue, else looks something up and answers at once.
 */
class DshChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  task = '';
  killed = false;
  release?: () => void;
  constructor(readonly file: string, readonly args: string[], readonly cwd: string, hold = false) {
    super();
    this.stdin.setEncoding('utf8');
    this.stdin.on('data', (chunk: string) => (this.task += chunk));
    this.stdin.on('finish', () => {
      const send = (record: Message) => this.stdout.write(`${JSON.stringify(record)}\n`);
      if (this.task.includes('Another task for this user is already running')) {
        send({type: 'session', sessionId: 'sess-side', cwd});
        if (/blue/.test(this.task.split('\n')[0])) send({type: 'final', text: 'STEER'});
        else {
          send({type: 'tool_call', callId: 's1', tool: 'web_search', input: {query: 'stock market today'}});
          send({type: 'tool_result', callId: 's1', status: 'completed', result: 'ok'});
          send({type: 'final', text: 'Stocks are up a little today.'});
        }
        setTimeout(() => this.emit('exit', 0), 20);
        return;
      }
      send({type: 'session', sessionId: 'sess-1', cwd});
      send({type: 'status', phase: 'turn_start', turn: 1});
      send({type: 'text', text: 'Writing the page.'});
      send({type: 'tool_call', callId: 'k1', tool: 'write', input: {path: 'index.html'}});
      send({type: 'tool_result', callId: 'k1', status: 'completed', result: 'ok'});
      this.release = () => {
        send({type: 'final', text: 'Made index.html.'});
        setTimeout(() => this.emit('exit', 0), 20);
      };
      if (!hold) this.release();
    });
  }
  kill() {
    this.killed = true;
    this.emit('exit', null);
  }
}

/** Pi's RPC: a prompt runs a bash step and a write, then answers; with `hold`, it waits for steer or abort first. */
function pi(hold = false) {
  let steered = '';
  const finish = (child: FakeChild) => {
    child.send({type: 'tool_execution_start', toolCallId: 'c2', toolName: 'write', args: {path: 'index.html'}});
    child.send({type: 'tool_execution_end', toolCallId: 'c2', toolName: 'write', result: {content: []}, isError: false});
    child.send({type: 'message_start', message: {role: 'assistant', content: []}});
    child.send({type: 'message_update', assistantMessageEvent: {type: 'text_delta', delta: 'Made '}});
    const text = `Made index.html.${steered ? ` ${steered}` : ''}`;
    child.send({type: 'message_end', message: {role: 'assistant', content: [{type: 'text', text}], stopReason: 'stop'}});
    child.send({type: 'agent_settled', aborted: false});
  };
  return (child: FakeChild, message: Message) => {
    if (message.type === 'prompt') {
      child.send({id: message.id, type: 'response', command: 'prompt', success: true, data: {disposition: 'started'}});
      child.send({type: 'agent_start'});
      child.send({type: 'tool_execution_start', toolCallId: 'c1', toolName: 'bash', args: {command: 'ls'}});
      child.send({type: 'tool_execution_end', toolCallId: 'c1', toolName: 'bash', result: {content: [{type: 'text', text: 'README.md'}]}});
      if (!hold) finish(child);
    } else if (message.type === 'steer') {
      steered = message.message;
      finish(child);
    } else if (message.type === 'abort') {
      child.send({type: 'agent_settled', aborted: true});
    }
  };
}

/** Codex's app-server: one turn with a command, an approval request, a file change and an answer. */
function codex(child: FakeChild, message: Message) {
  const base = {threadId: 'th-1', turnId: 'turn-1'};
  if (message.method === 'initialize') child.send({id: message.id, result: {}});
  else if (message.method === 'thread/start') child.send({id: message.id, result: {thread: {id: 'th-1'}}});
  else if (message.method === 'turn/start') {
    child.send({id: message.id, result: {turn: {id: 'turn-1', status: 'inProgress'}}});
    child.send({method: 'item/started', params: {...base, item: {type: 'commandExecution', command: 'npm test'}}});
    child.send({id: 77, method: 'item/commandExecution/requestApproval', params: {...base, command: 'curl example.com'}});
  } else if (message.id === 77) {
    child.send({method: 'item/completed', params: {...base, item: {type: 'fileChange', status: 'completed', changes: [{path: 'app.js'}]}}});
    child.send({method: 'item/completed', params: {...base, item: {type: 'agentMessage', text: 'Fixed app.js.', phase: 'final_answer'}}});
    child.send({method: 'turn/completed', params: {threadId: 'th-1', turn: {id: 'turn-1', status: 'completed'}}});
  }
}

describe('local-agents.mjs: delegated tasks for Pi and Codex CLI on this computer', () => {
  let home: string;
  let server: Server;
  let base: string;
  const children: FakeChild[] = [];
  const dshRuns: DshChild[] = [];
  let dshHolds = false;
  let settings: Message = {};
  let piHolds = false;
  const projects: {path: string; revision?: string; directoryCreated?: boolean; published?: boolean}[] = [];
  let refuse: [number, string, string] | undefined;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'amphionlive-local-agents-'));
    // A Codex with its Chrome plugin on: it reaches the user's apps.
    await mkdir(join(home, '.codex'));
    await writeFile(join(home, '.codex', 'config.toml'), 'model = "m"\n\n[plugins."chrome@openai-bundled"]\nenabled = true\n');
    const agents = createLocalAgents({
      gate: () => refuse, home: join(home, 'AmphionLive'), env: {CODEX_HOME: join(home, '.codex')},
      agentSettings: async () => settings,
      async createCallProject() {
        const project = {path: join(home, 'build-' + projects.length), revision: undefined as string | undefined, directoryCreated: false, published: false};
        projects.push(project);
        return {path: project.path, inspect: async () => {
          if (project.revision) return {workspace: project.path, entry: 'index.html', revision: project.revision};
          if (project.directoryCreated) return {workspace: project.path, entry: '', revision: ''};
        }, publish: () => { project.published = true; }, close() {}};
      },
      async folderOf(name: string) {
        return name === 'site' ? home : undefined;
      },
      async run(file: string, args: string[]) {
        if (args[0] === '--version') return `${file} 1.0\n`;
        if (file === 'dsh' && args.includes('--dump-config')) {
          return '- id: jobs\n  name: x\n- id: agent-default-model\n  name: \'@deepseek-ai/dsh-agent-default-model\'\n'
            + '  config:\n    provider: xingluo\n    model: deepseek-v4-1-flash-261017\n# == next\n- id: llm-retry\n';
        }
        return 'Logged in using ChatGPT\n';
      },
      spawnImpl(file: string, args: string[], options: {cwd: string}) {
        if (file === 'dsh') {
          const run = new DshChild(file, args, options.cwd, dshHolds);
          dshRuns.push(run);
          return run;
        }
        const child = new FakeChild(file, args, options.cwd, file === 'pi' ? pi(piHolds) : codex);
        children.push(child);
        return child;
      },
    });
    server = createServer((req, res) => agents.handle(req, res, new URL(req.url!, 'http://localhost')));
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise(done => server.close(done));
    await rm(home, {recursive: true, force: true});
  });

  const post = async (path: string, body: object) =>
    (await fetch(base + path, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)})).json();
  /** The call's records up to and including its next task.result. */
  async function untilResult(call: string, after = 0) {
    const records: Message[] = [];
    for (let i = 0; i < 20; i++) {
      const data = await (await fetch(`${base}/control/agents/events?call=${call}&after=${after}`)).json();
      records.push(...data.events);
      after = data.next;
      if (records.some(record => record.type === 'task.result')) return records;
    }
    throw new Error('no result');
  }

  it('lists the agents that can take tasks', async () => {
    const data = await (await fetch(`${base}/control/agents`)).json();
    expect(data.agents.map((agent: Message) => [agent.id, agent.ready])).toEqual([['pi', true], ['codex', true], ['dsh', true]]);
    expect(data.agents.find((agent: Message) => agent.id === 'codex').apps).toBe(true);
    expect(data.folder).toBe(join(home, 'AmphionLive'));
  });

  it('runs a Pi task in ~/AmphionLive and gives the model its answer', async () => {
    const started = await post('/control/agents/pi/tasks', {call: 'pi-1', text: 'make a page'});
    expect(started).toMatchObject({ok: true, steered: false});
    const records = await untilResult('pi-1');
    const child = children.at(-1)!;
    expect(child.args).toEqual(expect.arrayContaining(['--mode', 'rpc', '--no-extensions', '--thinking', 'low']));
    expect(child.cwd).toBe(join(home, 'AmphionLive'));
    expect((await stat(child.cwd)).isDirectory()).toBe(true);
    expect(child.got[0].message).toMatch(/^make a page\n\n\(Asked by voice/);
    const last = records.filter(record => record.type === 'task.update').at(-1)!;
    expect(last).toMatchObject({task_id: started.task_id, status: 'done', files: [{path: 'index.html'}], output: 'README.md'});
    expect(last.steps.map((step: Message) => step.kind)).toEqual(['run', 'edit']);
    expect(records.at(-1)).toMatchObject({type: 'task.result', status: 'done', text: 'result done\nMade index.html.'});
  });

  it('keeps the preview closed when a lookup creates an empty project', async () => {
    dshHolds = true;
    const call = 'lookup';
    try {
      const {task_id} = await post('/control/agents/dsh/tasks', {call, text: 'Who won the last F1 race?'});
      const project = projects.at(-1)!;
      project.directoryCreated = true;
      // Give the early watcher time to inspect the directory before the backend finishes.
      await new Promise(resolve => setTimeout(resolve, 650));
      dshRuns.at(-1)!.release!();
      const records = await untilResult(call);
      expect(records.some(record => record.task_id === task_id && record.preview)).toBe(false);
      expect(project.published).toBe(false);
    } finally { dshHolds = false; }
  });

  it('publishes the call project before the coding task finishes', async () => {
    dshHolds = true;
    const call = 'early-preview';
    try {
      const {task_id} = await post('/control/agents/dsh/tasks', {call, text: 'Build Snake'});
      projects.at(-1)!.revision = 'first-build';
      let after = 0;
      let preview: Message | undefined;
      while (!preview) {
        const response = await fetch(`${base}/control/agents/events?call=${call}&after=${after}`);
        const batch = await response.json();
        after = batch.next;
        preview = batch.events.find((event: Message) => event.preview);
      }
      expect(preview).toMatchObject({task_id, status: 'running', preview: {entry: 'index.html'}});
      expect(projects.at(-1)!.published).toBe(true);
      dshRuns.at(-1)!.release!();
      await untilResult(call, after);
    } finally { dshHolds = false; }
  });

  it('publishes changed builds across turns of one normal call and keeps another call separate', async () => {
    const initial = projects.length;
    dshHolds = true;
    try {
      for (const [call, text, revision, delivered] of [
        ['snake', 'Build Snake', 'green', true], ['snake', 'Make it purple', 'purple', true],
        ['snake', 'Explain the controls', 'purple', false], ['unrelated', 'Explain HTML', '', false],
      ] as const) {
        const projectIndex = call === 'snake' ? initial : initial + 1;
        const {task_id} = await post('/control/agents/dsh/tasks', {call, text});
        const run = dshRuns.at(-1)!;
        expect(run.task).toContain(projects[projectIndex].path);
        if (text === 'Make it purple') expect(run.args).toEqual(expect.arrayContaining(['--session-id', 'sess-1']));
        projects[projectIndex].revision = revision;
        run.release!();
        let after = 0;
        let records: Message[] = [];
        do {
          const more = await untilResult(call, after);
          records = records.concat(more);
          after = more.at(-1)!.seq;
        } while (!records.some(r => r.task_id === task_id && r.type === 'task.result'));
        const done = records.find(r => r.task_id === task_id && r.type === 'task.update' && r.status === 'done');
        expect(done).toBeDefined();
        if (delivered) expect(done!.preview).toMatchObject({workspace: projects[initial].path, revision});
        else expect(done!.preview).toBeUndefined();
      }
      expect(projects.length).toBe(initial + 2);
      expect(projects[initial + 1].published).toBe(false);
    } finally { dshHolds = false; }
  });

  it('runs a DSH task headless in the folder of the call, and goes on in its session', async () => {
    const first = await post('/control/agents/dsh/tasks', {call: 'dsh-1', text: 'make a page', workspace: 'site'});
    expect(first).toMatchObject({ok: true, steered: false});
    let records = await untilResult('dsh-1');
    const run = dshRuns.at(-1)!;
    // Reasoning low through a patch that keeps the profile's own model.
    const patch = join(tmpdir(), 'amphionlive-dsh-xingluo-deepseek-v4-1-flash-261017-low.yml');
    expect(run.args).toEqual(['--profile', 'headless', '--patch', patch, '--json', '-']);
    expect(await readFile(patch, 'utf8')).toBe("- id: agent-default-model\n  config:\n    provider: xingluo\n"
      + "    model: deepseek-v4-1-flash-261017\n    reasoningEffort: 'low'\n");
    expect(run.cwd).toBe(home);
    expect(run.task).toMatch(/^make a page\n\n\(Asked by voice/);
    const last = records.filter(record => record.type === 'task.update').at(-1)!;
    expect(last).toMatchObject({task_id: first.task_id, status: 'done', files: [{path: 'index.html'}]});
    expect(last.steps.map((step: Message) => step.kind)).toEqual(['edit']);
    expect(records.at(-1)).toMatchObject({type: 'task.result', status: 'done', text: 'result done\nMade index.html.'});
    // A follow-up on the same call continues the session the first run made.
    const after = records.at(-1)!.seq;
    await post('/control/agents/dsh/tasks', {call: 'dsh-1', text: 'make it blue'});
    records = await untilResult('dsh-1', after);
    expect(dshRuns.at(-1)!.args).toEqual(['--profile', 'headless', '--patch', patch, '--json', '--session-id', 'sess-1', '-']);
    expect(records.at(-1)).toMatchObject({type: 'task.result', status: 'done'});
  });

  it('runs the model the AmphionLive config names for the page\'s agents', async () => {
    settings = {pi: {model: 'deepseek/deepseek-flash', thinking: 'low'},
      dsh: {provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'low'}};
    try {
      await post('/control/agents/pi/tasks', {call: 'pi-own', text: 'make a page'});
      await untilResult('pi-own');
      expect(children.at(-1)!.args).toEqual(expect.arrayContaining(['--model', 'deepseek/deepseek-flash', '--thinking', 'low']));
      await post('/control/agents/dsh/tasks', {call: 'dsh-own', text: 'make a page'});
      await untilResult('dsh-own');
      const patch = dshRuns.at(-1)!.args[dshRuns.at(-1)!.args.indexOf('--patch') + 1];
      expect(await readFile(patch, 'utf8')).toBe("- id: agent-default-model\n  config:\n    provider: deepseek-official\n"
        + "    model: deepseek-flash\n    reasoningEffort: 'low'\n");
    } finally {
      settings = {};
    }
  });

  it('passes a request about the running DSH task on to it: the run finishes, then goes on with it in its session', async () => {
    dshHolds = true;
    const first = await post('/control/agents/dsh/tasks', {call: 'dsh-2', text: 'make a page'});
    await new Promise(done => setTimeout(done, 30));
    const working = dshRuns.at(-1)!;
    const second = await post('/control/agents/dsh/tasks', {call: 'dsh-2', text: 'make it blue'});
    expect(second).toMatchObject({ok: true, steered: false});
    // Its own run, in a session of its own, finds it is about the build and answers STEER.
    const side = dshRuns.at(-1)!;
    expect(side).not.toBe(working);
    expect(side.args).not.toContain('--session-id');
    expect(side.task).toMatch(/^make it blue\n[\s\S]*Another task for this user is already running in this folder: "make a page"/);
    await new Promise(done => setTimeout(done, 60));
    dshHolds = false;
    working.release!();
    const records = await untilResult('dsh-2');
    expect(working.killed).toBe(false);
    const next = dshRuns.at(-1)!;
    expect(next).not.toBe(side);
    expect(next.args).toEqual(expect.arrayContaining(['--session-id', 'sess-1']));
    expect(next.task).toMatch(/^While you worked, the user added: make it blue\./);
    // The side task never shows: no card, no result of its own.
    expect(records.some(record => record.task_id === second.task_id)).toBe(false);
    expect(records.filter(record => record.type === 'task.result')).toHaveLength(1);
    expect(records.at(-1)).toMatchObject({type: 'task.result', task_id: first.task_id, status: 'done'});
    const build = records.filter(record => record.type === 'task.update' && record.task_id === first.task_id);
    expect(build.flatMap((record: Message) => record.steps.map((step: Message) => step.text))).toContain('New instruction: make it blue');
  });

  it('answers another DSH request beside the running task, without stopping or waiting for it', async () => {
    dshHolds = true;
    const first = await post('/control/agents/dsh/tasks', {call: 'dsh-3', text: 'build a voice game'});
    await new Promise(done => setTimeout(done, 30));
    const working = dshRuns.at(-1)!;
    const second = await post('/control/agents/dsh/tasks', {call: 'dsh-3', text: "how's the stock market today?"});
    expect(second).toMatchObject({ok: true, steered: false});
    expect(second.task_id).not.toBe(first.task_id);
    const side = dshRuns.at(-1)!;
    expect(side.args).not.toContain('--session-id');
    expect(side.cwd).toBe(working.cwd);
    // The side answer comes first, as a result of its own, while the build still runs.
    let records = await untilResult('dsh-3');
    const result = records.find(record => record.type === 'task.result')!;
    expect(result).toMatchObject({task_id: second.task_id, status: 'done', text: 'result done\nStocks are up a little today.'});
    expect(records.filter(record => record.type === 'task.update' && record.task_id === second.task_id).at(-1))
      .toMatchObject({status: 'done', steps: [{kind: 'search'}]});
    expect(working.killed).toBe(false);
    dshHolds = false;
    working.release!();
    records = await untilResult('dsh-3', result.seq);
    expect(records.filter(record => record.type === 'task.result')).toEqual([
      expect.objectContaining({task_id: first.task_id, status: 'done', text: 'result done\nMade index.html.'})]);
  });

  it('stops a side task on its own cancel, leaving the running task alone', async () => {
    dshHolds = true;
    await post('/control/agents/dsh/tasks', {call: 'dsh-4', text: 'build a voice game'});
    await new Promise(done => setTimeout(done, 30));
    const working = dshRuns.at(-1)!;
    const second = await post('/control/agents/dsh/tasks', {call: 'dsh-4', text: 'what time is it in Tokyo?'});
    await post(`/control/agents/tasks/${second.task_id}/cancel`, {});
    expect(working.killed).toBe(false);
    dshHolds = false;
    working.release!();
    await untilResult('dsh-4');
  });

  it('steers the running task with a new instruction, and stops it on cancel', async () => {
    piHolds = true;
    const first = await post('/control/agents/pi/tasks', {call: 'pi-2', text: 'make a page'});
    const second = await post('/control/agents/pi/tasks', {call: 'pi-2', text: 'make it blue'});
    expect(second).toEqual({ok: true, task_id: first.task_id, steered: true});
    expect((await untilResult('pi-2')).at(-1)).toMatchObject({text: 'result done\nMade index.html. make it blue'});

    const third = await post('/control/agents/pi/tasks', {call: 'pi-3', text: 'a long job'});
    await post(`/control/agents/tasks/${third.task_id}/cancel`, {});
    expect((await untilResult('pi-3')).at(-1)).toMatchObject({type: 'task.result', status: 'stopped', text: 'result stopped'});
    expect(children.at(-1)!.got.map(message => message.type)).toEqual(['prompt', 'abort']);
    piHolds = false;
  });

  it('runs Codex sandboxed with auto-review, in the folder of the call, declining what reaches it', async () => {
    await post('/control/agents/codex/tasks', {call: 'cx-1', text: 'fix the tests', workspace: 'site'});
    const records = await untilResult('cx-1');
    const child = children.at(-1)!;
    expect(child.args).toEqual(['app-server', '--listen', 'stdio://', '--disable', 'hooks']);
    expect(child.cwd).toBe(home);
    expect(child.got.find(message => message.method === 'thread/start')!.params).toEqual({cwd: home,
      sandbox: 'workspace-write', approvalPolicy: 'on-request', approvalsReviewer: 'auto_review'});
    expect(child.got.find(message => message.id === 77)).toEqual({id: 77, result: {decision: 'decline'}});
    const last = records.filter(record => record.type === 'task.update').at(-1)!;
    expect(last.files).toEqual([{path: 'app.js'}]);
    expect(last.steps.map((step: Message) => step.text)).toEqual(['npm test', 'Declined: curl example.com']);
    expect(records.at(-1)).toMatchObject({status: 'done', text: 'result done\nFixed app.js.'});
  });

  it('closes a call’s agent when the call ends, and keeps one agent per call', async () => {
    await post('/control/agents/pi/tasks', {call: 'pi-4', text: 'hello'});
    await untilResult('pi-4');
    expect(await post('/control/agents/codex/tasks', {call: 'pi-4', text: 'again'})).toMatchObject({error: 'other_agent'});
    const child = children.at(-1)!;
    const closed = new Promise(done => child.once('exit', done));
    await post('/control/agents/calls/pi-4/end', {});
    await closed;
    expect(await post('/control/agents/pi/tasks', {call: 'pi-4', text: 'after'})).toMatchObject({error: 'call_ended'});
  });

  it('answers nothing without the Local setup token', async () => {
    refuse = [403, 'bad_token', 'The Local setup token is missing.'];
    const response = await fetch(`${base}/control/agents`);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ok: false, error: 'bad_token'});
    refuse = undefined;
  });
});
