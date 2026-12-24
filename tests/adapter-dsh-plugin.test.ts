/**
 * Real-composition test: the amphionlive-dsh host plugin is loaded through a real
 * Cordis root context with fake dsh services, then driven through the /live
 * command surface. No dsh runtime is required.
 */
import {mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';
import {createRequire} from 'node:module';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Context} from '@deepseek-ai/cordis';
import type {AudioDevice, OrchestratorOptions, TalkGesture, TalkMode} from '@amphionlive/core';
import {applyWith, decodeAmphionLiveNote, inject, type AmphionLiveNote} from '@amphionlive/host-dsh';
import type {
  DshAgent,
  DshAnyEvent,
  DshCommandDefinition,
  DshUserMessage,
} from '@amphionlive/host-dsh';
import type {ComposerService} from '../harness/hosts/dsh/src/client/composer-input.js';
import type {AmphionLiveVoiceService} from '../harness/hosts/dsh/src/voice-service.js';
import {isolateAmphionLiveConfig} from './support/config.js';

isolateAmphionLiveConfig('codex');

type Listener = (...args: never[]) => unknown;

class FakeScopedContext {
  readonly listeners = new Map<string, Set<Listener>>();
  on(event: string, listener: Listener): () => void {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(listener);
    return () => set.delete(listener);
  }
  get(): undefined {
    return undefined;
  }
  emit(event: string, ...args: unknown[]): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) {
      void (listener as (...a: unknown[]) => unknown)(...args);
    }
  }
}

class FakeSession {
  readonly id = 'session-1';
  readonly events: DshAnyEvent[] = [];
  async append(type: string, data: unknown): Promise<DshAnyEvent> {
    const event = {seq: this.events.length + 1, ts: Date.now(), type, data} as DshAnyEvent;
    this.events.push(event);
    return event;
  }
  snapshotEvents(): readonly DshAnyEvent[] {
    return this.events;
  }
}

class FakeAgent {
  readonly id = 'agent-1';
  readonly session = new FakeSession();
  readonly ctx = new FakeScopedContext();
  readonly followups: DshUserMessage[] = [];
  status: 'idle' | 'running' = 'idle';
  followup(message: DshUserMessage) {
    this.followups.push(message);
    return {id: 'inbox-1'};
  }
  steer(message: DshUserMessage) {
    return {id: 'steer-1'};
  }
  async cancel() {}
}

class FakeCommands {
  readonly definitions = new Map<string, DshCommandDefinition>();
  readonly executed: string[] = [];
  private seq = 0;
  list() {
    return [...this.definitions.keys()].map(name => ({name}));
  }
  find(_agent: never, name: string) {
    return this.definitions.get(name);
  }
  async execute(
    agent: DshAgent,
    line: string,
    _attachments: readonly unknown[],
    signal: AbortSignal
  ) {
    const match = /^\/([a-z][a-z0-9_-]*)(?=$|[\t\n\r ])/u.exec(line);
    const name = match?.[1];
    const definition = name === undefined ? undefined : this.definitions.get(name);
    if (match === null || name === undefined || definition === undefined) return undefined;
    this.executed.push(line);
    const commandId = `cmd-${++this.seq}`;
    const rawInput = line.slice(match[0].length);
    const session = agent.session as unknown as FakeSession;
    session.events.push({
      seq: session.events.length + 1,
      ts: Date.now(),
      type: 'command/run',
      data: {
        commandId,
        name,
        ...(definition.recordInput === false ? {} : {args: rawInput}),
        source: {kind: 'user'},
      },
    } as DshAnyEvent);
    const result = await definition.handler({
      commandId,
      agent,
      rawInput,
      signal,
    });
    session.events.push({
      seq: session.events.length + 1,
      ts: Date.now(),
      type: 'command/done',
      data: {
        commandId,
        kind: result.kind,
        ...(result.text === undefined ? {} : {text: result.text}),
      },
    } as DshAnyEvent);
    return {commandId, result};
  }
  register(definition: DshCommandDefinition) {
    this.definitions.set(definition.name, definition);
    return () => this.definitions.delete(definition.name);
  }
}

/** Collects the live-note payloads a real client would fold out of the log. */
function sessionNotes(events: readonly DshAnyEvent[]): AmphionLiveNote[] {
  const names = new Map<string, string>();
  const notes: AmphionLiveNote[] = [];
  for (const event of events) {
    if (event.type === 'command/run') {
      const data = event.data as {commandId?: string; name?: string};
      if (data.commandId && data.name) names.set(data.commandId, data.name);
    } else if (event.type === 'command/done') {
      const data = event.data as {commandId?: string; kind?: string; text?: string};
      if (data.commandId && names.get(data.commandId) === 'live-note' && data.kind === 'success') {
        const note = decodeAmphionLiveNote(data.text);
        if (note) notes.push(note);
      }
    }
  }
  return notes;
}

/** A syntactically valid JWT-shaped token whose exp is one hour out. */
function fakeAccessToken(): string {
  const payload = Buffer.from(
    JSON.stringify({
      exp: Math.floor(Date.now() / 1000) + 3600,
      'https://api.openai.com/auth': {chatgpt_account_id: 'acct-test'},
    })
  ).toString('base64url');
  return `hdr.${payload}.sig`;
}

