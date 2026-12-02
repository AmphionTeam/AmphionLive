import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {expect, it, vi} from 'vitest';

// Exercise the submit handler and the scheduling code used by the shipped page.
const app = readFileSync(new URL('../harness/hosts/web/app.js', import.meta.url), 'utf8');
const submitStart = app.indexOf("  $('textForm').addEventListener('submit'");
const submit = app.slice(submitStart, app.indexOf('\n  });', submitStart) + '\n  });'.length);
const release = app.slice(app.indexOf('function releaseAttachments('), app.indexOf('function resetTalking()'));
function page(computer = false) {
  const sendText = vi.fn(() => true);
  const call = {session: {ready: true, sendText}, userCaptions: true, computer, replyOpen: false, lastVoiceAt: 0, finalCaptionAt: 0};
  const labels: Array<{textContent: string}> = [];
  const input = {value: ''};
  const form = new EventTarget();
  const state = {call, release: (_send: boolean) => {}, VOICE_HOLD_MS: 700, Date, setTimeout, clearTimeout,
    $: (id: string) => id === 'text' ? input : form, tr: (key: string) => key, toast: vi.fn(),
    addCaption: () => {
      const label = {textContent: ''};
      labels.push(label);
      return {head: {firstChild: label}, el: {classList: {add: vi.fn()}}};
    }};
  runInNewContext(release + '\n' + submit + '\nthis.release = (send = true) => releaseAttachments(call, send);', state);
  return {call, labels, sendText, release: state.release, paste: (text: string) => {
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
