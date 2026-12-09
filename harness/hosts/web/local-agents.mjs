/*
 * Delegation to a coding agent on this computer, for the page serve.mjs serves (no account gateway, so no computers
 * of an account): the voice model's `delegate` calls become tasks for Pi or Codex CLI, driven headless over each one's
 * own protocol, and their progress comes back as the task.update records a computer sends through the gateway
 * (task-card.js), so the page shows them the same way.
 *
 *   GET  /control/agents                          -> {ok, folder, agents: [{id, name, ready, version?, reason?, apps?}]}
 *                                                    (apps: Codex has its Chrome, browser or computer-use plugin on)
 *   POST /control/agents/<pi|codex|dsh>/tasks {call, text, workspace?}
 *                                                 -> {ok, task_id, steered}: a new task, or the running one steered
 *                                                    (DSH: a request while a task runs is a task of its own beside it,
 *                                                    unless its run finds the request is about that task: sideTaskPrompt)
 *   GET  /control/agents/events?call=&after=      -> {ok, events, next}: the call's records after `after`, waiting up to
 *                                                    25 s for one; a task.update, or a task.result whose `text` is what
 *                                                    the voice model reads (result done / failed / stopped)
 *   POST /control/agents/tasks/<task_id>/cancel   -> {ok}
 *   POST /control/agents/calls/<call>/end         -> {ok}: the call hung up; its agent stops once its work settles
 *
 * Every route sits behind serve.mjs's Local setup token (`gate`, control.mjs), like the rest of /control/. A call's
 * agent works in the folder the call is about (a workspace added from this computer), else in ~/AmphionLive.
 *   Pi: `pi --mode rpc` (docs/rpc.md in Pi's package), one process per call, Pi's extensions off so its own voice
 *     plugin stays out. Pi has no sandbox: it runs with this user's rights, as Pi always does.
 *   Codex CLI: `codex app-server` (`codex app-server generate-json-schema`), one thread per call in a workspace-write
 *     sandbox, approvals on request and each one decided by Codex's own auto-review: never full access. Its hooks are
 *     off, so the AmphionLive plugin's voice hooks stay out too.
 *   DSH (DeepSeek Harness): `dsh --profile headless --json`, one run per task with the task on stdin, the call's
 *     session carried from run to run (--session-id). Its model and keys are the user's DSH profile's.
 * Which model they run, and how hard it reasons, can be set for the page's tasks alone (the user's own Pi and DSH keep
 * their settings): agents.json beside the AmphionLive config (not in config.json, whose fields every host checks), read at
 * each task, e.g.
 *   {"pi": {"model": "deepseek/deepseek-flash", "thinking": "low"},
 *    "dsh": {"provider": "deepseek-official", "model": "deepseek-flash", "reasoningEffort": "low"}}
 */
