import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {DuplexSession, OPUS_PROTOCOL} from '../harness/hosts/web/client.js';
import {OpusDownlink} from '../harness/hosts/web/opus.js';
import {AudioIO} from '../harness/hosts/web/audio.js';

const source = readFileSync(new URL('../harness/hosts/web/playback-worklet.js', import.meta.url), 'utf8');
function player(sampleRate = 48000) {
  let processor;
  const drained = [], status = [], played = [];
  const context = {
    currentTime: 0, sampleRate,
    AudioWorkletProcessor: class { port = {postMessage(message) {
      if (message.type === 'playback.drained') drained.push(message.id);
      if (message.type === 'played') played.push(message.id);
      if (message.type === 'status') status.push(message);
    }}; },
    registerProcessor: (_, Processor) => { processor = new Processor(); },
  };
  runInNewContext(source, context);
  const send = data => processor.port.onmessage({data});
  return {
    send,
    drained,
    played,
    status,
    end: (id, samples, allowance = samples) => send({type: 'audio.end', id, samples, finish_samples: allowance}),
    mark: id => send({type: 'audio.segment', id}),
    retract: id => send({type: 'audio.retract', id}),
    push: (value, size) => send({type: 'push', pcm: new Int16Array(size).fill(value).buffer}),
    render(size) {
      const output = new Float32Array(size);
      processor.process([], [[output]]);
      context.currentTime += size / sampleRate;
      return output;
    },
  };
}

test('local marks wait for every queued sample even after server drain, before the next reply', () => {
  for (const rate of [44100, 48000]) {
    const p = player(rate);
    p.push(1234, 14400);
    p.send({type: 'reply.started'});
    p.push(8192, 9600);
    p.end('a', 9600, 4800);
    p.send({type: 'mark', id: 1});
    p.render(Math.ceil(rate * .45));
    assert.deepEqual(p.drained, ['a']);
    assert.deepEqual(p.played, []);
    p.send({type: 'reply.started'});
    p.send({type: 'pushf32', pcm: new Float32Array(9600).fill(.1).buffer});
    p.send({type: 'mark', id: 2});
    p.render(Math.floor(rate * .05) - 1);
    assert.deepEqual(p.played, []);
    p.render(1);
    assert.deepEqual(p.played, [1]);
    p.render(Math.ceil(rate * .2));
    assert.deepEqual(p.played, [1, 2]);
  }
});

test('local marks survive a cut or retraction without waiting for a later reply', () => {
  const p = player();
  p.send({type: 'mark', id: 1});
  assert.deepEqual(p.played, [1]);
  p.mark('cancel');
  p.push(500, 12000);
  p.send({type: 'mark', id: 2});
  p.retract('cancel');
  assert.deepEqual(p.played, [1, 2]);
  p.mark('new');
  p.push(500, 12000);
  p.render(256);
  p.send({type: 'mark', id: 3});
  p.send({type: 'flush', bargeIn: true});
  p.push(500, 12000);
  p.render(239);
  assert.deepEqual(p.played, [1, 2]);
  p.render(1);
  assert.deepEqual(p.played, [1, 2, 3]);
});

test('a mark during a protected greeting observes the end of that greeting', () => {
  const p = player();
  p.send({type: 'greeting', pcm: new Int16Array(512).fill(1000).buffer});
  p.send({type: 'mark', id: 1});
  p.send({type: 'flush'});
  p.render(511);
  assert.deepEqual(p.played, []);
  p.render(1);
  assert.deepEqual(p.played, [1]);
});

