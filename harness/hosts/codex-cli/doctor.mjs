/** Check the public Codex app-server inventory and optionally exercise a real read-only Codex turn. */
import {spawn, execFile} from 'node:child_process';
import {createInterface} from 'node:readline';
import {promisify} from 'node:util';
import {existsSync, readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

const plugin = 'amphionlive-codex@amphionlive';
const events = [
  'sessionStart',
  'userPromptSubmit',
  'preToolUse',
  'postToolUse',
  'stop',
  'interrupt',
  'sessionEnd',
];
const run = promisify(execFile);
const cwd = process.cwd();

function codexDataDirectory() {
  const root = process.env.CODEX_HOME ?? join(homedir(), '.codex');
  const current = join(root, 'amphionlive');
  const legacy = join(root, 'livecode');
  return process.env.AMPHIONLIVE_CODEX_DIR ?? process.env.LIVECODE_CODEX_DIR ??
    (!existsSync(current) && existsSync(legacy) ? legacy : current);
}

async function inventory() {
  const child = spawn('codex', ['app-server', '--listen', 'stdio://'], {
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const lines = createInterface({input: child.stdout})[Symbol.asyncIterator]();
  const timer = setTimeout(() => child.kill(), 25_000);
  let failure;
  child.on('error', e => {
    failure = e;
  });
  child.stdin.on('error', e => {
    failure = e;
  });
  let seq = 0;
  async function request(method, params) {
    const id = ++seq;
    child.stdin.write(JSON.stringify({id, method, params}) + '\n');
    for (;;) {
      const line = await lines.next();
      if (line.done) throw failure ?? Error('Codex closed the setup check or timed out.');
      const msg = JSON.parse(line.value);
      if (msg.id !== id || msg.method) continue;
      if (msg.error) throw Error(method + ' failed. Check that Codex CLI supports plugin hooks.');
      return msg.result;
    }
  }
  try {
    await request('initialize', {
      clientInfo: {name: 'amphionlive-setup', version: '1'},
      capabilities: {experimentalApi: true},
    });
    child.stdin.write('{"method":"initialized","params":{}}\n');
    const hooks = (await request('hooks/list', {cwds: [cwd]})).data
      .flatMap(group => group.hooks)
      .filter(h => h.pluginId === plugin);
    const skills = (await request('skills/list', {cwds: [cwd]})).data.flatMap(
      group => group.skills
    );
    const servers = (
      await request('mcpServerStatus/list', {serverName: 'amphionlive', detail: 'full'})
    ).data;
    const mcp = servers.find(s => s.pluginId === plugin && s.name === 'amphionlive');
    const missingHooks = events.filter(event => !hooks.some(h => h.eventName === event));
    const review = events.filter(event =>
      hooks.some(
        h =>
          h.eventName === event && (!h.enabled || !['trusted', 'managed'].includes(h.trustStatus))
      )
    );
    const skill = skills.some(
      s =>
        s.enabled &&
        s.name.split(':').pop() === 'live' &&
        (s.name.startsWith('amphionlive-codex:') || /[/\\]amphionlive-codex[/\\]/.test(s.path))
    );
    const tools =
      !!mcp &&
      !mcp.toolsError &&
      ['live', 'listen', 'say', 'task_result'].every(tool => Object.hasOwn(mcp.tools, tool));
    const models = (await request('model/list', {})).data;
    const suggestedModel = models.find(m => m.isDefault)?.model ?? null;
    return {skill, tools, missingHooks, review, suggestedModel};
  } finally {
    clearTimeout(timer);
    child.stdin.end();
    child.kill();
  }
}

async function checkTurn() {
  const args = ['exec', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', '--json'];
  // Never persist a model selection. An explicit override also lets a user test before changing their default.
  const index = process.argv.indexOf('--model');
  if (index !== -1) {
    const model = process.argv[index + 1];
    if (!model || !/^[a-zA-Z0-9_.:-]+$/.test(model))
      throw Error('Enter a valid model ID after --model.');
    args.push('--model', model);
  }
  args.push(
    'AmphionLive setup check. If your supplied AmphionLive SessionStart hook context contains an MCP sessionId, reply exactly LIVE_CONTEXT_OK. Otherwise reply CONTEXT_MISSING. Do not echo the ID, use tools, or open the microphone.'
  );
  let output;
  let failed = false;
  let diagnostic = '';
  try {
    const reply = run('codex', args, {timeout: 90_000, maxBuffer: 4 * 1024 * 1024});
    reply.child.stdin.end();
    output = (await reply).stdout;
  } catch (error) {
    failed = true;
    diagnostic = error.killed ? 'Timed out waiting for Codex.' : 'Codex exited before replying.';
    output = error.stdout || '';
    if (!output) return {state: 'failed', reason: diagnostic.slice(0, 240)};
  }
  const log = output
    .split('\n')
    .filter(Boolean)
    .flatMap(line => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
  const error = log.find(e => e.type === 'turn.failed' || e.type === 'error');
  const issue = JSON.stringify(error ?? {});
  if (error && !log.some(e => e.type === 'turn.completed'))
    return {
      state:
        /model.{0,180}(not supported|not available|does not exist|access)|unsupported.model/i.test(
          issue
        )
          ? 'model'
          : /401|not logged in|unauthorized|authentication/i.test(issue)
            ? 'login'
            : 'failed',
    };
  const id = log.find(e => e.type === 'thread.started')?.thread_id;
  const dir = codexDataDirectory();
  const context =
    typeof id === 'string' &&
    /^[a-zA-Z0-9-]+$/.test(id) &&
    existsSync(join(dir, 'plugin', 'context', id + '.json'));
  if (failed || !log.some(e => e.type === 'turn.completed'))
    return {state: 'failed', reason: diagnostic.slice(0, 240)};
  const reply = log.some(
    e =>
      e.type === 'item.completed' &&
      e.item?.type === 'agent_message' &&
      e.item.text?.trim() === 'LIVE_CONTEXT_OK'
  );
  return {state: context && reply ? 'passed' : 'context'};
}

try {
  const check = await inventory();
  const dir = codexDataDirectory();
  check.activity = {};
  for (const stage of ['status', 'call']) {
    try {
      const data = JSON.parse(
        readFileSync(join(dir, 'plugin', 'setup-' + stage + '.json'), 'utf8')
      );
      if (Number.isSafeInteger(data.at) && typeof data.cwd === 'string')
        check.activity[stage] = {at: data.at, cwd: data.cwd};
    } catch {
      /* No successful user action recorded yet. */
    }
  }
  const ready = check.skill && check.tools && !check.review.length && !check.missingHooks.length;
  if (ready && process.argv.includes('--test')) check.turn = await checkTurn();
  if (process.argv.includes('--json')) console.log(JSON.stringify(check));
  else {
    console.log(
      'AmphionLive skill: ' +
        (check.skill ? 'loaded' : 'missing') +
        '\nVoice tools: ' +
        (check.tools ? 'loaded' : 'missing')
    );
    if (!check.skill || !check.tools || check.missingHooks.length)
      console.log('In Terminal: amphionlive-codex install, then rerun amphionlive-codex doctor.');
    if (check.review.length)
      console.log(
        'In Codex: /hooks → open each listed event → highlight the row with Source “Plugin - amphionlive-codex@amphionlive” → review its command → press t if the footer shows “t trust”, then Esc to review the next event. Enable any trusted row that is unchecked.\nEvents: ' +
          check.review.join(', ')
      );
    if (ready) console.log('All seven hooks are trusted and enabled.');
    if (ready && !check.turn)
      console.log(
        'In Terminal: amphionlive-codex doctor --test checks a real Codex reply and session context without opening your microphone.'
      );
    if (check.turn?.state === 'model')
      console.log(
        'Codex rejected the model. In Codex, type /model and choose an available model.' +
          (check.suggestedModel
            ? '\nTo test a session-only choice: amphionlive-codex doctor --test --model ' +
              check.suggestedModel
            : '')
      );
    else if (check.turn?.state === 'login')
      console.log('In Terminal: codex login, then retry the test.');
    else if (check.turn && check.turn.state !== 'passed')
      console.log(
        'Test did not pass (' +
          check.turn.state +
          '). Start or resume Codex in this project, ask it to use $live status, then retry.'
      );
    if (check.turn?.state === 'passed')
      console.log(
        'Verified a real Codex reply and its AmphionLive session context. Inside Codex, type $live status and approve the tool if prompted. Then type $live to call and $live again to hang up.'
      );
    if (!ready || (check.turn && check.turn.state !== 'passed')) process.exitCode = 1;
  }
} catch (error) {
  console.error('AmphionLive setup check: ' + error.message);
  process.exitCode = 1;
}
