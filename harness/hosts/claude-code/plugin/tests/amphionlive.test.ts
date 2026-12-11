import type {On} from 'claude-code';
import {expect, mock, test} from 'claude-code/testing';
import {PROTOCOL_VERSION, type HostMessage, type ModEvent, type ModReply} from '../hooks/protocol';

const SOCKET = '/tmp/amphionlive-test.sock';

/**
 * Stands in for the host process: it writes `lines` on stdout once started
 * (after `startMs` on the mocked clock), more with `write`, and answers each
 * event the mod posts with `reply`. Returns the events received.
 */
function fakeHost(
  on: On,
  lines: HostMessage[],
  reply: (event: ModEvent) => ModReply = () => ({}),
  startMs = 0,
  files: string[] = []
): {
  events: ModEvent[];
  logged: string[];
  spawned: string[][];
  session: {id: string};
  write: (line: HostMessage) => void;
  exit: () => void;
  settle: () => Promise<void>;
  advance: (ms: number) => Promise<void>;
} {
  const events: ModEvent[] = [];
  const logged: string[] = [];
  const session = {id: 'session-1'};
  const spawned: string[][] = [];
  const queue = [...lines];
  let ended = false;
  let wake = () => {};
  const clock = mock.clock(on);
  mock.env(on, {HOME: '/home/someone'});
  on('session.start', (_$, e) => ({cwd: e.cwd}));
  on('session.id', () => ({value: session.id}));
  on('fs.exists', (_$, e) => ({value: files.includes(e.path)}));
  on('command.register', (_$, e) => ({value: {command: e.name}}));
  on('tool.register', (_$, e) => ({value: {tool: e.name}}));
  on('command.run', () => ({text: ''}));
  on('ui.status', () => ({value: undefined}));
  on('ui.log', (_$, e) => {
    if (e.to === 'transcript') logged.push(e.text);
    return {value: undefined};
  });
  on('ui.toast', () => ({value: undefined}));
  on('ui.invalidate', () => ({value: undefined}));
  on('process.spawn', async function* (_$, e) {
    spawned.push([...e.argv]);
    if (startMs > 0) await clock.sleep(startMs);
    for (;;) {
      if (queue.length > 0) {
        const text = queue
          .splice(0)
          .map(line => `${JSON.stringify(line)}\n`)
          .join('');
        yield {stream: 'stdout' as const, text};
        continue;
      }
      if (ended) break;
      await new Promise<void>(resolve => (wake = resolve));
    }
    return {value: {code: 0, signal: null}};
  });
  on('http.fetch', (_$, e) => {
    expect(e.init?.socketPath).toBe(SOCKET);
    const event = JSON.parse(e.init?.body ?? '{}') as ModEvent;
    events.push(event);
    return {value: {status: 200, ok: true, headers: {}, text: JSON.stringify(reply(event))}};
  });
  return {
    events,
    logged,
    spawned,
    session,
    write: line => {
      queue.push(line);
      wake();
    },
    exit: () => {
      ended = true;
      wake();
    },
    settle: clock.settle,
    advance: clock.advance,
  };
}

const READY: HostMessage = {type: 'ready', socket: SOCKET, version: PROTOCOL_VERSION};
const HELLO: ModEvent = {type: 'hello', sessionId: 'session-1', cwd: '/work', interactive: true};
/** The host wants the agent's turns: voice is on. */
const LISTENING: HostMessage = {
  type: 'switches',
  switches: {say: false, guidance: true, typed: false, recordSetup: false, events: true},
};
const START = {cwd: '/work', surface: 'terminal', isInteractive: true} as const;

test('runs no host and relays nothing in a session that never asks for voice', async ($, on) => {
  const host = fakeHost(on, [READY]);
  on('turn.start', (_$, e) => ({turnId: e.turnId}));
  on('tool.call', () => ({result: 'ok', text: 'ok'}));
  await $.session.start(START);
  await $.turn.start({turnId: 'turn-1', text: 'hello'} as never);
  await $.tool.call({tool: 'Bash', tool_use_id: 'call-1', command: 'ls'} as never);
  await host.settle();
  expect(host.spawned).toEqual([]);
  expect(host.events).toEqual([]);
});