test('a stall fades down and back up across render blocks, with the same reprime threshold', () => {
  for (const rate of [44100, 48000]) {
    const p = player(rate);
    const ramp = rate * .005;
    const step = .25 / ramp + 1e-6;
    p.push(8192, 9600); // exactly 200 ms
    const audio = new Float32Array(Math.ceil(rate * .21 / 128) * 128);
    for (let i = 0; i < audio.length; i += 128) audio.set(p.render(128), i);
    const down = audio.findIndex(x => x < .25);
    const dry = audio.findIndex(x => x === 0);
    assert.ok(Math.abs(down - rate * .2) <= 128);
    assert.ok(Math.abs(dry - down - ramp) <= 2);
    assert.ok(audio.every((x, i) => i === 0 || (x <= audio[i - 1] && audio[i - 1] - x <= step)));
    assert.ok(audio.subarray(dry).every(x => x === 0));

    p.push(8192, 4800);
    assert.ok(p.render(128).every(x => x === 0)); // 100 ms is still too little
    p.push(8192, 960);
    const up = [...p.render(128), ...p.render(128)];
    assert.ok(up[0] <= step && Math.abs(up.indexOf(.25) - ramp) <= 1);
    assert.ok(up.every((x, i) => i === 0 || (x >= up[i - 1] && x - up[i - 1] <= step)));
    p.render(2400);
    assert.equal(p.status.at(-1).underruns, 1);
  }
});

test('retracting a whole reply during priming cannot replay the last sample of an old reply', () => {
  const p = player();
  p.push(16384, 9600);
  p.render(10240);
  p.send({type: 'reply.started'});
  p.mark('new'); p.push(4096, 1000); p.retract('new');
  for (let i = 0; i < 120; i += 1) assert.ok(p.render(128).every(x => x === 0));
});

test('a fractional 44.1 kHz cursor never delays a refill of exactly 120 ms', () => {
  for (const samples of [9601, 9 * 7680]) {
    const p = player(44100);
    p.push(8192, samples);
    for (let i = 0; i < samples + 256; i += 128) p.render(128);
    p.push(8192, 5760);
    assert.ok(p.render(128).at(-1) > 0);
  }
});

test('just-in-time PCM and decoded Opus packets do not dip at every patch boundary', () => {
  const p = player();
  p.push(8192, 15360);
  assert.ok(p.render(15360 - 128).every(x => x === .25));
  p.send({type: 'pushf32', pcm: new Float32Array(7680).fill(.25).buffer});
  assert.ok(p.render(128).every(x => x === .25));
  for (let i = 0; i < 4; i += 1) {
    for (let j = 0; j < 7680; j += 128) assert.ok(p.render(128).every(x => x === .25));
    p.push(8192, 7680);
  }
  assert.equal(p.status.at(-1).underruns, 0);
});

test('an immediate refill crossfades smoothly out of a partial underrun ramp', () => {
  const p = player();
  p.push(8192, 9600);
  assert.equal(p.render(9600).at(-1), .25);
  const down = p.render(128);
  assert.ok(down.at(-1) > .11 && down.at(-1) < .12);
  p.push(-8192, 7680);
  const refill = [down.at(-1), ...p.render(128), ...p.render(128)];
  assert.ok(refill.every((x, i) => !i || (x <= refill[i - 1] && refill[i - 1] - x < .0021)));
  assert.equal(refill.at(-1), -.25);
});

test('a fresh reply after a stall starts cleanly and an intentional cut never jumps back up', () => {
  const p = player();
  p.push(8192, 9600);
  p.render(9984);
  p.send({type: 'reply.started'});
  p.push(4096, 12000);
  const audio = p.render(11872);
  assert.equal(audio[0], .125);
  p.send({type: 'flush', bargeIn: true});
  const cut = p.render(128);
  assert.ok(cut[0] <= audio.at(-1));
  assert.equal(cut.at(-1), 0);
});

test('report a confirmed end once within the remaining text allowance, never while priming', () => {
  const p = player();
  p.push(4096, 48000 + 128);
  p.end('one', 48000 + 128, 48000);
  p.render(127);
  assert.deepEqual(p.drained, []);
  p.render(1);
  assert.deepEqual(p.drained, ['one']);
  assert.ok(p.render(48000).every(x => x === .125));
  p.render(300);
  p.send({type: 'audio.end', id: 'empty'});
  assert.deepEqual(p.drained, ['one', 'empty']);
  p.push(8192, 960);
  p.end('priming', 960);
  assert.ok(p.render(128).every(x => x === 0));
  p.send({type: 'flush', audioComplete: true});
  p.push(4096, 9600);
  assert.ok(p.render(9600).subarray(0, 9599).every(x => x === .125));
  assert.deepEqual(p.drained, ['one', 'empty']);
});

