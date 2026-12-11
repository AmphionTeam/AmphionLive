// @vitest-environment jsdom
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {afterEach, expect, it, vi} from 'vitest';

const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../harness/hosts/dsh/desktop/pet.html'), 'utf8');

/** Loads the voice window as Electron would, with `lang` in its query, and pushes one view to it. */
async function voiceWindow(lang) {
  vi.resetModules();
  document.documentElement.innerHTML = html.replace(/^<!doctype html>\s*<html[^>]*>/i, '').replace(/<\/html>\s*$/, '');
  window.history.replaceState(null, '', `/pet.html?details=1&lang=${lang}`);
  let push;
  window.amphionlivePet = {subscribe: callback => (push = callback), history() {}, historyError() {}, loadHistory() {},
    menu() {}, pointer() {}, command() {}, talk() {}};
  HTMLMediaElement.prototype.play = () => Promise.resolve();
  await import('../harness/hosts/dsh/desktop/pet.mjs');
  push({lifecycle: 'off', selectedSessionId: 's1', sessionTitle: null, primaryLabel: 'x', primaryEnabled: true});
  return id => document.getElementById(id);
}

afterEach(() => delete window.amphionlivePet);

it('renders the voice window in English when the host passes en', async () => {
  const el = await voiceWindow('en');
  expect(document.documentElement.lang).toBe('en');
  expect(el('state').textContent).toBe('Voice is off');
  expect(el('pet-mode').textContent).toBe('Back to pet');
  expect(el('session-title').textContent).toBe('No session attached');
  expect(el('session').textContent).toContain('Session: Untitled session');
  expect(document.body.textContent).not.toMatch(/[一-鿿]/);
});

it('renders the voice window in Chinese when the host passes zh-CN', async () => {
  const el = await voiceWindow('zh-CN');
  expect(document.documentElement.lang).toBe('zh-CN');
  expect(el('state').textContent).toBe('语音未开启');
  expect(el('pet-mode').textContent).toBe('回到桌宠');
  expect(el('talk').getAttribute('aria-label')).toBe('x');
  expect(el('session').textContent).toContain('绑定会话：未命名会话');
});
