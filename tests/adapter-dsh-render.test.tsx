// @vitest-environment jsdom
/** Mount the composer entry through the official DSH renderer; no web overlay. */
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {act, createElement} from 'react';
import {Context} from '@deepseek-ai/cordis';
import type {AmphionLiveVoiceFrame} from '../harness/hosts/dsh/src/voice-protocol.js';
import {en} from '../harness/hosts/dsh/src/client/locales.js';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

const rootRequire = createRequire(join(process.cwd(), 'package.json'));

interface LoaderEntry {
  factory(require: (id: string) => unknown): Record<string, unknown>;
}

function loadClientBundle(file: string): Record<string, unknown> {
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

const SESSION_ID = 'agent-1';

function snapshotFrame(): Extract<AmphionLiveVoiceFrame, {type: 'snapshot'}> {
  return {
    type: 'snapshot',
    schemaVersion: 1,
    hostEpoch: 'epoch-1',
    revision: 0,
    view: {
      selectedSessionId: SESSION_ID,
      activeSessionId: null,
      voiceSessionId: null,
      lifecycle: 'off',
      status: null,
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
}

/** Minimal locale face compatible with the renderer's localeSeat contract. */
function fakeLocale() {
  return {
    register: () => () => undefined,
    getSnapshot: () => ({revision: 0}),
    subscribe: () => () => undefined,
    bind: (ns: string) => (key: string, params?: Record<string, unknown>) => {
      if (ns !== 'livecode') return key;
      let text = (en as Record<string, string>)[key] ?? key;
      if (params !== undefined) {
        for (const [name, value] of Object.entries(params)) {
          text = text.replaceAll(`{${name}}`, String(value));
        }
      }
      return text;
    },
  };
}

describe('official renderer without an embedded voice surface', () => {
  let ctx: Context;
  let container: HTMLDivElement;
  let unmount: (() => void) | undefined;
  let sendFrame: ((frame: AmphionLiveVoiceFrame) => void) | undefined;

  beforeEach(async () => {
    const renderer = loadClientBundle(clientBundlePath('dsh-client-ui-renderer')) as {
      apply(ctx: Context): void;
      inject: string[];
    };
    ctx = new Context();
    const staticSource = <T,>(value: T) => ({
      getSnapshot: () => value,
      subscribe: () => () => undefined,
    });
    ctx.provide('sessions', {
      list: staticSource({
        phase: 'ready',
        ids: [SESSION_ID],
        byId: {[SESSION_ID]: {retainedBy: {mainView: 1}, displayTitle: 'Session One'}},
      }),
      retainInfo: () => staticSource(undefined),
    });
    const voice = {
      watch: () =>
        (async function* (): AsyncGenerator<AmphionLiveVoiceFrame> {
          yield snapshotFrame();
          while (true) {
            yield await new Promise<AmphionLiveVoiceFrame>(resolve => {
              sendFrame = resolve;
            });
          }
        })(),
      history: async () => ({ok: true, value: {records: [], throughSeq: -1, complete: true}}),
    };
    ctx.provide('remote', {
      $mount: async () => {
        ctx.provide('remote.livecodeVoice', voice);
        return async () => undefined;
      },
      $stream: (options: {
        name: string;
        open(signal: AbortSignal): AsyncIterable<AmphionLiveVoiceFrame>;
        carrierFailed?: (error: unknown) => void;
      }) => {
        const controller = new AbortController();
        const iterable = options.open(controller.signal);
        return {
          signal: controller.signal,
          restart: () => undefined,
          dispose: async () => {
            controller.abort();
          },
          async *[Symbol.asyncIterator]() {
            for await (const value of iterable) {
              yield {value, generation: 0, accept: () => undefined};
            }
          },
        };
      },
    });
    await ctx.plugin({name: 'ui-renderer', inject: renderer.inject, apply: renderer.apply});
    (
      ctx as Context & {
        slots: {
          installScope(
            scope: string,
            adapter: {current: unknown; renderArea?(props: {children?: unknown}): unknown}
          ): void;
          installLocale(face: unknown): void;
        };
      }
    ).slots.installScope('session', {
      current: (() => {
        const binding = {key: SESSION_ID, ctx};
        return {
          getSnapshot: () => binding,
          subscribe: () => () => undefined,
        };
      })(),
      renderArea(props: {children?: unknown}) {
        return props.children ?? null;
      },
    });
    (ctx as Context & {slots: {installLocale(face: unknown): void}}).slots.installLocale(
      fakeLocale()
    );
    const client = ctx as Context & {
      slots: {
        register(spec: Record<string, unknown>, component: unknown): () => void;
        entries(key: string): unknown[];
      };
    };

    client.provide('locale', fakeLocale());
    client.provide('remote.commands', {
      execute: async () => ({ok: true, value: {result: {kind: 'success'}}}),
    });
    client.provide('uiWorkspace', {openSession: () => undefined});
    client.provide('uiConversation', {events: {register: () => () => {}}});
    client.provide('typert', {});

    client.slots.register(
      {
        name: 'root',
        children: {
          'shell.overlay': {kind: 'list', scope: 'root'},
          'conversation.chat.commandview': {kind: 'keyed', scope: 'session'},
          'conversation.input.activity': {kind: 'list', scope: 'session'},
        },
      },
      (props: {renderSlot(name: string, owner: unknown): unknown}) =>
        props.renderSlot('shell.overlay', {})
    );

    const clientModule = await import('../harness/hosts/dsh/src/client/index.js');
    await ctx.plugin({
      name: clientModule.name,
      inject: clientModule.inject,
      apply: clientModule.apply,
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    const rendererFace = ctx.get('uiRenderer') as {
      mount(target: Element): () => void;
    };
    await act(async () => {
      unmount = rendererFace.mount(container);
      await Promise.resolve();
    });
  });

  afterEach(async () => {
    await act(async () => {
      unmount?.();
    });
    container.remove();
    await ctx.fiber.dispose();
  });

  it('leaves the official overlay empty', () => {
    expect(container.querySelector('.lcv-pet-stage')).toBeNull();
    expect(container.querySelector('.lcv-window')).toBeNull();
    expect(
      (ctx as Context & {slots: {entries(key: string): unknown[]}}).slots.entries('shell.overlay')
    ).toHaveLength(0);
  });
});
