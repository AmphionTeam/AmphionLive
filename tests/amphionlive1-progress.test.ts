import {afterEach, expect, it, vi} from 'vitest';
import type {AudioEngine, AudioTransportEvent, FrontendNotice} from '../harness/core/src/types.js';
import {AmphionLiveRuntime} from '../harness/provider/amphionlive1/src/runtime.js';
import {AmphionLiveDuplexFrontend} from '../harness/provider/amphionlive1/src/frontend.js';

const progress = (text: string): FrontendNotice => ({type: 'progress', text});
const result = (text: string): FrontendNotice => ({
  type: 'result',
  outcome: 'done',
  text,
  openingHeard: false,
  delegationId: 'amphionlive-delegation-1',
});
const second = Buffer.alloc(32000);

function clock() {
  let now = 0;
  const rt = new AmphionLiveRuntime({now: () => now});
  return {
    rt,
    deliver(at: number, notice: FrontendNotice) {
      now = at;
      return rt.deliver(notice);
    },
    tick(at: number, pcm = second) {
      now = at;
      return rt.addAudio(pcm)[0]!;
    },
  };
}

it.each([
  [670, 700],
  [985, 1015],
  [800, 3900],
])(
  'only sends the result when commentary arrives at %i ms and finishes at %i ms (#158)',
  (start, end) => {
    const {deliver, tick} = clock();
    const text = 'The script now prints the first 50 primes.';
    deliver(start, progress(text));
    for (let at = 1000; at < end; at += 1000) expect(tick(at).events).toEqual([]);
    deliver(end, result(text));
    const boundary = Math.ceil(end / 1000) * 1000;
    expect(tick(boundary).events).toEqual(['result done\n' + text]);
    expect(tick(boundary + 1000).events).toEqual([]);
  }
);

it('sends the newest note once, keeps the silence gate and never drops distinct results', () => {
  const {deliver, tick} = clock();
  deliver(0, progress('one'));
  deliver(500, progress('two'));
  expect(deliver(2850, progress('two')).spoken).toBe(false);
  expect(tick(3000).events).toEqual([]);
  expect(tick(4000, Buffer.alloc(32000, 32)).events).toEqual([]);
  expect(tick(5000).events).toEqual(['progress\ntwo']);
  deliver(5100, progress('three'));
  expect(tick(12000).events).toEqual([]);
  expect(tick(13000).events).toEqual(['progress\nthree']);
  deliver(13500, result('A'));
  deliver(13900, result('B'));
  expect(tick(14000).events).toEqual(['result done\nA', 'result done\nB']);
});

it('releases a waiting result after the user speaks, still respecting the silence gate', () => {
  const {rt, deliver, tick} = clock();
  deliver(0, progress('Working'));
  expect(tick(4000).events).toEqual(['progress\nWorking']);
  rt.replyStarted();
  rt.replyAudio(Buffer.from([1, 0]), 60, 48000);
  deliver(4200, result('Done'));
  expect(tick(5000, Buffer.alloc(32000, 32)).events).toEqual([]);
  expect(tick(6000).events).toEqual(['result done\nDone']);
});

it('does not attribute an unrelated later reply to stale progress', () => {
  const {rt, deliver, tick} = clock();
  deliver(0, progress('Working'));
  expect(tick(4000).events).toEqual(['progress\nWorking']);
  tick(12000);
  rt.replyStarted();
  rt.replyAudio(Buffer.from([1, 0]), 0, 48000);
  deliver(12100, result('Done'));
  expect(tick(13000).events).toEqual(['result done\nDone']);
});

it('does not debounce intermediate answers, approvals or typed input', () => {
  const {deliver, tick} = clock();
  deliver(980, {type: 'replied', text: 'First run', delegationId: 'one', openingHeard: false});
  expect(tick(1000).events).toEqual(['progress\nFirst run']);
  deliver(9900, {
    type: 'approval',
    approval: {title: 'Approve this', summary: 'Check', riskCategory: 'low'},
  });
  deliver(9920, {type: 'user.text', n: 1, text: 'next task'});
  const unit = tick(10000);
  expect(unit.events[0]).toContain('Approve this');
  expect(unit.userText[0]).toContain('next task');
});

it('drops pending commentary when a typed correction arrives before the next unit', () => {
  const {deliver, tick} = clock();
  deliver(0, progress('Printing 20 primes'));
  deliver(3950, {type: 'user.text', n: 1, text: 'Actually 50'});
  const unit = tick(4000);
  expect(unit.userText[0]).toContain('Actually 50');
  expect(unit.events).toEqual([]);
});

