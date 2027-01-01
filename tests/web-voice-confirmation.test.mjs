import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {expect, it, vi} from 'vitest';

const page = readFileSync(new URL('../demos/workspaces/voice-cloning/script.js', import.meta.url), 'utf8');
const app = readFileSync(new URL('../harness/hosts/web/app.js', import.meta.url), 'utf8');

function between(source, start, end) {
  const i = source.indexOf(start);
  const j = source.indexOf(end, i + start.length);
  expect(i).toBeGreaterThanOrEqual(0);
  expect(j).toBeGreaterThan(i);
  return source.slice(i, j);
}

function picker() {
  const status = {textContent: ''};
  const parent = {postMessage: vi.fn()};
  let message;
  const fetch = vi.fn(async () => ({ok: true, blob: async () => new Blob(['sample'])}));
  runInNewContext(between(page, 'const VOICES =', 'const LANG =') + between(page, 'function findVoice(', 'document.documentElement.lang ='), {
    window: {parent, addEventListener: (_name, cb) => { message = cb; }},
    fetch, chosen: undefined, render: vi.fn(), $: () => status, clipOf: v => v.id,
    LANG: 'zh', TEXT: {chosen: value => value},
  });
  const post = (data, source = parent) => message({source, origin: 'https://example.test', data});
  const request = voice => post({type: 'amphion.tool', name: 'use_voice', id: 7, arguments: {voice}, waitForVoice: true});
  const apply = (voice, source) => post({type: 'amphion.voice.applied', voice}, source);
  return {request, apply, status, fetch, parent};
}

it('distinguishes loading a sample from applying the voice, including a refused fourth switch', async () => {
  const p = picker();
  for (const [voice, label] of [['Low male voice', '低沉男声'], ['Whisper', '耳语'], ['President C', '总统 C']]) {
    const before = p.status.textContent;
    await p.request(voice);
    expect(p.status.textContent).toBe(before);
    expect(p.parent.postMessage.mock.calls.at(-1)[0].result).toMatchObject({ok: true, voice: label});
    await p.apply(label);
    expect(p.status.textContent).toBe(label);
  }
  await p.request('Cute female voice');
  await p.apply('cute-female', {});
  expect(p.status.textContent).toBe('总统 C');
  await p.apply(undefined);
  expect(p.status.textContent).toBe('');
  expect(p.fetch).toHaveBeenCalledTimes(4);
  expect(p.parent.postMessage).toHaveBeenCalledTimes(4);
});

function call(publicDemo = true) {
  const events = {};
  const session = {on: (k, cb) => { events[k] = cb; }, update: vi.fn(() => true), sendToolResult: vi.fn()};
  const current = {session, voice: 'default', agent: {workspace: 'voice-cloning'}};
  const preview = {showAppliedVoice: vi.fn()};
  const clip = new Blob(['sample']);
  const script = between(app, 'const VOICE_CONFIRM_MS', 'const PASTE_WAIT_MS')
    + between(app, 'async function useClipVoice(', '/** The computer asks')
    + between(app, "  session.on('session.updated'", "  session.on('task.update'")
    + '\n({useClipVoice, holdVoiceResult})';
  const {useClipVoice: run, holdVoiceResult} = runInNewContext(script, {
    current, call: current, session, preview, performance, setTimeout, clearTimeout,
    mine: () => true, prepareSample: async () => ({pcm: 'pcm'}), publicDemo,
    noteDoneHere: vi.fn(), toolCaption: vi.fn(), addCaption: vi.fn(), tr: k => k,
    voiceLabel: v => v, VOICES: [{id: 'default'}],
  });
  const ask = async voice => {
    const done = run(current, session, {name: 'use_voice'}, {ok: true, voice, voice_clip: clip}, performance.now());
    await vi.waitFor(() => expect(current.voiceWait).toBeDefined());
    return {done};
  };
  const selectVoice = vi.fn();
  const change = runInNewContext('({' + between(app, '  change(name, value) {', "    if (name === 'scene') {")
    + '}}).change', {call: current, publicDemo, DEFAULT_VOICE: 'default', VOICES: [{id: 'default'}], selectVoice, tr: x => x, noteDoneHere: vi.fn()});
  const reset = () => {
    const {value, awaitVoice, error} = change('voice', 'default');
    if (awaitVoice) return holdVoiceResult(current, session, {name: 'change_setting'},
      {ok: true, voice: value, awaitVoice}, performance.now());
    return !error;
  };
  return {ask, current, events, session, preview, change, reset, selectVoice};
}

it('keeps the confirmed clip through rejection and clears the badge when the server restores default', async () => {
  const c = call();
  const first = await c.ask('Whisper');
  expect(c.current.voice).toBe('default');
  expect(c.session.sendToolResult).not.toHaveBeenCalled();
  c.events['session.updated']({voice: 'clone'});
  expect(await first.done).toBe(true);
  expect(c.current.cloneName).toBe('Whisper');
  expect(c.preview.showAppliedVoice).toHaveBeenLastCalledWith('Whisper');
  const next = await c.ask('Cute female voice');
  c.events['update.failed']({message: 'Unavailable'});
  expect(await next.done).toBe(false);
  expect(c.current.cloneName).toBe('Whisper');
  expect(c.preview.showAppliedVoice).toHaveBeenCalledTimes(1);
  c.events['session.updated']({voice: 'default'});
  expect(c.current.voice).toBe('default');
  expect(c.current.cloneName).toBeUndefined();
  expect(c.preview.showAppliedVoice).toHaveBeenLastCalledWith(undefined);
  expect(c.session.sendToolResult).toHaveBeenCalledTimes(2);
});

