// The browser client's message tables (harness/hosts/web/locales/*.js): every table has the same keys in English
// and Chinese, with the same {placeholders}, so switching the language never shows a key or drops a value.
import {readdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {describe, expect, it} from 'vitest';
// @ts-expect-error a plain browser module without types
import {messages} from '../harness/hosts/web/i18n.js';
// @ts-expect-error a plain browser module without types
import CLIENT_TEXT from '../harness/hosts/web/locales/client.js';
// @ts-expect-error a plain browser module without types
import {FAILURES} from '../harness/hosts/web/client.js';

type Table = Record<'en' | 'zh-CN', Record<string, string>>;

const DIR = resolve(__dirname, '../harness/hosts/web/locales');
const FILES = readdirSync(DIR).filter(name => name.endsWith('.js'));
const params = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();

describe('web message tables', () => {
  it.each(FILES)('%s has the same keys and placeholders in en and zh-CN', async name => {
    const table: Table = (await import(pathToFileURL(resolve(DIR, name)).href)).default;
    expect(Object.keys(table).sort()).toEqual(['en', 'zh-CN']);
    expect(Object.keys(table['zh-CN']).sort()).toEqual(Object.keys(table.en).sort());
    for (const [key, text] of Object.entries(table.en)) {
      expect(text.trim(), `${name} en ${key}`).not.toBe('');
      expect(params(table['zh-CN'][key]), `${name} ${key}`).toEqual(params(text));
    }
  });

  it('renders in English outside a browser and in Chinese when asked', () => {
    expect(FAILURES.ended.message).toBe('The call has ended.');
    const zh = messages(CLIENT_TEXT, 'zh-CN');
    expect(zh('fail.ended')).toBe('通话已结束。');
    expect(messages(CLIENT_TEXT, 'zh-CN')('no.such.key')).toBe('no.such.key');
  });

  it('gives every call failure a message in both languages', () => {
    for (const kind of Object.keys(FAILURES)) {
      expect(CLIENT_TEXT.en[`fail.${kind}`], kind).toBeTruthy();
      expect(CLIENT_TEXT['zh-CN'][`fail.${kind}`], kind).toBeTruthy();
    }
  });
});
