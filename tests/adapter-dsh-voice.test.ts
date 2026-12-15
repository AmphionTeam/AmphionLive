/** Focused tests for the livecodeVoice host runtime and the cold history fold. */
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Context} from '@deepseek-ai/cordis';
import {
  encodeAmphionLiveNote,
  exchangeNote,
  noticeNote,
  statusNote,
  transcriptNote,
  type DshAnyEvent,
} from '@amphionlive/host-dsh';
import {foldAmphionLiveHistory} from '../harness/hosts/dsh/src/voice-history.js';
import {AmphionLiveVoiceRuntime, pttKeyFromEnv} from '../harness/hosts/dsh/src/voice-runtime.js';
import {AmphionLiveVoiceService} from '../harness/hosts/dsh/src/voice-service.js';
import {
  amphionLiveVoiceClientContribution,
  parseAmphionLiveNote,
  type AmphionLiveVoiceFrame,
} from '../harness/hosts/dsh/src/voice-protocol.js';

class FakeSession {
  readonly events: DshAnyEvent[] = [];
  constructor(readonly id: string) {}
  snapshotEvents(): readonly DshAnyEvent[] {
    return this.events;
  }
}

let nextSeq = 1;
beforeEach(() => {
  nextSeq = 1;
  vi.stubEnv('AMPHIONLIVE_PTT_KEY', 'F8');
});
afterEach(() => vi.unstubAllEnvs());
function event(type: string, data: object): DshAnyEvent {
  return {seq: nextSeq++, ts: nextSeq * 1000, type, data} as DshAnyEvent;
}

function liveNote(id: string, text: string, kind = 'success'): [DshAnyEvent, DshAnyEvent] {
  return [
    event('command/run', {commandId: id, name: 'live-note', source: {kind: 'plugin'}}),
    event('command/done', {commandId: id, kind, text}),
  ];
}

async function nextFrame(iterator: AsyncIterator<AmphionLiveVoiceFrame>): Promise<AmphionLiveVoiceFrame> {
  const result = await iterator.next();
  if (result.done) throw new Error('stream ended');
  return result.value;
}

