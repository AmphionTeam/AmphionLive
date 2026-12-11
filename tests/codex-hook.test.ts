import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {PluginSession, sendHook, type HookInput} from '../harness/hosts/codex-cli/src/runtime.js';

const SESSION_ID = '11111111-1111-4111-8111-111111111111';
let dataRoot: string | undefined;

function stopInput(): HookInput {
  return {
    session_id: SESSION_ID,
    hook_event_name: 'Stop',
    cwd: process.cwd(),
    last_assistant_message: 'Finished the request.',
  };
}

function sessionRunning(running: boolean): PluginSession {
  dataRoot = mkdtempSync(join(tmpdir(), 'amphionlive-codex-hook-'));
  process.env.AMPHIONLIVE_CODEX_DIR = dataRoot;
  const session = new PluginSession(
    SESSION_ID,
    {session_id: SESSION_ID, hook_event_name: 'SessionStart', cwd: process.cwd()},
    async () => null
  );
  Object.defineProperty(session.controller, 'running', {
    configurable: true,
    get: () => running,
  });
  return session;
}

afterEach(() => {
  delete process.env.AMPHIONLIVE_CODEX_DIR;
  if (dataRoot) rmSync(dataRoot, {recursive: true, force: true});
  dataRoot = undefined;
});

describe('Codex Stop hook', () => {
  it('continues listening instead of ending an active voice turn', () => {
    const result = sessionRunning(true).hook(stopInput());

    expect(result.decision).toBe('block');
    expect(result.reason).toContain(`sessionId=${SESSION_ID}`);
    expect(result.reason).toContain('listen');
    expect(result.reason).toContain('Do not end the turn');
  });

  it('allows the turn to end after voice stops', () => {
    expect(sessionRunning(false).hook(stopInput())).toEqual({});
  });
});

it('handles the native Interrupt hook by hanging up the current voice call', () => {
  const session = sessionRunning(true);
  const stop = vi.spyOn(session.controller, 'stop').mockResolvedValue();
  const abort = vi.spyOn(session.adapter, 'abortAll');
  expect(session.hook({...stopInput(), hook_event_name: 'Interrupt'})).toEqual({});
  expect(stop).toHaveBeenCalledOnce();
  expect(abort).toHaveBeenCalledOnce();
});

describe('Codex hook without a working AmphionLive host', () => {
  const tool: HookInput = {
    session_id: SESSION_ID,
    hook_event_name: 'PreToolUse',
    cwd: process.cwd(),
  };
  const endpoint = (contents: string) => {
    dataRoot = mkdtempSync(join(tmpdir(), 'amphionlive-codex-hook-'));
    process.env.AMPHIONLIVE_CODEX_DIR = dataRoot;
    mkdirSync(join(dataRoot, 'plugin', 'endpoints'), {recursive: true});
    writeFileSync(join(dataRoot, 'plugin', 'endpoints', `${SESSION_ID}.json`), contents);
  };

  it('lets Codex go on when the host does not answer in time', async () => {
    endpoint('');
    const hung = createServer(() => undefined);
    const socket = join(dataRoot!, 'hung.sock');
    await new Promise<void>(resolve => hung.listen(socket, resolve));
    endpoint(JSON.stringify({pid: process.pid, socket}));
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      await expect(sendHook(tool)).resolves.toEqual({});
      expect(String(stderr.mock.calls[0]?.[0])).toContain('timed out');
    } finally {
      stderr.mockRestore();
      hung.closeAllConnections();
      await new Promise(resolve => hung.close(resolve));
    }
  });

  it('lets Codex go on when the endpoint file is unreadable or its host has gone', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      endpoint('{"pid":');
      await expect(sendHook(tool)).resolves.toEqual({});
      endpoint(JSON.stringify({pid: 1, socket: join(tmpdir(), 'amphionlive-codex-gone.sock')}));
      await expect(sendHook(tool)).resolves.toEqual({});
    } finally {
      stderr.mockRestore();
    }
  });
});
