import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Playback, validateManifest } from '../player.mjs';

test('playback stops at the recorded last frame without inventing new observations', () => {
  const p = new Playback(); p.load(17); p.play();
  for (let i = 0; i < 30; i++) p.advance();
  assert.equal(p.frame, 16); assert.equal(p.playing, false);
});
test('live mode discards playing/comparing state and cannot play historical frames', () => {
  const p = new Playback(); p.load(17); p.play(); p.advance(); p.setMode('live'); p.play(); p.advance(); p.compare();
  assert.equal(p.frame, 1); assert.equal(p.playing, false); assert.equal(p.comparing, false);
});
test('scrubbing and comparing pause playback; switching tasks clears comparison', () => {
  const p = new Playback(); p.load(17); p.play(); p.seek(99);
  assert.equal(p.frame, 16); assert.equal(p.playing, false);
  p.compare(); assert.equal(p.comparing, true); p.load(14);
  assert.equal(p.frame, 0); assert.equal(p.comparing, false);
});
test('manifest rejects a changed provenance type and unsafe paths', () => {
  const d = JSON.parse(readFileSync(new URL('../assets/playback.json', import.meta.url)));
  validateManifest(d);
  d.kind = 'live'; assert.throws(() => validateManifest(d));
  d.kind = 'historical_sparse_keyframes'; d.cases.bowl.frames[0].src = '../unknown.png';
  assert.throws(() => validateManifest(d));
});
test('audio must match the selected recorded task, not just exist', () => {
  const d = JSON.parse(readFileSync(new URL('../assets/playback.json', import.meta.url)));
  d.cases.bowl.instruction_audio = d.cases.drawer.instruction_audio;
  assert.throws(() => validateManifest(d), /录音与操作任务不匹配/);
});