describe('foldAmphionLiveHistory', () => {
  it('reports throughSeq -1 for empty history instead of a fabricated watermark', () => {
    expect(foldAmphionLiveHistory([], {limit: 50})).toEqual({
      records: [],
      throughSeq: -1,
      complete: true,
    });
  });

  it('pairs live-note run/done by commandId and keeps successful results only', () => {
    const events: DshAnyEvent[] = [
      ...liveNote('a', encodeAmphionLiveNote(exchangeNote([{role: 'user', text: 'hi'}]))),
      event('command/run', {commandId: 'b', name: 'other', source: {kind: 'user'}}),
      event('command/done', {commandId: 'b', kind: 'success', text: 'unrelated'}),
      ...liveNote('c', encodeAmphionLiveNote(noticeNote('warn', 'warning'))),
    ];
    const page = foldAmphionLiveHistory(events, {limit: 50});
    expect(page.records.map(record => record.seq)).toEqual([2, 6]);
    expect(page.records[0].note?.kind).toBe('exchange');
    expect(page.records[1].note?.kind).toBe('notice');
    expect(page.throughSeq).toBe(6);
    expect(page.complete).toBe(true);
  });

  it('ignores orphan done events and non-live-note results', () => {
    const events: DshAnyEvent[] = [
      event('command/done', {
        commandId: 'orphan',
        kind: 'success',
        text: encodeAmphionLiveNote(noticeNote('x', 'info')),
      }),
      event('command/run', {commandId: 'p', name: 'prompt'}),
      event('command/done', {
        commandId: 'p',
        kind: 'success',
        text: encodeAmphionLiveNote(noticeNote('y', 'info')),
      }),
    ];
    const page = foldAmphionLiveHistory(events, {limit: 50});
    expect(page.records).toHaveLength(0);
    expect(page.complete).toBe(true);
  });

  it('marks failed publishes with a typed warning and unparseable payloads unreadable', () => {
    const events: DshAnyEvent[] = [
      ...liveNote('a', 'garbage', 'error'),
      ...liveNote('b', 'not a note at all'),
    ];
    const page = foldAmphionLiveHistory(events, {limit: 50});
    expect(page.records.map(record => record.warning)).toEqual(['failed', 'unreadable']);
    expect(page.records.map(record => record.seq)).toEqual([2, 4]);
  });

  it('excludes status and transcript records from display and paging counts', () => {
    const events: DshAnyEvent[] = [
      ...liveNote('a', encodeAmphionLiveNote(statusNote({state: 'listening'}))),
      ...liveNote(
        'b',
        encodeAmphionLiveNote(transcriptNote([{role: 'user', text: 'x', timestamp: 0}]))
      ),
      ...liveNote('c', encodeAmphionLiveNote(exchangeNote([{role: 'assistant', text: 'ok'}]))),
    ];
    const page = foldAmphionLiveHistory(events, {limit: 50});
    expect(page.records.map(record => record.seq)).toEqual([6]);
  });

  it('keeps the watermark stable instead of adopting the last record seq', () => {
    const events: DshAnyEvent[] = [
      ...liveNote('a', encodeAmphionLiveNote(noticeNote('one', 'info'))),
      event('user/message', {text: 'later'}),
      event('assistant/message', {text: 'later reply'}),
    ];
    const page = foldAmphionLiveHistory(events, {limit: 50});
    expect(page.throughSeq).toBe(4);
    expect(page.records.map(record => record.seq)).toEqual([2]);
  });

  it('honors an explicit watermark cut and produces a progressing page cursor', () => {
    const events: DshAnyEvent[] = [];
    for (let index = 0; index < 6; index++) {
      events.push(...liveNote(`n${index}`, encodeAmphionLiveNote(noticeNote(`n${index}`, 'info'))));
    }
    const first = foldAmphionLiveHistory(events, {limit: 4});
    expect(first.records.map(record => record.seq)).toEqual([6, 8, 10, 12]);
    expect(first.complete).toBe(false);
    expect(first.beforeSeq).toBe(6);
    const second = foldAmphionLiveHistory(events, {limit: 4, beforeSeq: first.beforeSeq});
    expect(second.records.map(record => record.seq)).toEqual([2, 4]);
    expect(second.complete).toBe(true);
    expect(second.throughSeq).toBe(first.throughSeq);
  });

  it('clamps the requested limit to the documented bounds', () => {
    const events: DshAnyEvent[] = liveNote('a', encodeAmphionLiveNote(noticeNote('x', 'info')));
    expect(foldAmphionLiveHistory(events, {limit: 0}).records).toHaveLength(1);
    const many: DshAnyEvent[] = [];
    for (let index = 0; index < 150; index++) {
      many.push(...liveNote(`m${index}`, encodeAmphionLiveNote(noticeNote('x', 'info'))));
    }
    expect(foldAmphionLiveHistory(many, {limit: 500}).records).toHaveLength(100);
  });

  it('replaces an oversized record with a typed warning carrying its seq, never truncating', () => {
    const huge = encodeAmphionLiveNote(exchangeNote([{role: 'user', text: 'x'.repeat(200 * 1024)}]));
    const events: DshAnyEvent[] = liveNote('big', huge);
    const page = foldAmphionLiveHistory(events, {limit: 50});
    expect(page.records).toHaveLength(1);
    expect(page.records[0].warning).toBe('oversize');
    expect(page.records[0].seq).toBe(2);
    expect(page.records[0].bytes).toBeGreaterThan(64 * 1024);
    expect(page.records[0].note).toBeUndefined();
  });

  it('folds legacy events only through their accepted forms', () => {
    const events: DshAnyEvent[] = [
      event('plugin:livecode/exchange', {lines: [{role: 'user', text: 'legacy'}]}),
      Object.assign(event('livecode/notice', {message: 'old', level: 'info'}), {ignorable: true}),
      Object.assign(
        event('plugin:livecode', {
          kind: 'mark',
          data: {kind: 'ended', at: 1, exchanges: 0, durationMs: 0},
        }),
        {ignorable: true}
      ),
      event('livecode/exchange', {lines: [{role: 'user', text: 'non-ignorable'}]}),
      event('livecode/status', {state: 'listening'}),
    ];
    const page = foldAmphionLiveHistory(events, {limit: 50});
    expect(page.records.map(record => record.note?.kind)).toEqual(['exchange', 'notice', 'mark']);
    expect(page.records.map(record => record.commandId)).toEqual([
      'legacy-1',
      'legacy-2',
      'legacy-3',
    ]);
  });
});

