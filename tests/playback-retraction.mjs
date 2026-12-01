import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {DuplexSession, OPUS_PROTOCOL} from '../harness/hosts/web/client.js';

const source = readFileSync(new URL('../harness/hosts/web/playback-worklet.js', import.meta.url), 'utf8');
function player() {
  let processor;
  runInNewContext(source, {
    currentTime: 0, sampleRate: 48000,
    AudioWorkletProcessor: class { port = {postMessage() {}}; },
    registerProcessor: (_, Processor) => { processor = new Processor(); },
  });
  const send = data => processor.port.onmessage({data});
  return {
    send,
    mark: id => send({type: 'audio.segment', id}),
    retract: id => send({type: 'audio.retract', id}),
    push: (value, size) => send({type: 'push', pcm: new Int16Array(size).fill(value).buffer}),
    render(size) {
      const output = new Float32Array(size);
      processor.process([], [[output]]);
      return output;
    },
  };
}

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
