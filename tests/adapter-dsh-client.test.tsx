// @vitest-environment jsdom
/** Focused tests for the client voice data layer, keyboard controls and composer entry. */
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {act, createElement} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {
  commandErrorText,
  commandSucceeded,
  AmphionLiveClientVoice,
  type VoiceClientSnapshot,
  type VoiceSessionState,
} from '../harness/hosts/dsh/src/client/data.js';
import type {VoiceControls} from '../harness/hosts/dsh/src/client/MicButton.js';
import {MicButton} from '../harness/hosts/dsh/src/client/MicButton.js';
import type {
  CommandEnvelope,
  RemoteStream,
  SessionsListSnapshot,
  StreamItem,
  VoiceClientDeps,
} from '../harness/hosts/dsh/src/client/contracts.js';
import type {
  AmphionLiveHistoryPage,
  AmphionLiveNoteRecord,
  AmphionLiveVoiceFrame,
  AmphionLiveVoiceView,
} from '../harness/hosts/dsh/src/voice-protocol.js';
import {en, zh} from '../harness/hosts/dsh/src/client/locales.js';
import {installPushToTalk} from '../harness/hosts/dsh/src/client/push-to-talk.js';
import {installVoiceShortcuts} from '../harness/hosts/dsh/src/client/voice-shortcuts.js';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

function viewFor(sessionId: string, lifecycle: AmphionLiveVoiceView['lifecycle']): AmphionLiveVoiceView {
  return {
    selectedSessionId: sessionId,
    activeSessionId: lifecycle === 'off' ? null : sessionId,
    voiceSessionId: lifecycle === 'off' ? null : `voice-${sessionId}`,
    lifecycle,
    status: lifecycle === 'off' ? null : {state: 'listening'},
    talkMode: 'open',
    pttKey: 'F8',
    controlGeneration: 0,
    working: false,
    caption: null,
    approval: null,
    historyFailed: false,
  };
}

function snapshotFrame(
  view: AmphionLiveVoiceView,
  records: AmphionLiveNoteRecord[] = [],
  throughSeq = -1,
  history: Partial<AmphionLiveHistoryPage> = {}
): AmphionLiveVoiceFrame {
  return {
    type: 'snapshot',
    schemaVersion: 1,
    hostEpoch: 'epoch-1',
    revision: 0,
    view,
    throughSeq,
    history: {records, throughSeq, complete: true, ...history},
  };
}

function liveFrame(view: AmphionLiveVoiceView, revision: number): AmphionLiveVoiceFrame {
  return {type: 'live', schemaVersion: 1, hostEpoch: 'epoch-1', revision, view};
}

/** Controllable stand-in for the gateway's reconnecting stream handle. */
class FakeStream {
  readonly signal = new AbortController().signal;
  restartCount = 0;
  disposed = false;
  private readonly queue: StreamItem[] = [];
  private waiter: (() => void) | null = null;

  restart(): void {
    this.restartCount += 1;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.waiter?.();
  }

