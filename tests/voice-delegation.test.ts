import {expect, it, vi} from 'vitest';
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
    frame({type: 'user.text', delta: 'Two people.', final: false});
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
    expect(request.text).toContain('"role":"user","content":"Two people."');
    expect(request.text).not.toMatch(/Fare|never delivered/);
    expect(request.text.endsWith('Find the train.')).toBe(true);
  } finally {
    await session.stop();
  }
});