describe('amphionlive-dsh voice frontend', () => {
  it('starts the frontend named in the AmphionLive configuration instead of the Codex login', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'amphionlive-frontend-'));
    const configPath = join(directory, 'config.json');
    writeFileSync(
      configPath,
      JSON.stringify({
        frontend: {provider: 'openai-realtime', model: 'some-model', voice: 'some-voice'},
      })
    );
    const app = new Context();
    const agent = new FakeAgent();
    const commands = new FakeCommands();
    app.provide('agents', {});
    app.provide('sessions', {});
    app.provide('commands', commands);
    app.provide('typert', {register: () => () => undefined});
    const createProvider = vi.fn(() => ({}) as never);
    const createFrontendProvider = vi.fn(() => ({}) as never);
    let options: OrchestratorOptions | undefined;
    const fiber = (await app.plugin({
      name: 'amphionlive-dsh',
      inject,
      apply: (ctx: Context) =>
        applyWith(ctx, {
          configPath,
          createAudioEngine: () => ({listDevices: async () => [], close: async () => {}}) as never,
          createProvider,
          createFrontendProvider,
          createSession: (_h: unknown, _p: unknown, _a: unknown, next: OrchestratorOptions) => {
            options = next;
            return {start: async () => {}, stop: async () => {}} as never;
          },
        }),
    })) as unknown as {dispose(): Promise<void>};
    try {
      const started = await commands.execute(
        agent as never,
        '/live start',
        [] as never,
        new AbortController().signal
      );
      expect(started?.result.kind).toBe('success');
      expect(createProvider).not.toHaveBeenCalled();
      expect(createFrontendProvider).toHaveBeenCalledWith(
        expect.objectContaining({model: 'some-model', voice: 'some-voice'})
      );
      expect(options).toMatchObject({model: 'some-model', voice: 'some-voice'});
      await commands.execute(
        agent as never,
        '/live stop',
        [] as never,
        new AbortController().signal
      );
    } finally {
      await fiber.dispose();
      rmSync(directory, {recursive: true, force: true});
    }
  });
});

