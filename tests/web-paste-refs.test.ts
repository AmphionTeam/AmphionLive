// harness/hosts/web/paste-refs.js: what the page's local agent gets of the texts typed or pasted on the call.
import {expect, it} from 'vitest';
import {withUserTexts} from '../harness/hosts/web/paste-refs.js';

const script = '镜号 1：正午路口等红灯……';

it('gives the local agent a text the hand-off only mentions in words, once', () => {
  const delivered = new Set<number>();
  const texts = [{text: script, note: false}];
  expect(withUserTexts('你参考我刚刚给你的脚本，然后我们来按照这个演绎一遍', texts, delivered)).toBe(
    `你参考我刚刚给你的脚本，然后我们来按照这个演绎一遍\n\nPasted text #1 (sent earlier in this call):\n${script}`
  );
  expect([...delivered]).toEqual([1]);
  expect(withUserTexts('再来一遍', texts, delivered)).toBe('再来一遍');
});

it('fills in named texts, attaches the rest after them and never attaches a page note on its own', () => {
  const delivered = new Set<number>();
  const texts = [
    {text: 'def f(xs): ...', note: false},
    {text: 'The user pasted a voice sample (3.1 s).', note: true},
    {text: 'Traceback: KeyError', note: false},
  ];
  expect(withUserTexts('Fix [USER TEXT #3]', texts, delivered)).toBe(
    'Fix (pasted text #3, below)\n\nPasted text #3:\nTraceback: KeyError' +
      '\n\nPasted text #1 (sent earlier in this call):\ndef f(xs): ...'
  );
  expect([...delivered].sort()).toEqual([1, 3]);
  expect(withUserTexts('see [paste #9]', texts, delivered)).toBe('see [paste #9]');
});

it('does not append an already-copied paste twice, and still resolves a later explicit reference', () => {
  const text = '广州今天晴到多云，早上有点霾，气温 7 到 13 度，现在约 10 度。';
  const delivered = new Set<number>();
  const texts = [{text, note: false}];
  expect(withUserTexts(text, texts, delivered)).toBe(text);
  expect(delivered.has(1)).toBe(true);
  expect(withUserTexts('还有呢？', texts, delivered)).toBe('还有呢？');
  expect(withUserTexts('翻译 [paste #1]', texts, delivered)).toContain(text);
});