test('the same queued audio can finish slow speech but interrupt denser text', () => {
  for (const [allowance, keep] of [[192000, true], [48000, false]]) {
    const p = player();
    p.push(4096, 240000);
    p.render(48000);
    p.end('one', 240000, allowance);
    p.send({type: 'flush', bargeIn: true, audioComplete: true});
    assert.equal(p.render(400).at(-1), keep ? .125 : 0);
    assert.deepEqual(p.drained, keep ? ['one'] : []);
  }
});

test('a crossed yield respects the exact allowance in source samples', () => {
  for (const rate of [44100, 48000]) {
    for (const [remaining, complete, keep] of [[24000, true, true], [24001, true, false], [9600, false, false]]) {
      const p = player(rate);
      p.push(4096, 480 + remaining);
      if (complete) p.end('one', 480 + remaining, 24000);
      p.render(rate / 100);
      p.send({type: 'flush', bargeIn: true, audioComplete: complete});
      assert.equal(p.render(400).at(-1), keep ? .125 : 0);
      assert.deepEqual(p.drained, keep ? ['one'] : []);
    }
  }
});

test('a new reply can still be waiting behind PCM received after its header', () => {
  const p = player();
  p.push(4096, 9600);
  p.send({type: 'reply.started'});
  p.push(4096, 4800);
  p.push(8192, 9600);
  p.end('two', 9600);
  assert.equal(p.render(14400).at(-1), .125);
  assert.deepEqual(p.drained, []);
  assert.equal(p.render(1)[0], .25);
  assert.deepEqual(p.drained, ['two']);
});

test('missing, invalid or zero text allowances wait for an empty player', () => {
  for (const allowance of [undefined, 0, -1, 12001, 11999.5, '12000']) {
    const p = player();
    p.push(4096, 12000);
    p.send({type: 'audio.end', id: 'one', samples: 12000, finish_samples: allowance});
    p.render(11999);
    assert.deepEqual(p.drained, []);
    p.render(1);
    assert.deepEqual(p.drained, ['one']);
  }
});

test('a second yield drops only the unplayed replacement, while stop always cuts the tail', () => {
  const p = player();
  p.push(4096, 12000);
  p.render(128);
  p.end('one', 12000);
  p.send({type: 'reply.started'});
  p.push(8192, 1600);
  p.end('replacement', 1600);
  p.send({type: 'flush', bargeIn: true, audioComplete: true});
  const out = p.render(13000);
  assert.ok(out.subarray(0, 11872).every(x => x === .125));
  assert.ok(out.subarray(11872).every(x => x === 0));
  p.send({type: 'reply.started'});
  p.push(8192, 12000);
  p.render(128);
  p.end('two', 12000);
  p.send({type: 'flush'});
  assert.ok(p.render(480).subarray(240).every(x => x === 0));
  assert.deepEqual(p.drained, ['one', 'two']);
});

test('a fade never reaches PCM arriving during or after a cut, even with only 128 samples left', () => {
  for (const remaining of [128, 20000]) {
    for (const immediate of [true, false]) {
      const p = player();
      p.push(4096, 9600 + remaining);
      p.render(9600);
      if (remaining > 240) p.end('old', 9600 + remaining, 12000);
      p.send({type: 'flush', bargeIn: true, audioComplete: remaining > 240});
      const fade = Math.min(remaining, 240);
      if (!immediate) assert.equal(p.render(fade).at(-1), 0);
      p.send({type: 'reply.started'});
      p.push(8192, 9600);
      if (immediate) assert.equal(p.render(fade).at(-1), 0);
      assert.ok(p.render(9599).every(x => x === .25));
      assert.deepEqual(p.drained, []);
    }
  }
});