import {execFile, spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {homedir, tmpdir} from 'node:os';
import {join} from 'node:path';

const BACKENDS = {pi: {name: 'Pi', command: 'pi'}, codex: {name: 'Codex CLI', command: 'codex'}, dsh: {name: 'DSH', command: 'dsh'}};
const WAIT_MS = 25_000; // a long poll answers within this
const UPDATE_MS = 300; // task.update records at most this often while a task streams
const KEEP_EVENTS = 400; // per call, for a page that polls again after a hiccup
const SETTLE_MS = 10 * 60_000; // a hung-up call's agent gets this long to finish before it is stopped
const FORGET_MS = 30 * 60_000; // an ended call's records are kept this long
const RESULT_CHARS = 4000; // flexislm-contract.ts RESULT_LIMIT_CHARS: the model reads at most this much

const clip = (text, n) => {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};
const tail = (text, n) => (text.length > n ? text.slice(-n) : text);

/** flexislm-contract.ts clipResult: the middle of a long result is cut, both ends kept. */
function clipResult(text) {
  if (text.length <= RESULT_CHARS) return text;
  const half = Math.floor(RESULT_CHARS / 2) - 20;
  return `${text.slice(0, half)}\n...[middle omitted]...\n${text.slice(-half)}`;
}

/** What the voice model reads when a task ends (flexislm-contract.ts: result done / failed / stopped). */
function resultText(status, text) {
  if (status === 'done') return `result done\n${clipResult(text.trim() || 'Done.')}`;
  if (status === 'stopped') return 'result stopped';
  return text ? `result failed\n${clip(text, 300)}` : 'result failed';
}

/**
 * The task as the agent gets it: the user's request, how its answer will be heard, and a note before each main step,
 * which the voice reads when the user asks how it is going (app.js: progressReply).
 */
function taskPrompt(text) {
  return `${text}\n\n(Asked by voice through AmphionLive, a voice assistant. Before each main step, write one short `
    + 'sentence saying what you are doing: the user may ask how it is going. Work quickly, as the user waits on the call: '
    + 'check your work once at most, with no long test runs, then answer. The user hears your final message read '
    + "aloud: end with a short plain answer in the user's language, saying what you did or found. No tables.)";
}

/**
 * A DSH request that came while another task runs: done beside it, in a session of its own, unless it is about that task
 * (a change, an addition, a question how it goes), when its run only answers STEER and the request goes to that task as
 * a new instruction. So "how's the stock market?" is answered while a game is still being built, and "make the robot
 * blue" still reaches the build.
 */
function sideTaskPrompt(text, running) {
  return `${taskPrompt(text)}\n\n(Another task for this user is already running in this folder: "${clip(running, 160)}". `
    + 'Leave it alone: do not edit, move or delete its files and do not stop its processes. If the request above is about '
    + 'that running task (a change or an addition to it, or a question about how it is going), reply with exactly the one '
    + 'word STEER and do nothing else. Otherwise do what it asks now, fast: one or two quick web searches at most when it '
    + 'needs live facts, then answer in two or three spoken sentences with the key numbers, no headings, lists or '
    + 'markdown. The user is waiting on the call while the other task runs.)';
}

const isSteer = text => /^\W*steer\W*$/i.test(String(text ?? '').trim());

/**
 * How hard the page's agents reason (Pi --thinking, DSH reasoningEffort). DeepSeek V4.1 Flash, which both run here, has
 * low, high and max (no medium); thinking off made builds fast but unchecked, so low, the lightest with thinking on.
 */
const AGENT_REASONING = 'low';

/** Reads JSON records split on LF only (Pi's docs/rpc.md: not readline, which also splits on U+2028). */
function readRecords(stream, onRecord) {
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    buffer += chunk;
    for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
      const line = buffer.slice(0, at).replace(/\r$/, '');
      buffer = buffer.slice(at + 1);
      if (!line.trim()) continue;
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }
      onRecord(record);
    }
  });
}

const textOf = content => (Array.isArray(content) ? content : [])
  .filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n').trim();

/** One step on the card for a Pi tool run. */
function piStep(tool, args = {}) {
  if (tool === 'bash') return ['run', args.command];
  if (tool === 'read') return ['read', `Read ${args.path ?? ''}`];
  if (tool === 'edit' || tool === 'write') return ['edit', `${tool === 'edit' ? 'Edit' : 'Write'} ${args.path ?? ''}`];
  if (['grep', 'find', 'ls'].includes(tool)) return ['search', `${tool} ${args.pattern ?? args.path ?? ''}`];
  return ['other', tool];
}

/**
 * Pi over RPC. `on`: step(kind, text), file(path), output(text), said(text), settled(status, text). Commands are fire
 * and forget: Pi answers each with a response record, and what follows arrives as events.
 */