  push(frame: AmphionLiveVoiceFrame): void {
    this.queue.push({value: frame, generation: 0, accept: () => undefined});
    this.waiter?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<StreamItem> {
    for (;;) {
      if (this.queue.length > 0) {
        yield this.queue.shift()!;
        continue;
      }
      if (this.disposed) return;
      await new Promise<void>(resolve => {
        this.waiter = resolve;
      });
      this.waiter = null;
      if (this.disposed) return;
    }
  }
}

function makeSessions(ids: string[], mainId: string | null, titles: Record<string, string> = {}) {
  const listeners = new Set<() => void>();
  let snapshot: SessionsListSnapshot;
  const build = () => {
    const byId: SessionsListSnapshot['byId'] = {};
    for (const id of Object.keys(titles).concat(ids)) {
      byId[id] = {retainedBy: {mainView: id === mainId ? 1 : 0}, displayTitle: titles[id]};
    }
    snapshot = {phase: 'ready', ids, byId};
  };
  build();
  return {
    list: {
      getSnapshot: () => snapshot,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    setMain(next: string | null) {
      mainId = next;
      build();
      for (const listener of [...listeners]) listener();
    },
  };
}

function makeDeps(
  ids: string[],
  mainId: string | null,
  envelopes: CommandEnvelope[] = [],
  titles: Record<string, string> = {}
) {
  const sessions = makeSessions(ids, mainId, titles);
  const streams: FakeStream[] = [];
  const watched: string[] = [];
  const executed: {sessionId: string; line: string}[] = [];
  const historyCalls: {
    sessionId: string;
    request: {beforeSeq?: number; throughSeq?: number; limit?: number};
  }[] = [];
  const carrierFailures: ((error: unknown) => void)[] = [];
  const uiWorkspace = {openSession: vi.fn()};
  const pendingHistory: AmphionLiveHistoryPage[] = [];
  const historyGate: {hold: boolean} = {hold: false};
  const held: ((envelope: {ok: true; value: AmphionLiveHistoryPage}) => void)[] = [];
  const deps: VoiceClientDeps = {
    sessions: sessions as VoiceClientDeps['sessions'],
    uiWorkspace,
    remote: {
      commands: {
        execute: async (sessionId: string, line: string) => {
          executed.push({sessionId, line});
          return envelopes.shift() ?? {ok: true, value: {result: {kind: 'success'}}};
        },
      },
      livecodeVoice: {
        input: async () => ({ok: true, value: false}),
        watch: (sessionId: string) => {
          watched.push(sessionId);
          return (async function* () {})();
        },
        history: (sessionId: string, request) => {
          historyCalls.push({sessionId, request});
          if (historyGate.hold) {
            return new Promise(resolve => held.push(resolve));
          }
          return Promise.resolve({
            ok: true,
            value: pendingHistory.shift() ?? {records: [], throughSeq: 0, complete: true},
          });
        },
      },
      $stream: options => {
        if (options.carrierFailed) carrierFailures.push(options.carrierFailed);
        const stream = new FakeStream();
        void options.open(stream.signal);
        streams.push(stream);
        return stream as unknown as RemoteStream;
      },
    },
  };
  return {
    deps,
    sessions,
    streams,
    watched,
    executed,
    historyCalls,
    carrierFailures,
    uiWorkspace,
    pendingHistory,
    historyGate,
    held,
  };
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function sessionState(voice: AmphionLiveClientVoice): VoiceSessionState | null {
  return voice.source.getSnapshot().session;
}

describe('AmphionLiveClientVoice', () => {
  it('opens one shared channel for the mainView session and reports ready state', async () => {
    const {deps, streams, watched} = makeDeps(['sa'], 'sa');
    const voice = new AmphionLiveClientVoice(deps);
    await flush();
    expect(watched).toEqual(['sa']);
    expect(streams).toHaveLength(1);
    streams[0].push(snapshotFrame(viewFor('sa', 'off')));
    await flush();
    const snapshot = voice.source.getSnapshot();
    expect(snapshot.sessionId).toBe('sa');
    expect(snapshot.session?.phase).toBe('ready');
    await voice.dispose();
  });

  it('follows a mainView session that only exists in byId, with its title', async () => {
    const {deps, watched} = makeDeps(['sa'], 'sub', [], {sub: 'Subagent session'});
    const voice = new AmphionLiveClientVoice(deps);
    await flush();
    expect(watched).toEqual(['sub']);
    const snapshot = voice.source.getSnapshot();
    expect(snapshot.sessionId).toBe('sub');
    expect(snapshot.displayTitle).toBe('Subagent session');
    await voice.dispose();
  });

  it('retires the old generation before following a new selection', async () => {
    const {deps, sessions, streams, watched} = makeDeps(['sa', 'sb'], 'sa');
    const voice = new AmphionLiveClientVoice(deps);
    await flush();
    sessions.setMain('sb');
    await flush();
    expect(watched).toEqual(['sa', 'sb']);
    expect(streams[0].disposed).toBe(true);
    expect(streams).toHaveLength(2);
    expect(voice.source.getSnapshot().sessionId).toBe('sb');
    await voice.dispose();
  });

  it('marks the channel stale on carrier failure and drops the live caption', async () => {
    const {deps, streams, carrierFailures} = makeDeps(['sa'], 'sa');
    const voice = new AmphionLiveClientVoice(deps);
    await flush();
    streams[0].push(snapshotFrame(viewFor('sa', 'on')));
    streams[0].push(
      liveFrame({...viewFor('sa', 'on'), caption: {role: 'user', text: 'stale words'}}, 1)
    );
    await flush();
    expect(voice.source.getSnapshot().session?.view?.caption?.text).toBe('stale words');
    carrierFailures[0]?.(new Error('lost'));
    await flush();
    const session = sessionState(voice);
    expect(session?.phase).toBe('stale');
    expect(session?.view?.caption).toBeNull();
    streams[0].push(liveFrame(viewFor('sa', 'on'), 2));
    await flush();
    expect(sessionState(voice)?.phase).toBe('stale');
    expect(await voice.controls.start()).toBe('voice state is not synchronized');
    streams[0].push(snapshotFrame(viewFor('sa', 'on')));
    await flush();
    expect(sessionState(voice)?.phase).toBe('ready');
    await voice.dispose();
  });

  it('restarts the carrier on a resync frame and stays stale until the snapshot', async () => {
    const {deps, streams} = makeDeps(['sa'], 'sa');
    const voice = new AmphionLiveClientVoice(deps);
    await flush();
    streams[0].push(snapshotFrame(viewFor('sa', 'off')));
    await flush();
    streams[0].push({type: 'resync', schemaVersion: 1, hostEpoch: 'epoch-1'});
    await flush();
    expect(streams[0].restartCount).toBe(1);
    expect(sessionState(voice)?.phase).toBe('stale');
    streams[0].push(snapshotFrame(viewFor('sa', 'off')));
    await flush();
    expect(sessionState(voice)?.phase).toBe('ready');
    await voice.dispose();
  });

  it('takes the pet back to its conversation when its window regains focus with voice off', async () => {
    const {deps, streams} = makeDeps(['sa'], 'sa');
    const voice = new AmphionLiveClientVoice(deps);
    await flush();
    streams[0].push(snapshotFrame(viewFor('sa', 'off')));
    await flush();
    window.dispatchEvent(new Event('focus'));
    expect(streams[0].restartCount).toBe(1);
    streams[0].push(snapshotFrame(viewFor('sa', 'on')));
    await flush();
    window.dispatchEvent(new Event('focus'));
    expect(streams[0].restartCount).toBe(1); // a running voice stays where it is
    await voice.dispose();
    window.dispatchEvent(new Event('focus'));
    expect(streams[0].restartCount).toBe(1);
  });

  it('inspects both the invocation envelope and the result kind for controls', async () => {
    const envelopes: CommandEnvelope[] = [
      {ok: false, error: {message: 'transport lost'}},
      {ok: true, value: {result: {kind: 'error', text: 'voice is on elsewhere'}}},
      {ok: true, value: {result: {kind: 'success', text: 'on'}}},
    ];
    const {deps, streams, executed} = makeDeps(['sa'], 'sa', envelopes);
    const voice = new AmphionLiveClientVoice(deps);
    await flush();
    streams[0].push(snapshotFrame(viewFor('sa', 'off')));
    await flush();
    expect(await voice.controls.start()).toBe('transport lost');
    expect(await voice.controls.start()).toBe('voice is on elsewhere');
    expect(await voice.controls.start()).toBeNull();
    expect(executed.map(call => call.line)).toEqual(['/live start', '/live start', '/live start']);
    expect(voice.source.getSnapshot().controlError).toBeNull();
    expect(commandSucceeded({ok: true, value: {result: {kind: 'success'}}})).toBe(true);
    expect(commandSucceeded({ok: true, value: {result: {kind: 'error', text: 'x'}}})).toBe(false);
    expect(commandErrorText({ok: true, value: {result: {kind: 'error', text: 'no'}}})).toBe('no');
    await voice.dispose();
  });

  it('refuses controls while the channel is stale or another command is pending', async () => {
    const {deps, streams, carrierFailures, executed} = makeDeps(['sa'], 'sa');
    const voice = new AmphionLiveClientVoice(deps);
    await flush();
    streams[0].push(snapshotFrame(viewFor('sa', 'off')));
    await flush();
    carrierFailures[0]?.(new Error('lost'));
    await flush();
    expect(await voice.controls.start()).toBe('voice state is not synchronized');
    expect(executed).toHaveLength(0);
    streams[0].push(snapshotFrame(viewFor('sa', 'off')));
    await flush();
    let release: (envelope: CommandEnvelope) => void = () => undefined;
    deps.remote.commands.execute = async (sessionId: string, line: string) => {
      executed.push({sessionId, line});
      return new Promise<CommandEnvelope>(resolve => {
        release = resolve;
      });
    };
    const first = voice.controls.start();
    await flush();
    expect(voice.source.getSnapshot().controlPending).toBe(true);
    expect(await voice.controls.start()).toBe('a voice command is already running');
    release({ok: true, value: {result: {kind: 'success'}}});
    expect(await first).toBeNull();
    await flush();
    expect(voice.source.getSnapshot().controlPending).toBe(false);
    expect(executed).toHaveLength(1);
    await voice.dispose();
  });

  it('sends explicit PTT mode commands while off and on', async () => {
    const {deps, streams, executed} = makeDeps(['sa'], 'sa');
    const voice = new AmphionLiveClientVoice(deps);
    streams[0].push(snapshotFrame(viewFor('sa', 'off')));
    await flush();
    expect(await voice.controls.setTalkMode('push')).toBeNull();
    streams[0].push(liveFrame({...viewFor('sa', 'on'), talkMode: 'push'}, 1));
    await flush();
    expect(await voice.controls.setTalkMode('open')).toBeNull();
    expect(executed.map(call => call.line)).toEqual(['/live ptt on', '/live ptt off']);
    await voice.dispose();
  });

  it('scopes run() and input mode to the session the channel actually follows', async () => {
    const {deps, streams, executed} = makeDeps(['sa'], 'sa');
    const voice = new AmphionLiveClientVoice(deps);
    await flush();
    streams[0].push(snapshotFrame(viewFor('sa', 'on')));
    await flush();
    expect(await voice.controls.run('sb', '/live start')).toBe(
      'voice controls are bound to another session'
    );
    expect(executed).toHaveLength(0);
    streams[0].push(
      liveFrame(
        {
          ...viewFor('sa', 'on'),
          activeSessionId: 'other',
          status: null,
          talkMode: 'open',
          pttKey: 'F8',
          controlGeneration: 0,
        },
        5
      )
    );
    await flush();
    expect(await voice.controls.setTalkMode('push')).toBe(
      'talk mode is only available in the session running voice'
    );
    expect(executed).toHaveLength(0);
    await voice.dispose();
  });

  it('targets stop and navigation at the owning session, not the viewed one', async () => {
    const {deps, streams, executed, uiWorkspace} = makeDeps(['sa', 'sb'], 'sb');
    const voice = new AmphionLiveClientVoice(deps);
    await flush();
    streams[0].push(
      snapshotFrame({
        ...viewFor('sb', 'on'),
        selectedSessionId: 'sb',
        activeSessionId: 'sa',
        voiceSessionId: 'voice-sa',
        status: null,
      })
    );
    await flush();
    expect(await voice.controls.stop()).toBeNull();
    expect(executed.at(-1)).toEqual({sessionId: 'sa', line: '/live stop'});
    voice.controls.returnToOwner();
    expect(uiWorkspace.openSession).toHaveBeenCalledWith('sa');
    await voice.dispose();
  });

  it('survives selection loss with only the last-owner breadcrumb retained', async () => {
    const {deps, sessions, streams} = makeDeps(['sa', 'sb'], 'sa');
    const voice = new AmphionLiveClientVoice(deps);
    await flush();
    streams[0].push(snapshotFrame(viewFor('sa', 'on')));
    await flush();
    sessions.setMain(null);
    await flush();
    const snapshot = voice.source.getSnapshot();
    expect(snapshot.session).toBeNull();
    expect(snapshot.lastOwner?.sessionId).toBe('sa');
    await voice.dispose();
  });

  it('clears control pending for the viewer even when the issuing session changed', async () => {
    const {deps, sessions, streams} = makeDeps(['sa', 'sb'], 'sa');
    const voice = new AmphionLiveClientVoice(deps);
    await flush();
    streams[0].push(snapshotFrame(viewFor('sa', 'off')));
    await flush();
    let release: (envelope: CommandEnvelope) => void = () => undefined;
    deps.remote.commands.execute = async () =>
      new Promise<CommandEnvelope>(resolve => {
        release = resolve;
      });
    const held = voice.controls.run('sa', '/live stop');
    await flush();
    expect(voice.source.getSnapshot().controlPending).toBe(true);
    sessions.setMain('sb');
    await flush();
    streams[1].push(snapshotFrame(viewFor('sb', 'off')));
    await flush();
    expect(voice.source.getSnapshot().sessionId).toBe('sb');
    release({ok: false, error: {message: 'issuer lost'}});
    expect(await held).toBe('issuer lost');
    await flush();
    const snapshot = voice.source.getSnapshot();
    expect(snapshot.controlPending).toBe(false);
    expect(snapshot.controlError).toBeNull();
    deps.remote.commands.execute = async () => ({ok: true, value: {result: {kind: 'success'}}});
    expect(await voice.controls.start()).toBeNull();
    await voice.dispose();
  });
});

describe('DSH push-to-talk keyboard', () => {
  let setup: ReturnType<typeof makeDeps>;
  let voice: AmphionLiveClientVoice;
  let uninstall: () => void;
  let now: number;

  const key = (type: 'keydown' | 'keyup', options: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent(type, {
      code: 'F8',
      key: 'F8',
      bubbles: true,
      cancelable: true,
      ...options,
    });
    (document.activeElement ?? document).dispatchEvent(event);
    return event;
  };
  const command = (gesture: string, down = setup.executed[0], generation = 0) => {
    const fields = down.line.split(' ');
    expect(fields[3]).toMatch(/^[a-zA-Z0-9-]+$/);
    return {
      sessionId: down.sessionId,
      line: ['/live', 'ptt', gesture, fields[3], fields[4], generation].join(' '),
    };
  };
  const pushView = (lifecycle: AmphionLiveVoiceView['lifecycle'] = 'on'): AmphionLiveVoiceView => ({
    ...viewFor('sa', lifecycle),
    talkMode: 'push',
  });

  beforeEach(async () => {
    now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    setup = makeDeps(['sa', 'sb'], 'sa');
    voice = new AmphionLiveClientVoice(setup.deps);
    setup.streams[0].push(snapshotFrame(pushView()));
    await flush();
    uninstall = installPushToTalk(voice, document, window);
  });

  afterEach(async () => {
    uninstall();
    await voice.dispose();
    vi.restoreAllMocks();
  });

  it.each([499, 500, 800])(
    'classifies a %sms press and suppresses repeated down',
    async duration => {
      expect(key('keydown').defaultPrevented).toBe(true);
      expect(key('keydown', {repeat: true}).defaultPrevented).toBe(true);
      expect(setup.executed).toHaveLength(1);
      expect(setup.executed[0]).toEqual(command('down'));
      expect(voice.source.getSnapshot().pushToTalkHeld).toBe(true);
      now = duration;
      key('keyup');
      await flush();
      expect(setup.executed[1]).toEqual(command(duration < 500 ? 'tap' : 'up'));
      expect(voice.source.getSnapshot().pushToTalkHeld).toBe(false);
      expect(voice.source.getSnapshot().controlPending).toBe(false);
    }
  );

  it.each(['tap', 'up', 'cancel'] as const)(
    'sends %s during off startup without waiting for down',
    async gesture => {
      setup.streams[0].push(liveFrame(pushView('off'), 1));
      await flush();
      let complete!: (result: CommandEnvelope) => void;
      setup.deps.remote.commands.execute = (sessionId, line) => {
        setup.executed.push({sessionId, line});
        return line.includes('ptt down')
          ? new Promise(resolve => {
              complete = resolve;
            })
          : Promise.resolve({ok: true, value: {result: {kind: 'success'}}});
      };
      key('keydown');
      setup.streams[0].push(liveFrame({...pushView('connecting'), controlGeneration: 1}, 3));
      await flush();
      if (gesture === 'cancel') window.dispatchEvent(new Event('blur'));
      else {
        now = gesture === 'tap' ? 100 : 500;
        key('keyup');
      }
      expect(setup.executed).toHaveLength(2);
      expect(setup.executed[1]).toEqual(command(gesture));
      complete({ok: true, value: {result: {kind: 'success'}}});
      await flush();
      setup.streams[0].push(liveFrame({...pushView(), controlGeneration: 1}, 4));
      await flush();
      expect(setup.executed).toHaveLength(2);
    }
  );

  it.each(['blur', 'hidden', 'pagehide'] as const)(
    'keeps a tapped turn listening on %s',
    async reason => {
      key('keydown');
      key('keyup');
      await flush();
      if (reason === 'blur') window.dispatchEvent(new Event('blur'));
      if (reason === 'pagehide') window.dispatchEvent(new Event('pagehide'));
      if (reason === 'hidden') {
        vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
        document.dispatchEvent(new Event('visibilitychange'));
      }
      await flush();
      expect(setup.executed).toEqual([command('down'), command('tap')]);
    }
  );

  it.each([
    'selection',
    'stale',
    'resync',
    'epoch',
    'generation',
    'voice-session',
    'mode',
    'stop',
    'dispose',
    'voice-dispose',
  ] as const)('cancels the original turn after tap on %s', async reason => {
    key('keydown');
    key('keyup');
    await flush();
    switch (reason) {
      case 'selection':
        setup.sessions.setMain('sb');
        break;
      case 'stale':
        setup.carrierFailures[0](new Error('connection lost'));
        break;
      case 'resync':
        setup.streams[0].push({type: 'resync', schemaVersion: 1, hostEpoch: 'epoch-1'});
        break;
      case 'epoch':
        setup.streams[0].push({...snapshotFrame(pushView()), hostEpoch: 'epoch-2'});
        break;
      case 'generation':
        setup.streams[0].push(liveFrame({...pushView(), controlGeneration: 2}, 1));
        break;
      case 'voice-session':
        setup.streams[0].push(liveFrame({...pushView(), voiceSessionId: 'replacement'}, 1));
        break;
      case 'mode':
        setup.streams[0].push(liveFrame({...pushView(), talkMode: 'open'}, 1));
        break;
      case 'stop':
        setup.streams[0].push(liveFrame(pushView('stopping'), 1));
        break;
      case 'dispose':
        uninstall();
        break;
      case 'voice-dispose':
        await voice.dispose();
        break;
    }
    await flush();
    expect(setup.executed).toEqual([command('down'), command('tap'), command('cancel')]);
    expect(voice.source.getSnapshot().pushToTalkHeld).toBe(false);
  });

  it.each(['open', 'connecting', 'other-session', 'stale', 'hidden'] as const)(
    'does not capture F8 when %s',
    async state => {
      const view = {...pushView()};
      if (state === 'open') view.talkMode = 'open';
      if (state === 'connecting') view.lifecycle = 'connecting';
      if (state === 'other-session') view.activeSessionId = 'sb';
      setup.streams[0].push(liveFrame(view, 1));
      await flush();
      if (state === 'stale') setup.carrierFailures[0](new Error('connection lost'));
      if (state === 'hidden') vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      expect(key('keydown').defaultPrevented).toBe(false);
      key('keyup');
      expect(setup.executed).toHaveLength(0);
    }
  );

  it('preserves ordinary space, the removed chord and IME while using the host key in editors', async () => {
    setup.streams[0].push(liveFrame({...pushView(), pttKey: 'F9'}, 1));
    await flush();
    const editor = document.createElement('textarea');
    document.body.appendChild(editor);
    editor.focus();
    try {
      for (const options of [
        {code: 'Space', key: ' '},
        {code: 'Space', key: ' ', ctrlKey: true, shiftKey: true},
        {code: 'F8', key: 'F8'},
        {code: 'F9', isComposing: true},
        {code: 'F9', repeat: true},
        {code: 'F9', ctrlKey: true},
      ])
        expect(key('keydown', options).defaultPrevented).toBe(false);
      expect(setup.executed).toHaveLength(0);
      expect(key('keydown', {code: 'F9', key: 'F9'}).defaultPrevented).toBe(true);
      key('keyup', {code: 'F9', key: 'F9'});
      expect(setup.executed).toHaveLength(2);
    } finally {
      editor.remove();
    }
  });

  it('keeps the pressed key for release when the host key changes mid-press', async () => {
    key('keydown');
    setup.streams[0].push(liveFrame({...pushView(), pttKey: 'F9'}, 1));
    await flush();
    key('keyup');
    expect(setup.executed[1]).toEqual(command('tap'));
  });

  it.each(['blur', 'pagehide', 'dispose'] as const)(
    'cancels a held press on %s without committing a tap',
    async reason => {
      key('keydown');
      if (reason === 'dispose') await voice.dispose();
      else window.dispatchEvent(new Event(reason));
      await flush();
      key('keyup');
      expect(setup.executed).toEqual([command('down'), command('cancel')]);
      expect(voice.source.getSnapshot().pushToTalkHeld).toBe(false);
    }
  );

  it('reports a failed release and attempts cancellation with the same operation', async () => {
    setup.deps.remote.commands.execute = async (sessionId, line) => {
      setup.executed.push({sessionId, line});
      return line.includes('ptt tap')
        ? {ok: false, error: {message: 'release lost'}}
        : {ok: true, value: {result: {kind: 'success'}}};
    };
    key('keydown');
    key('keyup');
    await flush();
    expect(setup.executed).toEqual([command('down'), command('tap'), command('cancel')]);
    expect(voice.source.getSnapshot().controlError).toBe('release lost');
  });

  it('cancels an ambiguous down failure and reports the error', async () => {
    setup.deps.remote.commands.execute = async (sessionId, line) => {
      setup.executed.push({sessionId, line});
      if (line.includes('ptt down')) throw new Error('reply lost');
      return {ok: true, value: {result: {kind: 'success'}}};
    };
    key('keydown');
    await flush();
    expect(setup.executed).toEqual([command('down'), command('cancel')]);
    expect(voice.source.getSnapshot().controlError).toBe('reply lost');
  });

  it('does not let an old command response clear or cancel a newer operation', async () => {
    const pending: ((result: CommandEnvelope) => void)[] = [];
    setup.deps.remote.commands.execute = (sessionId, line) => {
      setup.executed.push({sessionId, line});
      return new Promise(resolve => pending.push(resolve));
    };
    key('keydown');
    key('keyup');
    key('keydown');
    expect(setup.executed).toHaveLength(3);
    const newer = setup.executed[2];
    expect(newer.line.split(' ')[3]).not.toBe(setup.executed[0].line.split(' ')[3]);
    pending[0]({ok: false, error: {message: 'late old failure'}});
    pending[1]({ok: true, value: {result: {kind: 'success'}}});
    await flush();
    expect(voice.source.getSnapshot().pushToTalkHeld).toBe(true);
    expect(voice.source.getSnapshot().controlError).toBeNull();
    expect(setup.executed).toHaveLength(3);
    key('keyup');
    expect(setup.executed[3]).toEqual(command('tap', newer));
    const cancellation = voice.cancelPushToTalk();
    expect(setup.executed[4]).toEqual(command('cancel', newer));
    for (const resolve of pending.slice(2)) resolve({ok: true, value: {result: {kind: 'success'}}});
    await cancellation;
  });

  it('uses the current host generation for a new down after startup, retaining the old fence for its release', async () => {
    setup.streams[0].push(liveFrame({...pushView('off'), controlGeneration: 7}, 1));
    await flush();
    key('keydown');
    setup.streams[0].push(liveFrame({...pushView(), controlGeneration: 8}, 2));
    await flush();
    key('keyup');
    expect(setup.executed[1]).toEqual(command('tap', setup.executed[0], 7));
    key('keydown');
    expect(setup.executed[2]).toEqual(command('down', setup.executed[2], 8));
    key('keyup');
    expect(setup.executed[3]).toEqual(command('tap', setup.executed[2], 8));
  });

  it('clears the physical-key latch on selection loss and uses the new session only for a new down', async () => {
    key('keydown');
    setup.sessions.setMain('sb');
    setup.streams[1].push(
      snapshotFrame({...viewFor('sb', 'on'), talkMode: 'push', controlGeneration: 3})
    );
    await flush();
    expect(setup.executed[1]).toEqual(command('cancel'));
    expect(key('keydown', {repeat: true}).defaultPrevented).toBe(false);
    key('keyup');
    expect(key('keydown').defaultPrevented).toBe(true);
    expect(setup.executed[2].sessionId).toBe('sb');
    expect(setup.executed[2]).toEqual(command('down', setup.executed[2], 3));
  });
});

const t = (key: string, params?: Record<string, unknown>) => {
  let text = (en as Record<string, string>)[key] ?? key;
  if (params !== undefined) {
    for (const [name, value] of Object.entries(params)) {
      text = text.replaceAll(`{${name}}`, String(value));
    }
  }
  return text;
};

interface Rendered {
  container: HTMLDivElement;
  root: Root;
  unmount(): Promise<void>;
}

function fakeControls(overrides: Partial<VoiceControls> = {}): VoiceControls {
  return {
    start: async () => null,
    stop: async () => null,
    setTalkMode: async () => null,
    returnToOwner: () => undefined,
    ...overrides,
  };
}

function readySnapshot(
  view: AmphionLiveVoiceView | null,
  overrides: Partial<VoiceClientSnapshot> = {}
): VoiceClientSnapshot {
  return {
    sessionId: 'sa',
    displayTitle: 'Session Alpha',
    activeSessionTitle: view?.activeSessionId ?? null,
    session:
      view === null
        ? null
        : {
            sessionId: 'sa',
            phase: 'ready',
            error: null,
            hostEpoch: 'e',
            revision: 1,
            view,
          },
    lastOwner: null,
    controlPending: false,
    pushToTalkHeld: false,
    controlError: null,
    available: true,
    ...overrides,
  };
}

describe('MicButton', () => {
  async function renderMic(options: {
    snapshot: VoiceClientSnapshot;
    controls: VoiceControls;
    sessionId?: string;
  }): Promise<Rendered> {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(MicButton, {
          sessionId: options.sessionId ?? 'sa',
          useVoice: <T,>(selector: (snapshot: VoiceClientSnapshot) => T) =>
            selector(options.snapshot),
          controls: options.controls,
          t,
        })
      );
    });
    return {
      container,
      root,
      unmount: async () => {
        await act(async () => root.unmount());
        container.remove();
      },
    };
  }

  it('localizes the empty composer hint for the active voice session and restores the host hint', async () => {
    const container = document.createElement('div');
    const root = createRoot(container);
    const controls = fakeControls();
    const render = async (view: AmphionLiveVoiceView, language: 'en' | 'zh', draft = '') => {
      const dict: Record<string, string> = language === 'zh' ? zh : en;
      const native = language === 'zh' ? '发送消息' : 'Send a message';
      await act(async () => {
        root.render(
          <div data-composer-card>
            <div>
              <div data-composer-input data-placeholder={native} aria-label={native}>
                {draft}
              </div>
              {!draft && <div data-composer-placeholder>{native}</div>}
            </div>
            <MicButton
              sessionId="sa"
              useVoice={select => select(readySnapshot(view))}
              controls={controls}
              t={key => dict[key] ?? key}
            />
          </div>
        );
      });
    };
    const hint = () => container.querySelector('[data-composer-placeholder]')?.textContent;
    const editor = () => container.querySelector('[data-composer-input]')!;
    try {
      const on = viewFor('sa', 'on');
      await render(viewFor('sa', 'off'), 'zh');
      expect(hint()).toBe('发送消息');
      await render(on, 'zh');
      expect(hint()).toBe('在说话时打字或粘贴代码');
      expect(editor().getAttribute('aria-label')).toBe(hint());
      await render(on, 'zh', 'const answer = 42');
      expect(hint()).toBeUndefined();
      expect(editor().textContent).toBe('const answer = 42');
      await render(on, 'zh');
      expect(hint()).toBe('在说话时打字或粘贴代码');
      await render(on, 'en');
      expect(hint()).toBe('Type or paste code while speaking');
      expect(editor().getAttribute('aria-label')).toBe(hint());
      await render(viewFor('sb', 'on'), 'en');
      expect(hint()).toBe('Send a message');
      await render(on, 'en');
      await render(viewFor('sa', 'off'), 'en');
      expect(hint()).toBe('Send a message');
      expect(editor().getAttribute('aria-label')).toBe(hint());
    } finally {
      await act(async () => root.unmount());
    }
  });

  it('skips DOM placeholder mutation when DSH 0.3 native placeholder slot or React children are present', async () => {
    const container = document.createElement('div');
    const root = createRoot(container);
    const controls = fakeControls();
    const nativeSlot = {
      getSnapshot: () => true,
      subscribe: () => () => {},
    };
    try {
      // 1. Native conversation.input.placeholder slot active: MicButton leaves DOM untouched.
      await act(async () => {
        root.render(
          <div data-composer-card>
            <div>
              <div data-composer-input data-placeholder="Send a message" aria-label="Send a message" />
              <div data-composer-placeholder>
                <span data-slot="conversation.input.placeholder">Slot managed</span>
              </div>
            </div>
            <MicButton
              sessionId="sa"
              nativePlaceholderSlot={nativeSlot}
              useVoice={select => select(readySnapshot(viewFor('sa', 'on')))}
              controls={controls}
              t={key => en[key as keyof typeof en] ?? key}
            />
          </div>
        );
      });
      const slotSpan = container.querySelector('[data-slot="conversation.input.placeholder"]');
      expect(slotSpan?.textContent).toBe('Slot managed');

      // 2. Even in fallback mode, never wipe element children inside [data-composer-placeholder].
      await act(async () => {
        root.render(
          <div data-composer-card>
            <div>
              <div data-composer-input data-placeholder="Send a message" aria-label="Send a message" />
              <div data-composer-placeholder>
                <span data-slot="conversation.input.placeholder">Slot managed</span>
              </div>
            </div>
            <MicButton
              sessionId="sa"
              useVoice={select => select(readySnapshot(viewFor('sa', 'on')))}
              controls={controls}
              t={key => en[key as keyof typeof en] ?? key}
            />
          </div>
        );
      });
      expect(
        container.querySelector('[data-slot="conversation.input.placeholder"]')?.textContent
      ).toBe('Slot managed');
    } finally {
      await act(async () => root.unmount());
    }
  });

  it.each(['open', 'push'] as const)(
    'stops voice on a tap in %s mode, never turning push-to-talk on, and shares the host key',
    async talkMode => {
      const setTalkMode = vi.fn(async () => null);
      const stop = vi.fn(async () => null);
      const {container, unmount} = await renderMic({
        snapshot: readySnapshot({...viewFor('sa', 'on'), talkMode, pttKey: 'F10'}),
        controls: fakeControls({setTalkMode, stop}),
      });
      const button = container.querySelector<HTMLButtonElement>('.amphionlive-mic')!;
      expect(button.getAttribute('aria-label')).toBe(en['mic.stop']);
      if (talkMode === 'push') expect(button.title).toContain(t('ptt.hint', {key: 'F10'}));
      expect(button.querySelector('line')).toBeNull();
      await act(async () => button.click());
      expect(stop).toHaveBeenCalledTimes(1);
      expect(setTalkMode).not.toHaveBeenCalled();
      await unmount();
    }
  );

  it('starts voice on a tap with an open microphone, leaving push-to-talk first', async () => {
    const calls: string[] = [];
    const controls = fakeControls({
      setTalkMode: async mode => {
        calls.push(`mode ${mode}`);
        return null;
      },
      start: async () => {
        calls.push('start');
        return null;
      },
    });
    for (const talkMode of ['open', 'push'] as const) {
      calls.length = 0;
      const {container, unmount} = await renderMic({
        snapshot: readySnapshot({...viewFor('sa', 'off'), talkMode}),
        controls,
      });
      const button = container.querySelector<HTMLButtonElement>('.amphionlive-mic')!;
      expect(button.getAttribute('aria-label')).toBe(en['mic.start']);
      await act(async () => button.click());
      expect(calls).toEqual(talkMode === 'push' ? ['mode open', 'start'] : ['start']);
      await unmount();
    }
  });

  it('stays retryable after a failed command instead of dead-ending', async () => {
    const base = readySnapshot(viewFor('sa', 'off'));
    const calls: string[] = [];
    let fail = true;
    const controls = fakeControls({
      start: async () => {
        calls.push('start');
        return fail ? 'start failed' : null;
      },
    });
    const {container, unmount} = await renderMic({snapshot: base, controls});
    const button = container.querySelector<HTMLButtonElement>('.amphionlive-mic')!;
    await act(async () => button.click());
    expect(button.getAttribute('aria-label')).toBe(`${en['mic.error']}: start failed`);
    expect(button.disabled).toBe(false);
    fail = false;
    await act(async () => button.click());
    expect(calls).toEqual(['start', 'start']);
    expect(button.getAttribute('aria-label')).toBe(en['mic.start']);
    await unmount();
  });

  it('keeps a slow connection cancellable while its start is still running', async () => {
    const base = readySnapshot(viewFor('sa', 'connecting'));
    const stop = vi.fn(async () => null);
    const {container, unmount} = await renderMic({
      snapshot: {...base, controlPending: true},
      controls: fakeControls({stop}),
    });
    const button = container.querySelector<HTMLButtonElement>('.amphionlive-mic')!;
    expect(button.getAttribute('aria-label')).toBe(en['mic.cancelStart']);
    expect(button.disabled).toBe(false);
    await act(async () => button.click());
    expect(stop).toHaveBeenCalledTimes(1);
    await unmount();
  });

  it('is disabled while the voice state is unknown', async () => {
    const base = readySnapshot(viewFor('sa', 'off'));
    const snapshot: VoiceClientSnapshot = {
      ...base,
      session: {...base.session!, phase: 'loading'},
    };
    const {container, unmount} = await renderMic({snapshot, controls: fakeControls()});
    const button = container.querySelector<HTMLButtonElement>('.amphionlive-mic')!;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-label')).toBe(en['mic.syncing']);
    await unmount();
  });
});

