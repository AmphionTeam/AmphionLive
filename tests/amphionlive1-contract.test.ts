// The harness and the model server each carry half of the AmphionLive-1.0 contract: the server builds the prompt
// and tools from model_serving/config/frontend_contract*.json, the harness sends events in the wording the model was trained
// on (harness/provider/amphionlive1/src/contract.ts). These tests keep the two halves in step.
import {execFileSync} from 'node:child_process';
import {readdirSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {Orchestrator, type AudioEngine, type HarnessAdapter} from '@amphionlive/core';
import {describe, expect, it, vi} from 'vitest';
import {withVoiceLog} from '../harness/recording/src/voice-log.js';
import {
  DELEGATE_KINDS,
  MEMORY_OPS,
  MEMORY_TOOL,
  savedMemoriesBlock,
} from '../harness/provider/amphionlive1/src/contract.js';
import {AmphionLiveDuplexFrontend} from '../harness/provider/amphionlive1/src/frontend.js';

const MODEL = resolve(__dirname, '../model_serving');
const CONFIG = join(MODEL, 'config');

interface ToolSchema {
  name: string;
  description: string;
  parameters: {properties: Record<string, {enum?: string[]}>};
}

const contracts = readdirSync(CONFIG)
  .filter(name => /^frontend_contract.*\.json$/.test(name))
  .map(name => ({
    name,
    tools: JSON.parse(readFileSync(join(CONFIG, name), 'utf8')).tool_schemas as ToolSchema[],
  }));

describe.each(contracts)('$name', ({tools}) => {
  const tool = (name: string) => tools.find(t => t.name === name);

  it('lists the legacy delegate kinds the harness accepts', () => {
    expect(tool('delegate')?.parameters.properties.kind.enum).toEqual([...DELEGATE_KINDS]);
  });

  it('takes the memory calls the harness exports', () => {
    expect(tool('memory')?.parameters.properties.op.enum).toEqual([...MEMORY_OPS]);
    expect(tool('memory')?.parameters).toEqual(MEMORY_TOOL.parameters);
  });
});

// The export describes memory calls with the first contract's wording; v3 and v5 reworded the description only.
it('exports the memory tool exactly as frontend_contract.json has it', () => {
  const base = contracts.find(c => c.name === 'frontend_contract.json');
  expect(base?.tools.find(t => t.name === 'memory')).toEqual(MEMORY_TOOL);
});

function testFrontend(mode: 'delegation' | 'qa') {
  const handlers = new Map<string, (event: {data?: unknown}) => void>();
  const socket = {
    send: vi.fn(),
    close: vi.fn(),
    addEventListener: (type: string, handler: (event: {data?: unknown}) => void) =>
      handlers.set(type, handler),
  };
  const provider = new AmphionLiveDuplexFrontend(
    {apiKey: '', websocketUrl: 'ws://localhost/'},
    mode,
    () => socket
  );
  const send = (frame: object) => handlers.get('message')?.({data: JSON.stringify(frame)});
  return {provider, send, socket};
}

it.each(['delegation', 'qa'] as const)('names AmphionLive-1.0 in %s setup and refusal errors', async mode => {
  const {provider, send, socket} = testFrontend(mode);
  expect(provider.frontend.summary).toContain('AmphionLive-1.0');
  const connected = provider.connect(
    {model: '', voice: '', instructions: '', initialItems: []},
    {} as AudioEngine
  );
  send({type: 'error', message: 'busy'});
  await expect(connected).rejects.toThrow('AmphionLive-1.0 server refused the session: busy');
  expect(socket.close).toHaveBeenCalledOnce();
});

it.each(['steer', undefined])('submits all kinds as literal steers with delegate_mode %s', async delegate_mode => {
  const {provider, send} = testFrontend('delegation');
  const subscription = {dispose: vi.fn()};
  const audio = {
    onTransportEvent: () => subscription,
    setSpeakerSuppressed: vi.fn(),
  } as unknown as AudioEngine;
  const submit = vi.fn(async () => 'task-1');
  const cancel = vi.fn();
  const runCommand = vi.fn(async () => true);
  const showDraft = vi.fn();
  const harness = {
    onBackendEvent: () => subscription,
    submit,
    cancel,
    runCommand,
    ui: {setStatus: vi.fn(), setCaption: vi.fn(), showExchange: vi.fn(), showDraft},
  } as unknown as HarnessAdapter;
  new Orchestrator(harness, provider, audio, {draftMode: true});
  const connect = provider.connect(
    {model: '', voice: '', instructions: '', initialItems: []},
    audio
  );
  send({type: 'session.ready', mode: 'delegation', output_sample_rate: 48000});
  await connect;
  try {
    send({type: 'user.text', delta: 'There are three of us.', final: false});
    send({type: 'user.text', delta: '', final: true, text: 'There are three of us.'});
    send({type: 'reply.text', frame: 0, delta: 'What day are you thinking?'});
    send({type: 'reply.done', frame: 1, reason: 'eos', text: 'What day are you thinking?'});
    send({type: 'user.text', delta: 'What about Saturday?', final: false});
    const calls = [
      {text: 'Review the change'},
      {text: '/inspect the outcome', kind: 'task'},
      {text: 'interrupt: revise the change', kind: 'interrupt'},
      {text: 'stop', kind: 'cancel'},
    ];
    for (const [frame, args] of calls.entries()) {
      send({
        type: 'tool_call',
        frame,
        name: 'delegate',
        text: '',
        arguments: args,
        delegate_mode,
      });
    }
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(calls.length));
    expect(submit).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        currentUserTurn: 2,
        context: [
          {role: 'user', content: 'There are three of us.'},
          {role: 'assistant', content: 'What day are you thinking?'},
          {role: 'user', content: 'What about Saturday?', partial: true},
        ],
      })
    );
    // Later delegations carry only turns the agent has not seen, here none.
    expect(submit).toHaveBeenNthCalledWith(2, expect.objectContaining({context: []}));
    expect(audio.setSpeakerSuppressed).not.toHaveBeenCalled();
    for (const [index, {text}] of calls.entries()) {
      expect(submit).toHaveBeenNthCalledWith(
        index + 1,
        expect.objectContaining({text, mode: 'steer'})
      );
    }
    expect(cancel).not.toHaveBeenCalled();
    expect(runCommand).not.toHaveBeenCalled();
    expect(showDraft).not.toHaveBeenCalled();
  } finally {
    await provider.close();
  }
});

