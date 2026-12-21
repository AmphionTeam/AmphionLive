// @vitest-environment jsdom
/**
 * Tests for DSH voice model configuration: `/live model`, `/live config`,
 * AmphionLive-1.0 hosted service (`wss://live.fourhz.ai/api/preview/voice`),
 * invite code redemption, server probing, and the native DSH Settings section.
 */
import {chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Context} from '@deepseek-ai/cordis';
import {
  AMPHIONLIVE_HOSTED_APP_URL,
  AMPHIONLIVE_HOSTED_WS_URL,
  AMPHIONLIVE_LOCAL_WS_URL,
  AmphionLiveController,
  detectVoicePreset,
  liveCommand,
  liveNoteCommand,
  type AmphionLiveConfigSnapshot,
  type DshCommandRuntime,
} from '@amphionlive/host-dsh';
import {AmphionLiveSettingsSection} from '../harness/hosts/dsh/src/client/SettingsSection.js';
import {en, zh} from '../harness/hosts/dsh/src/client/locales.js';
import type {VoiceRemote} from '../harness/hosts/dsh/src/client/contracts.js';
import {FakeAgent, FakeCommands} from './support/dsh-host.js';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

function formatLocale(
  dict: Record<string, string>,
  key: string,
  params?: Record<string, unknown>
): string {
  let out = dict[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v));
    }
  }
  return out;
}

