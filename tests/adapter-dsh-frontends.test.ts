import {Context} from '@deepseek-ai/cordis';
import {expect, it, vi} from 'vitest';
import {
  AmphionLiveDuplexFrontend,
  type FrameSocket,
} from '../harness/provider/amphionlive1/src/frontend.js';
import {PASTE_SUMMARY_PROMPT} from '@amphionlive/core/user-input';
import {FakeAgent, FakeCommands} from './support/dsh-host.js';
import {liveCommand} from '../harness/hosts/dsh/src/commands.js';
import {listFrontends} from '@amphionlive/provider-realtime';
import {FakeAudioEngine, FakeProvider} from './support/testkit/index.js';
import {AmphionLiveVoiceRuntime} from '../harness/hosts/dsh/src/voice-runtime.js';
import {AmphionLiveController} from '../harness/hosts/dsh/src/controller.js';
import type {DshAgent} from '../harness/hosts/dsh/src/dsh-types.js';

// DSH picks its frontend straight from the registry, so it has to load the
// AmphionLive-1.0 frontends first: a configured amphionlive-1 is registered there.
it('registers the AmphionLive-1.0 frontends before a start selects the configured one', async () => {
  const ctx = new Context();
  const runtime = new AmphionLiveVoiceRuntime(ctx);
  let registered: string[] = [];
  const controller = new AmphionLiveController(
    ctx,
    {
      createAudioEngine: () => new FakeAudioEngine(),
      realtime: {provider: 'amphionlive-1', websocketUrl: 'ws://127.0.0.1:1'},
      createFrontendProvider: () => {
        registered = listFrontends();
        return new FakeProvider();
      },
    },
    runtime
  );
  const agent = {id: 'a', ctx, session: {id: 'a', snapshotEvents: () => []}} as unknown as DshAgent;
  await controller.startOwned(agent);
  try {
    const view = runtime.viewFor(agent.id);
    expect(view.acceptsText).toBeFalsy();
    expect(
      controller.receiveInput(agent, {voiceSessionId: view.voiceSessionId!, text: 'hello'})
    ).toBe(false);
    expect(registered).toEqual(
      expect.arrayContaining(['openai-realtime', 'amphionlive-1', 'amphionlive-1-qa'])
    );
  } finally {
    await controller.stopOwned(agent);
    await controller.dispose();
    runtime.dispose();
  }
});

