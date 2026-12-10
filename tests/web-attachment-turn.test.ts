import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {expect, it, vi} from 'vitest';

// Exercise the submit handler and the scheduling code used by the shipped page.
const app = readFileSync(new URL('../harness/hosts/web/app.js', import.meta.url), 'utf8');
const submitStart = app.indexOf("  $('textForm').addEventListener('submit'");
const submit = app.slice(submitStart, app.indexOf('\n  });', submitStart) + '\n  });'.length);
const release = app.slice(app.indexOf('function releaseAttachments('), app.indexOf('function resetTalking()'));
const openingAudio = app.slice(app.indexOf('function sendCallAudio('), app.indexOf('function wireAudio('));
function page(computer = false) {
  const sendText = vi.fn(() => true);
  const call = {session: {ready: true, sendText}, userCaptions: true, computer, replyOpen: false, lastVoiceAt: 0, finalCaptionAt: 0};
  const labels: Array<{textContent: string}> = [];
  const input = {value: ''};
  const form = new EventTarget();
  const openAudioPath = vi.fn();
  const state = {call, release: (_send: boolean) => {}, VOICE_HOLD_MS: 700, Date, setTimeout, clearTimeout,
    $: (id: string) => id === 'text' ? input : form, tr: (key: string) => key, toast: vi.fn(), openAudioPath,
    audioPath: (text: string) => /\.wav$/.test(text) ? {path: text, name: text.split('/').pop()} : undefined,
    addCaption: () => {
      const label = {textContent: ''};
      labels.push(label);
      return {head: {firstChild: label}, el: {classList: {add: vi.fn()}}};
    }};
  runInNewContext(openingAudio + release + '\n' + submit + '\nthis.release = (send = true) => releaseAttachments(call, send);', state);
  return {call, labels, sendText, openAudioPath, release: state.release, paste: (text: string) => {
    input.value = text;
    form.dispatchEvent(new Event('submit'));
  }};
}

it('sends an idle paste immediately and routes an attached computer immediately', () => {
  for (const computer of [false, true]) {
    const p = page(computer);
    p.call.replyOpen = computer;
    p.paste('hello');
    expect(p.sendText.mock.calls).toEqual([['hello']]);
  }
});

it('takes a pasted audio path as a voice sample, never as text for the model', () => {
  const p = page();
  p.paste('/Users/a/clip.wav');
  expect(p.sendText).not.toHaveBeenCalled();
  expect(p.openAudioPath).toHaveBeenCalledWith({path: '/Users/a/clip.wav', name: 'clip.wav'});
  expect(p.labels).toEqual([]);
});

it('delivers an overlapping paste once after both speakers finish', () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(100000);
    const p = page();
    p.call.replyOpen = true;
    p.paste('source paragraph');
    p.call.lastVoiceAt = Date.now();
    p.call.replyOpen = false;
    p.release(true);
    vi.advanceTimersByTime(800);
    expect(p.sendText).not.toHaveBeenCalled();
    p.call.replyOpen = true;
    p.call.finalCaptionAt = Date.now();
    p.release(true);
    vi.advanceTimersByTime(2000);
    expect(p.sendText).not.toHaveBeenCalled();
    p.call.replyOpen = false;
    p.release(true);
    p.release(true);
    expect(p.sendText.mock.calls).toEqual([['source paragraph']]);
    expect(p.labels[0].textContent).toBe('caption.youAttached');
  } finally { vi.useRealTimers(); }
});

it('marks a queued paste unsent when its call ends', () => {
  const p = page();
  p.call.replyOpen = true;
  p.paste('old call only');
  p.release(false);
  p.call.replyOpen = false;
  p.release(true);
  expect(p.sendText).not.toHaveBeenCalled();
  expect(p.labels[0].textContent).toBe('text.unsent');
});

it('shortens a long paste for the model when the agent runs on this computer, and keeps it whole for the agent', () => {
  const spec = `Hook this Firefly Grove game up to voice control. Keep everything else.\n${'1. Add tools.json. '.repeat(40).trim()}`;
  const local = page({kind: 'local'} as any);
  (local.call.session as any).userTexts = [{text: 'hi', note: false}];
  local.paste(spec);
  const [[text, options]] = local.sendText.mock.calls as any;
  expect(text).toBe(spec);
  expect(options.modelText).toMatch(/^Hook this Firefly Grove game up to voice control\. Keep everything else\.\n\[Long paste #2: /);
  expect(options.modelText).toContain('refer to it as [paste #2]');
  expect(options.modelText.length).toBeLessThan(400);
  for (const computer of [false, {kind: 'server'}]) {
    const other = page(computer as any);
    other.paste(spec);
    expect(other.sendText.mock.calls).toEqual([[spec]]);
  }
  const short = page({kind: 'local'} as any);
  short.paste('make it blue');
  expect(short.sendText.mock.calls).toEqual([['make it blue']]);
});
