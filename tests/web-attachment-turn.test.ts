import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {expect, it, vi} from 'vitest';

// Exercise the text submission code used by the shipped page.
const app = readFileSync(new URL('../harness/hosts/web/app.js', import.meta.url), 'utf8');
const submitStart = app.indexOf("  $('textForm').addEventListener('submit'");
const submit = app.slice(submitStart, app.indexOf('\n  });', submitStart) + '\n  });'.length);
const openingAudio = app.slice(app.indexOf('function sendCallAudio('), app.indexOf('function wireAudio('));
function page(computer = false) {
  const userTexts: Array<{text: string; note: boolean}> = [];
  const sendText = vi.fn((text: string, options?: {respond?: boolean}) => {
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
  runInNewContext(openingAudio + '\n' + submit, state);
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

it('passes a complete multi-paragraph paste to the model and keeps the original available for handoff', () => {
  const text = ['Practice English with me.', 'A line in the lesson. '.repeat(190), '🍊'.repeat(641), 'End with one question.'].join('\n\n');
  for (const computer of [false, {kind: 'local'}, {kind: 'server'}]) {
    const p = page(computer as any);
    p.call.session.userTexts.push({text: 'hi', note: false});
    p.paste(text);
    expect(p.sendText.mock.calls).toEqual([[text]]);
    expect(p.call.session.userTexts.at(-1)).toEqual({text, note: false});
  }
});