it('accepts a late clone receipt without inventing a preset name or reporting two tool results', async () => {
  const c = call();
  const pending = await c.ask('Anime character');
  c.current.voiceWait.settle(false);
  expect(await pending.done).toBe(false);
  c.events['session.updated']({voice: 'clone'});
  expect(c.current.voice).toBe('clone');
  expect(c.current.cloneName).toBeUndefined();
  expect(c.preview.showAppliedVoice).toHaveBeenLastCalledWith(undefined);
  expect(c.session.sendToolResult).toHaveBeenCalledTimes(1);
});

it('waits for a separate confirmation if an old clip completes during the next request', async () => {
  const c = call();
  const old = await c.ask('Anime character');
  c.current.voiceWait.settle(false);
  expect(await old.done).toBe(false);
  const next = await c.ask('Whisper');
  expect(c.session.update).toHaveBeenCalledTimes(2);
  c.events['session.updated']({voice: 'clone'});
  expect(c.current.voice).toBe('clone');
  expect(c.current.cloneName).toBeUndefined();
  expect(c.preview.showAppliedVoice).toHaveBeenLastCalledWith(undefined);
  expect(c.session.sendToolResult).toHaveBeenCalledTimes(1);
  c.events['session.updated']({voice: 'clone'});
  expect(await next.done).toBe(true);
  expect(c.preview.showAppliedVoice).toHaveBeenLastCalledWith('Whisper');
  expect(c.session.sendToolResult).toHaveBeenCalledTimes(2);
});

it('clears uncertain samples on a confirmed default and never counts a refusal as a late clip', async () => {
  const c = call();
  const old = await c.ask('Whisper');
  c.current.voiceWait.settle(false);
  expect(await old.done).toBe(false);
  c.events['session.updated']({voice: 'default'});
  const denied = await c.ask('Low male voice');
  c.events['update.failed']({message: 'Unavailable'});
  expect(await denied.done).toBe(false);
  const after = await c.ask('Anime character');
  c.events['session.updated']({voice: 'clone'});
  expect(await after.done).toBe(true);
  expect(c.preview.showAppliedVoice).toHaveBeenLastCalledWith('Anime character');
  expect(c.session.sendToolResult).toHaveBeenCalledTimes(3);
});

it('actually requests default when an earlier switch timed out while the original voice was still displayed', async () => {
  const c = call();
  const {change} = c;
  expect(change('voice', 'default')).toEqual({value: 'default'});
  expect(c.session.update).not.toHaveBeenCalled();
  const old = await c.ask('Whisper');
  c.current.voiceWait.settle(false);
  expect(await old.done).toBe(false);
  expect(change('voice', 'default')).toEqual({value: 'default', awaitVoice: true});
  expect(c.session.update).toHaveBeenLastCalledWith({voice: 'default'});
  c.events['session.updated']({voice: 'default'});
  expect(change('voice', 'default')).toEqual({value: 'default'});
  expect(c.session.update).toHaveBeenCalledTimes(2);
});

it.each([true, false])('can retry a rejected reset without changing saved voice (public = %s)', async publicDemo => {
  const c = call(publicDemo);
  const first = await c.ask('Whisper');
  c.events['session.updated']({voice: 'clone'});
  expect(await first.done).toBe(true);
  const rejected = c.reset();
  c.events['update.failed']({message: 'Unavailable'});
  expect(await rejected).toBe(false);
  expect(c.current.voice).toBe('clone');
  expect(c.current.cloneName).toBe('Whisper');
  expect(c.preview.showAppliedVoice).toHaveBeenLastCalledWith('Whisper');
  const retry = c.reset();
  expect(c.session.update).toHaveBeenCalledTimes(3);
  expect(c.session.update).toHaveBeenLastCalledWith({voice: 'default'});
  expect(c.session.sendToolResult).toHaveBeenCalledTimes(2);
  c.events['session.updated']({voice: 'default'});
  expect(await retry).toBe(true);
  expect(c.current.voice).toBe('default');
  expect(c.current.cloneName).toBeUndefined();
  expect(c.preview.showAppliedVoice).toHaveBeenLastCalledWith(undefined);
  expect(c.selectVoice).not.toHaveBeenCalled();
  expect(await c.reset()).toBe(true);
  expect(c.session.update).toHaveBeenCalledTimes(3);
});

it('uses the frame number to tell a repeated packet from a fresh restore request', async () => {
  const session = {};
  let finish;
  const waiting = new Promise(resolve => { finish = resolve; });
  const current = {session, agent: {workspace: 'voice-cloning'}, toolSpeech: {wait: () => waiting}};
  const run = vi.fn();
  const dispatch = runInNewContext(
    between(app, 'function dispatchClientTool(', 'async function runClientTool(') + '\ndispatchClientTool',
    {call: current, runClientTool: run, methods: {local: false}, publicDemo: true});
  const reset = {name: 'change_setting', frame: 7, arguments: {name: 'voice', value: 'default'}};
  await dispatch(current, session, reset);
  await dispatch(current, session, {...reset});
  expect(run).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledWith(current, session, reset, true);
  const retry = {...reset, frame: 12};
  const next = dispatch(current, session, retry);
  await Promise.resolve();
  expect(run).toHaveBeenCalledTimes(1);
  finish();
  await next;
  expect(run).toHaveBeenCalledTimes(2);
  expect(run).toHaveBeenLastCalledWith(current, session, retry, true);
  const scene = {name: 'change_setting', frame: 16, arguments: {name: 'scene', value: 'plain'}};
  await dispatch(current, session, scene);
  expect(run).toHaveBeenLastCalledWith(current, session, scene);
});