describe('saved memories', () => {
  it('leaves ignored notes and edits out of the session log when memory is disabled', async () => {
    const {provider, send} = testFrontend('delegation');
    const record = vi.fn();
    const logged = withVoiceLog(provider, record);
    const audio = {onTransportEvent: () => ({dispose() {}}), setSpeakerSuppressed: vi.fn()} as unknown as AudioEngine;
    const connected = logged.connect(
      {model: '', voice: '', instructions: '', initialItems: [], savedMemories: ['private note']},
      audio
    );
    send({type: 'session.ready', mode: 'delegation', memory_enabled: false});
    await connected;
    try {
      expect(provider.protocol.memory).toBe(false);
      send({type: 'tool_call', frame: 1, name: 'memory', arguments: {op: 'add', text: 'private note'}});
      expect(record).toHaveBeenCalledOnce();
      expect(record.mock.calls[0][0]).not.toHaveProperty('savedMemories');
    } finally {
      await logged.close();
    }
  });

  const python = (notes: string[]) =>
    execFileSync(
      'python3',
      [
        '-c',
        'import json, sys; from amphionlive1.layout import saved_memories_block as b; ' +
          'sys.stdout.write(b(json.loads(sys.argv[1])))',
        JSON.stringify(notes),
      ],
      {cwd: MODEL, env: {...process.env, PYTHONPATH: MODEL}, encoding: 'utf8'}
    );

  it.each([[[]], [['prefers pnpm']], [['answers in Chinese', 'the repo is AmphionLive']]])(
    'renders %j as the server does',
    notes => {
      expect(savedMemoriesBlock(notes)).toBe(python(notes));
    }
  );
});

it('sends the selected web prompt language and requires the server to confirm it', async () => {
  const {DuplexSession} = await import('../harness/hosts/web/client.js');
  class Socket {
    readyState = 1;
    sent: string[] = [];
    send(data: string) {
      this.sent.push(data);
    }
    close() {
      this.readyState = 3;
    }
  }
  for (const choice of [undefined, 'en', 'zh']) {
    const session = new DuplexSession({
      url: 'ws://localhost/',
      promptLanguage: choice,
      WebSocketImpl: Socket,
    });
    session.start();
    session.socket.onopen();
    expect(JSON.parse(session.socket.sent[0]).prompt_language).toBe(choice);
    session.socket.onmessage({
      data: JSON.stringify({type: 'session.ready', prompt_language: choice}),
    });
    expect(session.ready).toBe(true);
    session.stop();
    session.socket.onclose({code: 1000, reason: ''});
  }
  const session = new DuplexSession({
    url: 'ws://localhost/',
    promptLanguage: 'zh',
    WebSocketImpl: Socket,
  });
  session.start();
  session.socket.onopen();
  session.socket.onmessage({data: JSON.stringify({type: 'session.ready', prompt_language: 'en'})});
  expect(session.ready).toBe(false);
  expect(session.socket.readyState).toBe(3);
  session.socket.onclose({code: 1000, reason: ''});
});