function piDriver(call, on, {spawnImpl, env, settings = {}}) {
  const name = `AmphionLive call ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`;
  const child = spawnImpl('pi', ['--mode', 'rpc', '--no-extensions', ...(settings.model ? ['--model', String(settings.model)] : []),
    '--thinking', String(settings.thinking ?? AGENT_REASONING), '--name', name],
    {cwd: call.folder, env, stdio: ['pipe', 'pipe', 'pipe']});
  let busy = false;
  let said = '';
  let final = '';
  let error = '';
  let stderr = '';
  let seq = 0;
  const running = new Map(); // tool call id -> its start (tool_execution_end does not repeat the arguments)
  const send = record => child.stdin.writable && child.stdin.write(`${JSON.stringify(record)}\n`);
  const settle = (status, text) => {
    busy = false;
    final = error = said = '';
    on.settled(status, text);
  };
  child.stdin.on('error', () => undefined);
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => (stderr = tail(stderr + chunk, 2000)));
  child.on('error', e => settle('failed', `Pi could not start: ${e.message}`));
  child.on('exit', code => {
    if (busy) settle('failed', `Pi stopped (exit ${code}). ${clip(stderr.trim().split('\n').pop(), 200)}`);
  });
  readRecords(child.stdout, record => {
    switch (record.type) {
      case 'response':
        if (record.command === 'prompt' && record.success === false) settle('failed', record.error);
        else if (record.command === 'prompt' && record.data?.disposition === 'handled') settle('done', '');
        break;
      case 'message_start':
        if (record.message?.role === 'assistant') said = '';
        break;
      case 'message_update':
        if (record.assistantMessageEvent?.type === 'text_delta') on.said(said += record.assistantMessageEvent.delta ?? '');
        break;
      case 'message_end':
        if (record.message?.role !== 'assistant') break;
        final = textOf(record.message.content) || final;
        if (record.message.stopReason === 'error') error = record.message.errorMessage || 'the model failed';
        break;
      case 'tool_execution_start':
        running.set(record.toolCallId, record);
        on.step(...piStep(record.toolName, record.args));
        break;
      case 'tool_execution_end': {
        const {args} = running.get(record.toolCallId) ?? {};
        running.delete(record.toolCallId);
        if (record.toolName === 'bash') on.output(textOf(record.result?.content));
        if (['edit', 'write'].includes(record.toolName) && args?.path && !record.isError) on.file(args.path);
        break;
      }
      case 'agent_settled':
        if (record.aborted) settle('stopped', final);
        else if (error && !final) settle('failed', error);
        else settle('done', final);
        break;
    }
  });
  return {
    start(prompt) {
      busy = true;
      send({id: `p${++seq}`, type: 'prompt', message: prompt});
    },
    steer(text) {
      send({id: `s${++seq}`, type: 'steer', message: text});
    },
    cancel() {
      send({id: `a${++seq}`, type: 'abort'});
    },
    close() {
      child.stdin.end();
      setTimeout(() => child.kill(), 5000).unref();
    },
    kill: () => child.kill(),
  };
}

/** One step on the card for a Codex item. */
function codexStep(item) {
  if (item.type === 'commandExecution') return ['run', item.command];
  if (item.type === 'webSearch') return ['search', item.query];
  if (item.type === 'fileChange') return ['edit', (item.changes ?? []).map(change => change.path).join(', ')];
  if (item.type === 'mcpToolCall') return ['other', `${item.server}: ${item.tool ?? ''}`];
  return undefined;
}

/**
 * Codex CLI over its app-server (JSON-RPC, one message per line). The thread is made on the first task and kept for
 * the call, so a follow-up knows what came before. Approvals go to Codex's auto-review; one that still reaches this
 * client is declined, since nobody here can answer it.
 */
