import {it, expect, vi} from 'vitest';
import {voiceAuditions} from '../harness/hosts/web/voice-auditions.js';
import {voiceToolsForLanguage} from '../harness/hosts/web/workspace-preview.js';

const flush = () => new Promise(done => setTimeout(done, 0));
const pair = {name: 'use_voice', arguments: {voice: 'Cute female voice', next_voice: 'Whisper'}};
function setup(playbackFeedback = false) {
  const events = {};
  const session = {playbackFeedback, on: (key, fn) => { events[key] = fn; }};
  const state = {turn: 10, active: true};
  const failed = vi.fn();
  const apply = vi.fn(async () => true);
  let heard;
  const played = new Promise(done => { heard = done; });
  const whenPlayed = vi.fn(() => played);
  const q = voiceAuditions(session, {
    currentTurn: () => state.turn, active: () => state.active, whenPlayed, failed,
  }, 80);
  return {q, events, state, failed, apply, heard, whenPlayed};
}

it('advertises numbered presets and an optional second voice, never mutating the underlying game tool', () => {
  const voice = {type: 'string', enum: ['Cute female voice', 'Whisper']};
  const tool = {name: 'use_voice', description: 'Switch.', parameters: {required: ['voice'], properties: {voice}}};
  for (const lang of ['zh', 'en']) {
    const [result] = voiceToolsForLanguage([tool], lang, true);
    expect(result.parameters.required).toEqual(['voice']);
    const labels = lang === 'zh' ? ['1 可爱女声', '2 耳语'] : ['1 Cute female voice', '2 Whisper'];
    expect(result.parameters.properties.voice.enum).toEqual(labels);
    expect(result.parameters.properties.next_voice.enum).toEqual(['none', ...labels]);
  }
  expect(Object.keys(tool.parameters.properties)).toEqual(['voice']);
  const custom = {...tool, parameters: {properties: {voice: {enum: ['Studio']}}}};
  expect(voiceToolsForLanguage([custom], 'en', true)[0]).toBe(custom);
});

it('waits through confirmation, actual first audio and local playout, even for a tool-only first frame', async () => {
  const {q, events, failed, apply, heard, whenPlayed} = setup();
  let accept;
  apply.mockImplementationOnce(() => new Promise(done => { accept = done; }));
  const running = q.run(pair, apply, 10);
  events.audio();
  events['reply.done']({});
  accept(true);
  await flush();
  events['reply.done']({reason: 'tool_call'});
  await flush();
  expect(apply).toHaveBeenCalledTimes(1);
  expect(whenPlayed).not.toHaveBeenCalled();
  events.audio();
  events['audio.end']();
  events['reply.done']({});
  await flush();
  expect(whenPlayed).toHaveBeenCalledTimes(1);
  expect(apply).toHaveBeenCalledTimes(1);
  heard();
  await running;
  expect(apply.mock.calls.map(([f])=>f.arguments)).toEqual([{voice: 'Cute female voice'}, {voice:'Whisper'}]);
  expect(failed).not.toHaveBeenCalled();
  q.cancel();
});

it('also preserves two distinct native tool requests when the second arrives before the first sentence', async () => {
  const {q, events, apply, heard} = setup();
  await q.run({name:'use_voice',arguments:{voice:'Whisper'}},apply,10);
  const next = q.run({name:'use_voice',arguments:{voice:'Actor A'}},apply,10);
  await flush();
  expect(apply).toHaveBeenCalledTimes(1);
  events.audio();
  events['reply.done']({});
  heard();
  await next;
  expect(apply).toHaveBeenCalledTimes(2);
  q.cancel();
});