describe('AmphionLiveVoiceRuntime', () => {
  it('opens a truthful off snapshot: lifecycle off, watermark -1, no invented state', async () => {
    const ctx = new Context();
    const runtime = new AmphionLiveVoiceRuntime(ctx);
    const session = new FakeSession('s1');
    const iterator = runtime
      .watch(session as never, new AbortController().signal)
      [Symbol.asyncIterator]();
    const frame = await nextFrame(iterator);
    expect(frame.type).toBe('snapshot');
    if (frame.type === 'snapshot') {
      expect(frame.view.lifecycle).toBe('off');
      expect(frame.view.selectedSessionId).toBe('s1');
      expect(frame.view).not.toHaveProperty('muted');
      expect(frame.view).toMatchObject({talkMode: 'open', pttKey: 'F8', controlGeneration: 0});
      expect(frame.throughSeq).toBe(-1);
      expect(frame.history.complete).toBe(true);
    }
    runtime.dispose();
  });

  it.each(['F1', 'F8', 'F12'])('publishes validated key %s from host configuration', async key => {
    vi.stubEnv('AMPHIONLIVE_PTT_KEY', key);
    const runtime = new AmphionLiveVoiceRuntime(new Context());
    try {
      const iterator = runtime
        .watch(new FakeSession('s1') as never, new AbortController().signal)
        [Symbol.asyncIterator]();
      const frame = await nextFrame(iterator);
      expect(frame).toMatchObject({view: {pttKey: key}});
    } finally {
      runtime.dispose();
    }
  });

  it.each([
    ['f9', 'F9'],
    [' F8', 'F8'],
    ['F12 ', 'F12'],
  ])('normalizes AMPHIONLIVE_PTT_KEY %j to %s', (value, key) => {
    expect(pttKeyFromEnv(value)).toBe(key);
  });

  it.each(['', 'F0', 'F13', 'Ctrl+Space', 'Space'])(
    'keeps F8 with a warning for unsupported AMPHIONLIVE_PTT_KEY %j',
    value => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        expect(pttKeyFromEnv(value)).toBe('F8');
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('AMPHIONLIVE_PTT_KEY'));
      } finally {
        warn.mockRestore();
      }
    }
  );

  it('defaults to F8 and resets talk mode and generation for a fresh runtime', async () => {
    vi.stubEnv('AMPHIONLIVE_PTT_KEY', undefined);
    const first = new AmphionLiveVoiceRuntime(new Context());
    first.setTalkMode('push');
    first.invalidateControls();
    const second = new AmphionLiveVoiceRuntime(new Context());
    try {
      const iterator = second
        .watch(new FakeSession('s1') as never, new AbortController().signal)
        [Symbol.asyncIterator]();
      const frame = await nextFrame(iterator);
      expect(frame).toMatchObject({view: {talkMode: 'open', pttKey: 'F8', controlGeneration: 0}});
      expect(second.hostEpoch).not.toBe(first.hostEpoch);
    } finally {
      first.dispose();
      second.dispose();
    }
  });

  it('publishes settings and control invalidation while off and retains them across voice sessions', async () => {
    const runtime = new AmphionLiveVoiceRuntime(new Context());
    const iterator = runtime
      .watch(new FakeSession('s1') as never, new AbortController().signal)
      [Symbol.asyncIterator]();
    try {
      await nextFrame(iterator);
      runtime.setTalkMode('push');
      expect(runtime.invalidateControls()).toBe(1);
      expect(await nextFrame(iterator)).toMatchObject({
        type: 'live',
        view: {lifecycle: 'off', talkMode: 'push', controlGeneration: 1},
      });
      const oldVoice = runtime.begin('s1');
      runtime.live(oldVoice);
      runtime.setStatus(oldVoice, {state: 'listening', talk: 'turn'});
      expect(await nextFrame(iterator)).toMatchObject({view: {status: {talk: 'turn'}}});
      runtime.end(oldVoice);
      const current = runtime.begin('s1');
      runtime.live(current);
      runtime.setStatus(current, {state: 'listening', talk: 'idle'});
      runtime.setStatus(oldVoice, {state: 'hearing', talk: 'held'});
      runtime.end(oldVoice);
      expect(await nextFrame(iterator)).toMatchObject({
        view: {
          voiceSessionId: current,
          lifecycle: 'on',
          talkMode: 'push',
          controlGeneration: 3,
          status: {state: 'listening', talk: 'idle'},
        },
      });
    } finally {
      runtime.dispose();
    }
  });

  it('publishes confirmed lifecycle transitions with one shared revision counter', async () => {
    const ctx = new Context();
    const runtime = new AmphionLiveVoiceRuntime(ctx);
    const session = new FakeSession('s1');
    const signal = new AbortController();
    const iteratorA = runtime.watch(session as never, signal.signal)[Symbol.asyncIterator]();
    const iteratorB = runtime.watch(session as never, signal.signal)[Symbol.asyncIterator]();
    const snapA = await nextFrame(iteratorA);
    const snapB = await nextFrame(iteratorB);
    expect(snapA.type).toBe('snapshot');
    expect(snapB.type).toBe('snapshot');
    if (snapA.type !== 'snapshot' || snapB.type !== 'snapshot') throw new Error('unreachable');
    expect(snapA.revision).toBe(snapB.revision);
    const voiceId = runtime.begin('s1');
    const liveA = await nextFrame(iteratorA);
    const liveB = await nextFrame(iteratorB);
    expect(liveA.type).toBe('live');
    expect(liveB.type).toBe('live');
    if (liveA.type === 'live') {
      expect(liveA.view.lifecycle).toBe('connecting');
      expect(liveA.revision).toBe(snapA.revision + 1);
    }
    runtime.live(voiceId);
    const onA = await nextFrame(iteratorA);
    if (onA.type === 'live') expect(onA.view.lifecycle).toBe('on');
    runtime.dispose();
  });

  it('delivers note frames only to watchers of the emitting session', async () => {
    const ctx = new Context();
    const runtime = new AmphionLiveVoiceRuntime(ctx);
    const sessionA = new FakeSession('sa');
    const sessionB = new FakeSession('sb');
    const signalA = new AbortController();
    const signalB = new AbortController();
    const itA = runtime.watch(sessionA as never, signalA.signal)[Symbol.asyncIterator]();
    const itB = runtime.watch(sessionB as never, signalB.signal)[Symbol.asyncIterator]();
    expect((await nextFrame(itA)).type).toBe('snapshot');
    expect((await nextFrame(itB)).type).toBe('snapshot');
    ctx.emit(
      'session/event',
      sessionA as never,
      event('command/run', {commandId: 'c1', name: 'live-note'})
    );
    ctx.emit(
      'session/event',
      sessionA as never,
      event('command/done', {
        commandId: 'c1',
        kind: 'success',
        text: encodeAmphionLiveNote(noticeNote('hi', 'info')),
      })
    );
    const note = await nextFrame(itA);
    expect(note.type).toBe('note');
    const contested = await Promise.race([
      itB.next().then(result => result.value as AmphionLiveVoiceFrame | 'done'),
      new Promise<'none'>(resolve => setTimeout(() => resolve('none'), 50)),
    ]);
    expect(contested).toBe('none');
    signalA.abort();
    signalB.abort();
    runtime.dispose();
  });

  it('scopes the private face to the owning session only', async () => {
    const ctx = new Context();
    const runtime = new AmphionLiveVoiceRuntime(ctx);
    const sessionA = new FakeSession('sa');
    const sessionB = new FakeSession('sb');
    const signal = new AbortController();
    const itB = runtime.watch(sessionB as never, signal.signal)[Symbol.asyncIterator]();
    await nextFrame(itB);
    const voiceId = runtime.begin('sa');
    runtime.live(voiceId);
    runtime.setCaption(voiceId, {role: 'user', text: 'private caption'});
    runtime.setStatus(voiceId, {state: 'hearing', talk: 'held'});
    const live = await nextFrame(itB);
    expect(live.type).toBe('live');
    if (live.type === 'live') {
      expect(live.view.lifecycle).toBe('on');
      expect(live.view.caption).toBeNull();
      expect(live.view).not.toHaveProperty('muted');
      expect(live.view.status).toBeNull();
      expect(live.view.activeSessionId).toBe('sa');
    }
    const itA = runtime.watch(sessionA as never, signal.signal)[Symbol.asyncIterator]();
    const snapA = await nextFrame(itA);
    if (snapA.type === 'snapshot') {
      expect(snapA.view.caption?.text).toBe('private caption');
      expect(snapA.view.status?.talk).toBe('held');
      expect(snapA.view).not.toHaveProperty('muted');
      expect(snapA.view.status?.state).toBe('hearing');
    }
    signal.abort();
    runtime.dispose();
  });

  it('resyncs a slow watcher instead of silently dropping durable records', async () => {
    const ctx = new Context();
    const runtime = new AmphionLiveVoiceRuntime(ctx);
    const session = new FakeSession('s1');
    const signal = new AbortController();
    const iterator = runtime.watch(session as never, signal.signal)[Symbol.asyncIterator]();
    await nextFrame(iterator);
    for (let index = 0; index < 130; index++) {
      const id = `flood-${index}`;
      ctx.emit(
        'session/event',
        session as never,
        event('command/run', {commandId: id, name: 'live-note'})
      );
      ctx.emit(
        'session/event',
        session as never,
        event('command/done', {
          commandId: id,
          kind: 'success',
          text: encodeAmphionLiveNote(noticeNote('flood', 'info')),
        })
      );
    }
    const drained: AmphionLiveVoiceFrame[] = [];
    for (let index = 0; index < 140 && drained.at(-1)?.type !== 'resync'; index++) {
      const pending = await Promise.race([
        iterator.next(),
        new Promise<null>(resolve => setTimeout(() => resolve(null), 20)),
      ]);
      if (pending === null) break;
      if (pending.done) break;
      drained.push(pending.value);
    }
    expect(drained.some(frame => frame.type === 'resync')).toBe(true);
    expect(drained.filter(frame => frame.type === 'note').length).toBeLessThanOrEqual(128);
    signal.abort();
    runtime.dispose();
  });

  it('keeps a fast consumer on the live note path with no resync beyond 256 notes', async () => {
    const ctx = new Context();
    const runtime = new AmphionLiveVoiceRuntime(ctx);
    const session = new FakeSession('s1');
    const signal = new AbortController();
    const iterator = runtime.watch(session as never, signal.signal)[Symbol.asyncIterator]();
    await nextFrame(iterator);
    let notes = 0;
    let resyncs = 0;
    for (let index = 0; index < 300; index++) {
      const id = `fast-${index}`;
      ctx.emit(
        'session/event',
        session as never,
        event('command/run', {commandId: id, name: 'live-note'})
      );
      ctx.emit(
        'session/event',
        session as never,
        event('command/done', {
          commandId: id,
          kind: 'success',
          text: encodeAmphionLiveNote(noticeNote('fast', 'info')),
        })
      );
      const frame = await nextFrame(iterator);
      if (frame.type === 'note') notes += 1;
      if (frame.type === 'resync') resyncs += 1;
    }
    expect(notes).toBe(300);
    expect(resyncs).toBe(0);
    signal.abort();
    runtime.dispose();
  });

  it('publishes exactly one bounded resync for a stalled consumer, then stays quiet', async () => {
    const ctx = new Context();
    const runtime = new AmphionLiveVoiceRuntime(ctx);
    const session = new FakeSession('s1');
    const signal = new AbortController();
    const iterator = runtime.watch(session as never, signal.signal)[Symbol.asyncIterator]();
    await nextFrame(iterator);
    for (let index = 0; index < 200; index++) {
      const id = `stall-${index}`;
      ctx.emit(
        'session/event',
        session as never,
        event('command/run', {commandId: id, name: 'live-note'})
      );
      ctx.emit(
        'session/event',
        session as never,
        event('command/done', {
          commandId: id,
          kind: 'success',
          text: encodeAmphionLiveNote(noticeNote('stall', 'info')),
        })
      );
    }
    const drained: AmphionLiveVoiceFrame[] = [];
    for (let index = 0; index < 140; index++) {
      const pending = await Promise.race([
        iterator.next(),
        new Promise<null>(resolve => setTimeout(() => resolve(null), 20)),
      ]);
      if (pending === null || pending.done) break;
      drained.push(pending.value);
    }
    expect(drained.filter(frame => frame.type === 'resync')).toHaveLength(1);
    expect(drained.filter(frame => frame.type === 'note').length).toBeLessThanOrEqual(128);
    signal.abort();
    runtime.dispose();
  });

  it('counts the live note queue in exact UTF8 bytes for CJK and emoji payloads', async () => {
    const ctx = new Context();
    const runtime = new AmphionLiveVoiceRuntime(ctx);
    const session = new FakeSession('s1');
    const signal = new AbortController();
    const iterator = runtime.watch(session as never, signal.signal)[Symbol.asyncIterator]();
    await nextFrame(iterator);
    const heavy = encodeAmphionLiveNote(exchangeNote([{role: 'user', text: '漢字🚀'.repeat(4000)}]));
    let resyncs = 0;
    for (let index = 0; index < 20; index++) {
      const id = `cjk-${index}`;
      ctx.emit(
        'session/event',
        session as never,
        event('command/run', {commandId: id, name: 'live-note'})
      );
      ctx.emit(
        'session/event',
        session as never,
        event('command/done', {commandId: id, kind: 'success', text: heavy})
      );
    }
    const drained: AmphionLiveVoiceFrame[] = [];
    for (let index = 0; index < 40; index++) {
      const pending = await Promise.race([
        iterator.next(),
        new Promise<null>(resolve => setTimeout(() => resolve(null), 20)),
      ]);
      if (pending === null || pending.done) break;
      drained.push(pending.value);
    }
    resyncs = drained.filter(frame => frame.type === 'resync').length;
    expect(resyncs).toBe(1);
    expect(drained.filter(frame => frame.type === 'note').length).toBeLessThanOrEqual(13);
    signal.abort();
    runtime.dispose();
  });

  it('emits the oversize warning placeholder for an over-budget live note', async () => {
    const ctx = new Context();
    const runtime = new AmphionLiveVoiceRuntime(ctx);
    const session = new FakeSession('s1');
    const signal = new AbortController();
    const iterator = runtime.watch(session as never, signal.signal)[Symbol.asyncIterator]();
    await nextFrame(iterator);
    ctx.emit(
      'session/event',
      session as never,
      event('command/run', {commandId: 'big', name: 'live-note'})
    );
    ctx.emit(
      'session/event',
      session as never,
      event('command/done', {
        commandId: 'big',
        kind: 'success',
        text: encodeAmphionLiveNote(exchangeNote([{role: 'user', text: 'x'.repeat(200 * 1024)}])),
      })
    );
    const frame = await nextFrame(iterator);
    expect(frame.type).toBe('note');
    if (frame.type === 'note') {
      expect(frame.record.warning).toBe('oversize');
      expect(frame.record.note).toBeUndefined();
      expect(frame.record.bytes).toBeGreaterThan(64 * 1024);
    }
    signal.abort();
    runtime.dispose();
  });

  it('delivers a live-note record whose run predates the watch open', async () => {
    const ctx = new Context();
    const runtime = new AmphionLiveVoiceRuntime(ctx);
    const session = new FakeSession('s1');
    session.events.push(
      event('command/run', {commandId: 'seeded', name: 'live-note'}),
      event('command/run', {commandId: 'other-cmd', name: 'other'}),
      event('command/run', {commandId: 'settled', name: 'live-note'}),
      event('command/done', {
        commandId: 'settled',
        kind: 'success',
        text: encodeAmphionLiveNote(noticeNote('old', 'info')),
      })
    );
    const signal = new AbortController();
    const iterator = runtime.watch(session as never, signal.signal)[Symbol.asyncIterator]();
    await nextFrame(iterator);
    ctx.emit(
      'session/event',
      session as never,
      event('command/done', {
        commandId: 'seeded',
        kind: 'success',
        text: encodeAmphionLiveNote(noticeNote('arrived', 'info')),
      })
    );
    const frame = await nextFrame(iterator);
    expect(frame.type).toBe('note');
    if (frame.type === 'note') expect(frame.record.commandId).toBe('seeded');
    ctx.emit(
      'session/event',
      session as never,
      event('command/done', {
        commandId: 'other-cmd',
        kind: 'success',
        text: encodeAmphionLiveNote(noticeNote('imposter', 'info')),
      })
    );
    const contested = await Promise.race([
      iterator.next().then(result => result.value as AmphionLiveVoiceFrame | 'done'),
      new Promise<'none'>(resolve => setTimeout(() => resolve('none'), 30)),
    ]);
    expect(contested).toBe('none');
    signal.abort();
    runtime.dispose();
  });

  it('reports an explicit ended status after stop while preserving a failure flag', async () => {
    const ctx = new Context();
    const runtime = new AmphionLiveVoiceRuntime(ctx);
    const session = new FakeSession('s1');
    const signal = new AbortController();
    const iterator = runtime.watch(session as never, signal.signal)[Symbol.asyncIterator]();
    await nextFrame(iterator);
    const voiceId = runtime.begin('s1');
    await nextFrame(iterator);
    runtime.live(voiceId);
    runtime.setHistoryFailed(voiceId);
    runtime.stopping(voiceId);
    runtime.end(voiceId);
    const live = await nextFrame(iterator);
    expect(live.type).toBe('live');
    if (live.type === 'live') {
      expect(live.view.lifecycle).toBe('off');
      expect(live.view.status?.state).toBe('ended');
      expect(live.view.caption).toBeNull();
      expect(live.view.historyFailed).toBe(true);
      expect(live.view).not.toHaveProperty('muted');
    }
    signal.abort();
    runtime.dispose();
  });

  it('keeps an unavailable reason over a generic ended status', async () => {
    const ctx = new Context();
    const runtime = new AmphionLiveVoiceRuntime(ctx);
    const session = new FakeSession('s1');
    const signal = new AbortController();
    const iterator = runtime.watch(session as never, signal.signal)[Symbol.asyncIterator]();
    await nextFrame(iterator);
    const voiceId = runtime.begin('s1');
    runtime.fail(voiceId, 'credential missing');
    const live = await nextFrame(iterator);
    if (live.type === 'live') {
      expect(live.view.lifecycle).toBe('off');
      expect(live.view.status?.state).toBe('unavailable');
      expect(live.view.status?.reason).toBe('credential missing');
    }
    signal.abort();
    runtime.dispose();
  });

  it('bounds the wire caption and live approval so output always validates', async () => {
    const ctx = new Context();
    const runtime = new AmphionLiveVoiceRuntime(ctx);
    const session = new FakeSession('s1');
    const signal = new AbortController();
    const iterator = runtime.watch(session as never, signal.signal)[Symbol.asyncIterator]();
    await nextFrame(iterator);
    const voiceId = runtime.begin('s1');
    runtime.live(voiceId);
    runtime.setCaption(voiceId, {role: 'user', text: 'y'.repeat(40 * 1024)});
    runtime.setApproval(voiceId, {
      title: 't'.repeat(10 * 1024),
      summary: 's'.repeat(10 * 1024),
      riskCategory: 'high',
      approveWord: 'a'.repeat(5 * 1024),
      denyWord: 'deny',
    } as never);
    const live = await nextFrame(iterator);
    if (live.type === 'live') {
      expect(live.view.caption?.truncated).toBe(true);
      expect(live.view.caption!.text.length).toBeLessThanOrEqual(16 * 1024);
      expect(live.view.caption!.text.startsWith('…')).toBe(true);
      expect(live.view.approval!.title.length).toBeLessThanOrEqual(2048);
    }
    signal.abort();
    runtime.dispose();
  });

  it('ends the stream cleanly on abort and on runtime dispose', async () => {
    const ctx = new Context();
    const runtime = new AmphionLiveVoiceRuntime(ctx);
    const session = new FakeSession('s1');
    const signal = new AbortController();
    const iterator = runtime.watch(session as never, signal.signal)[Symbol.asyncIterator]();
    await nextFrame(iterator);
    signal.abort();
    const tail = await iterator.next();
    expect(tail.done).toBe(true);

    const second = runtime
      .watch(session as never, new AbortController().signal)
      [Symbol.asyncIterator]();
    await nextFrame(second);
    runtime.dispose();
    expect((await second.next()).done).toBe(true);
  });
});

