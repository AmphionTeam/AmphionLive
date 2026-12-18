import {expect, it, vi} from 'vitest';
import {
  DesktopCommandRefused,
  DesktopVoiceBridge,
} from '../harness/hosts/dsh/src/desktop-bridge.js';
import type {AmphionLiveVoiceView} from '../harness/hosts/dsh/src/voice-protocol.js';

it('binds desktop commands to the attached session and rejects browser/unauthenticated callers', async () => {
  const view: AmphionLiveVoiceView = {
    selectedSessionId: 'session-a',
    activeSessionId: 'session-a',
    voiceSessionId: 'voice-a',
    lifecycle: 'on',
    status: {state: 'listening'},
    talkMode: 'open',
    pttKey: 'F8',
    controlGeneration: 1,
    working: false,
    caption: null,
    approval: null,
    historyFailed: false,
  };
  const command = vi.fn(async () => {});
  const page = {records: [], throughSeq: 10, complete: true};
  const history = vi.fn(() => page);
  const bridge = new DesktopVoiceBridge({snapshot: () => view, command, history});
  const {origin, token} = await bridge.listen();
  const headers = {authorization: `Bearer ${token}`};
  try {
    expect((await fetch(`${origin}/state`)).status).toBe(403);
    expect(
      (await fetch(`${origin}/state`, {headers: {...headers, origin: 'https://example.org'}}))
        .status
    ).toBe(403);
    expect(await (await fetch(`${origin}/state`, {headers})).json()).toEqual({view});
    expect((await fetch(`${origin}/history?sessionId=session-a`)).status).toBe(403);
    expect((await fetch(`${origin}/history?sessionId=session-b`, {headers})).status).toBe(400);
    expect(
      (await fetch(`${origin}/history?sessionId=session-a&beforeSeq=oops`, {headers})).status
    ).toBe(400);
    expect(history).not.toHaveBeenCalled();
    expect(
      await (await fetch(`${origin}/history?sessionId=session-a&beforeSeq=8`, {headers})).json()
    ).toEqual({sessionId: 'session-a', page});
    expect(history).toHaveBeenCalledWith('session-a', 8);
    const send = (value: unknown) =>
      fetch(`${origin}/command`, {
        method: 'POST',
        headers,
        body: JSON.stringify(value),
      });
    expect((await send({sessionId: 'session-b', action: 'stop'})).status).toBe(400);
    expect(
      (await send({sessionId: 'session-a', action: 'execute', text: 'arbitrary command'})).status
    ).toBe(400);
    expect(command).not.toHaveBeenCalled();
    expect((await send({sessionId: 'session-a', action: 'listen'})).status).toBe(200);
    expect(command).toHaveBeenCalledTimes(1);
    expect(command).toHaveBeenCalledWith({sessionId: 'session-a', action: 'listen'});
    // A refusal is not a success: 409 with the owner's reason.
    command.mockRejectedValueOnce(
      new DesktopCommandRefused('Stop AmphionLive voice before picking devices.')
    );
    const refusal = await send({sessionId: 'session-a', action: 'devices'});
    expect(refusal.status).toBe(409);
    expect(await refusal.json()).toEqual({
      error: 'Stop AmphionLive voice before picking devices.',
      refused: true,
    });
  } finally {
    await bridge.dispose();
  }
  await expect(fetch(`${origin}/state`, {headers})).rejects.toThrow();
});

it('serves voice model config, invite redemption, and server probe over the private desktop bridge', async () => {
  const snapshot = {
    preset: 'amphionlive' as const,
    configPath: '/tmp/config.json',
    voiceActive: false,
    provider: 'amphionlive-1',
    websocketUrl: 'wss://live.amphiondev.com/v1/realtime',
    apiKeyEnv: 'AMPHIONLIVE_HOSTED_API_KEY',
    hasApiKey: true,
    account: null,
    loginPending: null,
    voices: ['serena', 'vivian'],
    hostedAppUrl: 'https://live.amphiondev.com/app/',
    hostedWebsocketUrl: 'wss://live.amphiondev.com/v1/realtime',
  };
  const getConfig = vi.fn(async () => snapshot);
  const saveConfig = vi.fn(async () => snapshot);
  const redeemInvite = vi.fn(async () => ({
    server: 'https://live.amphiondev.com',
    displayName: 'Alice',
    credentialKind: 'key' as const,
    config: snapshot,
  }));
  const probeServer = vi.fn(async () => ({
    status: 'ready' as const,
    latencyMs: 18,
    detail: 'Connected',
    models: ['flexislm'],
  }));
  const bridge = new DesktopVoiceBridge({
    snapshot: () => null,
    command: async () => {},
    getConfig,
    saveConfig,
    redeemInvite,
    probeServer,
  });
  const {origin, token} = await bridge.listen();
  const headers = {authorization: `Bearer ${token}`, 'content-type': 'application/json'};
  try {
    expect((await fetch(`${origin}/config`)).status).toBe(403);
    expect(await (await fetch(`${origin}/config`, {headers})).json()).toEqual({config: snapshot});
    expect(
      (
        await fetch(`${origin}/config`, {
          method: 'POST',
          headers,
          body: JSON.stringify({preset: 'codex'}),
        })
      ).status
    ).toBe(200);
    expect(saveConfig).toHaveBeenCalledWith({preset: 'codex'});
    expect(
      (
        await fetch(`${origin}/config/invite`, {
          method: 'POST',
          headers,
          body: JSON.stringify({code: 'ABCD-1234', displayName: 'Alice'}),
        })
      ).status
    ).toBe(200);
    expect(redeemInvite).toHaveBeenCalledWith({code: 'ABCD-1234', displayName: 'Alice'});
    expect(
      await (await fetch(`${origin}/config/probe`, {method: 'POST', headers, body: '{}'})).json()
    ).toMatchObject({status: 'ready', latencyMs: 18});
  } finally {
    await bridge.dispose();
  }
});
