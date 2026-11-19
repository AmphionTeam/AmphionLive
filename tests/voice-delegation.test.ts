import {expect, it, vi} from 'vitest';
import {submissionPrompt} from '../harness/core/src/host-support.js';
import type {AudioEngine} from '../harness/core/src/types.js';
import {Orchestrator} from '../harness/core/src/orchestrator.js';
import {CodexHarnessAdapter} from '../harness/hosts/codex-cli/src/adapter.js';
import {
  FlexiSlmDuplexFrontend,
  type FrameSocket,
} from '../harness/provider/amphionlive1/src/flexislm.js';

it('delivers the voice dialogue and current request to the backend model', async () => {
  const socket = new EventTarget();
  const frame = (data: object) =>
    socket.dispatchEvent(new MessageEvent('message', {data: JSON.stringify(data)}));
  const frontend = new FlexiSlmDuplexFrontend(
    {apiKey: '', websocketUrl: 'ws://localhost'},
    'delegation',
    () => {
      queueMicrotask(() => {
        socket.dispatchEvent(new Event('open'));
        frame({type: 'session.ready'});
      });
      return Object.assign(socket, {send() {}, close() {}}) as FrameSocket;
    }
  );
  const backend = new CodexHarnessAdapter('test');
  const audio = {
    onTransportEvent: () => ({dispose() {}}),
    setMicrophoneMuted: async () => {},
    setSpeakerSuppressed: vi.fn(async () => {}),
    openDevices: async () => {},
    close: async () => {},
    inspectLevels: async () => ({speakerPeak: 0, microphonePeak: 0}),
  } as AudioEngine;
  const session = new Orchestrator(backend, frontend, audio);
  await session.start();
  try {
    frame({type: 'user.text', delta: 'Fare', final: false});
    frame({type: 'user.text', delta: '', final: true, text: 'Friday afternoon.'});
    frame({type: 'reply.started'});
    frame({type: 'reply.text', delta: 'How many passengers?'});
    frame({type: 'user.text', delta: 'What does the word 火车 mean?', final: false});
    expect(audio.setSpeakerSuppressed).not.toHaveBeenCalled();
    frame({type: 'yield'});
    frame({type: 'reply.text', delta: 'never delivered'});
    frame({type: 'reply.done'});
    frame({
      type: 'tool_call',
      name: 'delegate',
      arguments: {kind: 'task', text: 'Find the train.'},
    });
    await vi.waitFor(() => expect(backend.hasInstructions).toBe(true));
    const [request] = backend.takeInstructions();
    expect(request.text).toContain('"role":"user","content":"Friday afternoon."');
    expect(request.text).toContain('"role":"assistant","content":"How many passengers?"');
    expect(request.text).toContain('"role":"user","content":"What does the word 火车 mean?"');
    expect(request.text).not.toMatch(/Fare|never delivered/);
    expect(request.text).toContain(
      'Current user question in their own words (possibly partial):\n"What does the word 火车 mean?"'
    );
    expect(request.text.startsWith('Find the train.')).toBe(true);
    expect(request.text).toContain('Detected question language: en.');
  } finally {
    await session.stop();
  }
});

it('chooses the language per request even with stale history or no transcript', () => {
  const context = [{role: 'user' as const, content: '上次的问题。'}];
  const french = submissionPrompt({text: 'Que signifie 火车 ?', context, mode: 'new'});
  expect(french).toContain('Current request:');
  expect(french).toMatch(/Current request:\n"Que signifie 火车/);
  const explicit = submissionPrompt({
    text: 'Explain what a train is.',
    userQuery: '请用西班牙语回答：什么是火车？',
    context: [],
    mode: 'steer',
  });
  expect(explicit).toContain('explicit reply instruction from the user: "用西班牙语回答"');
  expect(explicit).toContain(
    'Current user question in their own words (possibly partial):\n"请用西班牙语回答：什么是火车？"'
  );
});

it('leaves quoted and negated language requests in context', () => {
  for (const query of ["What does 'reply in Spanish' mean?", 'Please do not reply in French.']) {
    const prompt = submissionPrompt({text: query, mode: 'new', context: [], queryLanguage: 'en'});
    expect(prompt).toContain('Detected question language: en.');
    expect(prompt).not.toContain('Follow this explicit reply instruction');
  }
});

it('retains all short recent turns and shares the text budget when turns are long', () => {
  const context = Array.from({length: 30}, (_, i) => ({
    role: 'assistant' as const,
    content: 'turn ' + i,
  }));
  const prompt = submissionPrompt({text: 'Continue.', mode: 'new', context});
  expect(prompt).toContain('"content":"turn 0"');
  expect(prompt).toContain('"content":"turn 29"');
  const long = context.map(({role, content}) => ({
    role,
    content: content + 'x'.repeat(9000) + content,
  }));
  const turns = JSON.parse(
    submissionPrompt({text: 'Continue.', mode: 'new', context: long}).split('\n')[3]
  );
  expect(turns).toHaveLength(12);
  expect(turns[0].content).toMatch(/^turn 18.*….*turn 18$/);
  expect(turns[11].content).toMatch(/^turn 29.*….*turn 29$/);
});