function codexDriver(call, on, {spawnImpl, env}) {
  const child = spawnImpl('codex', ['app-server', '--listen', 'stdio://', '--disable', 'hooks'],
    {cwd: call.folder, env, stdio: ['pipe', 'pipe', 'pipe']});
  const waiting = new Map();
  let seq = 0;
  let thread;
  let turn;
  let said = '';
  let final = '';
  let failure = '';
  let stderr = '';
  const write = message => child.stdin.writable && child.stdin.write(`${JSON.stringify(message)}\n`);
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq;
    waiting.set(id, {resolve, reject});
    write({id, method, params});
  });
  const fail = text => {
    for (const {reject} of waiting.values()) reject(new Error(text));
    waiting.clear();
    if (turn !== undefined) {
      turn = undefined;
      on.settled('failed', text);
    }
  };
  child.stdin.on('error', () => undefined);
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => (stderr = tail(stderr + chunk, 2000)));
  child.on('error', e => fail(`Codex could not start: ${e.message}`));
  child.on('exit', code => fail(`Codex stopped (exit ${code}). ${clip(stderr.trim().split('\n').pop(), 200)}`));
  readRecords(child.stdout, message => {
    if (message.id !== undefined && !message.method) {
      const pending = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) pending?.reject(new Error(message.error.message ?? 'Codex refused the request'));
      else pending?.resolve(message.result);
      return;
    }
    if (message.id !== undefined) {
      // A request from Codex. Command and file approvals are declined (auto-review should have taken them); the rest
      // are not this client's to answer.
      const approval = ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(message.method);
      if (approval) on.step('other', `Declined: ${clip(message.params?.command ?? message.params?.reason ?? 'a change', 100)}`);
      write(approval ? {id: message.id, result: {decision: 'decline'}}
        : {id: message.id, error: {code: -32601, message: `${message.method} is not supported by AmphionLive`}});
      return;
    }
    const params = message.params ?? {};
    switch (message.method) {
      case 'item/agentMessage/delta':
        on.said(said += params.delta ?? '');
        break;
      case 'item/started': {
        const step = codexStep(params.item ?? {});
        if (step) on.step(...step);
        break;
      }
      case 'item/completed': {
        const item = params.item ?? {};
        if (item.type === 'agentMessage') {
          if (item.phase !== 'commentary' && item.text) final = item.text;
          said = '';
        } else if (item.type === 'commandExecution' && item.aggregatedOutput) on.output(item.aggregatedOutput);
        else if (item.type === 'fileChange' && item.status !== 'declined') for (const change of item.changes ?? []) on.file(change.path);
        break;
      }
      case 'error':
        if (!params.willRetry) failure = params.error?.message ?? 'Codex failed';
        break;
      case 'turn/completed': {
        const {status, error} = params.turn ?? {};
        turn = undefined;
        const text = final;
        final = said = '';
        if (status === 'interrupted') on.settled('stopped', text);
        else if (status === 'failed') on.settled('failed', error?.message ?? failure);
        else on.settled('done', text);
        failure = '';
        break;
      }
    }
  });
  const input = text => [{type: 'text', text}];
  return {
    async start(prompt) {
      turn = null; // starting: a failure before turn/started still settles the task
      try {
        if (!thread) {
          await request('initialize', {clientInfo: {name: 'amphionlive', version: '1'}, capabilities: {experimentalApi: true}});
          write({method: 'initialized', params: {}});
          thread = (await request('thread/start', {cwd: call.folder, sandbox: 'workspace-write',
            approvalPolicy: 'on-request', approvalsReviewer: 'auto_review'})).thread.id;
        }
        const started = await request('turn/start', {threadId: thread, input: input(prompt)});
        if (turn === null) turn = started.turn.id;
      } catch (error) {
        fail(error.message);
      }
    },
    steer(text) {
      if (turn) request('turn/steer', {threadId: thread, expectedTurnId: turn, input: input(text)}).catch(() => undefined);
    },
    cancel() {
      if (turn) request('turn/interrupt', {threadId: thread, turnId: turn}).catch(() => undefined);
    },
    close() {
      child.stdin.end();
      setTimeout(() => child.kill(), 5000).unref();
    },
    kill: () => child.kill(),
  };
}

/** One step on the card for a DSH tool call. */
function dshStep(tool, input = {}) {
  const name = String(tool ?? '').toLowerCase();
  const path = input.path ?? input.file_path ?? input.filePath ?? '';
  if (/bash|shell|exec|command/.test(name)) return ['run', input.command ?? input.cmd ?? tool];
  if (/write|edit|patch/.test(name)) return ['edit', `${/write/.test(name) ? 'Write' : 'Edit'} ${path}`];
  if (/read|view/.test(name)) return ['read', `Read ${path}`];
  if (/grep|glob|find|search|^ls$/.test(name)) return ['search', `${tool} ${input.pattern ?? input.query ?? path}`];
  return ['other', tool];
}

/**
 * DSH headless (dsh-headless's JSON run events: session, status, text, tool_call, tool_result, final, error). A run
 * answers one task and exits, so each task is a run, in the call's folder, continuing the call's session. A run takes
 * no new input: a new instruction waits for the run's end and goes on in the same session then, so the task's result is
 * the later run's. (Stopping the run for it restarted a build at every remark the voice passed on.)
 */