test('starts the host on the first /live and says hello on its socket', async ($, on) => {
  const host = fakeHost(on, [READY, {type: 'footer', text: '○ AmphionLive standby'}]);
  await $.session.start(START);
  await host.settle();
  expect(host.spawned).toEqual([]);
  await $.command.run({command: 'live', args: 'status'} as never);
  await host.settle();
  expect(host.spawned[0]?.[0]).toBe('node');
  expect(host.spawned[0]?.[1]).toMatch(/dist\/src\/host\.js$/);
  expect(host.events).toEqual([HELLO, {type: 'live', args: 'status'}]);
  host.exit();
});

test('starts the host with the session while remembered switches ask for it', async ($, on) => {
  const host = fakeHost(on, [READY], () => ({}), 0, [
    '/home/someone/.claude/amphionlive/autostart',
  ]);
  await $.session.start(START);
  await host.settle();
  expect(host.spawned).toHaveLength(1);
  expect(host.events).toEqual([HELLO]);
  host.exit();
});

test('ends a host that speaks another protocol and says so', async ($, on) => {
  const host = fakeHost(on, [{type: 'ready', socket: SOCKET, version: PROTOCOL_VERSION + 1}]);
  await $.session.start(START);
  const first = await $.command.run({command: 'live', args: 'status'} as never);
  await host.settle();
  expect(first.text).toContain('the voice host speaks another protocol');
  expect(first.text).toContain('pnpm build');
  expect(host.events).toEqual([]);
  // No second host this session, and no waiting for one.
  const again = await $.command.run({command: 'live', args: 'status'} as never);
  expect(again.text).toEqual(first.text);
  expect(host.spawned).toHaveLength(1);
});

test("relays the agent's turns and tools only while the host wants them", async ($, on) => {
  const host = fakeHost(on, [READY], event =>
    event.type === 'tool.end' ? {steers: ['Use port 8080 instead.']} : {}
  );
  on('turn.start', (_$, e) => ({turnId: e.turnId}));
  on('tool.call', () => ({result: 'ok', text: 'ok'}));
  await $.session.start(START);
  await $.command.run({command: 'live', args: 'status'} as never);
  await host.settle();
  // Up, but voice off: nothing is relayed.
  await $.turn.start({turnId: 'turn-1', text: 'hello'} as never);
  const quiet = await $.tool.call({tool: 'Bash', tool_use_id: 'call-1', command: 'ls'} as never);
  expect(quiet.context).toBeUndefined();
  expect(host.events.map(event => event.type)).toEqual(['hello', 'live']);

  host.write(LISTENING);
  await host.settle();
  await $.turn.start({turnId: 'turn-2', text: 'again'} as never);
  const ran = await $.tool.call({tool: 'Bash', tool_use_id: 'call-2', command: 'ls'} as never);
  expect(ran.context).toEqual(['Use port 8080 instead.']);
  expect(host.events.map(event => event.type)).toEqual([
    'hello',
    'live',
    'turn.start',
    'tool.start',
    'tool.end',
  ]);
  host.exit();
});

test('starts the host for the say tool and answers what it says', async ($, on) => {
  const host = fakeHost(on, [READY], event =>
    event.type === 'say' ? {text: 'AmphionLive voice is off; nothing was said.', isError: true} : {}
  );
  await $.session.start(START);
  const said = await $.tool.call({
    tool: 'mcp__amphionlive__say',
    tool_use_id: 'call-3',
    kind: 'report',
    message: 'Tests pass.',
  } as never);
  expect(host.spawned).toHaveLength(1);
  expect(said.isError).toBe(true);
  expect(said.text).toBe('AmphionLive voice is off; nothing was said.');
  expect(host.events).toEqual([HELLO, {type: 'say', kind: 'report', message: 'Tests pass.'}]);
  host.exit();
});