describe('AmphionLiveVoiceService', () => {
  it('routes watch through the shared runtime and history through the fold', async () => {
    const ctx = new Context();
    const runtime = new AmphionLiveVoiceRuntime(ctx);
    const session = new FakeSession('s1');
    session.events.push(
      ...liveNote('a', encodeAmphionLiveNote(exchangeNote([{role: 'user', text: 'hi'}])))
    );
    const service = new AmphionLiveVoiceService(ctx, runtime);
    const agent = {id: 's1', session, status: 'idle'} as never;
    const page = await service.history(agent, {limit: 10});
    expect(page.records.map(record => record.seq)).toHaveLength(1);
    const readEvents = vi.fn(async () => session.events);
    const snapshotSpy = vi.spyOn(session, 'snapshotEvents');
    (session as {readEvents?: () => Promise<typeof session.events>}).readEvents = readEvents;
    const asyncPage = await service.history(agent, {limit: 10});
    expect(readEvents).toHaveBeenCalledTimes(1);
    expect(snapshotSpy).not.toHaveBeenCalled();
    expect(asyncPage.records.map(record => record.seq)).toHaveLength(1);
    delete (session as {readEvents?: unknown}).readEvents;
    const signal = new AbortController();
    const iterator = service.watch(agent, signal.signal)[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.value?.type).toBe('snapshot');
    signal.abort();
    expect((await iterator.next()).done).toBe(true);
    runtime.dispose();
  });
});