describe('DSH voice model configuration and AmphionLive hosted service', () => {
  let tempDir: string;
  let configPath: string;
  let savedKeyEnv: string | undefined;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'amphionlive-dsh-config-'));
    configPath = join(tempDir, 'config.json');
    savedKeyEnv = process.env.AMPHIONLIVE_HOSTED_API_KEY;
    delete process.env.AMPHIONLIVE_HOSTED_API_KEY;
  });

  afterEach(() => {
    if (savedKeyEnv === undefined) delete process.env.AMPHIONLIVE_HOSTED_API_KEY;
    else process.env.AMPHIONLIVE_HOSTED_API_KEY = savedKeyEnv;
    rmSync(tempDir, {recursive: true, force: true});
  });

  function setupHost(options: {fetchImpl?: typeof fetch; askSelected?: string} = {}) {
    const app = new Context();
    const commands = new FakeCommands();
    app.provide('commands', commands as unknown as DshCommandRuntime);
    if (options.askSelected !== undefined) {
      app.provide('userQuestions', {
        ask: vi.fn(async (req: {questions: Array<{id: string}>}) => ({
          answers: [{id: req.questions[0].id, selected: [options.askSelected!]}],
        })),
      } as never);
    }
    const controller = new AmphionLiveController(app, {
      configPath,
      ...(options.fetchImpl ? {fetchImpl: options.fetchImpl} : {}),
    });
    commands.register(liveCommand(controller));
    commands.register(liveNoteCommand());
    const agent = new FakeAgent();
    const run = async (line: string) => (await commands.execute(agent as never, line)).result;
    return {app, controller, agent, run};
  }

  it('detects built-in voice presets cleanly', () => {
    expect(detectVoicePreset(undefined)).toBe('amphionlive-local');
    expect(
      detectVoicePreset({provider: 'amphionlive-1', websocketUrl: AMPHIONLIVE_HOSTED_WS_URL})
    ).toBe('amphionlive');
    expect(
      detectVoicePreset({
        provider: 'amphionlive-1',
        websocketUrl: 'wss://live.fourhz.cn/api/preview/voice',
      })
    ).toBe('amphionlive');
    expect(
      detectVoicePreset({provider: 'amphionlive-1', websocketUrl: AMPHIONLIVE_LOCAL_WS_URL})
    ).toBe('amphionlive-local');
    expect(detectVoicePreset({provider: 'openai-realtime', protocol: 'qwen-audio-realtime'})).toBe(
      'qwen'
    );
    expect(
      detectVoicePreset({provider: 'openai-realtime', protocol: 'azure-openai-realtime'})
    ).toBe('azure');
    expect(detectVoicePreset({provider: 'openai-realtime'})).toBe('openai');
  });

  it('switches between AmphionLive hosted, Qwen, and Codex via /live model and /live config', async () => {
    const {controller, run} = setupHost();
    try {
      const initial = await controller.getConfig();
      expect(initial.preset).toBe('amphionlive-local');
      expect(initial.provider).toBe('amphionlive-1');
      expect(initial.hostedWebsocketUrl).toBe(AMPHIONLIVE_HOSTED_WS_URL);
      expect(initial.hostedAppUrl).toBe(AMPHIONLIVE_HOSTED_APP_URL);

      const hosted = await run('/live model amphionlive');
      expect(hosted.kind).toBe('success');
      expect(hosted.text).toContain('live.fourhz.ai');
      const afterHosted = await controller.getConfig();
      expect(afterHosted.preset).toBe('amphionlive');
      expect(afterHosted.provider).toBe('amphionlive-1');
      expect(afterHosted.websocketUrl).toBe(AMPHIONLIVE_HOSTED_WS_URL);

      const voiceEdit = await run('/live config voice serena');
      expect(voiceEdit.kind).toBe('success');
      expect((await controller.getConfig()).voice).toBe('serena');

      const blockedKey = await run('/live config apiKey secret-value');
      expect(blockedKey.kind).toBe('success');
      expect(blockedKey.text).toContain('Do not pass API keys in chat commands');
      expect(existsSync(join(tempDir, '.env'))).toBe(false);

      await run('/live model qwen');
      const afterQwen = await controller.getConfig();
      expect(afterQwen.preset).toBe('qwen');
      expect(afterQwen.protocol).toBe('qwen-audio-realtime');

      await run('/live config reset');
      const afterReset = await controller.getConfig();
      expect(afterReset.preset).toBe('amphionlive-local');
      expect(afterReset.provider).toBe('amphionlive-1');
    } finally {
      await controller.dispose();
    }
  });

  it('supports interactive /live model picker through DSH userQuestions', async () => {
    const {controller, run} = setupHost({
      askSelected: 'AmphionLive-1.0 (FourHz)',
    });
    try {
      const res = await run('/live model');
      expect(res.kind).toBe('success');
      const snap = await controller.getConfig();
      expect(snap.preset).toBe('amphionlive');
      expect(snap.websocketUrl).toBe(AMPHIONLIVE_HOSTED_WS_URL);
      expect(snap.voices).toEqual(['serena', 'vivian', 'sohee', 'ono_anna', 'ryan']);
    } finally {
      await controller.dispose();
    }
  });

  it('offers model-specific voices in /live voice (AmphionLive-1.0 vs GPT Live vs OpenAI/Qwen)', async () => {
    const askedOptions: string[][] = [];
    const app = new Context();
    const commands = new FakeCommands();
    app.provide('commands', commands as unknown as DshCommandRuntime);
    app.provide('userQuestions', {
      ask: vi.fn(async (req: {questions: Array<{id: string; options: Array<{label: string}>}>}) => {
        const opts = req.questions[0].options.map(item => item.label);
        askedOptions.push(opts);
        return {answers: [{id: req.questions[0].id, selected: [opts[0]]}]};
      }),
    } as never);
    const controller = new AmphionLiveController(app, {configPath});
    commands.register(liveCommand(controller));
    commands.register(liveNoteCommand());
    const agent = new FakeAgent();
    const run = async (line: string) => (await commands.execute(agent as never, line)).result;
    try {
      // 1. Explicit Codex login shows GPT Live voices
      await run('/live model codex');
      await run('/live voice');
      expect(askedOptions[0]).toContain('cove');
      expect(askedOptions[0]).toContain('spruce');
      expect(askedOptions[0]).not.toContain('serena');

      // 2. AmphionLive-1.0 hosted: shows AmphionLive-1.0 reference voices and persists selection
      await run('/live model amphionlive');
      const picked = await run('/live voice');
      expect(picked.text).toContain('serena');
      expect(askedOptions[1]).toEqual(['serena', 'vivian', 'sohee', 'ono_anna', 'ryan']);
      expect((await controller.getConfig()).voice).toBe('serena');

      // 3. OpenAI Realtime: shows GA realtime voices (default marin marked current)
      await run('/live model openai');
      await run('/live voice');
      expect(askedOptions[2]).toContain('marin (current)');
      expect(askedOptions[2]).toContain('alloy');
    } finally {
      await controller.dispose();
    }
  });

  it('lets Settings replace a saved voice model this release no longer knows', async () => {
    writeFileSync(
      configPath,
      JSON.stringify({
        language: 'zh-CN',
        frontend: {provider: 'retired-duplex', websocketUrl: 'wss://old.example', voice: 'serena'},
      })
    );
    const {controller} = setupHost();
    try {
      const snapshot = await controller.getConfig();
      expect(snapshot.configError).toMatch(/frontend\.provider must be one of/);
      expect(snapshot.preset).toBe('amphionlive-local');

      // Saving without choosing a model keeps the file and explains why.
      await expect(controller.saveConfig({voice: null})).rejects.toThrow(/frontend\.provider/);
      expect(readFileSync(configPath, 'utf8')).toContain('retired-duplex');

      const saved = await controller.saveConfig({preset: 'amphionlive'});
      expect(saved.configError).toBeUndefined();
      expect(saved.preset).toBe('amphionlive');
      const written = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>;
      expect(written.language).toBe('zh-CN');
      expect(written.frontend).toMatchObject({
        provider: 'amphionlive-1',
        websocketUrl: AMPHIONLIVE_HOSTED_WS_URL,
      });
      expect(JSON.stringify(written)).not.toContain('old.example');
    } finally {
      await controller.dispose();
    }
  });

  it('requires a concrete replacement and selects hosted credentials for a retired provider', async () => {
    const original = JSON.stringify({frontend: {provider: 'retired-duplex'}});
    writeFileSync(configPath, original);
    const {controller, run} = setupHost();
    try {
      await expect(controller.saveConfig({preset: 'custom', voice: 'serena'})).rejects.toThrow(
        /frontend\.provider/
      );
      expect(readFileSync(configPath, 'utf8')).toBe(original);
      await run('/live config provider amphionlive-1');
      expect(await controller.getConfig()).toMatchObject({
        websocketUrl: AMPHIONLIVE_HOSTED_WS_URL,
        apiKeyEnv: 'AMPHIONLIVE_HOSTED_API_KEY',
      });
    } finally {
      await controller.dispose();
    }
  });

  it.each(['config.json', '.env', 'account.json'])('checks a read-only %s before redemption', async name => {
    writeFileSync(configPath, '{}');
    const target = join(tempDir, name);
    writeFileSync(target, '{}');
    chmodSync(target, 0o400);
    const fetchImpl = vi.fn();
    const {controller} = setupHost({fetchImpl});
    try {
      await expect(controller.redeemInvite({code: 'abcd-efgh'})).rejects.toThrow(/EACCES/);
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      chmodSync(target, 0o600);
      await controller.dispose();
    }
  });

  it('redeems an invite code over a saved voice model this release no longer knows', async () => {
    writeFileSync(configPath, JSON.stringify({frontend: {provider: 'retired-duplex'}}));
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/auth/invite/redeem')) {
        return new Response(JSON.stringify({ok: true, access_token: 'acc', user: {id: 'u_1'}}), {
          status: 200,
        });
      }
      if (url.endsWith('/auth/keys')) {
        return new Response(JSON.stringify({id: 'k_1', key: 'lck_test_personal_sk'}), {
          status: 200,
        });
      }
      return new Response('{}', {status: 404});
    }) as unknown as typeof fetch;
    const {controller} = setupHost({fetchImpl});
    try {
      const redeemed = await controller.redeemInvite({code: 'abcd-efgh', displayName: 'Alice'});
      expect(redeemed.config.preset).toBe('amphionlive');
      expect(redeemed.config.configError).toBeUndefined();
      expect(readFileSync(configPath, 'utf8')).not.toContain('retired-duplex');
    } finally {
      await controller.dispose();
    }
  });

  it('does not spend an invite code when the config file cannot be saved', async () => {
    writeFileSync(configPath, '{not json');
    const fetchImpl = vi.fn(
      async () => new Response('{}', {status: 500})
    ) as unknown as typeof fetch;
    const {controller} = setupHost({fetchImpl});
    try {
      await expect(controller.redeemInvite({code: 'abcd-efgh'})).rejects.toThrow(
        /Cannot read AmphionLive JSON/
      );
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      await controller.dispose();
    }
  });

  it('redeems an invite code, creates a personal SK in private .env, and activates hosted AmphionLive', async () => {
    const calls: Array<{url: string; body?: Record<string, unknown>; auth?: string}> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      const body = init?.body
        ? (JSON.parse(String(init.body)) as Record<string, unknown>)
        : undefined;
      calls.push({url, body, auth: headers.get('authorization') ?? undefined});
      if (url === 'https://live.fourhz.ai/auth/invite/redeem') {
        return new Response(
          JSON.stringify({
            ok: true,
            access_token: 'acc_ephemeral_token',
            expires_in: 900,
            user: {id: 'u_1', display_name: 'Alice'},
          }),
          {status: 200, headers: {'content-type': 'application/json'}}
        );
      }
      if (url === 'https://live.fourhz.ai/auth/keys') {
        return new Response(JSON.stringify({id: 'k_1', key: 'lck_test_personal_sk'}), {
          status: 200,
          headers: {'content-type': 'application/json'},
        });
      }
      if (url === 'https://live.fourhz.ai/v1/models') {
        return new Response(JSON.stringify({data: [{id: 'AmphionLive-1.0-9B'}]}), {
          status: 200,
          headers: {'content-type': 'application/json'},
        });
      }
      return new Response('{}', {status: 404});
    }) as unknown as typeof fetch;

    const {controller} = setupHost({fetchImpl});
    try {
      const redeemed = await controller.redeemInvite({
        code: 'abcd-efgh-ijkl',
        displayName: 'Alice',
      });
      expect(redeemed.server).toBe('https://live.fourhz.ai');
      expect(redeemed.displayName).toBe('Alice');
      expect(redeemed.credentialKind).toBe('key');
      expect(redeemed.config.preset).toBe('amphionlive');
      expect(redeemed.config.websocketUrl).toBe(AMPHIONLIVE_HOSTED_WS_URL);
      expect(redeemed.config.hasApiKey).toBe(true);
      expect(JSON.stringify(redeemed)).not.toContain('lck_test_personal_sk');

      expect(calls[0]).toMatchObject({
        url: 'https://live.fourhz.ai/auth/invite/redeem',
        body: {code: 'ABCD-EFGH-IJKL', display_name: 'Alice', client: 'web'},
      });
      expect(calls[1]).toMatchObject({
        url: 'https://live.fourhz.ai/auth/keys',
        auth: 'Bearer acc_ephemeral_token',
      });

      const envPath = join(tempDir, '.env');
      expect(readFileSync(envPath, 'utf8')).toContain(
        'AMPHIONLIVE_HOSTED_API_KEY=lck_test_personal_sk'
      );
      expect(statSync(envPath).mode & 0o777).toBe(0o600);

      const probe = await controller.probeServer();
      expect(probe.status).toBe('ready');
      expect(probe.models).toEqual(['AmphionLive-1.0-9B']);
      expect(calls[2]).toMatchObject({
        url: 'https://live.fourhz.ai/v1/models',
        auth: 'Bearer lck_test_personal_sk',
      });
    } finally {
      await controller.dispose();
    }
  });

  it('tells the person in Settings when the saved voice model can no longer be used', async () => {
    const snapshot: AmphionLiveConfigSnapshot = {
      preset: 'codex',
      configPath: '/tmp/config.json',
      voiceActive: false,
      provider: 'codex',
      apiKeyEnv: 'AMPHIONLIVE_REALTIME_API_KEY',
      hasApiKey: false,
      account: null,
      loginPending: null,
      voices: ['serena'],
      hostedAppUrl: AMPHIONLIVE_HOSTED_APP_URL,
      hostedWebsocketUrl: AMPHIONLIVE_HOSTED_WS_URL,
      configError: 'frontend.provider must be one of openai-realtime',
    };
    const remote: VoiceRemote = {
      input: vi.fn(),
      watch: vi.fn(),
      history: vi.fn(),
      getConfig: vi.fn(async () => ({ok: true as const, value: snapshot})),
    };
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <AmphionLiveSettingsSection
            remote={remote}
            t={(key, params) => formatLocale(en, key, params)}
          />
        );
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(container.textContent).toContain(en['settings.providerInvalid']);
      expect(container.textContent).not.toContain(snapshot.configError);
      expect(zh['settings.providerInvalid']).toContain('重新选择模型');
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });

  it('renders DSH Settings section, saves preset switch, activates invite code, and probes server', async () => {
    const initialSnapshot: AmphionLiveConfigSnapshot = {
      preset: 'codex',
      configPath: '/tmp/config.json',
      voiceActive: false,
      provider: 'codex',
      apiKeyEnv: 'AMPHIONLIVE_REALTIME_API_KEY',
      hasApiKey: false,
      account: null,
      loginPending: null,
      voices: ['serena', 'vivian'],
      hostedAppUrl: AMPHIONLIVE_HOSTED_APP_URL,
      hostedWebsocketUrl: AMPHIONLIVE_HOSTED_WS_URL,
    };
    const hostedSnapshot: AmphionLiveConfigSnapshot = {
      ...initialSnapshot,
      preset: 'amphionlive',
      provider: 'amphionlive-1',
      websocketUrl: AMPHIONLIVE_HOSTED_WS_URL,
      hasApiKey: true,
    };
    const getConfig = vi.fn(async () => ({ok: true as const, value: initialSnapshot}));
    const saveConfig = vi.fn(async () => ({ok: true as const, value: hostedSnapshot}));
    const redeemInvite = vi.fn(async () => ({
      ok: true as const,
      value: {
        server: 'https://live.fourhz.ai',
        displayName: 'Tester',
        credentialKind: 'key' as const,
        config: hostedSnapshot,
      },
    }));
    const probeServer = vi.fn(async () => ({
      ok: true as const,
      value: {
        status: 'ready' as const,
        latencyMs: 42,
        detail: 'Connected to https://live.fourhz.ai (AmphionLive-1.0-9B)',
        models: ['AmphionLive-1.0-9B'],
      },
    }));
    const remote: VoiceRemote = {
      input: vi.fn(),
      watch: vi.fn(),
      history: vi.fn(),
      getConfig,
      saveConfig,
      redeemInvite,
      probeServer,
    };

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <AmphionLiveSettingsSection
            remote={remote}
            t={(key, params) => formatLocale(zh, key, params)}
          />
        );
      });
      await act(async () => {
        await Promise.resolve();
      });

      const hostedBtn = container.querySelector<HTMLButtonElement>('[data-preset="amphionlive"]')!;
      expect(hostedBtn).not.toBeNull();
      await act(async () => {
        hostedBtn.click();
      });
      expect(hostedBtn.getAttribute('data-selected')).toBe('true');
      const wsInput = container.querySelector<HTMLInputElement>('#amphionlive-ws-url')!;
      expect(wsInput.value).toBe(AMPHIONLIVE_HOSTED_WS_URL);

      // Save preset selection
      const saveBtn = [...container.querySelectorAll('button')].find(
        btn => btn.textContent === zh['settings.saveBtn']
      )!;
      await act(async () => {
        saveBtn.click();
      });
      expect(saveConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          preset: 'amphionlive',
          provider: 'amphionlive-1',
          websocketUrl: AMPHIONLIVE_HOSTED_WS_URL,
        })
      );

      // Probe connection
      const probeBtn = [...container.querySelectorAll('button')].find(
        btn => btn.textContent === zh['settings.testBtn']
      )!;
      await act(async () => {
        probeBtn.click();
      });
      expect(probeServer).toHaveBeenCalledTimes(1);
      expect(container.textContent).toContain('AmphionLive-1.0-9B');

      // Redeem invite code
      const inviteInput = container.querySelector<HTMLInputElement>('#amphionlive-invite-code')!;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      await act(async () => {
        setter.call(inviteInput, 'TEST-CODE-1234');
        inviteInput.dispatchEvent(new Event('input', {bubbles: true}));
      });
      const redeemBtn = [...container.querySelectorAll('button')].find(
        btn => btn.textContent === zh['settings.redeemBtn']
      )!;
      await act(async () => {
        redeemBtn.click();
      });
      expect(redeemInvite).toHaveBeenCalledWith({
        code: 'TEST-CODE-1234',
        websocketUrl: AMPHIONLIVE_HOSTED_WS_URL,
      });
      expect(container.textContent).toContain('https://live.fourhz.ai');
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }

    // Verify English dictionary completeness against zh for settings keys
    const zhSettingsKeys = Object.keys(zh).filter(k => k.startsWith('settings.'));
    const enSettingsKeys = Object.keys(en).filter(k => k.startsWith('settings.'));
    expect(enSettingsKeys.sort()).toEqual(zhSettingsKeys.sort());
  });
});