test('playback feedback is opt-in, correlated and invalidated on replacement, yield or disconnect', () => {
  for (const protocol of ['', OPUS_PROTOCOL]) for (const playbackFeedback of [true, false]) {
    const sent = [], ends = [], flushes = [];
    class Socket {protocol = protocol; readyState = 1; send(msg) {sent.push(JSON.parse(msg));}}
    const session = new DuplexSession({url: 'ws://localhost', WebSocketImpl: Socket, playbackFeedback});
    const audio = new AudioIO();
    audio.playback = {port: {postMessage: msg => flushes.push(msg)}};
    session.on('flush', options => audio.flush(options));
    session.on('audio.end', frame => ends.push(frame));
    session.start(); session.socket.onopen();
    assert.equal(sent.shift().playback_feedback === true, playbackFeedback);
    const send = (type, data = {}) => session.handleMessage(JSON.stringify({type, ...data}));
    send('session.ready');
    send('audio.end', {id: 'a', samples: 240000, finish_samples: 48000});
    send('reply.started');
    assert.equal(session.playbackDrained('a'), false);
    send('audio.end', {id: 'b'});
    assert.equal(session.playbackDrained('b'), playbackFeedback);
    send('audio.end', {id: 'b'});
    assert.equal(session.playbackDrained('b'), false);
    send('audio.end', {id: 'c'});
    send('yield', {audio_complete: true});
    assert.equal(session.playbackDrained('c'), false);
    send('audio.end', {id: 'late'});
    send('reply.started');
    send('yield', {audio_complete: 'true'});
    session.finish('ended');
    assert.deepEqual(ends, playbackFeedback ? [
      {type: 'audio.end', id: 'a', samples: 240000, finish_samples: 48000},
      {type: 'audio.end', id: 'b'}, {type: 'audio.end', id: 'c'},
    ] : []);
    assert.deepEqual(sent, playbackFeedback ? [{type: 'playback.drained', id: 'b'}] : []);
    assert.deepEqual(flushes, [{type: 'flush', bargeIn: true, audioComplete: true},
      {type: 'flush', bargeIn: true, audioComplete: false}, {type: 'flush'}]);
  }
});

test('Opus markers wait for previous packets, precede later packets and cancel on reset', async t => {
  const rendered = [], gates = [];
  const original = globalThis.EncodedAudioChunk;
  globalThis.EncodedAudioChunk = class {constructor({data}) {this.data = data;}};
  t.after(() => {
    if (original === undefined) delete globalThis.EncodedAudioChunk;
    else globalThis.EncodedAudioChunk = original;
  });
  const down = Object.create(OpusDownlink.prototype);
  down.timestamp = 0;
  down.decoder = {state: 'configured', decode: chunk => rendered.push(chunk.data),
    flush: () => new Promise(resolve => gates.push(resolve)), reset() {}, configure() {}};
  down.decode('a');
  down.afterAudio(() => rendered.push('end'));
  down.decode('b');
  assert.deepEqual(rendered, ['a']);
  gates.shift()();
  await Promise.resolve();
  assert.deepEqual(rendered, ['a', 'end', 'b']);
  down.afterAudio(() => rendered.push('stale'));
  down.decode('stale');
  down.flush();
  down.decode('c');
  gates.shift()();
  await Promise.resolve();
  assert.deepEqual(rendered, ['a', 'end', 'b', 'c']);
});

test('discard only the queued repeat, retain previous tail and next reply', () => {
  const p = player();
  p.mark('1'); p.push(4096, 12000);
  p.mark('2'); p.push(0, 9600); p.push(8192, 7680);
  assert.ok(p.render(12200).subarray(0, 12000).every(x => x === .125));
  p.retract('2'); p.push(8192, 7680);
  p.mark('3'); p.push(12288, 400);
  assert.ok(p.render(300).every(x => x === .375));
});

