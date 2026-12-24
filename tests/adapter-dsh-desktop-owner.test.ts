import {afterEach, expect, it, vi} from 'vitest';
import {Context} from '@deepseek-ai/cordis';
import {AmphionLiveController, DESKTOP_STABLE_MS} from '../harness/hosts/dsh/src/controller.js';
import {AmphionLiveVoiceRuntime} from '../harness/hosts/dsh/src/voice-runtime.js';
import type {DesktopVoiceOwner} from '../harness/hosts/dsh/src/desktop-bridge.js';
import {DesktopCommandRefused} from '../harness/hosts/dsh/src/desktop-refused.js';
import {FakeAudioEngine, FakeProvider} from './support/testkit/index.js';
import type {DshAgent} from '../harness/hosts/dsh/src/dsh-types.js';

const helper = vi.hoisted(() => ({
  start: vi.fn<() => Promise<void>>(),
  dispose: vi.fn<() => Promise<void>>(),
  owners: [] as DesktopVoiceOwner[],
  exits: [] as (() => void)[],
}));
vi.mock('../harness/hosts/dsh/src/desktop.js', () => ({
  DesktopVoicePet: class {
    constructor(owner: DesktopVoiceOwner, onExit: () => void) {
      helper.exits.push(onExit);
      helper.owners.push(owner);
    }
    start = helper.start;
    dispose = helper.dispose;
  },
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  helper.owners.length = 0;
  helper.exits.length = 0;
  vi.useRealTimers();
});

it('shares one startup across selection changes and attaches without creating audio', async () => {
  vi.stubEnv('DSH_DESKTOP_NODE_EXECUTABLE', 'test-desktop');
  let ready!: () => void;
  helper.start.mockReturnValue(
    new Promise<void>(resolve => {
      ready = resolve;
    })
  );
  helper.dispose.mockResolvedValue();
  const ctx = new Context();
  const runtime = new AmphionLiveVoiceRuntime(ctx);
  const createAudioEngine = vi.fn();
  const controller = new AmphionLiveController(ctx, {createAudioEngine}, runtime);
  const first = controller.attachDesktop({
    id: 'a',
    session: {snapshotEvents: () => []},
  } as unknown as DshAgent);
  const second = controller.attachDesktop({
    id: 'b',
    session: {snapshotEvents: () => []},
  } as unknown as DshAgent);
  await vi.waitFor(() => expect(helper.start).toHaveBeenCalledTimes(1));
  expect(helper.owners[0].snapshot()?.selectedSessionId).toBe('b');
  ready();
  await Promise.all([first, second]);
  expect(runtime.viewFor('b').desktopConnected).toBe(true);
  controller.setExternalSurface(true);
  await helper.owners[0].command({sessionId: 'b', action: 'mode-plain'});
  expect(runtime.viewFor('b')).toMatchObject({
    uiMode: 'plain',
    externalSurface: false,
    lifecycle: 'off',
  });
  await helper.owners[0].command({sessionId: 'b', action: 'mode-pet'});
  expect(runtime.viewFor('b')).toMatchObject({
    uiMode: 'pet',
    externalSurface: false,
    lifecycle: 'off',
  });
  expect(createAudioEngine).not.toHaveBeenCalled();
  await controller.dispose();
  expect(helper.dispose).toHaveBeenCalledTimes(1);
  expect(runtime.viewFor('b').desktopConnected).toBe(false);
  runtime.dispose();
});

it('reports failed helper startup and permits retry without leaking its bridge', async () => {
  vi.stubEnv('DSH_DESKTOP_NODE_EXECUTABLE', 'test-desktop');
  helper.start.mockRejectedValueOnce(new Error('helper failed')).mockResolvedValue();
  helper.dispose.mockResolvedValue();
  const ctx = new Context();
  const runtime = new AmphionLiveVoiceRuntime(ctx);
  const controller = new AmphionLiveController(ctx, {}, runtime);
  await expect(
    controller.attachDesktop({id: 'a', session: {snapshotEvents: () => []}} as unknown as DshAgent)
  ).rejects.toThrow('helper failed');
  expect(helper.dispose).toHaveBeenCalledTimes(1);
  expect(runtime.viewFor('a').desktopConnected).toBe(false);
  await controller.attachDesktop({
    id: 'a',
    session: {snapshotEvents: () => []},
  } as unknown as DshAgent);
  expect(runtime.viewFor('a').desktopConnected).toBe(true);
  await controller.dispose();
  expect(helper.dispose).toHaveBeenCalledTimes(2);
  runtime.dispose();
});

it('recovers an exited helper without audio, keeps the title current, and cancels recovery on dispose', async () => {
  vi.stubEnv('DSH_DESKTOP_NODE_EXECUTABLE', 'test-desktop');
  vi.useFakeTimers();
  helper.start.mockResolvedValue();
  helper.dispose.mockResolvedValue();
  const ctx = new Context();
  const runtime = new AmphionLiveVoiceRuntime(ctx);
  const createAudioEngine = vi.fn();
  const controller = new AmphionLiveController(ctx, {createAudioEngine}, runtime);
  const events = [{type: 'session/title', data: {title: '项目检查'}}];
  const agent = {id: 'a', session: {snapshotEvents: () => events}} as unknown as DshAgent;
  await controller.attachDesktop(agent);
  expect(helper.owners[0].snapshot()?.sessionTitle).toBe('项目检查');
  events.push({type: 'session/title', data: {title: '新标题'}});
  expect(helper.owners[0].snapshot()?.sessionTitle).toBe('新标题');
  helper.exits[0]();
  expect(runtime.viewFor('a').desktopConnected).toBe(false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(helper.start).toHaveBeenCalledTimes(2);
  expect(runtime.viewFor('a').desktopConnected).toBe(true);
  expect(helper.owners[1].snapshot()?.selectedSessionId).toBe('a');
  expect(createAudioEngine).not.toHaveBeenCalled();
  helper.exits[1]();
  await controller.dispose();
  await vi.advanceTimersByTimeAsync(30000);
  expect(helper.start).toHaveBeenCalledTimes(2);
  runtime.dispose();
});

it('keeps a pet disconnected if it exits before startup resumes', async () => {
  vi.stubEnv('DSH_DESKTOP_NODE_EXECUTABLE', 'test-desktop');
  helper.start.mockImplementationOnce(async () => helper.exits[0]());
  const ctx = new Context();
  const runtime = new AmphionLiveVoiceRuntime(ctx);
  const controller = new AmphionLiveController(ctx, {}, runtime);
  await controller.attachDesktop({id: 'a'} as DshAgent);
  expect(runtime.viewFor('a').desktopConnected).toBe(false);
  await controller.dispose();
  runtime.dispose();
});

it('keeps doubling the wait for a pet that crashes soon after it starts, and resets after a stable run', async () => {
  vi.stubEnv('DSH_DESKTOP_NODE_EXECUTABLE', 'test-desktop');
  vi.useFakeTimers();
  helper.start.mockResolvedValue();
  helper.dispose.mockResolvedValue();
  const ctx = new Context();
  const runtime = new AmphionLiveVoiceRuntime(ctx);
  const controller = new AmphionLiveController(ctx, {}, runtime);
  const agent = {id: 'a', session: {snapshotEvents: () => []}} as unknown as DshAgent;
  await controller.attachDesktop(agent);
  // Each start succeeds, then the pet dies at once: 1 s, 2 s, 4 s, ... up to 30 s.
  for (const [index, wait] of [1000, 2000, 4000, 8000, 16000, 30000, 30000].entries()) {
    helper.exits[index]();
    await vi.advanceTimersByTimeAsync(wait - 1);
    expect(helper.start).toHaveBeenCalledTimes(index + 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(helper.start).toHaveBeenCalledTimes(index + 2);
  }
  // A pet that ran past DESKTOP_STABLE_MS comes back after the first wait again.
  await vi.advanceTimersByTimeAsync(DESKTOP_STABLE_MS);
  helper.exits[7]();
  await vi.advanceTimersByTimeAsync(1000);
  expect(helper.start).toHaveBeenCalledTimes(9);
  await controller.dispose();
  runtime.dispose();
});

it('keeps a hidden pet hidden in the host until it is shown, switched to, or voice starts', async () => {
  vi.stubEnv('DSH_DESKTOP_NODE_EXECUTABLE', 'test-desktop');
  helper.start.mockResolvedValue();
  helper.dispose.mockResolvedValue();
  const ctx = new Context();
  const runtime = new AmphionLiveVoiceRuntime(ctx);
  const controller = new AmphionLiveController(ctx, {createAudioEngine: vi.fn()}, runtime);
  await controller.attachDesktop({
    id: 'a',
    session: {snapshotEvents: () => []},
  } as unknown as DshAgent);
  const owner = helper.owners[0];

  await owner.command({sessionId: 'a', action: 'pet-hide'});
  expect(runtime.viewFor('a').petHidden).toBe(true);
  // A restarted helper reads the same view, so the pet stays hidden.
  expect(owner.snapshot()?.petHidden).toBe(true);
  await owner.command({sessionId: 'a', action: 'pet-show'});
  expect(runtime.viewFor('a').petHidden).toBe(false);

  await owner.command({sessionId: 'a', action: 'pet-hide'});
  await owner.command({sessionId: 'a', action: 'mode-pet'});
  expect(runtime.viewFor('a')).toMatchObject({uiMode: 'pet', petHidden: false});

  runtime.setPetHidden(true);
  runtime.begin('a');
  expect(runtime.viewFor('a')).toMatchObject({lifecycle: 'connecting', petHidden: false});

  await controller.dispose();
  runtime.dispose();
});

it('turns down a pet command it cannot carry out as a refusal, and a dismissed picker as nothing', async () => {
  vi.stubEnv('DSH_DESKTOP_NODE_EXECUTABLE', 'test-desktop');
  helper.start.mockResolvedValue();
  helper.dispose.mockResolvedValue();
  const ctx = new Context();
  const runtime = new AmphionLiveVoiceRuntime(ctx);
  const controller = new AmphionLiveController(
    ctx,
    {
      createAudioEngine: () => new FakeAudioEngine(),
      realtime: {provider: 'openai-realtime', apiKey: 'test-key'},
      createFrontendProvider: () => new FakeProvider(),
    },
    runtime
  );
  const agent = {id: 'a', ctx, session: {id: 'a', snapshotEvents: () => []}} as unknown as DshAgent;
  await controller.attachDesktop(agent);
  const owner = helper.owners[0];
  // No DSH question surface: the pickers are not available here.
  await expect(owner.command({sessionId: 'a', action: 'voice'})).rejects.toThrow(
    new DesktopCommandRefused('Voice selection is not available in this host.')
  );
  for (const action of ['mute', 'unmute'] as const) {
    await expect(owner.command({sessionId: 'a', action})).rejects.toThrow(
      new DesktopCommandRefused('AmphionLive voice is not on.')
    );
  }
  // Voice on in another DSH session (the pet follows it, so only a racing request gets here).
  const other = {id: 'b', ctx, session: {id: 'b', snapshotEvents: () => []}} as unknown as DshAgent;
  await controller.start(other);
  try {
    await expect(controller.setTalkMode(agent, 'push')).rejects.toThrow(
      new DesktopCommandRefused('Voice belongs to another session.')
    );
    await expect(controller.setMuted(agent, true)).rejects.toThrow(
      new DesktopCommandRefused('Voice belongs to another session.')
    );
  } finally {
    await controller.stopOwned(other);
  }
  await controller.attachDesktop(agent);
  await owner.command({sessionId: 'a', action: 'start'});
  try {
    await owner.command({sessionId: 'a', action: 'mute'});
    await owner.command({sessionId: 'a', action: 'unmute'});
    for (const [action, reason] of [
      ['devices', 'Stop AmphionLive voice before picking devices.'],
      ['voice', 'Stop AmphionLive voice before picking a voice.'],
    ] as const) {
      const refusal = owner.command({sessionId: 'a', action});
      await expect(refusal).rejects.toBeInstanceOf(DesktopCommandRefused);
      await expect(refusal).rejects.toThrow(reason);
    }
    // The same session asking again is not refused: voice is simply on.
    await owner.command({sessionId: 'a', action: 'start'});
  } finally {
    await controller.stopOwned(agent);
    await controller.dispose();
    runtime.dispose();
  }
});

it('tells the pet when recording is on but the running voice model is not recorded', async () => {
  vi.stubEnv('DSH_DESKTOP_NODE_EXECUTABLE', 'test-desktop');
  helper.start.mockResolvedValue();
  helper.dispose.mockResolvedValue();
  const ctx = new Context();
  const runtime = new AmphionLiveVoiceRuntime(ctx);
  const controller = new AmphionLiveController(
    ctx,
    {
      createAudioEngine: () => new FakeAudioEngine(),
      realtime: {provider: 'openai-realtime', apiKey: 'test-key'},
      createFrontendProvider: () =>
        Object.assign(new FakeProvider(), {
          configure: () => ({transportMode: 'duplex-websocket' as const}),
        }),
    },
    runtime
  );
  const agent = {id: 'a', ctx, session: {id: 'a', snapshotEvents: () => []}} as unknown as DshAgent;
  await controller.attachDesktop(agent);
  const owner = helper.owners[0];
  await owner.command({sessionId: 'a', action: 'record-on'});
  expect(owner.snapshot()).toMatchObject({recordingEnabled: true, recordingUnavailable: false});
  await owner.command({sessionId: 'a', action: 'start'});
  try {
    expect(owner.snapshot()).toMatchObject({
      recordingEnabled: true,
      recordingActive: false,
      recordingUnavailable: true,
    });
  } finally {
    await controller.stopOwned(agent);
  }
  expect(owner.snapshot()).toMatchObject({recordingEnabled: true, recordingUnavailable: false});
  await controller.dispose();
  runtime.dispose();
});