describe('amphionlive-dsh plugin composition', () => {
  let app: Context;
  let agent: FakeAgent;
  let commands: FakeCommands;
  let codexHome: string;
  let sessionStarted: number;
  let sessionStopped: number;
  const sessionGestures: TalkGesture[] = [];
  const sessionModes: TalkMode[] = [];
  const sessionMutes: boolean[] = [];
  let releaseStart: (() => void) | undefined;
  let startGate: Promise<void> | undefined;
  let sessionOptions: OrchestratorOptions | undefined;
  let fiber: {dispose(): Promise<void>} | undefined;
  const typertRegistrations: unknown[] = [];
  const typert = {
    register: (contribution: unknown) => {
      typertRegistrations.push(contribution);
      return () => {
        const index = typertRegistrations.indexOf(contribution);
        if (index >= 0) typertRegistrations.splice(index, 1);
      };
    },
  };

  const execute = (line: string) =>
    commands.execute(agent as never, line, [] as never, new AbortController().signal);

  const fakeAudio = {
    listDevices: vi.fn(async (_kind: 'input' | 'output'): Promise<AudioDevice[]> => []),
    close: async () => {},
  };

  beforeEach(async () => {
    codexHome = mkdtempSync(join(tmpdir(), 'amphionlive-codex-'));
    writeFileSync(
      join(codexHome, 'auth.json'),
      JSON.stringify({tokens: {access_token: fakeAccessToken(), account_id: 'acct-test'}})
    );
    writeFileSync(join(codexHome, 'config.json'), JSON.stringify({frontend: {provider: 'codex'}}));
    process.env.CODEX_HOME = codexHome;

    app = new Context();
    agent = new FakeAgent();
    commands = new FakeCommands();
    typertRegistrations.length = 0;
    sessionStarted = 0;
    sessionStopped = 0;
    vi.stubEnv('AMPHIONLIVE_PTT_KEY', 'F8');
    sessionGestures.length = 0;
    sessionModes.length = 0;
    sessionMutes.length = 0;
    startGate = undefined;
    releaseStart = undefined;
    sessionOptions = undefined;
    fakeAudio.listDevices.mockReset().mockResolvedValue([]);
    app.provide('agents', {});
    app.provide('sessions', {});
    app.provide('commands', commands);
    app.provide('typert', typert);
    fiber = (await app.plugin({
      name: 'amphionlive-dsh',
      inject,
      apply: (ctx: Context) =>
        applyWith(ctx, {
          configPath: join(codexHome, 'config.json'),
          createAudioEngine: () => fakeAudio as never,
          createProvider: () => ({}) as never,
          createSession: (
            _harness: unknown,
            _provider: unknown,
            _audio: unknown,
            options: OrchestratorOptions
          ) => {
            sessionOptions = options;
            return {
              start: async () => {
                sessionStarted += 1;
                await startGate;
              },
              stop: async () => {
                sessionStopped += 1;
              },
              setTalkMode: async (mode: TalkMode) => {
                sessionModes.push(mode);
              },
              setMuted: async (muted: boolean) => {
                sessionMutes.push(muted);
              },
              pushToTalk: (gesture: TalkGesture) => sessionGestures.push(gesture),
            } as never;
          },
        }),
    })) as unknown as {dispose(): Promise<void>};
  });

  afterEach(async () => {
    releaseStart?.();
    await fiber?.dispose();
    fiber = undefined;
    vi.unstubAllEnvs();
    await new Promise(resolve => setTimeout(resolve, 0));
    delete process.env.CODEX_HOME;
    rmSync(codexHome, {recursive: true, force: true});
  });

  it('registers /live and starts a voice session on /live start', async () => {
    expect(commands.find(agent as never, 'live')).toBeDefined();
    const execution = await execute('/live start');
    expect(execution?.result.kind).toBe('success');
    expect(sessionStarted).toBe(1);
    const notes = sessionNotes(agent.session.events);
    expect(notes.some(note => note.kind === 'status' && note.data.state === 'connecting')).toBe(
      true
    );
  });

  it('registers the internal /live-note publish command', async () => {
    expect(commands.find(agent as never, 'live-note')).toBeDefined();
    const execution = await execute(
      '/live-note {"kind":"notice","data":{"message":"hi","level":"info"}}'
    );
    expect(execution?.result.kind).toBe('success');
    expect(
      agent.session.events.every(e => e.type === 'command/run' || e.type === 'command/done')
    ).toBe(true);
    const malformed = await execute('/live-note not-json');
    expect(malformed?.result.kind).toBe('error');
  });

  it('toggles and stops through /live', async () => {
    await execute('/live');
    expect(sessionStarted).toBe(1);
    await execute('/live');
    expect(sessionStopped).toBe(1);
    const stop = await execute('/live stop');
    expect((stop?.result as {text?: string}).text).toContain('not on');
  });

  it('switches and reports UI presentation mode through /live mode', async () => {
    const initial = await execute('/live mode');
    expect(initial?.result.kind).toBe('success');
    expect((initial?.result as {text?: string}).text).toContain('AmphionLive UI mode is pet');

    const toPlain = await execute('/live mode plain');
    expect(toPlain?.result.kind).toBe('success');
    expect((toPlain?.result as {text?: string}).text).toContain('plain');

    const afterPlain = await execute('/live mode');
    expect((afterPlain?.result as {text?: string}).text).toContain('AmphionLive UI mode is plain');

    const toPet = await execute('/live mode pet');
    expect(toPet?.result.kind).toBe('success');
    expect((toPet?.result as {text?: string}).text).toContain('pet');
  });

  it('reports an unknown /live action as an error result', async () => {
    const execution = await execute('/live dance');
    expect(execution?.result.kind).toBe('error');
  });

  async function snapshot() {
    const service = app.get('livecodeVoice') as AmphionLiveVoiceService;
    const signal = new AbortController();
    const watch = service.watch(agent as never, signal.signal)[Symbol.asyncIterator]();
    try {
      const frame = await watch.next();
      if (frame.done || frame.value.type !== 'snapshot') throw new Error('expected voice snapshot');
      return frame.value;
    } finally {
      signal.abort();
      await watch.return?.();
    }
  }

  async function control() {
    const frame = await snapshot();
    return {epoch: frame.hostEpoch, generation: frame.view.controlGeneration};
  }

  function gesture(action: TalkGesture, token: string, owner: {epoch: string; generation: number}) {
    return execute(['/live ptt', action, token, owner.epoch, owner.generation].join(' '));
  }

  function delayStart() {
    startGate = new Promise<void>(resolve => {
      releaseStart = resolve;
    });
  }

  it('mutes and unmutes the microphone while voice is on, as in Pi', async () => {
    expect((await execute('/live mute'))?.result).toMatchObject({
      kind: 'success',
      text: 'AmphionLive voice is not on.',
    });
    expect(sessionMutes).toEqual([]);
    await execute('/live start');
    expect((await execute('/live mute'))?.result).toMatchObject({
      kind: 'success',
      text: 'AmphionLive microphone muted.',
    });
    await execute('/live unmute');
    expect(sessionMutes).toEqual([true, false]);
    expect(sessionGestures).toEqual([]);
    expect(sessionModes).toEqual([]);
  });

  it.each(['mute old-voice', 'unmute old-voice'])('rejects /live %s', async action => {
    expect((await execute('/live ' + action))?.result).toMatchObject({
      kind: 'error',
      text: expect.stringContaining('Unknown /live action'),
    });
  });

  it('reads an action typed with extra spaces', async () => {
    expect((await execute('/live  ptt   on '))?.result).toMatchObject({
      kind: 'success',
      text: expect.stringContaining('PTT is on'),
    });
  });

  it('queries and changes PTT independently of voice and UI presentation', async () => {
    expect((await execute('/live ptt'))?.result).toMatchObject({
      kind: 'success',
      text: expect.stringContaining('PTT is off. Key: F8'),
    });
    await execute('/live mode plain');
    await execute('/live ptt on');
    expect((await snapshot()).view).toMatchObject({
      talkMode: 'push',
      pttKey: 'F8',
      lifecycle: 'off',
      uiMode: 'plain',
    });
    await execute('/live start');
    expect(sessionOptions?.talkMode).toBe('push');
    expect((await snapshot()).view.lifecycle).toBe('on');
    await execute('/live ptt off');
    expect(sessionModes).toEqual(['open']);
    expect((await execute('/live ptt'))?.result.text).toContain('PTT is off');
    expect(sessionStopped).toBe(0);
  });

  it.each(['down', 'up', 'tap', 'cancel'] as const)(
    'replays only the latest %s intent after an off-state startup',
    async intent => {
      await execute('/live ptt on');
      const owner = await control();
      delayStart();
      const pending = gesture('down', 'startup', owner);
      try {
        await vi.waitFor(() => expect(sessionStarted).toBe(1));
        expect(sessionOptions?.talkMode).toBe('push');
        expect((await snapshot()).view.lifecycle).toBe('connecting');
        expect((await control()).generation).toBeGreaterThan(owner.generation);
        if (intent !== 'down') {
          // Await before releasing startup: a queued release would deadlock here.
          expect((await gesture(intent, 'startup', owner))?.result.kind).toBe('success');
        }
        expect(sessionGestures).toEqual([]);
      } finally {
        releaseStart!();
        await pending;
      }
      expect(sessionGestures).toEqual(
        intent === 'down' ? ['down'] : intent === 'tap' ? ['down', 'tap'] : []
      );
      expect((await snapshot()).view.lifecycle).toBe('on');
      if (intent === 'down' || intent === 'tap') {
        await gesture('cancel', 'startup', owner);
        expect(sessionGestures.at(-1)).toBe('cancel');
      }
    }
  );

  it('cancels a startup tap immediately before startup finishes', async () => {
    await execute('/live ptt on');
    const owner = await control();
    delayStart();
    const pending = gesture('down', 'tap-cancel', owner);
    try {
      await vi.waitFor(() => expect(sessionStarted).toBe(1));
      await gesture('tap', 'tap-cancel', owner);
      await gesture('cancel', 'tap-cancel', owner);
    } finally {
      releaseStart!();
      await pending;
    }
    expect(sessionGestures).toEqual([]);
    expect((await snapshot()).view.lifecycle).toBe('on');
  });

  it('invalidates startup at stop before late release or startup completion', async () => {
    await execute('/live ptt on');
    const owner = await control();
    delayStart();
    const pending = gesture('down', 'stop-startup', owner);
    let stopping: ReturnType<typeof execute> | undefined;
    try {
      await vi.waitFor(() => expect(sessionStarted).toBe(1));
      const startedGeneration = (await control()).generation;
      stopping = execute('/live stop');
      expect((await control()).generation).toBeGreaterThan(startedGeneration);
      await gesture('tap', 'stop-startup', owner);
    } finally {
      releaseStart!();
      await Promise.all([pending, stopping]);
    }
    expect(sessionGestures).not.toContain('down');
    expect(sessionStopped).toBe(1);
    expect((await snapshot()).view.lifecycle).toBe('off');
    startGate = undefined;
    await execute('/live start');
    expect((await snapshot()).view.lifecycle).toBe('on');
    expect((await gesture('down', 'delayed-down', owner))?.result.kind).toBe('error');
    const before = [...sessionGestures];
    await gesture('cancel', 'stop-startup', owner);
    expect(sessionGestures).toEqual(before);
  });

  it('ignores old tokens and mismatched generations without changing a newer operation', async () => {
    await execute('/live ptt on');
    await execute('/live start');
    const owner = await control();
    await gesture('down', 'first', owner);
    await gesture('tap', 'first', owner);
    await gesture('down', 'second', owner);
    const before = [...sessionGestures];
    for (const action of ['cancel', 'up', 'tap', 'down'] as const) {
      await gesture(action, 'first', owner);
    }
    await gesture('cancel', 'second', {...owner, generation: owner.generation - 1});
    expect(sessionGestures).toEqual(before);
    await gesture('up', 'second', owner);
    expect(sessionGestures).toEqual([...before, 'up']);
    expect((await gesture('down', 'wrong-epoch', {...owner, epoch: 'old-host'}))?.result.kind).toBe(
      'error'
    );
    expect(
      (await gesture('down', 'wrong-generation', {...owner, generation: owner.generation - 1}))
        ?.result.kind
    ).toBe('error');
  });

  it('retires a cancel that arrives before down', async () => {
    await execute('/live ptt on');
    const owner = await control();
    await gesture('cancel', 'reordered', owner);
    await gesture('down', 'reordered', owner);
    expect(sessionStarted).toBe(0);
    expect((await snapshot()).view.lifecycle).toBe('off');
  });

  it('invalidates operations on mode changes without stopping voice', async () => {
    await execute('/live ptt on');
    await execute('/live start');
    const owner = await control();
    await gesture('down', 'mode-change', owner);
    await execute('/live ptt off');
    await execute('/live ptt on');
    const before = [...sessionGestures];
    await gesture('tap', 'mode-change', owner);
    await gesture('cancel', 'mode-change', owner);
    expect((await gesture('down', 'late-mode-down', owner))?.result.kind).toBe('error');
    expect(sessionGestures).toEqual(before);
    expect(sessionModes).toEqual(['open', 'push']);
    expect(sessionStopped).toBe(0);
    const current = await control();
    await gesture('down', 'new-mode', current);
    expect(sessionGestures.at(-1)).toBe('down');
  });

  it('does not replay an old hold when mode changes during startup', async () => {
    await execute('/live ptt on');
    const owner = await control();
    delayStart();
    const pending = gesture('down', 'switch-startup', owner);
    try {
      await vi.waitFor(() => expect(sessionStarted).toBe(1));
      await execute('/live ptt off');
      await gesture('tap', 'switch-startup', owner);
    } finally {
      releaseStart!();
      await pending;
    }
    expect(sessionGestures).not.toContain('down');
    expect(sessionModes.at(-1)).toBe('open');
    expect((await snapshot()).view).toMatchObject({lifecycle: 'on', talkMode: 'open'});
  });

  it('publishes the new generation with connecting ownership in the first startup frame', async () => {
    await execute('/live ptt on');
    const service = app.get('livecodeVoice') as AmphionLiveVoiceService;
    const signal = new AbortController();
    const watch = service.watch(agent as never, signal.signal)[Symbol.asyncIterator]();
    delayStart();
    let pending: ReturnType<typeof execute> | undefined;
    try {
      const initial = await watch.next();
      if (initial.done || initial.value.type !== 'snapshot') throw new Error('expected snapshot');
      const next = watch.next();
      pending = gesture('down', 'atomic-start', {
        epoch: initial.value.hostEpoch,
        generation: initial.value.view.controlGeneration,
      });
      const first = await next;
      expect(first.value).toMatchObject({
        type: 'live',
        view: {
          lifecycle: 'connecting',
          activeSessionId: agent.id,
          controlGeneration: initial.value.view.controlGeneration + 1,
          voiceSessionId: expect.any(String),
        },
      });
    } finally {
      releaseStart!();
      await pending;
      signal.abort();
      await watch.return?.();
    }
  });

  it.each(['same', 'off-on'])('invalidates startup tokens after %s mode settings', async change => {
    await execute('/live ptt on');
    const owner = await control();
    delayStart();
    const pending = gesture('down', 'previous-mode', owner);
    try {
      await vi.waitFor(() => expect(sessionStarted).toBe(1));
      const startingGeneration = (await control()).generation;
      if (change === 'off-on') await execute('/live ptt off');
      await execute('/live ptt on');
      expect((await control()).generation).toBeGreaterThan(startingGeneration);
      await gesture('tap', 'previous-mode', owner);
      expect((await gesture('down', 'late-startup-down', owner))?.result.kind).toBe('error');
    } finally {
      releaseStart!();
      await pending;
    }
    expect(sessionGestures).not.toContain('down');
    expect((await snapshot()).view).toMatchObject({lifecycle: 'on', talkMode: 'push'});
    await gesture('down', 'current-mode', await control());
    expect(sessionGestures.at(-1)).toBe('down');
  });

  it('can restart normally and keeps the previous voice controls invalid', async () => {
    await execute('/live start');
    const old = await control();
    await execute('/live stop');
    await execute('/live start');
    expect(sessionStarted).toBe(2);
    expect(sessionStopped).toBe(1);
    expect((await snapshot()).view.lifecycle).toBe('on');
    expect((await control()).generation).toBeGreaterThan(old.generation);
  });

  it('rejects another agent controls without altering the owner hold', async () => {
    await execute('/live ptt on');
    await execute('/live start');
    const owner = await control();
    await gesture('down', 'owner-hold', owner);
    const other = new FakeAgent();
    Object.defineProperty(other, 'id', {value: 'agent-2'});
    const command = (line: string) =>
      commands.execute(other as never, line, [], new AbortController().signal);
    const before = [...sessionGestures];
    expect((await command('/live ptt off'))?.result.kind).toBe('error');
    expect(
      (await command(['/live ptt down foreign', owner.epoch, owner.generation].join(' ')))?.result
        .kind
    ).toBe('error');
    await command(['/live ptt cancel owner-hold', owner.epoch, owner.generation].join(' '));
    expect(sessionGestures).toEqual(before);
    await gesture('up', 'owner-hold', owner);
    expect(sessionGestures.at(-1)).toBe('up');
  });

  it.each([
    'ptt down',
    'ptt down token epoch',
    'ptt down token epoch -1',
    'ptt down token epoch 01',
    'ptt down token epoch 1.5',
    'ptt down token epoch 9007199254740992',
    'ptt down bad_token epoch 1',
    'ptt down token epoch 1 extra',
    'ptt maybe',
  ])('rejects malformed internal control /live %s', async input => {
    expect((await execute('/live ' + input))?.result.kind).toBe('error');
    expect(sessionStarted).toBe(0);
  });

  it('declines device selection when the host has no question surface', async () => {
    const execution = await execute('/live devices');
    expect(execution?.result.kind).toBe('success');
    expect((execution?.result as {text?: string}).text).toContain('not available');
  });

  it.each([
    ['input', {outputDeviceId: 'output-1'}],
    ['output', {inputDeviceId: 'input-1'}],
    ['both', {}],
    ['none', {inputDeviceId: 'input-1', outputDeviceId: 'output-1'}],
  ] as const)(
    'resolves saved audio devices before starting (%s missing)',
    async (missing, expected) => {
      const devices = {
        input: [{id: 'input-1', name: 'Microphone'}],
        output: [{id: 'output-1', name: 'Headphones'}],
      };
      fakeAudio.listDevices.mockImplementation(async kind => devices[kind]);
      app.provide('userQuestions', {
        ask: async ({questions}: {questions: Array<{id: 'input' | 'output'}>}) => ({
          answers: [{id: questions[0].id, selected: [devices[questions[0].id][0].name]}],
        }),
      });
      await execute('/live devices');
      fakeAudio.listDevices.mockImplementation(async kind =>
        missing === kind || missing === 'both' ? [] : devices[kind]
      );
      const started = await execute('/live start');
      expect(started?.result.kind).toBe('success');
      expect(sessionOptions?.deviceSelection).toEqual(expected);
      const warnings = sessionNotes(agent.session.events).filter(
        note => note.kind === 'notice' && note.data.level === 'warning'
      );
      expect(warnings).toHaveLength(missing === 'none' ? 0 : missing === 'both' ? 2 : 1);
      await execute('/live stop');
      await execute('/live start');
      expect(sessionOptions?.deviceSelection).toEqual(expected);
    }
  );

  it('does not silently switch devices when enumeration fails', async () => {
    fakeAudio.listDevices.mockResolvedValue([{id: 'saved-device', name: 'Saved device'}]);
    app.provide('userQuestions', {
      ask: async ({questions}: {questions: Array<{id: string}>}) => ({
        answers: [{id: questions[0].id, selected: ['Saved device']}],
      }),
    });
    await execute('/live devices');
    fakeAudio.listDevices.mockRejectedValue(new Error('device enumeration failed'));
    const started = await execute('/live start');
    expect(started?.result.kind).toBe('error');
    expect(sessionStarted).toBe(0);
    expect(
      sessionNotes(agent.session.events).some(
        note => note.kind === 'notice' && note.data.message.includes('system default')
      )
    ).toBe(false);
  });

  it('declines voice selection when the host has no question surface', async () => {
    const execution = await execute('/live voice');
    expect(execution?.result.kind).toBe('success');
    expect((execution?.result as {text?: string}).text).toContain('not available');
  });

  it('picks a voice through the host question surface and starts with it', async () => {
    app.provide('userQuestions', {
      ask: async () => ({answers: [{id: 'voice', selected: ['spruce']}]}),
    });
    const pick = await execute('/live voice');
    expect((pick?.result as {text?: string}).text).toContain('spruce');
    await execute('/live start');
    expect(sessionOptions?.voice).toBe('spruce');
    await execute('/live stop');
  });

  it('registers the livecodeVoice Typert contribution and withdraws it on dispose', async () => {
    expect(typertRegistrations).toHaveLength(1);
    const contribution = typertRegistrations[0] as {
      package: string;
      face: string;
      invocations: Array<{id: string; mode?: string; scope?: {context: string; wire: string}}>;
    };
    expect(contribution.package).toBe('amphionlive-dsh');
    expect(contribution.face).toBe('host');
    expect(contribution.invocations.map(entry => entry.id).sort()).toEqual([
      'amphionlive-dsh#livecodeVoice/getConfig',
      'amphionlive-dsh#livecodeVoice/history',
      'amphionlive-dsh#livecodeVoice/input',
      'amphionlive-dsh#livecodeVoice/logout',
      'amphionlive-dsh#livecodeVoice/probeServer',
      'amphionlive-dsh#livecodeVoice/redeemInvite',
      'amphionlive-dsh#livecodeVoice/saveConfig',
      'amphionlive-dsh#livecodeVoice/startLogin',
      'amphionlive-dsh#livecodeVoice/watch',
    ]);
    const watch = contribution.invocations.find(entry => entry.id.endsWith('/watch'));
    expect(watch?.mode).toBe('stream');
    expect(watch?.scope).toEqual({context: 'agent', wire: 'agentId'});
    expect(app.get('livecodeVoice')).toBeDefined();
    await fiber?.dispose();
    fiber = undefined;
    expect(typertRegistrations).toHaveLength(0);
    expect(app.get('livecodeVoice')).toBeUndefined();
  });

  it('moves running voice to the conversation the client opens', async () => {
    await execute('/live start');
    expect(sessionStarted).toBe(1);
    const other = new FakeAgent();
    Object.defineProperty(other, 'id', {value: 'agent-2'});
    const voice = app.get('livecodeVoice') as unknown as {
      watch(agent: unknown, signal: AbortSignal): AsyncIterable<{type: string}>;
    };
    const watching = new AbortController();
    const frames = voice.watch(other, watching.signal)[Symbol.asyncIterator]();
    expect((await frames.next()).value?.type).toBe('snapshot');
    await vi.waitFor(() => expect(sessionStarted).toBe(2));
    expect(sessionStopped).toBe(1);
    // The same conversation opened again leaves voice where it is.
    const again = voice.watch(other, watching.signal)[Symbol.asyncIterator]();
    await again.next();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(sessionStarted).toBe(2);
    expect(sessionStopped).toBe(1);
    watching.abort();
  });

  it('leaves voice off when the client opens a conversation', async () => {
    const voice = app.get('livecodeVoice') as unknown as {
      watch(agent: unknown, signal: AbortSignal): AsyncIterable<{type: string}>;
    };
    const watching = new AbortController();
    await voice.watch(agent, watching.signal)[Symbol.asyncIterator]().next();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(sessionStarted).toBe(0);
    watching.abort();
  });

  it('flushes final notes through real command effects before unregistering', async () => {
    await execute('/live start');
    const before = commands.executed.length;
    await fiber?.dispose();
    fiber = undefined;
    const flushed = commands.executed.slice(before);
    expect(flushed.some(line => line.startsWith('/live-note'))).toBe(true);
    const notes = sessionNotes(agent.session.events);
    expect(notes.some(note => note.kind === 'status' && note.data.state === 'stopping')).toBe(true);
    expect(commands.find(agent as never, 'live-note')).toBeUndefined();
    expect(commands.find(agent as never, 'live')).toBeUndefined();
  });
});