test('keep an already audible repeat intact and ignore stale edits and edits after a flush', () => {
  const p = player();
  p.mark('1'); p.push(4096, 12000);
  assert.equal(p.render(128)[0], .125);
  p.retract('1');
  assert.ok(p.render(128).every(x => x === .125));
  p.send({type: 'flush'}); p.render(300);
  p.mark('2'); p.push(8192, 12000); p.retract('1');
  assert.ok(p.render(300).every(x => x === .25));
});

test('fresh speech starts on the same sample with and without playback markers', () => {
  const a = player(), b = player();
  for (const p of [a,b]) {
    if (p === b) p.mark('1');
    p.push(0, 1000); p.push(4096, 10000);
  }
  assert.deepEqual(a.render(10000), b.render(10000));
});

test('only an opted-in PCM session requests and forwards playback edits', () => {
  for (const [protocol, enabled, expected] of [['', true, true], [OPUS_PROTOCOL, true, false], ['', false, false]]) {
    let start;
    class Socket {protocol = protocol; readyState = 1; send(msg) {start = JSON.parse(msg);}}
    const session = new DuplexSession({url:'ws://localhost', WebSocketImpl:Socket, playbackEdits:enabled});
    session.start(); session.socket.onopen();
    assert.equal(start.playback_edits === true, expected);
    session.handleMessage(JSON.stringify({type:'session.ready'}));
    let count = 0;
    session.on('audio.segment', () => count++);
    session.handleMessage(JSON.stringify({type:'audio.segment',id:'2'}));
    assert.equal(count, Number(expected));
  }
});

test('tempo preserves pitch and total source marks for PCM and decoded Opus at both sample rates', () => {
  const size = 48000 * 2;
  for (const rate of [44100,48000]) for (const tempo of [1,1.05,1.09,1.10]) for (const float of [false,true]) {
    const p = player(rate);
    p.send({type:'tempo',rate:tempo});
    p.send({type:'reply.started'});
    const data = Float32Array.from({length:size},(_,i)=>.45*Math.sin(2*Math.PI*216*i/48000));
    if (float) p.send({type:'pushf32',pcm:data.buffer});
    else p.send({type:'push',pcm:Int16Array.from(data,x=>Math.round(32767*x)).buffer});
    p.send({type:'mark',id:9});
    p.end('final',size,0);
    let n=0, last=0, crossings=0;
    while (!p.played.length && n<rate*2.2) {
      const out=p.render(128);
      for(const x of out){assert(Number.isFinite(x));if(x>=0&&last<0)crossings++;last=x}
      n+=128;
    }
    assert.deepEqual(p.played,[9]);
    assert.deepEqual(p.drained,['final']);
    assert(Math.abs(n/rate - 2/tempo)<.012);
    assert(Math.abs(crossings*rate/n - 216)<1.8);
  }
});

test('tempo does not spend a thin buffer, replay discarded samples, or retain stale marks on interruption',()=>{
  const p=player();
  p.send({type:'tempo',rate:1.05});
  p.push(4200,14400);
  p.send({type:'mark',id:1});
  for(let i=0;i<112;i++)p.render(128);
  p.render(63);
  assert.deepEqual(p.played,[]);
  p.render(1);assert.deepEqual(p.played,[1]);
  p.push(7200,75000);
  p.send({type:'mark',id:2});
  for(let i=0;i<125;i++)p.render(128);
  p.send({type:'flush',bargeIn:true});
  for(let i=0;i<3;i++)p.render(128);
  assert.deepEqual(p.played,[1,2]);
  assert(p.render(128).every(x=>x===0));
  p.mark(3);p.push(900,42000);p.retract(3);
  assert(p.render(128).every(x=>x===0));
});

test('a 500 ms packet gap reserves buffer until stable or the whole reply is available',()=>{
  const p=player();
  p.send({type:'tempo',rate:1.1});
  p.push(5300,4800);
  p.render(24000);
  p.push(5300,48000);p.send({type:'mark',id:4});
  for(let i=0;i<412;i++)p.render(128);
  assert.deepEqual(p.played,[]);
  p.render(64);
  assert.deepEqual(p.played,[4]);
});
