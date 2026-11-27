import {readFileSync} from 'node:fs';
import {expect, it} from 'vitest';
import interactions from '../harness/hosts/dsh/desktop/interactions.cjs';
import {MESSAGES, petLanguage, petMessages} from '../harness/hosts/dsh/desktop/messages.mjs';
import {Transcript} from '../harness/hosts/dsh/desktop/transcript.mjs';

const placeholders = text => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();

it('gives the pet the same keys and placeholders in English and Chinese', () => {
  expect(Object.keys(MESSAGES['zh-CN']).sort()).toEqual(Object.keys(MESSAGES.en).sort());
  for (const [key, text] of Object.entries(MESSAGES.en)) {
    expect(placeholders(MESSAGES['zh-CN'][key]), key).toEqual(placeholders(text));
    expect(text, key).not.toMatch(/[一-鿿]/);
  }
});

it('has a catalog entry for every key pet.html names', () => {
  const html = readFileSync(new URL('../harness/hosts/dsh/desktop/pet.html', import.meta.url), 'utf8');
  const keys = [...html.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)].map(match => match[1]);
  expect(keys.length).toBeGreaterThan(10);
  for (const key of keys) expect(MESSAGES.en, key).toHaveProperty([key]);
  expect(html).not.toMatch(/[一-鿿]/);
});

it('reads the language the host passes and falls back to English', () => {
  expect(petLanguage('zh-CN')).toBe('zh-CN');
  expect(petLanguage('zh_TW.UTF-8')).toBe('zh-CN');
  expect(petLanguage('en')).toBe('en');
  expect(petLanguage('')).toBe('en');
  expect(petLanguage(undefined)).toBe('en');
  expect(petLanguage('fr')).toBe('en');
});

it('labels the voice menu and transcript in the language given', () => {
  const view = {lifecycle: 'on', talkMode: 'push', status: {muted: false}};
  const labels = language => interactions.voiceActions(view, null, petMessages(language)).map(item => item.label);
  expect(labels('en')).toEqual(['Switch to continuous listening', 'Mute microphone', 'Stop voice']);
  expect(labels('zh-CN')).toEqual(['切换为持续聆听', '静音麦克风', '停止语音']);
  expect(interactions.primaryVoiceAction({lifecycle: 'off'}, null, petMessages('zh-CN'))?.label).toBe('开始语音');
  expect(petMessages('en')('hint.push', {key: 'F8'})).toBe('Hold F8 to talk, tap to say one turn');
  expect(petMessages('zh-CN')('hint.push', {key: 'F8'})).toBe('按住 F8 说话，轻按说一句');

  const page = {records: [{seq: 1, note: {kind: 'approval', data: {kind: 'pending', title: 'Run tests'}}},
    {seq: 2, note: {kind: 'approval', data: {kind: 'rejected'}}}], beforeSeq: 1, complete: true};
  const rows = language => {
    const transcript = new Transcript(petMessages(language));
    transcript.select('a');
    transcript.merge({sessionId: 'a', page});
    return transcript.rows().map(row => row.text);
  };
  expect(rows('en')).toEqual(['Waiting for your OK: Run tests', 'Rejected by voice']);
  expect(rows('zh-CN')).toEqual(['等待确认：Run tests', '已语音拒绝']);
});
