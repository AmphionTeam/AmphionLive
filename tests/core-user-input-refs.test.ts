// harness/core/src/user-input.ts: what a hand-off names of the text the user typed or pasted.
import {expect, it} from 'vitest';
import {
  attachPastes,
  expandPastes,
  inlinePastes,
  pasteRefs,
} from '../harness/core/src/user-input.js';

const pastes = new Map([[1, 'def f(xs): ...']]);

it('puts the text back for [paste #n] and for the input marker [USER TEXT #n] alike', () => {
  const expanded = 'Tell me what it does.\n\n(pasted text #1, below)\n\nPasted text #1:\ndef f(xs): ...';
  expect(expandPastes('Tell me what it does.\n\n[paste #1]', pastes)).toBe(expanded);
  expect(expandPastes('Tell me what it does.\n\n[USER TEXT #1]', pastes)).toBe(expanded);
  expect(pasteRefs('[USER TEXT #1] and [paste #2]')).toEqual([1, 2]);
});

it('leaves a summary marker and unknown numbers alone', () => {
  expect(pasteRefs('[USER TEXT #1 SUMMARY]')).toEqual([]);
  expect(expandPastes('see [USER TEXT #3]', pastes)).toBe('see [USER TEXT #3]');
});

it('gives the agent a paste the hand-off only mentions in words, once', () => {
  const script = '镜号 1：正午路口等红灯……';
  const typed = new Map([[1, script]]);
  const first = attachPastes('你参考我刚刚给你的脚本，然后我们来按照这个演绎一遍', typed, new Set());
  expect(first.text).toBe(
    `你参考我刚刚给你的脚本，然后我们来按照这个演绎一遍\n\nPasted text #1 (sent earlier in this conversation):\n${script}`
  );
  expect(first.delivered).toEqual([1]);
  const again = attachPastes('再来一遍', typed, new Set(first.delivered));
  expect(again).toEqual({text: '再来一遍', delivered: []});
  expect(first.pasted).toEqual({
    request: '你参考我刚刚给你的脚本，然后我们来按照这个演绎一遍',
    earlier: `Pasted text #1 (sent earlier in this conversation):\n${script}`,
  });
});

it('fills in the pastes a hand-off names and adds the ones it has not been given after them', () => {
  const typed = new Map([
    [1, 'def f(xs): ...'],
    [2, 'Traceback: KeyError'],
  ]);
  const {text, delivered} = attachPastes('Fix [paste #2]', typed, new Set());
  expect(text).toBe(
    'Fix (pasted text #2, below)\n\nPasted text #2:\nTraceback: KeyError' +
      '\n\nPasted text #1 (sent earlier in this conversation):\ndef f(xs): ...'
  );
  expect(delivered).toEqual([2, 1]);
  // A paste the agent already has is filled in again only where a hand-off names it.
  expect(attachPastes('Fix [paste #1] again', typed, new Set([1, 2])).text).toBe(
    'Fix (pasted text #1, below) again\n\nPasted text #1:\ndef f(xs): ...'
  );
});

it('gives a host that shows the user message the pastes in place and unlabelled', () => {
  const typed = new Map([
    [1, 'def f(xs):\n    return xs'],
    [2, 'Traceback: KeyError'],
  ]);
  expect(inlinePastes('[paste #1]', typed)).toBe('def f(xs):\n    return xs');
  expect(inlinePastes('Fix [paste #2] in [paste #1] and rerun [paste #2]', typed)).toBe(
    'Fix Traceback: KeyError in def f(xs):\n    return xs and rerun Traceback: KeyError'
  );
  expect(inlinePastes('see [paste #3]', typed)).toBe('see [paste #3]');
  const {pasted} = attachPastes('Fix [paste #2]', typed, new Set());
  expect(pasted).toEqual({
    request: 'Fix Traceback: KeyError',
    earlier: 'Pasted text #1 (sent earlier in this conversation):\ndef f(xs):\n    return xs',
  });
  expect(attachPastes('Fix [paste #2]', typed, new Set([1])).pasted).toEqual({
    request: 'Fix Traceback: KeyError',
  });
});

it('keeps repeated paste references distinct and preserves Makefile whitespace and punctuation', () => {
  const typed = new Map([
    [1, 'A'],
    [2, 'B'],
    [3, '\tmake $@  '],
    [4, '\nall:\n\tmake $&\r\n'],
  ]);
  for (const [id, value] of typed) {
    expect(inlinePastes('Compare [paste #1] to [paste #2], then use [paste #' + id + ']', typed))
      .toBe('Compare A to B, then use ' + value);
  }
  expect(inlinePastes('Fix [paste #4], please.', typed)).toBe('Fix \nall:\n\tmake $&\r\n, please.');
});
