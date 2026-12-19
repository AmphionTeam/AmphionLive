/**
 * Real-carrier compatibility gate for the livecodeVoice contract: the plugin's
 * descriptors ride the official DeepSeek Harness 0.2.0-rc.2 TypertRegistry,
 * Gateway, Client Remote, and Connection carrier, and the client plugin mounts
 * into the released SlotRegistry under 'shell.overlay'. Only the agent/session
 * lookup seam, the credential store, the transports, and the voice sources are
 * faked; no microphone or model is touched.
 */
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Context} from '@deepseek-ai/cordis';
import {
  applyWith,
  encodeAmphionLiveNote,
  exchangeNote,
  inject,
  noticeNote,
  type DshAnyEvent,
} from '@amphionlive/host-dsh';
import {isolateAmphionLiveConfig} from './support/config.js';

isolateAmphionLiveConfig();

const rootRequire = createRequire(join(process.cwd(), 'package.json'));
const adapterRequire = createRequire(join(process.cwd(), 'harness/hosts/dsh/package.json'));

type Json = Record<string, unknown>;

interface ServiceCtor {
  new (ctx: Context, config?: object): unknown;
}

interface OfficialModules {
  TypertRegistry: ServiceCtor;
  TypertGatewayService: ServiceCtor;
  connectionApply: (ctx: Context, config: object) => Promise<void>;
  connectionInject: string[];
  typertOwnedValue: (value: unknown, release: () => void) => unknown;
}

interface OfficialClientBundles {
  registry: {apply(ctx: Context): void; inject: string[]};
  connection: {installConnection(ctx: Context, options: object): void};
  gateway: {apply(ctx: Context): void; inject: string[]};
  renderer: {apply(ctx: Context): void; inject: string[]};
}

interface WireConnection {
  rpc: {
    call(
      channel: string,
      endpoint: string,
      payload: unknown,
      signal?: AbortSignal
    ): Promise<{ok: boolean; value?: unknown; error?: {message: string}}>;
  };
  generation: {getSnapshot(): {id: number; host: {home?: string}} | undefined};
}

interface WireRemote {
  $mount(contribution: unknown): Promise<() => Promise<void>>;
}

interface WireSlots {
  inject(name: string, register: () => () => void): void;
  register(spec: Json, component: unknown): () => void;
  entries(key: string): {options: {id?: string}}[];
  entriesOfSlot(key: string): unknown[];
}

interface WireGateway {
  registerRemoteEvents(
    source: (signal: AbortSignal) => AsyncIterable<unknown>,
    host: {home: string}
  ): () => Promise<void>;
  wireStream: {
    open(
      endpoint: string,
      payload: unknown,
      uplink: unknown,
      peer: unknown,
      signal?: AbortSignal
    ): AsyncIterable<unknown>;
  };
}

interface WireConnectionHost {
  operator: unknown;
  createSharedFetchHandler(channel: string): {fetch(request: Request): Promise<Response>};
}

interface WireTypert {
  register(contribution: unknown): () => void;
  local: {get(endpoint: string): unknown; hasSeen(endpoint: string): boolean};
  remotes: {register(contribution: unknown): () => void};
  lookups: {
    register(key: string, provider: Json): () => void;
    get(key: string): unknown;
  };
  contexts: {
    registerHost(key: string, adapter: Json): () => void;
    registerClient(key: string, adapter: Json): () => void;
    getClient(key: string): {identity(ctx: Context): unknown} | undefined;
  };
}

type HostContext = Context & {
  typert: WireTypert;
  connection: WireConnectionHost;
  typertGateway: WireGateway;
};

type ClientContext = Context & {
  typert: WireTypert;
  connection: WireConnection;
  remote: WireRemote & Json;
  slots: WireSlots;
};

const AGENT_ID = 'agent-1';
const kSessionTag = Symbol('livecode.test.sessionTag');

class FakeSession {
  readonly id = AGENT_ID;
  readonly events: DshAnyEvent[] = [];
  append(type: string, data: unknown): DshAnyEvent {
    const event = {seq: this.events.length + 1, ts: 0, type, data} as DshAnyEvent;
    this.events.push(event);
    return event;
  }
  snapshotEvents(): readonly DshAnyEvent[] {
    return this.events;
  }
}