test('after /clear, ends voice and binds the host to the new session', async ($, on) => {
  const host = fakeHost(on, [READY, LISTENING]);
  on('turn.start', (_$, e) => ({turnId: e.turnId}));
  on('session.end', (_$, e) => ({sessionId: e.sessionId}));
  await $.session.start(START);
  await $.command.run({command: 'live', args: 'start'} as never);
  await host.settle();
  await $.session.end({reason: 'clear', sessionId: 'session-1'} as never);
  host.session.id = 'session-2';
  await $.turn.start({turnId: 'turn-1', text: 'hello'} as never);
  await host.settle();
  expect(host.events).toEqual([
    HELLO,
    {type: 'live', args: 'start'},
    {type: 'end'},
    {type: 'hello', sessionId: 'session-2', cwd: '/work', interactive: true},
    {type: 'turn.start', turnId: 'turn-1', text: 'hello'},
  ]);
  host.exit();
});

test('gives typed prompts to the voice while text goes to it', async ($, on) => {
  const host = fakeHost(
    on,
    [READY, {...LISTENING, switches: {...LISTENING.switches, typed: true}}],
    event => (event.type === 'prompt' ? {handled: true} : {})
  );
  await $.session.start(START);
  await $.command.run({command: 'live', args: 'start'} as never);
  await host.settle();
  const submitted = await $.prompt.submit({
    text: 'what is it doing?',
    wait: false,
    origin: {kind: 'composer'},
  } as never);
  expect(submitted).toEqual({drop: 'Sent to the AmphionLive voice.'});
  host.exit();
});

test('waits for a host that starts late, then says hello first', async ($, on) => {
  const host = fakeHost(on, [READY], () => ({}), 25_000);
  await $.session.start(START);
  const early = $.command.run({command: 'live', args: 'status'} as never);
  await host.advance(20_000);
  expect((await early).text).toContain('still starting');
  await host.advance(5_000);
  await $.command.run({command: 'live', args: 'status'} as never);
  await host.settle();
  expect(host.events).toEqual([HELLO, {type: 'live', args: 'status'}]);
  host.exit();
});

test("opens the dialog pane from the person's command and keeps it between questions", async ($, on) => {
  const host = fakeHost(on, [READY]);
  const panes: string[] = [];
  on('ui.open', (_$, e) => {
    panes.push(`open ${e.title}`);
    return {value: {isPlaced: true as const}};
  });
  on('ui.close', (_$, e) => {
    panes.push(`close ${e.id}`);
    return {value: undefined};
  });
  const pane = () =>
    $.ui.render({
      component: 'Pane',
      requestId: 'amphionlive-dialog',
      surface: 'terminal',
      props: {},
    } as never) as Promise<{type: string} | {props: {children: unknown}}>;
  await $.session.start(START);
  await $.command.run({command: 'live', args: 'devices'} as never);
  expect(host.events.at(-1)).toEqual({type: 'live', args: 'devices', hold: true});
  expect(panes).toEqual(['open AmphionLive']);

  host.write({
    type: 'request',
    id: 1,
    request: {kind: 'select', title: 'Microphone', options: ['a', 'b']},
  });
  await host.settle();
  await pane();
  await $.ui.press({plugin: 'amphionlive', key: 'option-1'});
  await host.settle();
  expect(host.events.at(-1)).toEqual({type: 'reply', id: 1, ok: true, value: 1});
  // Another question of the same command may follow, so the pane stays, still drawing a
  // control so that it keeps the keys.
  expect(panes).toEqual(['open AmphionLive', 'open Microphone']);
  expect(JSON.stringify(await pane())).toContain('option-1');

  // The next question replaces it in the same pane.
  host.write({type: 'request', id: 2, request: {kind: 'input', title: 'Model', value: 'm'}});
  await host.settle();
  expect(JSON.stringify(await pane())).toContain('"value":"m"');
  await $.ui.input({plugin: 'amphionlive', key: 'value', text: 'gpt-x'});
  await host.settle();
  expect(host.events.at(-1)).toEqual({type: 'reply', id: 2, ok: true, value: 'gpt-x'});

  host.write({type: 'released'});
  await host.settle();
  expect(panes).toEqual([
    'open AmphionLive',
    'open Microphone',
    'open Model',
    'close amphionlive-dialog',
  ]);
  host.exit();
});

