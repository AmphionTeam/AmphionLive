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
  const el = id => document.getElementById(id);
  el.push = push;
  return el;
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

it('shows the record button as it is: armed for the next session, recording, or not recorded by this model', async () => {
  for (const [lang, labels] of [
    ['en', {off: 'Record', armed: 'Record: on', on: 'Recording', unavailable: 'Not recorded'}],
    ['zh-CN', {off: '开启录制', armed: '录制：开', on: '录制中', unavailable: '此模型不录音'}],
  ]) {
    const el = await voiceWindow(lang);
    const show = view => {
      el.push({selectedSessionId: 's1', sessionTitle: null, primaryLabel: 'x', primaryEnabled: true, ...view});
      const button = el('record');
      return {label: button.querySelector('.label').textContent, classes: [...button.classList].sort()};
    };
    expect(show({lifecycle: 'off'})).toEqual({label: labels.off, classes: []});
    expect(show({lifecycle: 'off', recordingEnabled: true})).toEqual({label: labels.armed, classes: ['armed', 'on']});
    expect(show({lifecycle: 'on', recordingEnabled: true, recordingActive: true})).toEqual({label: labels.on, classes: ['on']});
    // Switched on during an unrecorded session: from the next one. Off during a recorded one:
    // this session is still recorded.
    expect(show({lifecycle: 'on', recordingEnabled: true})).toEqual({label: labels.armed, classes: ['armed', 'on']});
    expect(show({lifecycle: 'on', recordingActive: true})).toEqual({label: labels.on, classes: ['on']});
    expect(show({lifecycle: 'on', recordingEnabled: true, recordingUnavailable: true}))
      .toEqual({label: labels.unavailable, classes: ['unavailable']});
  }
});

it('switches voice models and redeems invite codes directly inside the voice window', async () => {
  vi.resetModules();
  document.documentElement.innerHTML = html.replace(/^<!doctype html>\s*<html[^>]*>/i, '').replace(/<\/html>\s*$/, '');
  window.history.replaceState(null, '', '/pet.html?details=1&lang=zh-CN');
  let push;
  const initialConfig = {
    preset: 'codex',
    configPath: '/tmp/config.json',
    voiceActive: false,
    provider: 'codex',
    apiKeyEnv: 'AMPHIONLIVE_REALTIME_API_KEY',
    hasApiKey: false,
    account: null,
    loginPending: null,
    voices: ['serena', 'vivian'],
    hostedAppUrl: 'https://live.amphiondev.com/app/',
    hostedWebsocketUrl: 'wss://live.amphiondev.com/v1/realtime',
  };
  const hostedConfig = {
    ...initialConfig,
    preset: 'amphionlive',
    provider: 'amphionlive-1',
    websocketUrl: 'wss://live.amphiondev.com/v1/realtime',
    apiKeyEnv: 'AMPHIONLIVE_HOSTED_API_KEY',
    hasApiKey: true,
  };
  const getConfig = vi.fn(async () => initialConfig);
  const saveConfig = vi.fn(async () => hostedConfig);
  const redeemInvite = vi.fn(async () => ({
    server: 'https://live.amphiondev.com',
    displayName: 'Tester',
    credentialKind: 'key',
    config: hostedConfig,
  }));
  const probeServer = vi.fn(async () => ({
    status: 'ready',
    latencyMs: 25,
    detail: 'Connected to https://live.amphiondev.com',
  }));
  window.amphionlivePet = {
    subscribe: callback => (push = callback),
    history() {},
    historyError() {},
    loadHistory() {},
    menu() {},
    pointer() {},
    command() {},
    talk() {},
    getConfig,
    saveConfig,
    redeemInvite,
    probeServer,
  };
  HTMLMediaElement.prototype.play = () => Promise.resolve();
  await import('../harness/hosts/dsh/desktop/pet.mjs');
  push({lifecycle: 'off', selectedSessionId: 's1', sessionTitle: 'Demo', primaryLabel: '开始语音', primaryEnabled: true});
  await vi.waitFor(() => expect(document.getElementById('model-chip').textContent).toBe('GPT Live'));

  document.getElementById('model').click();
  await vi.waitFor(() => expect(document.getElementById('model-sheet').hidden).toBe(false));
  const hostedPreset = document.querySelector('#m-presets [data-preset="amphionlive"]');
  hostedPreset.click();
  expect(document.getElementById('m-ws-url').value).toBe('wss://live.amphiondev.com/v1/realtime');

  // A native select may stay open across many desktop polls. Replacing even its
  // default option's text can dismiss the menu before the user chooses a value.
  const voice = document.getElementById('m-voice-select');
  const language = document.getElementById('m-prompt-lang');
  const poll = lifecycle => push({lifecycle, selectedSessionId: 's1', primaryLabel: 'x', primaryEnabled: true});
  for (const [select, value] of [[voice, 'vivian'], [language, 'en']]) {
    select.focus();
    const observer = new MutationObserver(() => {});
    observer.observe(select, {subtree: true, childList: true, characterData: true, attributes: true});
    for (let i = 0; i < 10; i++) poll('off');
    expect(observer.takeRecords()).toHaveLength(0);
    observer.disconnect();
    expect(document.activeElement).toBe(select);
    select.value = value;
    select.dispatchEvent(new Event('change'));
  }
  poll('connecting');
  expect(voice.disabled).toBe(true);
  expect(language.disabled).toBe(true);
  poll('off');
  expect(voice.disabled).toBe(false);
  expect(language.disabled).toBe(false);
  expect(voice.value).toBe('vivian');
  expect(language.value).toBe('en');

  document.getElementById('m-form').dispatchEvent(new Event('submit', {bubbles: true, cancelable: true}));
  await vi.waitFor(() => expect(saveConfig).toHaveBeenCalledTimes(1));
  expect(saveConfig).toHaveBeenCalledWith(expect.objectContaining({
    preset: 'amphionlive',
    voice: 'vivian',
    promptLanguage: 'en',
    provider: 'amphionlive-1',
    websocketUrl: 'wss://live.amphiondev.com/v1/realtime',
  }));
  expect(document.getElementById('model-chip').textContent).toBe('AmphionLive-1.0');

  document.getElementById('m-test').click();
  await vi.waitFor(() => expect(probeServer).toHaveBeenCalledTimes(1));
  expect(document.getElementById('m-probe').textContent).toContain('25 ms');

  document.getElementById('m-invite-code').value = 'TEST-1234-ABCD';
  document.getElementById('m-invite-code').dispatchEvent(new Event('input', {bubbles: true}));
  document.getElementById('m-hosted-card').dispatchEvent(new Event('submit', {bubbles: true, cancelable: true}));
  await vi.waitFor(() => expect(redeemInvite).toHaveBeenCalledWith({
    code: 'TEST-1234-ABCD',
    websocketUrl: 'wss://live.amphiondev.com/v1/realtime',
  }));
});