function noteEvents(session: FakeSession): void {
  const push = (type: string, data: object) => {
    session.events.push({seq: session.events.length + 1, ts: 0, type, data} as DshAnyEvent);
  };
  push('command/run', {commandId: 'cmd-note-1', name: 'live-note', source: {kind: 'plugin'}});
  push('command/done', {
    commandId: 'cmd-note-1',
    kind: 'success',
    text: encodeAmphionLiveNote(exchangeNote([{role: 'user', text: 'hello'}])),
  });
  push('command/run', {commandId: 'cmd-note-2', name: 'live-note', source: {kind: 'plugin'}});
  push('command/done', {
    commandId: 'cmd-note-2',
    kind: 'success',
    text: encodeAmphionLiveNote(noticeNote('voice ready', 'info')),
  });
  push('command/run', {commandId: 'cmd-other', name: 'other-command', source: {kind: 'user'}});
  push('command/done', {commandId: 'cmd-other', kind: 'success', text: 'unrelated'});
}

function fakeCredentials(): {
  modifyRecord(key: string, update: (current: unknown) => Promise<unknown>): Promise<unknown>;
} {
  const records = new Map<string, unknown>();
  return {
    async modifyRecord(key, update) {
      const next = await update(records.get(key));
      if (next !== undefined) records.set(key, next);
      return records.get(key);
    },
  };
}

async function* idleRemoteEvents(signal: AbortSignal): AsyncIterable<never> {
  await new Promise<void>(resolve => {
    if (signal.aborted) resolve();
    else signal.addEventListener('abort', () => resolve(), {once: true});
  });
}

async function loadHostModules(): Promise<OfficialModules> {
  const [registry, gateway, connection, protocol] = await Promise.all([
    import(pathToFileURL(rootRequire.resolve('@deepseek-ai/dsh-typert-registry')).href),
    import(pathToFileURL(rootRequire.resolve('@deepseek-ai/dsh-api-gateway')).href),
    import(pathToFileURL(rootRequire.resolve('@deepseek-ai/dsh-client-connection')).href),
    import(pathToFileURL(adapterRequire.resolve('@deepseek-ai/dsh-typert-protocol')).href),
  ]);
  return {
    TypertRegistry: (registry as Json).TypertRegistry as ServiceCtor,
    TypertGatewayService: (gateway as Json).TypertGatewayService as ServiceCtor,
    connectionApply: (connection as Json).apply as OfficialModules['connectionApply'],
    connectionInject: (connection as Json).inject as string[],
    typertOwnedValue: (protocol as Json).typertOwnedValue as OfficialModules['typertOwnedValue'],
  };
}

interface LoaderEntry {
  factory(require: (id: string) => unknown): Json;
}

/** Evaluates one released ModuleLoader client bundle in this realm and returns its exports. */
function loadClientBundle(file: string): Json {
  const entries: LoaderEntry[] = [];
  const window = {
    __ModuleLoader__: {
      load: (entry: LoaderEntry) => {
        entries.push(entry);
      },
    },
  };
  new Function('window', readFileSync(file, 'utf8'))(window);
  const entry = entries[entries.length - 1];
  if (entry === undefined) throw new Error(`no ModuleLoader entry in ${file}`);
  return entry.factory(createRequire(file));
}

function clientBundlePath(name: string): string {
  const pkg = rootRequire.resolve(`@deepseek-ai/${name}/package.json`);
  return join(pkg, '..', 'lib', 'client.js');
}

function loadOfficialClients(): OfficialClientBundles {
  return {
    registry: loadClientBundle(
      clientBundlePath('dsh-typert-registry')
    ) as unknown as OfficialClientBundles['registry'],
    connection: loadClientBundle(
      clientBundlePath('dsh-client-connection')
    ) as unknown as OfficialClientBundles['connection'],
    gateway: loadClientBundle(
      clientBundlePath('dsh-api-gateway')
    ) as unknown as OfficialClientBundles['gateway'],
    renderer: loadClientBundle(
      clientBundlePath('dsh-client-ui-renderer')
    ) as unknown as OfficialClientBundles['renderer'],
  };
}