describe('amphionlive-dsh client composition', () => {
  it('connects the composer and microphone to the voice service and restores native submission on unload', async () => {
    const {buildSync} = createRequire(join(process.cwd(), 'harness/hosts/dsh/package.json'))(
      'esbuild'
    );
    const bundle = buildSync({
      entryPoints: [join(process.cwd(), 'harness/hosts/dsh/src/client/index.ts')],
      bundle: true,
      format: 'cjs',
      platform: 'browser',
      jsx: 'automatic',
      external: ['react', 'react/jsx-runtime'],
      write: false,
    });
    const module = {exports: {} as {inject: string[]; apply(ctx: Context): void}};
    runInNewContext(bundle.outputFiles[0].text, {
      module,
      exports: module.exports,
      require: (id: string) => (id === 'react' ? {memo: (component: unknown) => component} : {}),
      AbortController,
    });
    const app = new Context();
    const execute = vi.fn(async () => ({ok: true, value: {}}));
    const follow = vi.fn();
    const registrations: Array<{
      name: string;
      id?: string;
      priority?: number;
      locale?: string;
      select?: (owner: {sessionId?: string}) => unknown;
      component?: unknown;
      disposed?: boolean;
      inject?: (sessionId: string) => {
        command(line: string): Promise<unknown>;
        watchStatus: unknown;
      };
    }> = [];
    const injectDisposers: Array<() => void> = [];
    app.provide('slots', {
      inject: (_name: string, register: () => unknown) => {
        const result = register();
        if (typeof result === 'function') injectDisposers.push(result as () => void);
      },
      register: (spec: (typeof registrations)[number], component?: unknown) => {
        const entry = {...spec, component, disposed: false};
        registrations.push(entry);
        return () => {
          entry.disposed = true;
        };
      },
    });
    app.provide('locale', {register: () => () => {}});
    const mounted: unknown[] = [];
    const voiceSnapshot = {
      type: 'snapshot',
      schemaVersion: 1,
      hostEpoch: 'epoch-test',
      revision: 0,
      view: {
        selectedSessionId: 'session-test',
        activeSessionId: 'session-test',
        voiceSessionId: 'voice-test',
        acceptsText: true,
        lifecycle: 'on',
        status: {state: 'listening'},
        talkMode: 'open',
        pttKey: 'F8',
        controlGeneration: 0,
        working: false,
        caption: null,
        approval: null,
        historyFailed: false,
      },
      throughSeq: -1,
      history: {records: [], throughSeq: -1, complete: true},
    };
    app.provide('remote', {
      commands: {execute},
      session: {follow},
      $mount: async (contribution: unknown) => {
        mounted.push(contribution);
        return async () => {};
      },
      $stream: (options: {open(signal: AbortSignal): AsyncIterable<unknown>}) => ({
        signal: new AbortController().signal,
        restart: () => undefined,
        dispose: async () => undefined,
        async *[Symbol.asyncIterator]() {
          for await (const value of options.open(new AbortController().signal)) {
            yield {value, generation: 0, accept: () => undefined};
          }
          await new Promise(() => undefined);
        },
      }),
    });
    app.provide('remote.commands', {execute});
    app.provide('remote.session', {follow});
    const input = vi.fn(async () => ({ok: true, value: true}));
    app.provide('remote.livecodeVoice', {
      input,
      watch: () =>
        (async function* () {
          yield voiceSnapshot;
          await new Promise(() => undefined);
        })(),
      history: async () => null,
    });
    app.provide('sessions', {
      list: {
        getSnapshot: () => ({
          phase: 'ready',
          ids: ['session-test'],
          byId: {'session-test': {retainedBy: {mainView: 1}}},
        }),
        subscribe: () => () => {},
      },
    });
    app.provide('uiWorkspace', {openSession: () => {}});
    const definitions: Array<{kind: string; target?: string}> = [];
    const nativeSend = vi.fn(async () => ({kind: 'success'}) as const);
    const composer: ComposerService = {
      sendSession: nativeSend,
    };
    app.provide('conversation', composer);
    app.provide('uiConversation', {
      events: {
        register: (definition: {kind: string; target?: string}) => {
          definitions.push(definition);
          return () => {};
        },
      },
    });
    app.provide('typert', {remotes: {register: () => () => {}}});
    const fiber = app.plugin(module.exports);
    try {
      await fiber;
      expect(mounted).toHaveLength(1);
      expect((mounted[0] as {package: string}).package).toBe('amphionlive-dsh');
      expect(registrations.some(spec => spec.name === 'shell.overlay')).toBe(false);
      expect(definitions).toEqual([
        expect.objectContaining({kind: 'amphionlive-voice-note', target: 'trajectory'}),
      ]);
      const mic = registrations.find(spec => spec.name === 'conversation.input.activity');
      expect(mic).toBeDefined();
      expect(mic!.priority).toBe(-10);
      const settingsSection = registrations.find(
        spec => spec.name === 'settings.section' && spec.id === 'amphionlive'
      );
      expect(settingsSection).toBeDefined();
      const settingsIcon = registrations.find(
        spec => spec.name === 'settings.section.icon' && spec.id === 'amphionlive'
      );
      expect(settingsIcon).toBeDefined();
      const props = mic!.inject!('session-test') as unknown as {
        sessionId: string;
        hooks: {voice: unknown};
        controls: {run(sessionId: string, line: string): Promise<unknown>};
        nativePlaceholderSlot: {getSnapshot(): boolean};
      };
      expect(props.sessionId).toBe('session-test');
      expect(props.hooks.voice).toBeDefined();
      expect(props.nativePlaceholderSlot.getSnapshot()).toBe(true);
      await new Promise(resolve => setTimeout(resolve, 0));
      const placeholderEntry = registrations.find(
        spec => spec.name === 'conversation.input.placeholder' && !spec.disposed
      );
      expect(placeholderEntry).toBeDefined();
      expect(placeholderEntry!.select?.({sessionId: 'session-test'})).toBe('session-test');
      expect(placeholderEntry!.select?.({sessionId: 'other'})).toBeNull();
      expect(
        (placeholderEntry!.component as (props: {t(key: string): string}) => string)({
          t: key => `translated:${key}`,
        })
      ).toBe('translated:composer.voicePlaceholder');
      await props.controls.run('session-test', '/live ptt on');
      expect(execute).toHaveBeenCalledWith('session-test', '/live ptt on', []);
      const session = {sessionId: 'session-test'};
      const acceptVoice = vi.fn();
      await composer.sendSession(session, 'hello', [], 'queue', undefined, acceptVoice);
      expect(input).toHaveBeenCalledWith(session.sessionId, {
        voiceSessionId: 'voice-test',
        text: 'hello',
      });
      expect(acceptVoice).toHaveBeenCalledTimes(1);
      expect(nativeSend).not.toHaveBeenCalled();
      input.mockResolvedValueOnce({ok: true, value: false});
      await composer.sendSession(session, 'native steer', [], 'steer');
      expect(nativeSend).toHaveBeenCalledWith(session, 'native steer', [], 'steer', undefined);
      const acceptNative = vi.fn();
      await composer.sendSession(session, ' with a file', ['file-1'], 'queue', undefined, acceptNative);
      expect(nativeSend).toHaveBeenLastCalledWith(
        session,
        ' with a file',
        ['file-1'],
        'queue',
        undefined,
        acceptNative
      );
      await composer.sendSession(session, '  /some-command', [], 'queue');
      await composer.sendSession({sessionId: 'other'}, 'other chat', [], 'queue');
      expect(input).toHaveBeenCalledTimes(2);
      expect(nativeSend).toHaveBeenCalledTimes(4);
      input.mockRejectedValueOnce(new Error('connection lost'));
      const acceptFailed = vi.fn();
      await expect(
        composer.sendSession(session, 'lost acknowledgement', [], 'queue', undefined, acceptFailed)
      ).rejects.toThrow('connection lost');
      expect(acceptFailed).not.toHaveBeenCalled();
      expect(nativeSend).toHaveBeenCalledTimes(4);
      for (const dispose of injectDisposers) dispose();
      expect(placeholderEntry!.disposed).toBe(true);
      expect(props.nativePlaceholderSlot.getSnapshot()).toBe(false);
    } finally {
      await fiber.dispose();
    }
    expect(composer.sendSession).toBe(nativeSend);
  });
});

