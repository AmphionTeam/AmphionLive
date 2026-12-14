import {afterEach, expect, it, vi} from 'vitest';
import type {AudioEngine} from '../harness/core/src/types.js';
import {AmphionLiveDuplexFrontend} from '../harness/provider/amphionlive1/src/frontend.js';

afterEach(() => {
  vi.useRealTimers();
});

async function call(rate = 48000) {
  vi.useFakeTimers({toFake: ['performance', 'setTimeout', 'clearTimeout']});
  const handlers = new Map<string, (event: {data?: unknown}) => void>();
  const socket = {
    send: vi.fn(),
    close: vi.fn(),
    addEventListener: (type: string, cb: (event: {data?: unknown}) => void) =>
      handlers.set(type, cb),
  };
  const audio = {
    sendData: vi.fn(),
    setSpeakerSuppressed: vi.fn(async () => {}),
    onTransportEvent: () => ({dispose() {}}),
  };
  const frontend = new AmphionLiveDuplexFrontend(
    {apiKey: '', websocketUrl: 'ws://localhost', outputSampleRate: rate},
    'qa',
    () => socket
  );
  const connected = frontend.connect(
    {model: '', voice: '', instructions: '', initialItems: []},
    audio as unknown as AudioEngine
  );
  const send = (frame: object) => handlers.get('message')!({data: JSON.stringify(frame)});
  const play = (ms: number) => handlers.get('message')!({data: new Int16Array((rate * ms) / 1000)});
  const end = (id: string, ms: number, finishMs = ms) =>
    send({
      type: 'audio.end',
      id,
      samples: (ms * rate) / 1000,
      finish_samples: (finishMs * rate) / 1000,
    });
  handlers.get('open')!({});
  expect(JSON.parse(socket.send.mock.calls[0][0])).toMatchObject({playback_feedback: true});
  socket.send.mockClear();
  send({type: 'session.ready', output_sample_rate: rate});
  await connected;
  send({type: 'reply.started'});
  return {send, play, end, audio, frontend, socket, disconnect: () => handlers.get('close')!({})};
}

const greeting = {
  type: 'session.greeting',
  sample_rate: 48000,
  audio: Buffer.alloc(9600).toString('base64'),
};

it.each([0, 100])('cuts an unstarted short reply after priming and %i ms of greeting', async ms => {
  const {send, play, end, socket, audio, frontend} = await call();
  if (ms) send(greeting);
  play(160);
  end('one', 160);
  vi.advanceTimersByTime(60 + ms);
  send({type: 'yield', audio_complete: true});
  expect(audio.setSpeakerSuppressed).toHaveBeenCalledWith(true);
  vi.advanceTimersByTime(500);
  expect(socket.send).not.toHaveBeenCalled();
  await frontend.close();
});

it('counts protected greeting and PCM until the text allowance, then acknowledges once', async () => {
  const {send, play, end, socket, audio, frontend} = await call();
  send(greeting);
  play(320);
  vi.advanceTimersByTime(200);
  play(320);
  end('one', 640, 400);
  // 60 ms device priming + 100 ms greeting + 640 ms PCM - 200 ms elapsed - 400 ms allowance.
  vi.advanceTimersByTime(199);
  expect(socket.send).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  end('one', 640, 400);
  expect(socket.send).toHaveBeenCalledOnce();
  expect(socket.send).toHaveBeenCalledWith(JSON.stringify({type: 'playback.drained', id: 'one'}));
  send({type: 'yield', audio_complete: true});
  play(160);
  expect(audio.setSpeakerSuppressed).not.toHaveBeenCalled();
  expect(audio.sendData).toHaveBeenCalledTimes(3);
  send({type: 'reply.started'});
  play(160);
  expect(audio.sendData).toHaveBeenCalledTimes(3);
  vi.advanceTimersByTime(400);
  expect(audio.sendData).toHaveBeenCalledTimes(4);
  await frontend.close();
});