it.each(['failed','hangup','new-turn','yield','audio.flush','silent'])('blocks stale or unconfirmed second switches after %s', async reason => {
  const {q, events, state, failed, apply, heard} = setup();
  if (reason === 'failed') apply.mockResolvedValueOnce(false);
  const running = q.run(pair, apply, 10);
  await flush();
  if (reason === 'hangup') { state.active=false; q.cancel(); }
  if (reason === 'new-turn') { state.turn++; events.audio(); events['audio.end'](); heard(); }
  if (reason === 'yield') events.yield();
  if (reason === 'audio.flush') events.flush({});
  await running;
  expect(apply).toHaveBeenCalledTimes(1);
  expect(failed).toHaveBeenCalledTimes(['failed','hangup'].includes(reason)?0:1);
  q.cancel();
});

it('does not confuse text completion with the end of received audio', async () => {
  const {q, events, apply, heard, whenPlayed} = setup(true);
  const running = q.run(pair, apply, 10);
  await flush();
  events.audio();
  events['reply.done']({reason:'eos'});
  await flush();
  expect(whenPlayed).not.toHaveBeenCalled();
  events.audio();
  events['audio.end']();
  await flush();
  expect(whenPlayed).toHaveBeenCalledOnce();
  expect(apply).toHaveBeenCalledOnce();
  heard();
  await running;
  expect(apply).toHaveBeenCalledTimes(2);
  q.cancel();
});

it('uses the native frame for a pending second audition without consuming other requests', async () => {
  const {q, events, apply, heard} = setup(true);
  const running = q.run(pair, apply, 10);
  await flush();
  const native = {name:'use_voice', frame:117, arguments:{voice:'Whisper'}};
  expect(q.join(native, 11)).toBe(false);
  expect(q.join({...native, arguments:{voice:'Actor A'}}, 10)).toBe(false);
  expect(q.join(pair, 10)).toBe(false);
  expect(q.join(native, 10)).toBe(true);
  expect(q.join({...native, frame:118}, 10)).toBe(false);
  expect(q.noteFor(apply.mock.calls[0][0])).toMatch(/already queued/);
  events.audio();
  events['audio.end']();
  heard();
  await running;
  expect(apply.mock.calls[1][0]).toBe(native);
  expect(q.noteFor(native)).toMatch(/second line/);
  expect(q.join(native, 10)).toBe(false);
  expect(apply).toHaveBeenCalledTimes(2);
  q.cancel();
});

it('does not resurrect a sequence interrupted while the server confirms the change', async () => {
  const {q, events, apply, heard} = setup(true);
  let done;
  apply.mockImplementationOnce(() => new Promise(resolve=>{done=resolve}));
  const running=q.run(pair, apply, 10);
  events.yield();
  done(true);
  await running;
  events.audio();
  events['audio.end']();
  heard();
  expect(apply).toHaveBeenCalledOnce();
});

it('accepts a single choice without sending a phantom second switch to the page', async () => {
  const {q, apply, failed} = setup(true);
  await q.run({name: 'use_voice', frame: 120, arguments: {voice: '2 耳语', next_voice: 'none'}}, apply, 10);
  expect(apply.mock.calls.map(([f]) => f.arguments)).toEqual([{voice: '2 耳语'}]);
  expect(q.noteFor(apply.mock.calls[0][0])).toBeUndefined();
  expect(failed).not.toHaveBeenCalled();
  q.cancel();
});

it('runs a native numbered second call exactly once even with the single-voice field', async () => {
  const {q, events, heard, apply, failed} = setup(true);
  const running = q.run({...pair, arguments: {voice: '1 A', next_voice: '2 B'}}, apply, 10);
  await flush();
  expect(q.join({...pair, frame: 12, arguments: {voice: '2 B', next_voice: 'none'}}, 10)).toBe(true);
  events.audio();
  events['audio.end']();
  heard();
  await running;
  expect(apply.mock.calls.map(([f]) => f.arguments)).toEqual([{voice: '1 A'}, {voice: '2 B'}]);
  expect(apply.mock.calls[1][0].frame).toBe(12);
  expect(failed).not.toHaveBeenCalled();
  q.cancel();
});