describe('AmphionLiveVoiceService desktop pet', () => {
  it('streams voice state while the pet is still starting', async () => {
    const ctx = new Context();
    const runtime = new AmphionLiveVoiceRuntime(ctx);
    const shown: string[] = [];
    const service = new AmphionLiveVoiceService(ctx, runtime, agent => shown.push(agent.id));
    const agent = {id: 's1', session: new FakeSession('s1'), status: 'idle'} as never;
    const signal = new AbortController();
    const iterator = service.watch(agent, signal.signal)[Symbol.asyncIterator]();
    expect((await iterator.next()).value?.type).toBe('snapshot');
    expect(shown).toEqual(['s1']);
    signal.abort();
    runtime.dispose();
  });
});

describe('livecodeVoice strict PTT codec', () => {
  const descriptor = amphionLiveVoiceClientContribution.descriptors.find(
    item => item.method === 'watch'
  )!.result;
  if (descriptor.mode !== 'strict') throw new Error('watch must use a strict codec');
  const codec = descriptor.create();
  const frame = {
    type: 'live',
    schemaVersion: 1,
    hostEpoch: 'epoch',
    revision: 0,
    view: {
      selectedSessionId: 's1',
      activeSessionId: 's1',
      voiceSessionId: 'voice-1',
      lifecycle: 'on',
      status: {state: 'listening', talk: 'idle'},
      talkMode: 'push',
      pttKey: 'F8',
      controlGeneration: 1,
      working: false,
      caption: null,
      approval: null,
      historyFailed: false,
    },
  };

  it.each(['idle', 'held', 'turn'])('accepts talk %s in live frames and durable notes', talk => {
    const status = {state: 'listening', talk};
    expect(() => codec.parse({...frame, view: {...frame.view, status}})).not.toThrow();
    expect(parseAmphionLiveNote({kind: 'status', data: status})).toEqual({
      kind: 'status',
      data: status,
    });
  });

  it('keeps historical status.muted readable without accepting a top-level mute control', () => {
    const status = {state: 'listening', muted: true};
    expect(parseAmphionLiveNote({kind: 'status', data: status})).toEqual({
      kind: 'status',
      data: status,
    });
    expect(() => codec.parse({...frame, view: {...frame.view, status}})).not.toThrow();
    expect(() => codec.parse({...frame, view: {...frame.view, muted: true}})).toThrow();
  });

  it.each([
    {talkMode: 'hold'},
    {pttKey: 'Space'},
    {pttKey: 'F13'},
    {controlGeneration: -1},
    {controlGeneration: 1.5},
    {controlGeneration: Number.MAX_SAFE_INTEGER + 1},
    {status: {state: 'listening', talk: 'open'}},
    {status: {state: 'listening', talk: 'held', extra: true}},
  ])('rejects an invalid control or status payload %j', change => {
    expect(() => codec.parse({...frame, view: {...frame.view, ...change}})).toThrow();
  });

  it.each(['talkMode', 'pttKey', 'controlGeneration'])('requires Remote field %s', key => {
    const view: Record<string, unknown> = {...frame.view};
    delete view[key];
    expect(() => codec.parse({...frame, view})).toThrow();
  });

  it.each(['open', 'push', null, 1])('rejects invalid durable talk status %j', talk => {
    expect(parseAmphionLiveNote({kind: 'status', data: {state: 'listening', talk}})).toBeUndefined();
  });
});