it('uses the configured rate for a reply arriving behind a confirmed tail', async () => {
  const {send, play, end, socket, frontend} = await call(24000);
  play(160);
  end('one', 160);
  vi.advanceTimersByTime(61);
  send({type: 'yield', audio_complete: true});
  send({type: 'reply.started'});
  play(320);
  end('two', 320);
  // 159 ms of the previous reply, then an empty device primes for another 60 ms.
  vi.advanceTimersByTime(219);
  expect(socket.send).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1);
  expect(socket.send).toHaveBeenLastCalledWith(
    JSON.stringify({type: 'playback.drained', id: 'two'})
  );
  await frontend.close();
});

it.each([500, 3500])('uses a %i ms text allowance for the same 4 s of audio', async finish => {
  const {play, end, socket, frontend} = await call();
  play(4000);
  end('one', 4000, finish);
  vi.advanceTimersByTime(4060 - finish - 1);
  expect(socket.send).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(socket.send).toHaveBeenCalledOnce();
  await frontend.close();
});

it('does not count older audio after a new header as playback of the new reply', async () => {
  const {send, play, end, socket, frontend} = await call();
  play(400);
  send({type: 'reply.started'});
  play(600); // Remainder of the old reply.
  play(160);
  end('two', 160);
  vi.advanceTimersByTime(1060);
  expect(socket.send).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(socket.send).toHaveBeenCalledOnce();
  await frontend.close();
});

it.each([{}, {samples: 4800, finish_samples: 5000}, {samples: 9600, finish_samples: 9600}])(
  'waits for empty playback when the marker is missing or inconsistent (%j)',
  async fields => {
    const {send, play, socket, frontend} = await call();
    play(100);
    send({type: 'audio.end', id: 'one', ...fields});
    vi.advanceTimersByTime(159);
    expect(socket.send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(socket.send).toHaveBeenCalledOnce();
    await frontend.close();
  }
);

it.each(['yield', 'disconnect', 'close'])(
  'drops waiting audio on %s without flushing an earlier protected reply',
  async action => {
    const {send, play, end, audio, socket, frontend, disconnect} = await call();
    play(2000);
    end('one', 2000);
    vi.advanceTimersByTime(61);
    expect(socket.send).toHaveBeenCalledOnce();
    send({type: 'reply.done'});
    send({type: 'reply.started'});
    play(160);
    end('two', 160);
    if (action === 'yield') send({type: 'yield', audio_complete: true});
    else if (action === 'close') await frontend.close();
    else disconnect();
    vi.advanceTimersByTime(3000);
    expect(audio.setSpeakerSuppressed).not.toHaveBeenCalled();
    expect(audio.sendData).toHaveBeenCalledOnce();
    expect(socket.send).not.toHaveBeenCalledWith(
      JSON.stringify({type: 'playback.drained', id: 'two'})
    );
    if (action === 'yield') await frontend.close();
  }
);

it.each([true, false])('cuts a long or unfinished reply (complete %s)', async complete => {
  const {send, play, end, socket, audio, frontend} = await call(24000);
  play(complete ? 640 : 160);
  if (complete) end('one', 640, 400);
  vi.advanceTimersByTime(80);
  send({type: 'yield', ...(complete ? {audio_complete: true} : {})});
  expect(audio.setSpeakerSuppressed).toHaveBeenCalledWith(true);
  play(160);
  expect(audio.sendData).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(500);
  expect(socket.send).not.toHaveBeenCalled();
  send({type: 'reply.started'});
  expect(audio.setSpeakerSuppressed).toHaveBeenLastCalledWith(false);
  play(160);
  end('two', 160);
  vi.advanceTimersByTime(61);
  expect(socket.send).toHaveBeenCalledWith(JSON.stringify({type: 'playback.drained', id: 'two'}));
  await frontend.close();
});

it.each(['reply.started', 'reply.done', 'close', 'disconnect'])(
  'cancels stale feedback on %s',
  async type => {
    const {send, play, end, socket, frontend, disconnect} = await call();
    play(640);
    end('old', 640, 160);
    if (type === 'close') await frontend.close();
    else if (type === 'disconnect') disconnect();
    else send({type});
    vi.advanceTimersByTime(1000);
    expect(socket.send).not.toHaveBeenCalledWith(
      JSON.stringify({type: 'playback.drained', id: 'old'})
    );
    if (type.startsWith('reply.')) await frontend.close();
  }
);