describe('amphionlive-dsh manifest', () => {
  const root = join(process.cwd(), 'harness/hosts/dsh');
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    name: string;
    description: string;
    files: string[];
    dependencies: Record<string, string>;
    peerDependencies: Record<string, string>;
    engines: Record<string, string>;
  };

  it('takes every DSH module it runs from the DSH it is loaded in', () => {
    // DSH resolves a peer it ships to its own copy; a dependency would bring a second copy,
    // fixed at the DSH release the plugin was built against.
    const runtime = new Set<string>();
    for (const file of readdirSync(join(root, 'src'), {recursive: true, encoding: 'utf8'})) {
      if (!/\.tsx?$/.test(file)) continue;
      const text = readFileSync(join(root, 'src', file), 'utf8');
      for (const [, name] of text.matchAll(
        /^import\s+(?!type\b)[^;]*?from\s+'(@deepseek-ai\/[^/']+)/gm
      )) {
        runtime.add(name);
      }
    }
    expect([...runtime].sort()).toEqual([
      '@deepseek-ai/cordis',
      '@deepseek-ai/dsh-typert-protocol',
    ]);
    for (const name of runtime) expect(manifest.peerDependencies[name], name).toBeDefined();
    expect(
      Object.keys(manifest.dependencies).filter(name => name.startsWith('@deepseek-ai/'))
    ).toEqual([]);
  });

  it('names only the oldest DSH it runs in, so a newer DSH loads it unchanged', () => {
    // engines.dsh alone decides admission; install.sh reads the same floor.
    expect(manifest.engines.dsh).toMatch(/^>=\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/);
    expect(manifest.peerDependencies['@deepseek-ai/dsh-typert-protocol']).toBe(
      manifest.engines.dsh
    );
  });

  it("gives DSH's plugin page a title, a description and an icon", () => {
    // DSH reads them by the package name without loading the plugin: <name>/locale/*.json and
    // <name>/icon, the icon SVG, PNG, JPEG or WebP and at most 256 KiB.
    const require = createRequire(join(root, 'package.json'));
    const name = manifest.name;
    for (const language of ['en', 'zh']) {
      const {meta} = require(`${name}/locale/${language}.json`) as {
        meta: {title: string; description: string};
      };
      expect(meta.title, language).toBe('AmphionLive');
      expect(meta.description.length, language).toBeGreaterThan(20);
    }
    const icon = require.resolve(`${name}/icon`);
    expect(icon.startsWith(root)).toBe(true);
    expect(icon).toMatch(/\.(svg|png|jpe?g|webp)$/);
    expect(readFileSync(icon).length).toBeLessThanOrEqual(256 * 1024);
    expect(manifest.description).toBeTruthy();
    expect(manifest.files).toEqual(expect.arrayContaining(['locale', 'assets']));
  });
});
