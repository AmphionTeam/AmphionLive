import {Context} from '@deepseek-ai/cordis';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect, it, vi} from 'vitest';
import {createPetVoice, type PetRemote} from '../harness/hosts/dsh/src/pet-api.js';
import {attachPetVoice} from '../harness/hosts/dsh/src/pet-adapter-example.js';
import {AmphionLiveVoiceRuntime} from '../harness/hosts/dsh/src/voice-runtime.js';
import {AmphionLiveController} from '../harness/hosts/dsh/src/controller.js';
import {DshHarnessAdapter} from '../harness/hosts/dsh/src/adapter.js';
import type {AudioEngine, CodexCredential} from '@amphionlive/core';
import type {DshAgent, DshSession} from '../harness/hosts/dsh/src/dsh-types.js';

function fixture() {
  const runtime = new AmphionLiveVoiceRuntime(new Context());
  const execute = vi.fn<PetRemote['commands']['execute']>().mockResolvedValue({
    ok: true,
    value: {result: {kind: 'success', text: 'done'}},
  });
  const remote: PetRemote = {
    commands: {execute},
    livecodeVoice: {
      watch: (id, signal) =>
        runtime.watch({id, snapshotEvents: () => []} as unknown as DshSession, signal),
    },
  };
  return {runtime, remote, execute};
}

it('host rejects another pet session during connection and lets only the owner cancel', async () => {
  const ctx = new Context();
  const runtime = new AmphionLiveVoiceRuntime(ctx);
  let resolveCredential!: (value: CodexCredential) => void;
  const credentialReady = new Promise<CodexCredential>(resolve => {
    resolveCredential = resolve;
  });
  const closeAudio = vi.fn(async () => {});
  const createAudioEngine = vi.fn(() => ({close: closeAudio}) as unknown as AudioEngine);
  // Explicitly select the Codex frontend, whatever the developer's own config selects.
  const directory = mkdtempSync(join(tmpdir(), 'amphionlive-pet-api-'));
  const configPath = join(directory, 'config.json');
  writeFileSync(configPath, JSON.stringify({frontend: {provider: 'codex'}}));
  const controller = new AmphionLiveController(ctx, {createAudioEngine, configPath}, runtime);
  const credential = vi
    .spyOn(DshHarnessAdapter.prototype, 'getCodexCredential')
    .mockReturnValue(credentialReady);
  const agent = (id: string) =>
    ({id, ctx, session: {id, snapshotEvents: () => []}}) as unknown as DshAgent;
  const a = agent('a');
  const starting = controller.startOwned(a);
  try {
    // The first start loads the frontend modules, which can take over a second on a cold cache.
    await vi.waitFor(() => expect(credential).toHaveBeenCalledTimes(1), {timeout: 10_000});
    await expect(controller.startOwned(agent('b'))).rejects.toThrow('another session');
    await expect(controller.stopOwned(agent('b'))).rejects.toThrow('another session');
    controller.setExternalSurface(true);
    expect(runtime.viewFor('a')).toMatchObject({externalSurface: true, lifecycle: 'connecting'});
    const stopping = controller.stopOwned(a);
    resolveCredential({} as CodexCredential);
    await starting;
    await stopping;
    expect(runtime.viewFor('a').lifecycle).toBe('off');
    expect(closeAudio).toHaveBeenCalledTimes(1);
    expect(createAudioEngine).toHaveBeenCalledTimes(1);
  } finally {
    credential.mockRestore();
    await controller.dispose();
    runtime.dispose();
    rmSync(directory, {recursive: true, force: true});
  }
});

it('binds commands explicitly, exposes command failures, and rejects use after disposal', async () => {
  const {runtime, remote, execute} = fixture();
  const voice = createPetVoice(remote, 'session-a');
  expect(execute).not.toHaveBeenCalled();
  await voice.start();
  await voice.stop();
  expect(execute.mock.calls).toEqual([
    ['session-a', '/live start-owned', []],
    ['session-a', '/live stop-owned', []],
  ]);
  execute.mockResolvedValueOnce({
    ok: true,
    value: {result: {kind: 'error', text: 'another owner'}},
  });
  await expect(voice.start()).rejects.toThrow('another owner');
  execute.mockResolvedValueOnce({ok: false, error: {message: 'disconnected'}});
  await expect(voice.stop()).rejects.toThrow('disconnected');
  voice.dispose();
  await expect(voice.start()).rejects.toThrow('disposed');
  runtime.dispose();
});

it('subscribes to the real runtime and releases a blocked subscription without stopping voice', async () => {
  const {runtime, remote, execute} = fixture();
  const voice = createPetVoice(remote, 'session-a');
  const stream = voice.watch();
  expect((await stream.next()).value).toMatchObject({lifecycle: 'off', externalSurface: false});
  const id = runtime.begin('session-a');
  expect((await stream.next()).value).toMatchObject({lifecycle: 'connecting', voiceSessionId: id});
  const pending = stream.next();
  voice.dispose();
  expect((await pending).done).toBe(true);
  expect(runtime.viewFor('session-a').lifecycle).toBe('connecting');
  expect(execute).not.toHaveBeenCalled();
  runtime.dispose();
});

it('rejects incompatible wire versions instead of displaying them as healthy state', async () => {
  const {runtime, remote} = fixture();
  const original = remote.livecodeVoice.watch;
  remote.livecodeVoice.watch = async function* (id, signal) {
    for await (const frame of original(id, signal)) {
      yield {...frame, schemaVersion: 2 as 1};
    }
  };
  const voice = createPetVoice(remote, 'session-a');
  await expect(voice.watch().next()).rejects.toThrow('Unsupported');
  voice.dispose();
  runtime.dispose();
});

it('example adds and removes only its own hooks without changing presentation or executing tasks', async () => {
  const {runtime, remote, execute} = fixture();
  const removeMenu = vi.fn();
  const setVoiceState = vi.fn();
  const reportError = vi.fn();
  const adapter = attachPetVoice(remote, 'session-a', {
    addVoiceMenu: () => removeMenu,
    setVoiceState,
    reportError,
  });
  await vi.waitFor(() =>
    expect(setVoiceState).toHaveBeenCalledWith(expect.objectContaining({lifecycle: 'off'}))
  );
  adapter.dispose();
  adapter.dispose();
  await adapter.settled;
  expect(removeMenu).toHaveBeenCalledTimes(1);
  expect(setVoiceState).toHaveBeenLastCalledWith(null);
  expect(execute).not.toHaveBeenCalled();
  expect(reportError).not.toHaveBeenCalled();
  runtime.dispose();
});