function dshDriver(call, on, {spawnImpl, env, dshPatch}) {
  let session;
  let child;
  let run; // the run going on: {said, final, error, stderr, tools, settled, stopping, replaced}
  const begin = prompt => {
    const mine = {said: '', final: '', error: '', stderr: '', tools: new Map(), settled: false, stopping: false, replaced: false,
      queued: []};
    run = mine;
    const proc = spawnImpl('dsh', ['--profile', 'headless', ...(dshPatch ? ['--patch', dshPatch] : []), '--json',
      ...(session ? ['--session-id', session] : []), '-'],
      {cwd: call.folder, env, stdio: ['pipe', 'pipe', 'pipe']});
    child = proc;
    const settle = (status, text) => {
      if (mine.settled || mine.replaced) return;
      mine.settled = true;
      on.settled(status, text);
    };
    proc.stdin.on('error', () => undefined);
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', chunk => (mine.stderr = tail(mine.stderr + chunk, 2000)));
    proc.on('error', e => settle('failed', `DSH could not start: ${e.message}`));
    proc.on('exit', code => {
      if (!mine.stopping && mine.final && mine.queued.length) {
        mine.replaced = true; // its answer is not the task's yet: the instructions that came meanwhile go on from it
        begin(taskPrompt(`While you worked, the user added: ${mine.queued.join(' / ')}. Do what that asks of the task, `
          + 'if anything, then answer for the whole task.'));
        return;
      }
      if (mine.stopping) settle('stopped', mine.final);
      else if (mine.final) settle('done', mine.final);
      else settle('failed', mine.error || `DSH stopped (exit ${code}). ${clip(mine.stderr.trim().split('\n').pop(), 200)}`);
    });
    readRecords(proc.stdout, record => {
      if (mine.replaced) return;
      switch (record.type) {
        case 'session':
          if (typeof record.sessionId === 'string') session = record.sessionId;
          break;
        case 'text':
          if (record.text) on.said(mine.said = mine.said ? `${mine.said}\n${record.text}` : record.text);
          break;
        case 'tool_call':
          mine.tools.set(record.callId, record);
          on.step(...dshStep(record.tool, record.input));
          break;
        case 'tool_result': {
          const started = mine.tools.get(record.callId);
          mine.tools.delete(record.callId);
          const name = String(started?.tool ?? '').toLowerCase();
          const path = started?.input?.path ?? started?.input?.file_path ?? started?.input?.filePath;
          if (/bash|shell|exec|command/.test(name)) on.output(String(record.result ?? ''));
          if (/write|edit|patch/.test(name) && path && record.status !== 'error') on.file(path);
          break;
        }
        case 'final':
          mine.final = String(record.text ?? '');
          break;
        case 'error':
          mine.error = String(record.message ?? 'DSH failed');
          break;
      }
    });
    proc.stdin.end(prompt);
  };
  return {
    start: begin,
    steer(text) {
      if (run && !run.settled && !run.replaced) run.queued.push(text);
      else begin(taskPrompt(`A new instruction for the task you were working on: ${text}`));
    },
    cancel() {
      if (run && !run.settled) {
        run.stopping = true;
        child?.kill();
      }
    },
    close() {
      child?.kill();
    },
    kill: () => child?.kill(),
  };
}

const DRIVERS = {pi: piDriver, codex: codexDriver, dsh: dshDriver};

class AgentError extends Error {
  constructor(status, code, message) {
    super(message);
    Object.assign(this, {status, code});
  }
}

function send(response, status, body) {
  response.writeHead(status, {'content-type': 'application/json', 'cache-control': 'no-store'});
  response.end(JSON.stringify(body));
}

async function readBody(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 64 * 1024) throw new AgentError(413, 'too_large', 'request too large');
    chunks.push(chunk);
  }
  try {
    return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  } catch {
    throw new AgentError(400, 'bad_json', 'the request is not JSON');
  }
}

/**
 * `gate(request)`: serve.mjs's token check (control.gate), undefined when the request may pass. `folderOf(name)`: the
 * path of a workspace added from this computer, else undefined.
 */