/** Builds the plugin's client half exactly like scripts/build-client.mjs, minus the wrapper. */
function buildAmphionLiveClientBundle(): {
  apply(ctx: Context): Promise<void>;
  inject: string[];
  name: string;
} {
  const {buildSync} = adapterRequire('esbuild') as typeof import('esbuild');
  const bundle = buildSync({
    entryPoints: [join(process.cwd(), 'harness/hosts/dsh/src/client/index.ts')],
    bundle: true,
    format: 'cjs',
    platform: 'browser',
    jsx: 'automatic',
    external: ['react', 'react/jsx-runtime'],
    write: false,
  });
  const externals: Record<string, unknown> = {
    react: rootRequire('react'),
    'react/jsx-runtime': rootRequire('react/jsx-runtime'),
  };
  const require = (id: string) => {
    if (id in externals) return externals[id];
    throw new Error(`unexpected client bundle require ${id}`);
  };
  const module = {
    exports: {} as {apply(ctx: Context): Promise<void>; inject: string[]; name: string},
  };
  new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(
    module,
    module.exports,
    require
  );
  return module.exports;
}

describe('livecodeVoice over the official rc.2 carrier', () => {
  let host: HostContext;
  let client: ClientContext;
  let sessionCtx: Context;
  let session: FakeSession;
  let disposeEvents: () => Promise<void>;
  const resolvedAgentIds: string[] = [];

  beforeEach(async () => {
    const official = await loadHostModules();
    const clients = loadOfficialClients();

    host = new Context() as HostContext;
    await host.plugin({
      name: 'typert-registry',
      apply: ctx => {
        new official.TypertRegistry(ctx);
      },
    });
    host.provide('credentials', fakeCredentials());
    await host.plugin({
      name: 'client-connection',
      inject: official.connectionInject,
      apply: ctx => official.connectionApply(ctx, {}),
    });
    await host.plugin({
      name: 'api-gateway',
      inject: ['typert'],
      apply: ctx => {
        new official.TypertGatewayService(ctx, {});
      },
    });

    session = new FakeSession();
    noteEvents(session);
    const agent = {id: AGENT_ID, session, status: 'idle' as const};
    let agentCtx: Context | undefined;
    await host.plugin({
      name: 'test-agent-scope',
      apply: ctx => {
        agentCtx = ctx;
      },
    });
    resolvedAgentIds.length = 0;
    host.provide('agents', {
      get: (id: string) => (id === AGENT_ID ? agent : undefined),
    });
    host.provide('sessions', {});
    host.provide('commands', {
      register: () => () => {},
      list: () => [],
      find: () => undefined,
      execute: async () => undefined,
    });
    host.typert.lookups.register('agent', {
      parameter: 'agent',
      wire: 'agentId',
      hostTypeSymbol: '@deepseek-ai/dsh-agent#Agent',
      wireTypeSymbol: '@deepseek-ai/dsh-session/types#SessionId',
      resolve: async (id: string) => {
        resolvedAgentIds.push(id);
        return id === AGENT_ID ? agent : undefined;
      },
    });
    host.typert.contexts.registerHost('agent', {
      wire: 'agentId',
      wireTypeSymbol: '@deepseek-ai/dsh-session/types#SessionId',
      resolve: async (id: string) => (id === AGENT_ID ? agentCtx : undefined),
    });
    disposeEvents = host.typertGateway.registerRemoteEvents(signal => idleRemoteEvents(signal), {
      home: '/tmp/amphionlive-carrier',
    });

    await host.plugin({
      name: 'amphionlive-dsh',
      inject,
      apply: ctx =>
        applyWith(ctx, {
          createAudioEngine: () => ({listDevices: async () => [], close: async () => {}}) as never,
          createProvider: () => ({}) as never,
          createSession: () => ({start: async () => {}, stop: async () => {}}) as never,
        }),
    });

    const sharedFetch = host.connection.createSharedFetchHandler('/api');
    const bridgeFetch = (input: string | URL, init?: RequestInit) =>
      sharedFetch.fetch(new Request(`http://carrier.test/${String(input)}`, init));
    const bridgeOpen = (
      endpoint: string,
      payload: unknown,
      signal: AbortSignal | undefined,
      uplink: unknown
    ): AsyncIterable<unknown> =>
      (async function* () {
        yield* await host.typertGateway.wireStream.open(
          endpoint,
          payload,
          uplink,
          host.connection.operator,
          signal
        );
      })();

    client = new Context() as ClientContext;
    await client.plugin({
      name: 'typert-registry',
      inject: clients.registry.inject,
      apply: clients.registry.apply,
    });
    clients.connection.installConnection(client, {
      transport: {fetch: bridgeFetch, openStream: bridgeOpen},
    });
    await client.plugin({
      name: 'api-gateway',
      inject: clients.gateway.inject,
      apply: clients.gateway.apply,
    });
    await client.plugin({
      name: 'ui-renderer',
      inject: clients.renderer.inject,
      apply: clients.renderer.apply,
    });
    client.slots.register(
      {
        name: 'root',
        children: {
          'shell.overlay': {kind: 'list', scope: 'root'},
          'conversation.input.activity': {kind: 'list', scope: 'session'},
          'conversation.chat.commandview': {kind: 'keyed', scope: 'session'},
        },
      },
      () => null
    );
    client.provide('locale', {register: () => () => {}});
    client.provide('remote.commands', {execute: async () => ({ok: true, value: {}})});
    client.provide('uiWorkspace', {openSession: () => {}});
    client.provide('conversation', {sendSession: async () => ({kind: 'success'})});
    client.provide('uiConversation', {events: {register: () => () => {}}});
    client.provide('sessions', {
      list: {
        getSnapshot: () => ({
          phase: 'ready',
          ids: [AGENT_ID],
          byId: {[AGENT_ID]: {retainedBy: {mainView: 1}}},
        }),
        subscribe: () => () => {},
      },
    });
    await client.plugin({
      name: 'test-session-scope',
      apply: ctx => {
        sessionCtx = ctx.extend({[kSessionTag]: AGENT_ID});
      },
    });
    client.typert.contexts.registerClient('agent', {
      identity: (candidate: Context) =>
        (candidate as unknown as Record<symbol, unknown>)[kSessionTag],
      resolve: (id: string) =>
        id === AGENT_ID ? official.typertOwnedValue(sessionCtx, () => {}) : undefined,
    });

    const fiber = await client.plugin(buildAmphionLiveClientBundle());
    expect(fiber).toBeDefined();
    await vi.waitFor(() => {
      expect(client.connection.generation.getSnapshot()).toBeDefined();
    });
  });

  afterEach(async () => {
    await client.fiber.dispose();
    await host.fiber.dispose();
    await disposeEvents();
  });

  it('mounts remote.livecodeVoice only through the awaited Remote mount', async () => {
    expect(client.get('remote.livecodeVoice')).toBeDefined();
    const remote = client.remote as WireRemote & {livecodeVoice?: Json};
    expect(remote.livecodeVoice).toBeDefined();
  });

  it('serves scoped watch frames bound to the caller agent identity', async () => {
    const voice = sessionCtx.get('remote.livecodeVoice') as {
      watch(signal?: AbortSignal): AsyncIterable<Json>;
    };
    const controller = new AbortController();
    const iterator = voice.watch(controller.signal)[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.done).toBe(false);
    const frame = first.value as {
      type: string;
      schemaVersion: number;
      hostEpoch: string;
      revision: number;
      view: {selectedSessionId: string; lifecycle: string};
      history: {records: {seq: number}[]; complete: boolean};
    };
    expect(frame.type).toBe('snapshot');
    expect(frame.schemaVersion).toBe(1);
    expect(frame.hostEpoch).toBeTypeOf('string');
    expect(frame.revision).toBe(0);
    expect(frame.view.selectedSessionId).toBe(AGENT_ID);
    expect(frame.view.lifecycle).toBe('off');
    expect(frame.history.records.map(record => record.seq)).toEqual([2, 4]);
    expect(resolvedAgentIds).toContain(AGENT_ID);
    controller.abort();
    await iterator.return?.(undefined);
  });

  it('serves scoped history over the unary carrier', async () => {
    const voice = sessionCtx.get('remote.livecodeVoice') as {
      history(request: {limit: number}): Promise<{ok: boolean; value: Json}>;
    };
    const result = await voice.history({limit: 10});
    expect(result.ok).toBe(true);
    const page = result.value as {
      records: {seq: number; commandId: string}[];
      throughSeq: number;
      beforeSeq: number;
      complete: boolean;
    };
    expect(page.records.map(record => record.seq)).toEqual([2, 4]);
    expect(page.complete).toBe(true);
    expect(page.throughSeq).toBe(6);
    expect(resolvedAgentIds).toContain(AGENT_ID);
  });

  it('serves direct calls carrying an explicit wire agentId', async () => {
    const voice = client.get('remote.livecodeVoice') as {
      history(agentId: string, request: {limit: number}): Promise<{ok: boolean; value: Json}>;
    };
    const result = await voice.history(AGENT_ID, {limit: 1});
    expect(result.ok).toBe(true);
    const page = result.value as {records: {seq: number}[]; beforeSeq?: number; complete: boolean};
    expect(page.records.map(record => record.seq)).toEqual([4]);
    expect(page.complete).toBe(false);
  });

  it('delivers a composer input request over the unary carrier and returns the host decision', async () => {
    const voice = client.get('remote.livecodeVoice') as {
      input(agentId: string, request: {voiceSessionId: string; text: string}): Promise<unknown>;
    };
    await expect(
      voice.input(AGENT_ID, {voiceSessionId: 'old-call', text: 'hello'})
    ).resolves.toMatchObject({
      ok: true,
      value: false,
    });
    expect(resolvedAgentIds).toContain(AGENT_ID);
  });

  it('serves root-scoped getConfig over the unary carrier without an agentId', async () => {
    const voice = client.get('remote.livecodeVoice') as {
      getConfig(): Promise<{
        ok: boolean;
        value?: {provider: string; hostedWebsocketUrl: string; voices: string[]};
      }>;
    };
    const result = await voice.getConfig();
    expect(result.ok).toBe(true);
    expect(result.value?.hostedWebsocketUrl).toBe('wss://live.fourhz.ai/api/preview/voice');
    expect(result.value?.voices.length).toBeGreaterThan(0);
  });

  it('propagates stream cancellation through the carrier', async () => {
    const voice = sessionCtx.get('remote.livecodeVoice') as {
      watch(signal?: AbortSignal): AsyncIterable<Json>;
    };
    const controller = new AbortController();
    const iterator = voice.watch(controller.signal)[Symbol.asyncIterator]();
    await iterator.next();
    controller.abort();
    await expect(iterator.next()).rejects.toMatchObject({
      code: 'gateway/cancelled',
    });
  });

  it('rejects a scoped call from an unbound context', async () => {
    const voice = client.get('remote.livecodeVoice') as {
      history(agentId: string, request: {limit: number}): Promise<unknown>;
      watch(signal?: AbortSignal): AsyncIterable<Json>;
    };
    await expect(voice.history('missing-agent', {limit: 1})).resolves.toMatchObject({ok: false});
  });

  it('does not register a duplicate web presentation', () => {
    expect(client.slots.entries('shell.overlay')).toHaveLength(0);
    expect(client.slots.entries('conversation.input.activity')).toHaveLength(1);
  });

  it('hides control, voice-note and model-export command rows', () => {
    const entries = client.slots.entries('conversation.chat.commandview') as {
      options: {key?: string};
      component: (props: {node: {name: string | null; outcome: null}}) => unknown;
    }[];
    const keys = entries.map(entry => entry.options.key);
    expect(keys).toContain('live');
    expect(keys).toContain('live-note');
    expect(keys).toContain('live-export-log');
    for (const entry of entries) {
      expect(entry.component({node: {name: entry.options.key ?? null, outcome: null}})).toBeNull();
    }
  });

  it('rejects a history request outside the declared page budget', async () => {
    const voice = client.get('remote.livecodeVoice') as {
      history(agentId: string, request: unknown): Promise<{ok: boolean; error?: {message: string}}>;
    };
    const overLimit = await voice.history(AGENT_ID, {limit: 200});
    expect(overLimit.ok).toBe(false);
    expect(overLimit.error?.message).toContain('boundary validation');
    const badCursor = await voice.history(AGENT_ID, {limit: 10, throughSeq: -2});
    expect(badCursor.ok).toBe(false);
  });

  it('streams confirmed live-note records over the watch stream', async () => {
    const voice = sessionCtx.get('remote.livecodeVoice') as {
      watch(signal?: AbortSignal): AsyncIterable<Json>;
    };
    const controller = new AbortController();
    const iterator = voice.watch(controller.signal)[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.done).toBe(false);
    host.emit('session/event', session, {
      seq: 7,
      ts: 0,
      type: 'command/run',
      data: {commandId: 'cmd-live-1', name: 'live-note', source: {kind: 'plugin'}},
    } as DshAnyEvent);
    host.emit('session/event', session, {
      seq: 8,
      ts: 0,
      type: 'command/done',
      data: {
        commandId: 'cmd-live-1',
        kind: 'success',
        text: encodeAmphionLiveNote(exchangeNote([{role: 'assistant', text: 'done'}])),
      },
    } as DshAnyEvent);
    const next = await iterator.next();
    expect(next.done).toBe(false);
    const frame = next.value as {type: string; record?: {seq: number; note?: {kind: string}}};
    expect(frame.type).toBe('note');
    expect(frame.record?.seq).toBe(8);
    expect(frame.record?.note?.kind).toBe('exchange');
    controller.abort();
    await iterator.return?.(undefined);
  });
});