it('does not let a previous instruction delay a newer task or suppress its repeated note', () => {
  const {rt, deliver, tick} = clock();
  deliver(0, progress('old'));
  rt.newRequest();
  expect(tick(4000).events).toEqual([]);
  deliver(4001, progress('new'));
  expect(tick(8000).events).toEqual(['progress\nnew']);
  rt.replyStarted();
  rt.replyAudio(Buffer.from([1, 0]), 0, 48000);
  rt.replyEnded(true);
  expect(deliver(8100, progress('new')).spoken).toBe(false);
  rt.newRequest();
  expect(deliver(8200, progress('new')).spoken).toBe(true);
});

afterEach(() => {
  vi.useRealTimers();
});

// Exercise the real delegation frontend, including the PCM clock, delivery
// through the ledger and the distinction between queued and audible speech.
async function speaking() {
  vi.useFakeTimers();
  const handlers = new Map<string, (event: {data?: unknown}) => void>();
  const tools: string[] = [];
  let mic: (e: AudioTransportEvent) => void;
  const socket = {
    send(data: string | Buffer) {
      if (typeof data !== 'string') return;
      const frame = JSON.parse(data);
      if (frame.type === 'input.text') tools.push(frame.text);
    },
    close() {},
    addEventListener: (type: string, cb: (event: {data?: unknown}) => void) =>
      handlers.set(type, cb),
  };
  const audio = {
    sendData() {},
    onTransportEvent(cb: typeof mic) {
      mic = cb;
      return {dispose() {}};
    },
    setSpeakerSuppressed: async () => {},
  } as unknown as AudioEngine;
  const client = new AmphionLiveDuplexFrontend(
    {apiKey: '', websocketUrl: 'ws://localhost'},
    'delegation',
    () => socket
  );
  const connected = client.connect(
    {model: '', voice: '', instructions: '', initialItems: []},
    audio
  );
  const send = (data: object) => handlers.get('message')!({data: JSON.stringify(data)});
  handlers.get('open')!({});
  send({type: 'session.ready'});
  await connected;
  send({
    type: 'tool_call',
    frame: 1,
    name: 'delegate',
    arguments: {kind: 'task', text: 'Run the primes script'},
  });
  function tick(ms = 1000) {
    vi.advanceTimersByTime(ms);
    mic({type: 'data', message: {type: 'audio.input', audio: second.toString('base64')}});
  }
  client.deliver(progress('Running the script.'));
  for (let i = 0; i < 4; ++i) tick();
  expect(tools.splice(0)).toEqual(['progress\nRunning the script.']);
  send({type: 'reply.started', frame: 51});
  const pcm = (level: number) =>
    handlers.get('message')!({data: new Int16Array(24000).fill(level)});
  return {client, tools, tick, send, pcm};
}

it.each(['eos', 'yield', 'timeout'])('releases an audible progress hold on %s', async reason => {
  const {client, tools, tick, send, pcm} = await speaking();
  pcm(4096);
  vi.advanceTimersByTime(100);
  client.deliver(result('Done'));
  tick();
  expect(tools).toEqual([]);
  if (reason === 'timeout') {
    tick();
    expect(tools).toEqual([]);
  } else if (reason === 'yield') {
    send({type: 'yield', frame: 61});
  } else {
    send({type: 'reply.done', reason, frame: 61});
  }
  tick();
  expect(tools).toEqual(['result done\nDone']);
  tick();
  expect(tools).toEqual(['result done\nDone']);
  await client.close();
});

it.each(['before', 'after'])(
  'checks for audible speech at the batch even when PCM arrives %s the result',
  async order => {
    const {client, tools, tick, send, pcm} = await speaking();
    if (order === 'before') pcm(4096);
    client.deliver(result('Done'));
    if (order === 'after') pcm(4096);
    tick();
    expect(tools).toEqual([]);
    send({type: 'reply.done', reason: 'eos', frame: 60});
    tick();
    expect(tools).toEqual(['result done\nDone']);
    await client.close();
  }
);

it.each(['priming', 'silence', 'failure', 'stop', 'new turn'])(
  'does not delay the result during %s',
  async reason => {
    const {client, tools, tick, send, pcm} = await speaking();
    if (reason === 'priming') vi.advanceTimersByTime(980);
    pcm(reason === 'silence' ? 0 : 100);
    if (reason === 'new turn') send({type: 'reply.started', frame: 60});
    if (reason === 'failure' || reason === 'stop') {
      client.deliver({
        type: 'result',
        delegationId: 'amphionlive-delegation-1',
        error: 'failed',
        outcome: reason === 'failure' ? 'failed' : 'stopped',
      });
    } else client.deliver(result('Done'));
    tick(reason === 'priming' ? 20 : 1000);
    expect(tools).toEqual([
      reason === 'failure'
        ? 'result failed'
        : reason === 'stop'
          ? 'result stopped'
          : 'result done\nDone',
    ]);
    await client.close();
  }
);
