import {expect, it, vi} from 'vitest';
import {DesktopVoiceBridge} from '../harness/hosts/dsh/src/desktop-bridge.js';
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
  } finally {
    await bridge.dispose();
  }
  await expect(fetch(`${origin}/state`, {headers})).rejects.toThrow();
});
