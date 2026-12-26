import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {expect, it, vi} from 'vitest';

// Exercise the text submission code used by the shipped page.
const app = readFileSync(new URL('../harness/hosts/web/app.js', import.meta.url), 'utf8');
const submitStart = app.indexOf("  $('textForm').addEventListener('submit'");
const submit = app.slice(submitStart, app.indexOf('\n  });', submitStart) + '\n  });'.length);
const sendUserText = app.slice(app.indexOf('const LONG_TEXT_FOR_MODEL'), app.indexOf('function resetTalking()'));
const openingAudio = app.slice(app.indexOf('function sendCallAudio('), app.indexOf('function wireAudio('));
function page(computer = false) {
  const userTexts: Array<{text: string; note: boolean}> = [];
  const sendText = vi.fn((text: string, options?: {respond?: boolean; modelText?: string}) => {
    userTexts.push({text, note: options?.respond === false});
    return true;
  });
  const call = {session: {ready: true, sendText, userTexts}, computer, replyOpen: false, hearing: false};
  const labels: Array<{textContent: string}> = [];
  const input = {value: ''};
  const form = new EventTarget();
  const openAudioPath = vi.fn();
  const state = {call, Date,
    $: (id: string) => id === 'text' ? input : form, tr: (key: string) => key, toast: vi.fn(), openAudioPath,
    audioPath: (text: string) => /\.wav$/.test(text) ? {path: text, name: text.split('/').pop()} : undefined,
    addCaption: () => {
      const label = {textContent: ''};
      labels.push(label);
      return {head: {firstChild: label}, el: {classList: {add: vi.fn()}}};
    }};
  runInNewContext(openingAudio + sendUserText + '\n' + submit, state);
  return {call, labels, sendText, openAudioPath, input, paste: (text: string) => {
    input.value = text;
    form.dispatchEvent(new Event('submit'));
  }};
}

it.each([false, true])('submits once while both speakers are talking (agent connected: %s)', computer => {
  const p = page(computer);
  p.call.replyOpen = p.call.hearing = true;
  p.paste('source paragraph');
  expect(p.sendText.mock.calls).toEqual([['source paragraph']]);
  expect(p.labels[0].textContent).toBe('caption.youAttached');
  expect(p.input.value).toBe('');
});

it('takes a pasted audio path as a voice sample, never as text for the model', () => {
  const p = page();
  p.paste('/Users/a/clip.wav');
  expect(p.sendText).not.toHaveBeenCalled();
  expect(p.openAudioPath).toHaveBeenCalledWith({path: '/Users/a/clip.wav', name: 'clip.wav'});
  expect(p.labels).toEqual([]);
});

it('keeps submitted text in the input when the session cannot send it', () => {
  const p = page();
  p.sendText.mockReturnValue(false);
  p.paste('unsent source paragraph');
  expect(p.input.value).toBe('unsent source paragraph');
  expect(p.labels).toEqual([]);
});

it('shortens a long paste for the model when the agent runs on this computer, and keeps it whole for the agent', () => {
  const spec = `Hook this Firefly Grove game up to voice control. Keep everything else.\n${'1. Add tools.json. '.repeat(40).trim()}`;
  const local = page({kind: 'local'} as any);
  local.call.session.userTexts.push({text: 'hi', note: false});
  local.paste(spec);
  const [[text, options]] = local.sendText.mock.calls as any;
  expect(text).toBe(spec);
  expect(options.modelText).toMatch(/^Hook this Firefly Grove game up to voice control\. Keep everything else\./);
  expect(options.modelText).toContain('…\n');
  expect(options.modelText).toContain('tools.json.\nLong paste #2');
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

it('shortens only after 640 complete Unicode characters and confines the hint to the shortened input', () => {
  const local = page({kind: 'local'} as any);
  const boundary = '🍊'.repeat(640);
  local.paste(boundary);
  local.paste(boundary + '好');
  const one = local.sendText.mock.calls as any;
  expect(one[0]).toEqual([boundary]);
  expect(one[1][1].modelText).toContain('[paste #2]');
  expect(local.call.session.userTexts.map(entry => entry.text)).toEqual([boundary, boundary + '好']);
  expect(one[1][1].modelText).not.toContain('\uFFFD');
});
