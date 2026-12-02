// harness/core/src/user-input.ts: what a hand-off names of the text the user typed or pasted.
import {expect, it} from 'vitest';
import {expandPastes, pasteRefs} from '../harness/core/src/user-input.js';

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