test('answers /live setup with the setting picked under the switches', async ($, on) => {
  const host = fakeHost(on, [READY]);
  on('ui.open', () => ({value: {isPlaced: true as const}}));
  on('ui.close', () => ({value: undefined}));
  await $.session.start(START);
  await $.command.run({command: 'live', args: 'setup'} as never);
  host.write({
    type: 'request',
    id: 1,
    request: {
      kind: 'setup',
      title: 'AmphionLive settings',
      hint: 'Esc closes',
      rows: [
        {
          id: 'ptt',
          label: 'Push-to-talk',
          description: 'Talk only after /live talk',
          enabled: false,
        },
      ],
      actions: [{id: 'voice', label: 'Voice', description: 'Pick the voice'}],
    },
  });
  await host.settle();
  await $.ui.render({
    component: 'Pane',
    requestId: 'amphionlive-dialog',
    surface: 'terminal',
    props: {},
  } as never);
  await $.ui.press({plugin: 'amphionlive', key: 'row-ptt'});
  await host.settle();
  expect(host.events.at(-1)).toEqual({type: 'setup.toggle', id: 'ptt', enabled: true});
  await $.ui.press({plugin: 'amphionlive', key: 'action-voice'});
  await host.settle();
  expect(host.events.at(-1)).toEqual({type: 'reply', id: 1, ok: true, value: 'voice'});
  host.exit();
});

test("shows AmphionLive's state just above the prompt", async ($, on) => {
  const host = fakeHost(on, [READY]);
  const band = async (hasSurvey = false) => {
    const tree = (await $.ui.render({
      component: 'AbovePrompt',
      surface: 'terminal',
      props: {hasSurvey, isWorking: false, maxRows: 10},
    } as never)) as {children?: unknown[]} | null | undefined;
    return tree?.children?.join('') ?? null;
  };
  await $.session.start(START);
  await $.command.run({command: 'live', args: 'start'} as never);
  await host.settle();
  const shown = [await band()];
  host.write({type: 'footer', text: '● AmphionLive listening ▃'});
  await host.settle();
  shown.push(await band(), await band(true));
  host.write({type: 'footer', text: null});
  await host.settle();
  shown.push(await band());
  // Voice stopping: the last footer wins however the writes interleave.
  host.write({type: 'footer', text: '● AmphionLive listening ▅'});
  host.write({type: 'footer', text: '◌ AmphionLive stopping…'});
  host.write({type: 'footer', text: null});
  await host.settle();
  shown.push(await band());
  expect(shown).toEqual([null, '● AmphionLive listening ▃', null, null, null]);
  host.exit();
});

test('writes what was said into the conversation as log lines', async ($, on) => {
  const host = fakeHost(on, [READY]);
  await $.session.start(START);
  await $.command.run({command: 'live', args: 'start'} as never);
  await host.settle();
  host.write({type: 'log', text: '› Run the tests.'});
  host.write({type: 'log', text: 'On it.'});
  await host.settle();
  expect(host.logged).toEqual(['› Run the tests.', 'On it.']);
  host.exit();
});

test('writes a notice of several lines as one row per line', async ($, on) => {
  const host = fakeHost(on, [READY]);
  await $.session.start(START);
  await $.command.run({command: 'live', args: 'start'} as never);
  await host.settle();
  host.write({
    type: 'notify',
    text: 'AmphionLive · /tmp/config.json\n\nmodel (default)\nkey missing',
    level: 'warning',
  });
  await host.settle();
  expect(host.logged).toEqual(['AmphionLive · /tmp/config.json', 'model (default)', 'key missing']);
  host.exit();
});

test('a native interruption hangs up while a spoken redirect keeps voice on', async ($, on) => {
  const host = fakeHost(on, [READY, LISTENING]);
  on('turn.complete', () => ({text: ''}));
  on('turn.abort', () => ({value: undefined}));
  await $.session.start(START);
  await $.command.run({command: 'live', args: 'start'} as never);
  await host.settle();
  host.write({type: 'abort', turnId: 'spoken'});
  await host.settle();
  const complete = (turnId: string) =>
    $.turn.complete({
      turnId,
      reason: 'aborted',
      isAborted: true,
      answer: '',
      durationMs: 1,
    } as never);
  await complete('spoken');
  await host.settle();
  expect(host.events.filter(e => e.type === 'live' && e.args === 'stop')).toHaveLength(0);
  await complete('keyboard');
  await host.settle();
  expect(host.events.at(-1)).toEqual({type: 'live', args: 'stop'});
  host.exit();
});