export function createLocalAgents({gate, createCallProject, folderOf = async () => undefined, agentSettings = async () => ({}),
  home = join(homedir(), 'AmphionLive'),
  env = process.env, spawnImpl = spawn, run = (file, args) => new Promise((resolve, reject) =>
    execFile(file, args, {timeout: 15_000, env}, (error, stdout, stderr) => (error ? reject(error) : resolve(`${stdout}${stderr}`))))} = {}) {
  const calls = new Map();
  const starting = new Map();
  const tasks = new Map(); // task id -> call

  /** Whether Codex reaches the user's apps: one of its Chrome, browser or computer-use plugins is enabled. */
  async function codexApps() {
    const text = await readFile(join(env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml'), 'utf8').catch(() => '');
    return /\[plugins\."(?:chrome|browser|computer-use|unified-computer-use)@[^"]*"\]\s*\n\s*enabled\s*=\s*true/.test(text);
  }

  /** The headless profile's own default model ({provider, model}), read once from its composed config. */
  let dshProfileModel;
  function dshDefaultModel() {
    dshProfileModel ??= run('dsh', ['--profile', 'headless', '--dump-config']).then(text => {
      const [, block = ''] = /- id: agent-default-model\n(?:[^\n]*\n)*?  config:\n((?: {4}[^\n]*\n)+)/.exec(text) ?? [];
      return {provider: /^ {4}provider: (\S+)$/m.exec(block)?.[1], model: /^ {4}model: (\S+)$/m.exec(block)?.[1]};
    }, () => ({}));
    return dshProfileModel;
  }

  /**
   * A patch for the page's DSH runs: the model the settings name, else the profile's own, at the settings' reasoning
   * effort, else AGENT_REASONING. A patch replaces the entry's whole config, so it always names the provider and model;
   * when neither can be found, no patch, and DSH runs as its profile says.
   */
  async function dshPatch(settings = {}) {
    const fallback = settings.provider && settings.model ? {} : await dshDefaultModel();
    const provider = String(settings.provider ?? fallback.provider ?? '');
    const model = String(settings.model ?? fallback.model ?? '');
    if (!/^[\w.-]+$/.test(provider) || !/^[\w.:/-]+$/.test(model)) return undefined;
    const effort = String(settings.reasoningEffort ?? AGENT_REASONING).replace(/[^\w-]/g, '');
    const text = `- id: agent-default-model\n  config:\n    provider: ${provider}\n    model: ${model}\n    reasoningEffort: '${effort}'\n`;
    const path = join(tmpdir(), `amphionlive-dsh-${provider}-${model.replace(/[^\w-]/g, '_')}-${effort}.yml`);
    await writeFile(path, text);
    return path;
  }

  async function agents() {
    const list = await Promise.all(Object.entries(BACKENDS).map(async ([id, {name, command}]) => {
      const version = await run(command, ['--version']).then(out => clip(out.split('\n')[0], 60), () => undefined);
      if (!version) return {id, name, ready: false, reason: 'not_installed'};
      if (id === 'codex' && !/logged in/i.test(await run('codex', ['login', 'status']).catch(e => `${e.stdout ?? ''}${e.stderr ?? ''}`)))
        return {id, name, ready: false, version, reason: 'signed_out'};
      return {id, name, ready: true, version, ...(id === 'codex' ? {apps: await codexApps()} : {})};
    }));
    return {ok: true, folder: home, agents: list};
  }

  function emit(call, record) {
    call.events.push({seq: ++call.seq, ...record});
    if (call.events.length > KEEP_EVENTS) call.events.splice(0, call.events.length - KEEP_EVENTS);
    for (const wake of call.waiters) wake();
    call.waiters.clear();
  }

  function update(call, now = false, task = call.task) {
    if (!task || task.hidden) return;
    const record = () => ({type: 'task.update', task_id: task.id, status: task.status, title: task.title,
      steps: task.steps.slice(-8), files: task.files, output: task.output, summary: task.summary, detail: task.detail,
      started_at: task.started, ...(task.preview && {preview: task.preview})});
    if (now) {
      clearTimeout(task.timer);
      task.timer = undefined;
      emit(call, record());
    } else {
      task.timer ??= setTimeout(() => {
        task.timer = undefined;
        emit(call, record());
      }, UPDATE_MS);
    }
  }

  const liveTasks = call => [call.task, ...(call.sides ?? [])].filter(task => task?.live);

  /** A side task's run answered STEER: its request goes to the running task as a new instruction, and it never shows. */
  function steerFromSide(call, side) {
    call.sides.delete(side);
    side.driver?.close();
    side.live = false;
    if (call.task?.live) {
      call.aliases.set(side.id, call.task.id);
      steer(call, side.text);
    } else if (!call.ended) {
      startOwn(call, side.text).catch(error => console.error(`agents: ${error?.message ?? error}`));
    }
  }

  function steer(call, text) {
    call.driver.steer(text);
    call.task.steps.push({kind: 'other', text: clip(`New instruction: ${text}`, 160)});
    update(call);
  }

  /** A driver for the call's own task (`side` undefined: call.task, whichever it is), or for one side task. */
  function makeDriver(call, side) {
    const current = () => side ?? call.task;
    const show = task => {
      // A side task shows once its run starts working (a tool call): until then it may still answer STEER.
      if (task.hidden) {
        task.hidden = false;
        update(call, true, task);
      }
    };
    const on = {
      step(kind, text) {
        const task = current();
        if (!task?.live || !text) return;
        show(task);
        task.steps.push({kind, text: clip(text, 160)});
        if (task.steps.length > 30) task.steps.shift();
        update(call, false, task);
      },
      file(path) {
        const task = current();
        if (!task || task.files.some(file => file.path === path)) return;
        task.files.push({path});
        update(call, false, task);
      },
      output(text) {
        const task = current();
        if (!task?.live || !text) return;
        task.output = tail(text, 1500);
        update(call, false, task);
      },
      said(text) {
        const task = current();
        if (!task?.live) return;
        task.summary = tail(text.trim(), 600);
        update(call, false, task);
      },
      async settled(status, text) {
        const task = current();
        if (!task?.live) return;
        if (side && status === 'done' && isSteer(text)) {
          const shown = !task.hidden;
          steerFromSide(call, task);
          if (shown) {
            Object.assign(task, {status: 'done', summary: 'Passed on to the running task.'});
            update(call, true, task);
          }
          return;
        }
        show(task);
        clearTimeout(task.previewTimer);
        Object.assign(task, {live: false, status, summary: clip(text, 600), detail: status === 'done' ? text : ''});
        if (!side && status === 'done' && call.project && !call.ended) {
          call.settling = call.project.inspect().then(preview => {
            if (!call.ended && preview?.entry && preview.revision !== task.beforeRevision) {
              call.project.publish();
              task.preview = preview;
            }
          }).catch(() => undefined);
          await call.settling;
        }
        if (status === 'failed' && text) task.detail = text;
        update(call, true, task);
        emit(call, {type: 'task.result', task_id: task.id, status, text: resultText(status, text)});
        if (side) {
          call.sides.delete(task);
          task.driver?.close();
        }
        if (call.ended && !liveTasks(call).length) finish(call);
      },
    };
    return DRIVERS[call.backend](call, on, {spawnImpl, env, dshPatch: call.dshPatch, settings: call.settings});
  }

  function finish(call) {
    clearTimeout(call.settleTimer);
    call.driver?.close();
    call.driver = undefined;
    for (const side of call.sides ?? []) side.driver?.close();
    call.sides?.clear();
    call.closed = true;
    for (const wake of call.waiters) wake();
    call.waiters.clear();
    setTimeout(() => {
      call.project?.close();
      calls.delete(call.id);
      for (const [id, owner] of tasks) if (owner === call) tasks.delete(id);
    }, FORGET_MS).unref();
  }

  async function startTask(backend, body) {
    const id = String(body.call ?? '').trim().slice(0, 100);
    const text = String(body.text ?? '').trim().slice(0, 8000);
    if (!id || !text) throw new AgentError(400, 'bad_request', 'call and text are required');
    let call = calls.get(id);
    if (call?.ended) throw new AgentError(409, 'call_ended', 'this call has ended');
    if (call && call.backend !== backend) throw new AgentError(409, 'other_agent', 'this call already works with another agent');
    if (!call) {
      const folder = (body.workspace && await folderOf(String(body.workspace))) || home;
      if (folder === home) await mkdir(home, {recursive: true});
      call = {id, backend, folder, events: [], seq: 0, waiters: new Set(), sides: new Set(), aliases: new Map()};
      if (!body.workspace && createCallProject) call.project = await createCallProject();
      calls.set(id, call);
    }
    if (call.task?.live) {
      if (backend === 'dsh') return startSide(call, text);
      steer(call, text);
      return {ok: true, task_id: call.task.id, steered: true};
    }
    if (!call.driver) {
      call.settings = (await agentSettings().catch(() => ({})))?.[backend] ?? {};
      if (backend === 'dsh') call.dshPatch = await dshPatch(call.settings);
    }
    const task = await startOwn(call, text);
    return {ok: true, task_id: task.id, steered: false};
  }

  function newTask(text, extra = {}) {
    return {id: `t-${randomUUID().slice(0, 8)}`, live: true, status: 'running', title: clip(text, 80), steps: [],
      files: [], output: '', summary: '', detail: '', started: Date.now() / 1000, ...extra};
  }

  /** The call's own task, in the call's session. */
  async function startOwn(call, text) {
    const task = newTask(text);
    let prompt = taskPrompt(text);
    if (call.project) {
      task.beforeRevision = (await call.project.inspect())?.revision;
      prompt += `\nIf the caller asks you to build or edit a playable web page or game, put the browser-ready files in ${call.project.path}. `
        + 'Start with index.html and relative assets (for a nested build entry, write preview.json with its relative HTML '
        + 'path in the entry field). Use the same project for follow-up edits, and in-memory fallbacks for browser storage. '
        + 'The call previews a page once it exists. No web server is needed. '
        + 'For research, fact lookup or other tasks, leave this project alone and answer the request directly.';
    }
    call.task = task;
    tasks.set(task.id, call);
    call.driver ??= makeDriver(call);
    update(call, true);
    if (call.project && task.beforeRevision === undefined) {
      // Detect the first page during the build, including when the first task creates the directory early.
      const check = async () => {
        const preview = await call.project.inspect().catch(() => undefined);
        if (!task.live || call.ended) return;
        if (preview?.entry) {
          call.project.publish();
          task.preview = preview;
          update(call, true, task);
        } else task.previewTimer = setTimeout(check, 500).unref();
      };
      task.previewTimer = setTimeout(check, 500).unref();
    }
    await call.driver.start(prompt);
    return task;
  }

  /** A DSH request while the call's task runs: a run of its own beside it, hidden until it starts working. */
  function startSide(call, text) {
    const side = newTask(text, {text, hidden: true});
    call.sides.add(side);
    tasks.set(side.id, call);
    side.driver = makeDriver(call, side);
    side.driver.start(sideTaskPrompt(text, call.task.title));
    return {ok: true, task_id: side.id, steered: false};
  }

  async function events(id, after) {
    const call = calls.get(id);
    if (!call) return {ok: true, events: [], next: after};
    const pending = () => call.events.filter(event => event.seq > after);
    if (!pending().length && !call.closed) {
      await new Promise(resolve => {
        const timer = setTimeout(resolve, WAIT_MS);
        call.waiters.add(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    const list = pending();
    return {ok: true, events: list, next: list.length ? list.at(-1).seq : after, closed: Boolean(call.closed)};
  }

  function cancel(taskId) {
    const call = tasks.get(taskId);
    if (!call) return {ok: true};
    const id = call.aliases.get(taskId) ?? taskId;
    const side = [...call.sides].find(task => task.id === id);
    if (side?.live) side.driver?.cancel();
    else if (call.task?.id === id && call.task.live) call.driver?.cancel();
    return {ok: true};
  }

  function endCall(id) {
    const call = calls.get(id);
    if (!call || call.ended) return {ok: true};
    call.ended = true;
    if (!liveTasks(call).length) finish(call);
    else call.settleTimer = setTimeout(() => {
      call.driver?.kill();
      for (const task of liveTasks(call)) task.live = false;
      finish(call);
    }, SETTLE_MS);
    return {ok: true};
  }

  async function route(request, url) {
    const {pathname} = url;
    const {method} = request;
    if (pathname === '/control/agents' && method === 'GET') return agents();
    const start = /^\/control\/agents\/(pi|codex|dsh)\/tasks$/.exec(pathname);
    if (start && method === 'POST') {
      const body = await readBody(request);
      const key = String(body.call ?? '').trim().slice(0, 100);
      // Serialize initialization/steering for one call when two delegate frames arrive together.
      const pending = (starting.get(key) ?? Promise.resolve()).catch(() => undefined)
        .then(async () => {
          await calls.get(key)?.settling;
          return startTask(start[1], body);
        });
      starting.set(key, pending);
      try { return await pending; }
      finally { if (starting.get(key) === pending) starting.delete(key); }
    }
    if (pathname === '/control/agents/events' && method === 'GET')
      return events(url.searchParams.get('call') ?? '', Number(url.searchParams.get('after')) || 0);
    const stop = /^\/control\/agents\/tasks\/([\w-]+)\/cancel$/.exec(pathname);
    if (stop && method === 'POST') return cancel(stop[1]);
    const end = /^\/control\/agents\/calls\/([^/]+)\/end$/.exec(pathname);
    if (end && method === 'POST') return endCall(decodeURIComponent(end[1]));
    throw new AgentError(404, 'not_found', 'not found');
  }

  async function handle(request, response, url) {
    const refused = gate(request);
    if (refused) {
      request.resume();
      return send(response, refused[0], {ok: false, error: refused[1], message: refused[2]});
    }
    try {
      send(response, 200, await route(request, url));
    } catch (error) {
      if (error instanceof AgentError) return send(response, error.status, {ok: false, error: error.code, message: error.message});
      console.error(`agents ${request.method} ${url.pathname}: ${error?.message ?? error}`);
      send(response, 500, {ok: false, error: 'internal', message: 'internal error'});
    }
  }

  /** Stops every agent this server started (serve.mjs exits). */
  function stopAll() {
    for (const call of calls.values()) call.driver?.kill();
  }

  return {handle, stopAll};
}
