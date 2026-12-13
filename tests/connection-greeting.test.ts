import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {expect, it, vi} from 'vitest';
// @ts-expect-error a plain browser module without types
import {DuplexSession, OPUS_PROTOCOL, VOICES} from '../harness/hosts/web/client.js';
import type {AudioEngine, AudioTransportEvent} from '../harness/core/src/types.js';
import {AmphionLiveDuplexFrontend} from '../harness/provider/amphionlive1/src/frontend.js';

const greeting = {type: 'session.greeting', text: 'Ask me anything about AmphionLive.', sample_rate: 48000, audio: 'ABAAEA=='};

it('shows the server default as the only Web voice preset', () => {
  expect(VOICES).toEqual([{id: 'default', label: expect.stringContaining('Amphion Female')}]);
});

it.each(['', OPUS_PROTOCOL])(
  'receives one PCM greeting and keeps sending microphone audio (%s)',
  protocol => {
    class Socket {
      protocol = protocol;
      readyState = 1;
      send = vi.fn();
    }
    const session = new DuplexSession({url: 'ws://localhost', WebSocketImpl: Socket});
    const play = vi.fn();
    const caption = vi.fn();
    const reply = vi.fn();
    session.on('greeting', play);
    session.on('greeting.text', caption);
    session.on('audio', reply);
    session.start();
    session.socket.onopen();
    const start = JSON.parse(session.socket.send.mock.calls[0][0]);
    expect(start).toMatchObject({greeting: true});
    expect(start).not.toHaveProperty('voice');
    session.handleMessage(JSON.stringify({type: 'session.ready'}));
    session.handleMessage(JSON.stringify(greeting));
    const mic = new ArrayBuffer(32);
    session.sendAudio(mic);
    expect(session.socket.send).toHaveBeenLastCalledWith(mic);
    session.handleMessage(JSON.stringify({type: 'yield'}));
    session.handleMessage(JSON.stringify(greeting));
    session.handleMessage(mic);
    expect(reply).not.toHaveBeenCalled();
    expect(play).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledWith(new Uint8Array([0, 16, 0, 16]).buffer);
    expect(caption).toHaveBeenCalledTimes(1);
    expect(caption).toHaveBeenCalledWith(greeting.text);
  }
);

it('routes native greeting PCM to protected playout while forwarding microphone frames', async () => {
  const handlers = new Map<string, (event: {data?: unknown}) => void>();
  const socket = {
    send: vi.fn(),
    close: vi.fn(),
    addEventListener: (type: string, cb: (event: {data?: unknown}) => void) =>
      handlers.set(type, cb),
  };
  let onAudio!: (event: AudioTransportEvent) => void;
  const audio = {
    sendData: vi.fn(),
    setSpeakerSuppressed: vi.fn(async () => {}),
    onTransportEvent: (cb: typeof onAudio) => {
      onAudio = cb;
      return {dispose() {}};
    },
  };
  const frontend = new AmphionLiveDuplexFrontend(
    {websocketUrl: 'ws://localhost'} as ConstructorParameters<typeof AmphionLiveDuplexFrontend>[0],
    'qa',
    () => socket
  );
  const connected = frontend.connect(
    {model: 'amphionlive-1', voice: 'serena', instructions: '', initialItems: []},
    audio as unknown as AudioEngine
  );
  handlers.get('open')?.({});
  expect(JSON.parse(socket.send.mock.calls[0][0])).toMatchObject({greeting: true, voice: 'serena'});
  const frame = (data: unknown) => handlers.get('message')?.({data: JSON.stringify(data)});
  frame({type: 'session.ready'});
  frame(greeting);
  await connected;
  frame({type: 'yield'});
  frame(greeting);
  onAudio({type: 'data', message: {type: 'audio.input', audio: 'ABAAEA=='}});
  expect(socket.send).toHaveBeenLastCalledWith(Buffer.from('ABAAEA==', 'base64'));
  expect(audio.sendData).toHaveBeenCalledTimes(1);
  expect(audio.sendData).toHaveBeenCalledWith({
    type: 'audio.play',
    audio: greeting.audio,
    greeting: true,
  });
  await frontend.close();
});

it('plays the whole greeting through a browser reply flush', () => {
  const port = {onmessage: (_event: {data: object}) => {}, postMessage: vi.fn()};
  let player!: {process(inputs: unknown[], outputs: Float32Array[][]): boolean};
  const source = readFileSync('harness/hosts/web/playback-worklet.js', 'utf8');
  runInNewContext(source, {
    sampleRate: 48000,
    currentTime: 0,
    AudioWorkletProcessor: class {
      readonly port = port;
    },
    registerProcessor: (_name: string, Processor: new () => typeof player) => {
      player = new Processor();
    },
  });

  const greetingPcm = new Int16Array(480).fill(4096);
  const reply = new Int16Array(9600).fill(8192);
  port.onmessage({data: {type: 'greeting', pcm: greetingPcm.buffer}});
  port.onmessage({data: {type: 'push', pcm: reply.buffer}});
  const first = new Float32Array(128);
  player.process([], [[first]]);
  expect(first.every(sample => sample === 0.125)).toBe(true);
  port.onmessage({data: {type: 'flush'}});
  const rest = new Float32Array(480);
  player.process([], [[rest]]);
  expect(rest.slice(0, 352).every(sample => sample === 0.125)).toBe(true);
  expect(rest.slice(352).every(sample => sample === 0)).toBe(true);
});
