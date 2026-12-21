/**
 * /live record on the dsh adapter: recording wires through the real plugin
 * composition with fake dsh services, a fake audio engine and a fake provider.
 * No dsh runtime and no audio hardware are required.
 */
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, sep} from 'node:path';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {Context} from '@deepseek-ai/cordis';
import {deliverCloudNotice} from '@amphionlive/core';
import type {FrontendNotice, OrchestratorOptions} from '@amphionlive/core';
import {applyWith, inject} from '@amphionlive/host-dsh';
import type {
  DshAgent,
  DshAnyEvent,
  DshCommandDefinition,
  DshUserMessage,
} from '@amphionlive/host-dsh';
import {decodeAmphionLiveNote, type AmphionLiveNote} from '@amphionlive/host-dsh';
import {isolateAmphionLiveConfig} from './support/config.js';

// The recording cases below need a WebRTC frontend even when a fresh install defaults to PCM.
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
    const event = {seq: this.events.length + 1, time: Date.now(), type, data} as DshAnyEvent;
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
  }
  steer() {}
  cancel() {}
}

class FakeCommands {
  readonly definitions = new Map<string, DshCommandDefinition>();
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
    _signal: AbortSignal
  ) {
    const match = /^\/([a-z][a-z0-9_-]*)(?=$|[\t\n\r ])/u.exec(line);
    const name = match?.[1];
    const definition = name === undefined ? undefined : this.definitions.get(name);
    if (match === null || name === undefined || definition === undefined) return undefined;
    const commandId = `cmd-${++this.seq}`;
    const rawInput = line.slice(match[0].length);
    const session = agent.session as unknown as FakeSession;
    session.events.push({
      seq: session.events.length + 1,
      time: Date.now(),
      type: 'command/run',
      data: {commandId, name, ...(definition.recordInput === false ? {} : {args: rawInput})},
    } as DshAnyEvent);
    const result = await definition.handler({commandId, agent, rawInput, signal: _signal});
    session.events.push({
      seq: session.events.length + 1,
      time: Date.now(),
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

function fakeAccessToken(): string {
  const payload = Buffer.from(
    JSON.stringify({
      exp: Math.floor(Date.now() / 1000) + 3600,
      'https://api.openai.com/auth': {chatgpt_account_id: 'acct-test'},
    })
  ).toString('base64url');
  return `hdr.${payload}.sig`;
}

/** A provider fake that records context appends after the recorder's wrapping. */
class FakeProvider {
  readonly delegationContexts: {delegationId: string; channel: string; text: string}[] = [];
  readonly sessionContexts: {channel: string; text: string}[] = [];
  private readonly listeners = new Set<Listener>();
  onEvent(listener: Listener) {
    this.listeners.add(listener);
    return {dispose: () => this.listeners.delete(listener)};
  }
  emit(event: unknown) {
    for (const listener of this.listeners) listener(event as never);
  }
  async connect() {}
  async close() {}
  appendDelegationContext(delegationId: string, channel: string, text: string) {
    this.delegationContexts.push({delegationId, channel, text});
  }
  appendSessionContext(channel: string, text: string) {
    this.sessionContexts.push({channel, text});
  }
  deliver(notice: FrontendNotice) {
    return deliverCloudNotice(notice, this);
  }
}

class FakeAudio {
  readonly recordingEpochMs: number | undefined = undefined;
  async listDevices(): Promise<never[]> {
    return [];
  }
  onTransportEvent() {
    return {dispose: () => {}};
  }
  onPlaybackEvent() {
    return {dispose: () => {}};
  }
  async close() {}
}

describe('/live record on dsh', () => {
  let app: Context;
  let agent: FakeAgent;
  let commands: FakeCommands;
  let codexHome: string;
  let recordRoot: string;
  let provider: FakeProvider;
  let sessionOptions: OrchestratorOptions | undefined;
  let sessionStarted: number;
  let sessionStopped: number;
  let audioCreated: number;
  let providerCreated: number;
  let startSession: () => Promise<void>;
  /** A configured frontend asking for this transport, instead of the ChatGPT voice login. */
  let frontendTransport: string | undefined;
  let fiber: {dispose(): Promise<void>} | undefined;
  const typert = {register: () => () => {}};

  const execute = (line: string) =>
    commands.execute(agent as never, line, [] as never, new AbortController().signal);

  beforeEach(async () => {
    codexHome = mkdtempSync(join(tmpdir(), 'amphionlive-codex-'));
    writeFileSync(
      join(codexHome, 'auth.json'),
      JSON.stringify({tokens: {access_token: fakeAccessToken(), account_id: 'acct-test'}})
    );
    process.env.CODEX_HOME = codexHome;
    recordRoot = mkdtempSync(join(tmpdir(), 'amphionlive-dsh-record-'));
    provider = new FakeProvider();
    sessionOptions = undefined;
    sessionStarted = 0;
    sessionStopped = 0;
    audioCreated = 0;
    providerCreated = 0;
    startSession = async () => {};
    frontendTransport = undefined;

    app = new Context();
    agent = new FakeAgent();
    commands = new FakeCommands();
    app.provide('agents', {});
    app.provide('sessions', {});
    app.provide('commands', commands);
    app.provide('typert', typert);
    fiber = (await app.plugin({
      name: 'amphionlive-dsh',
      inject,
      apply: (ctx: Context) =>
        applyWith(ctx, {
          recordDir: recordRoot,
          createAudioEngine: () => {
            audioCreated += 1;
            return new FakeAudio() as never;
          },
          createProvider: () => {
            providerCreated += 1;
            return provider as never;
          },
          get realtime() {
            return frontendTransport
              ? {provider: 'openai-realtime', apiKey: 'test-key'}
              : undefined;
          },
          get createFrontendProvider() {
            return frontendTransport
              ? () =>
                  Object.assign(provider, {
                    configure: () => ({transportMode: frontendTransport}),
                  }) as never
              : undefined;
          },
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
                await startSession();
              },
              stop: async () => {
                sessionStopped += 1;
              },
            } as never;
          },
        }),
    })) as unknown as {dispose(): Promise<void>};
  });

  afterEach(async () => {
    await fiber?.dispose();
    fiber = undefined;
    await new Promise(resolve => setTimeout(resolve, 0));
    delete process.env.CODEX_HOME;
    rmSync(codexHome, {recursive: true, force: true});
    rmSync(recordRoot, {recursive: true, force: true});
  });

  it('reports and changes the recording setting without starting audio or a voice session', async () => {
    const initial = await execute('/live record');
    expect(initial?.result).toMatchObject({
      kind: 'success',
      text: expect.stringContaining('recording is off'),
    });
    await execute('/live record on');
    const enabled = await execute('/live record');
    expect(enabled?.result).toMatchObject({
      kind: 'success',
      text: expect.stringContaining('recording is on'),
    });
    await execute('/live record off');
    const disabled = await execute('/live record');
    expect(disabled?.result).toMatchObject({
      kind: 'success',
      text: expect.stringContaining('recording is off'),
    });
    expect(sessionStarted).toBe(0);
    expect(audioCreated).toBe(0);
    expect(providerCreated).toBe(0);
    const notices = sessionNotes(agent.session.events).filter(note => note.kind === 'notice');
    expect(notices).toHaveLength(5);
    expect(notices[1]).toMatchObject({
      data: {message: expect.stringContaining('Every /live session')},
    });
  });

  it.each(['/live start', '/live', '/live toggle'])(
    'records an ordinary voice start after enabling recording (%s)',
    async line => {
      await execute('/live record on');
      const execution = await execute(line);
      expect(execution?.result.kind).toBe('success');
      expect(sessionStarted).toBe(1);
      const recordDir = sessionOptions?.deviceSelection?.recordDir;
      expect(recordDir?.startsWith(join(recordRoot, 'raw') + sep)).toBe(true);
      const notes = sessionNotes(agent.session.events);
      expect(
        notes.some(
          note =>
            note.kind === 'notice' &&
            note.data.message === `Recording this AmphionLive session to ${recordRoot}`
        )
      ).toBe(true);
    }
  );

  it('keeps wrapped context flowing to the provider while recording', async () => {
    await execute('/live record on');
    await execute('/live start');
    provider.deliver({type: 'command', delegationId: 'd1', command: '/hi'});
    provider.deliver({type: 'approval', approval: null});
    expect(provider.delegationContexts).toEqual([
      {delegationId: 'd1', channel: 'speakable', text: 'The command /hi was run.'},
    ]);
    expect(provider.sessionContexts).toEqual([
      {
        channel: 'commentary',
        text: 'Approval mode ended. Resume ordinary conversation and delegation.',
      },
    ]);
    await execute('/live stop');
  });

  it('keeps recording enabled after saving and stopping consecutive voice sessions', async () => {
    await execute('/live record on');
    await execute('/live start');
    const execution = await execute('/live stop');
    expect(execution?.result.kind).toBe('success');
    expect(
      sessionNotes(agent.session.events).some(
        note => note.kind === 'notice' && note.data.message === 'Nothing was recorded.'
      )
    ).toBe(true);
    await execute('/live');
    expect(
      sessionOptions?.deviceSelection?.recordDir?.startsWith(join(recordRoot, 'raw') + sep)
    ).toBe(true);
    const setting = await execute('/live record');
    expect(setting?.result).toMatchObject({text: expect.stringContaining('recording is on')});
    expect(sessionStarted).toBe(2);
    await execute('/live stop');
    expect(sessionStopped).toBe(2);
  });

  it('plain /live start does not record by default', async () => {
    const execution = await execute('/live start');
    expect(execution?.result.kind).toBe('success');
    expect(sessionOptions?.deviceSelection?.recordDir).toBeUndefined();
    await execute('/live stop');
    expect(
      sessionNotes(agent.session.events).some(
        note => note.kind === 'notice' && note.data.message.startsWith('Recording this')
      )
    ).toBe(false);
  });

  it('applies enabling recording during an unrecorded session only to the next session', async () => {
    await execute('/live start');
    const execution = await execute('/live record on');
    expect(execution?.result).toMatchObject({
      text: expect.stringContaining('from the next session'),
    });
    expect(sessionOptions?.deviceSelection?.recordDir).toBeUndefined();
    expect(sessionStarted).toBe(1);
    expect(sessionStopped).toBe(0);
    await execute('/live stop');
    await execute('/live start');
    expect(sessionOptions?.deviceSelection?.recordDir).toBeDefined();
    expect(sessionStarted).toBe(2);
  });

  it('finishes the current recording when disabled and leaves the next session unrecorded', async () => {
    await execute('/live record on');
    await execute('/live start');
    const currentOptions = sessionOptions;
    const disabled = await execute('/live record off');
    expect(disabled?.result).toMatchObject({
      text: expect.stringContaining('off from the next session'),
    });
    expect(sessionOptions).toBe(currentOptions);
    expect(sessionOptions?.deviceSelection?.recordDir).toBeDefined();
    expect(sessionStopped).toBe(0);
    await execute('/live stop');
    expect(
      sessionNotes(agent.session.events).some(
        note => note.kind === 'notice' && note.data.message === 'Nothing was recorded.'
      )
    ).toBe(true);
    await execute('/live toggle');
    expect(sessionOptions?.deviceSelection?.recordDir).toBeUndefined();
  });

  it('shares the switch across conversations and preserves ownership of the current voice session', async () => {
    const other = new FakeAgent();
    Object.assign(other, {id: 'agent-2'});
    await execute('/live record on');
    const runOther = (line: string) =>
      commands.execute(other as never, line, [], new AbortController().signal);
    await runOther('/live start');
    expect(sessionOptions?.deviceSelection?.recordDir).toBeDefined();
    await execute('/live record off');
    const busy = await execute('/live start');
    expect(busy?.result).toMatchObject({text: expect.stringContaining('another session')});
    expect(sessionStarted).toBe(1);
    await runOther('/live stop');
    await execute('/live start');
    expect(sessionOptions?.deviceSelection?.recordDir).toBeUndefined();
  });

  it('keeps the starting session mode when the switch changes before startup finishes', async () => {
    let completeStart!: () => void;
    const waiting = new Promise<void>(resolve => {
      completeStart = resolve;
    });
    const entered = new Promise<void>(resolve => {
      startSession = async () => {
        resolve();
        await waiting;
      };
    });
    await execute('/live record on');
    const starting = execute('/live start');
    await entered;
    try {
      await execute('/live record off');
      expect(sessionOptions?.deviceSelection?.recordDir).toBeDefined();
      expect(sessionStopped).toBe(0);
    } finally {
      completeStart();
      await starting;
    }
    await execute('/live stop');
    startSession = async () => {};
    await execute('/live start');
    expect(sessionOptions?.deviceSelection?.recordDir).toBeUndefined();
  });

  it('keeps recording enabled after a failed start', async () => {
    await execute('/live record on');
    startSession = async () => {
      throw new Error('voice startup failed');
    };
    const failed = await execute('/live start');
    expect(failed?.result.kind).toBe('error');
    const setting = await execute('/live record');
    expect(setting?.result).toMatchObject({text: expect.stringContaining('recording is on')});
    startSession = async () => {};
    const restarted = await execute('/live start');
    expect(restarted?.result.kind).toBe('success');
    expect(sessionOptions?.deviceSelection?.recordDir).toBeDefined();
  });

  it('keeps recording enabled after the voice session ends itself', async () => {
    await execute('/live record on');
    await execute('/live start');
    sessionOptions?.onEnded?.();
    const setting = await execute('/live record');
    expect(setting?.result).toMatchObject({text: expect.stringContaining('recording is on')});
    await execute('/live start');
    expect(sessionOptions?.deviceSelection?.recordDir).toBeDefined();
    expect(sessionStarted).toBe(2);
  });

  it.each(['duplex-websocket', 'websocket'])(
    'says at start that a %s voice frontend is not recorded, and records nothing',
    async transport => {
      frontendTransport = transport;
      await execute('/live record on');
      const started = await execute('/live start');
      expect(started?.result).toMatchObject({
        kind: 'success',
        text: expect.stringContaining('This voice session is not recorded'),
      });
      expect(sessionOptions?.deviceSelection?.recordDir).toBeUndefined();
      const messages = sessionNotes(agent.session.events)
        .filter(note => note.kind === 'notice')
        .map(note => note.data.message);
      expect(
        messages.some(message => message.startsWith('This voice session is not recorded'))
      ).toBe(true);
      expect(messages.some(message => message.startsWith('Recording this'))).toBe(false);
      await execute('/live stop');
      expect(
        sessionNotes(agent.session.events).some(
          note => note.kind === 'notice' && note.data.message === 'Nothing was recorded.'
        )
      ).toBe(false);
      // The switch stays on: a later WebRTC session records.
      frontendTransport = 'webrtc';
      await execute('/live start');
      expect(sessionOptions?.deviceSelection?.recordDir).toBeDefined();
      await execute('/live stop');
    }
  );

  it('rejects unsupported recording actions without changing the switch', async () => {
    const invalid = await execute('/live record yes');
    expect(invalid?.result.kind).toBe('error');
    await execute('/live start');
    expect(sessionOptions?.deviceSelection?.recordDir).toBeUndefined();
  });
});