describe('DSH voice shortcuts', () => {
  const voiceWith = (view: object | null, sessionId = 'sa') => {
    const setMuted = vi.fn(async () => null);
    const stop = vi.fn();
    const voice = {
      source: {
        getSnapshot: () => ({sessionId, session: view === null ? null : {view, phase: 'ready'}}),
      },
      controls: {setMuted, stop},
    };
    return {voice: voice as never, setMuted, stop};
  };
  const press = (init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', {
      code: 'KeyM',
      ctrlKey: true,
      shiftKey: true,
      cancelable: true,
      ...init,
    });
    document.dispatchEvent(event);
    return event;
  };

  it.each(['connecting', 'on'])('hangs up once on Ctrl+C while %s', lifecycle => {
    const {voice, stop} = voiceWith({lifecycle, activeSessionId: 'sa'});
    const uninstall = installVoiceShortcuts(voice, document);
    try {
      const chord = {key: 'c', code: 'KeyC', shiftKey: false};
      expect(press({...chord, ctrlKey: false}).defaultPrevented).toBe(false);
      expect(press({...chord, shiftKey: true}).defaultPrevented).toBe(false);
      expect(press(chord).defaultPrevented).toBe(true);
      press({...chord, repeat: true});
      expect(stop).toHaveBeenCalledOnce();
    } finally {
      uninstall();
    }
    expect(press({key: 'c', code: 'KeyC', shiftKey: false}).defaultPrevented).toBe(false);
  });

  it("leaves Ctrl+C to DSH's Copy while text is selected, in the page or in a field", () => {
    const {voice, stop} = voiceWith({lifecycle: 'on', activeSessionId: 'sa'});
    const uninstall = installVoiceShortcuts(voice, document);
    const chord = {key: 'c', code: 'KeyC', shiftKey: false};
    const field = document.createElement('textarea');
    const text = document.createElement('p');
    document.body.append(field, text);
    try {
      field.value = 'copy me';
      field.focus();
      field.setSelectionRange(0, 4);
      expect(press(chord).defaultPrevented).toBe(false);
      field.blur();
      text.textContent = 'a reply';
      document.getSelection()?.selectAllChildren(text);
      expect(press(chord).defaultPrevented).toBe(false);
      expect(stop).not.toHaveBeenCalled();
      document.getSelection()?.removeAllRanges();
      expect(press(chord).defaultPrevented).toBe(true);
      expect(stop).toHaveBeenCalledOnce();
    } finally {
      uninstall();
      field.remove();
      text.remove();
    }
  });

  it.each([
    {lifecycle: 'off', activeSessionId: null},
    {lifecycle: 'on', activeSessionId: 'sb'},
  ])('leaves Ctrl+C to the host for %o', view => {
    const {voice, stop} = voiceWith(view);
    const uninstall = installVoiceShortcuts(voice, document);
    try {
      expect(press({key: 'c', code: 'KeyC', shiftKey: false}).defaultPrevented).toBe(false);
      expect(stop).not.toHaveBeenCalled();
    } finally {
      uninstall();
    }
  });

  it('toggles mute with Ctrl+Shift+M while voice is on in this conversation, as in Pi', () => {
    const on = {lifecycle: 'on', activeSessionId: 'sa', status: {state: 'listening'}};
    const {voice, setMuted} = voiceWith(on);
    const uninstall = installVoiceShortcuts(voice, document);
    expect(press().defaultPrevented).toBe(true);
    expect(setMuted).toHaveBeenCalledWith(true);
    uninstall();
    const muted = voiceWith({...on, status: {state: 'listening', muted: true}});
    const again = installVoiceShortcuts(muted.voice, document);
    press();
    expect(muted.setMuted).toHaveBeenCalledWith(false);
    again();
  });

  it('leaves the keys alone without voice here or with other modifiers', () => {
    const cases = [
      voiceWith({lifecycle: 'off', activeSessionId: null, status: null}),
      voiceWith({lifecycle: 'on', activeSessionId: 'sb', status: {state: 'listening'}}),
    ];
    for (const {voice, setMuted} of cases) {
      const uninstall = installVoiceShortcuts(voice, document);
      expect(press().defaultPrevented).toBe(false);
      expect(setMuted).not.toHaveBeenCalled();
      uninstall();
    }
    const {voice, setMuted} = voiceWith({lifecycle: 'on', activeSessionId: 'sa', status: {}});
    const uninstall = installVoiceShortcuts(voice, document);
    press({metaKey: true});
    press({shiftKey: false});
    expect(setMuted).not.toHaveBeenCalled();
    uninstall();
  });
});