it('sends short composer text and long-paste notices on the AmphionLive-1.0 wire, then delegates the full paste', async () => {
  const ctx = new Context();
  const agent = new FakeAgent();
  const owner = agent as unknown as DshAgent;
  const commands = new FakeCommands();
  ctx.provide('commands', commands);
  const summary = '摘'.repeat(1300);
  const stream = vi.fn(async function* () {
    yield {type: 'reasoning-delta', index: 0, text: 'private reasoning'};
    yield {type: 'text-delta', index: 1, text: summary};
    yield {type: 'block-end', index: 1, block: {type: 'text', text: summary}};
    yield {type: 'finish', reason: {kind: 'stop'}};
  });
  ctx.provide('llm', {stream});
  ctx.provide('sessionProjections', {
    stateOf: () => ({
      pending: {provider: 'local', model: 'selected'},
      lastUsed: {provider: 'local', model: 'previous'},
    }),
  });
  const audio = new FakeAudioEngine();
  const sent: {type: string; role?: string; text?: string}[] = [];
  let frame: (event: {data?: unknown}) => void = () => {};
  const socket: FrameSocket = {
    send: data => {
      if (typeof data === 'string') sent.push(JSON.parse(data));
    },
    close: () => {},
    addEventListener: (type, listener) => {
      if (type === 'message') {
        frame = listener;
        queueMicrotask(() => frame({data: JSON.stringify({type: 'session.ready'})}));
      }
    },
  };
  let frontendConfig: {voice?: string} | undefined;
  const controller = new AmphionLiveController(ctx, {
    createAudioEngine: () => audio,
    realtime: {provider: 'amphionlive-1', websocketUrl: 'ws://test/'},
    createFrontendProvider: config => {
      frontendConfig = config;
      return new AmphionLiveDuplexFrontend(
        {websocketUrl: 'ws://test/'},
        'delegation',
        () => socket
      );
    },
  });
  commands.register(liveCommand(controller));
  const run = (command: string) =>
    commands.execute(owner, command, [], new AbortController().signal);
  try {
    await controller.startOwned(owner);
    // No voice configured: the server's own, never OpenAI's `marin`.
    expect(frontendConfig?.voice).toBe('default');
    const voiceSessionId = controller.runtime.viewFor(agent.id).voiceSessionId!;
    const input = (text: string) => controller.receiveInput(owner, {voiceSessionId, text});
    expect(controller.runtime.viewFor(agent.id).acceptsText).toBe(true);
    const short = '文'.repeat(1500);
    const long = short.slice(0, 750) + '\n' + short.slice(750);
    expect(input(short)).toBe(true);
    expect(stream).not.toHaveBeenCalled();
    expect(input(long)).toBe(true);
    expect(stream).toHaveBeenCalledTimes(1);
    expect(stream).toHaveBeenCalledWith({
      provider: 'local',
      model: 'selected',
      maxTokens: 400,
      system: PASTE_SUMMARY_PROMPT,
      messages: [{role: 'user', content: [{type: 'text', text: long}]}],
      signal: expect.any(AbortSignal),
    });
    await new Promise(resolve => setImmediate(resolve));
    audio.emitTransport({
      type: 'data',
      message: {type: 'audio.input', audio: Buffer.alloc(32000).toString('base64')},
    });
    expect(sent.filter(item => item.type === 'input.text')).toEqual([
      {type: 'input.text', role: 'user', text: '[USER TEXT #1]\n' + short, respond: true},
      {
        type: 'input.text',
        role: 'user',
        text: '[USER TEXT #2] long paste: 2 lines, 1501 characters',
        respond: true,
      },
      {type: 'input.text', role: 'tool', text: '[USER TEXT #2 SUMMARY]\n' + summary.slice(0, 1200)},
    ]);
    // Sent while the user talks, a paste goes with their words: the model answers when they stop.
    expect(input('the stack trace')).toBe(true);
    const talking = Buffer.alloc(32000);
    for (let offset = 0; offset < talking.length; offset += 2) talking.writeInt16LE(8000, offset);
    audio.emitTransport({
      type: 'data',
      message: {type: 'audio.input', audio: talking.toString('base64')},
    });
    expect(sent.filter(item => item.type === 'input.text').at(-1)).toEqual({
      type: 'input.text',
      role: 'user',
      text: '[USER TEXT #3]\nthe stack trace',
    });
    expect(agent.followups).toHaveLength(0);
    frame({
      data: JSON.stringify({
        type: 'tool_call',
        name: 'delegate',
        frame: 1,
        text: '',
        arguments: {text: 'Review [paste #2]'},
      }),
    });
    await vi.waitFor(() => expect(agent.followups).toHaveLength(1));
    // The chat shows the paste as the user sent it; the earlier ones reach the agent as context.
    const shown = agent.followups[0].content[0].text;
    expect(shown).toContain(long);
    expect(shown).not.toContain('Pasted text');
    expect(agent.injected.at(-1)?.content[0].text).toContain(
      'Pasted text #3 (sent earlier in this conversation):\nthe stack trace'
    );

    await run('/live text off');
    expect(controller.runtime.viewFor(agent.id).acceptsText).toBeFalsy();
    expect(input('for DSH')).toBe(false);
    await run('/live text on');
    expect(input('back to voice')).toBe(true);
    expect(input('   /live stop')).toBe(false);
    expect(input('  ')).toBe(false);
    expect(
      controller.receiveInput({...owner, id: 'other'}, {voiceSessionId, text: 'private'})
    ).toBe(false);
    expect(controller.receiveInput(owner, {voiceSessionId: 'old-call', text: 'late'})).toBe(false);
    await controller.stopOwned(owner);
    expect(input('after stop')).toBe(false);
  } finally {
    await controller.dispose();
    controller.runtime.dispose();
  }
});
