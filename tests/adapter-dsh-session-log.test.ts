/** The dsh session log written beside /live record datasets. */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {freezeDshSession, seqRange, writeSessionLog} from '../harness/hosts/dsh/src/session-log.js';
import {DshLiveRecorder} from '../harness/hosts/dsh/src/recording.js';
import type {DshAnyEvent, DshSession} from '../harness/hosts/dsh/src/dsh-types.js';
import type {RecordingTracks} from '@amphionlive/recording';

const events: DshAnyEvent[] = [
  {type: 'user/message', seq: 0, time: 1_000, data: {content: [{type: 'text', text: 'fix it'}]}},
  {type: 'assistant/message', seq: 1, time: 2_000, data: {stream: []}},
  {type: 'tool/call', seq: 2, time: 3_000, data: {callId: 'c1', name: 'bash', arguments: '{}'}},
  {type: 'turn/end', seq: 3, time: 4_000, data: {turn: 1}},
];

/**
 * The log is readable by its owner only. Windows has no POSIX mode bits (Node reports 0o666);
 * there the user profile's ACL keeps the file private, so only POSIX checks the mode.
 */
function expectOwnerOnly(path: string): void {
  if (process.platform === 'win32') return;
  expect(statSync(path).mode & 0o777).toBe(0o600);
}

function session(header?: Record<string, unknown>): DshSession {
  return {
    id: 'session-1',
    ...(header ? {header} : {}),
    append: () => {
      throw new Error('read only');
    },
    snapshotEvents: () => events,
  };
}

describe('dsh session log', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, {recursive: true, force: true});
    dir = undefined;
  });

  it('writes the header and every event as dsh export JSONL', () => {
    dir = mkdtempSync(join(tmpdir(), 'amphionlive-session-log-'));
    const path = join(dir, 'nested', 'rec.dsh-session.jsonl');
    const written = writeSessionLog(session({version: 4, createdAt: 5, cwd: '/repo'}), path);

    const lines = readFileSync(path, 'utf8')
      .trimEnd()
      .split('\n')
      .map(line => JSON.parse(line));
    expect(lines[0]).toEqual({
      type: 'session',
      version: 4,
      createdAt: 5,
      cwd: '/repo',
      id: 'session-1',
    });
    expect(lines.slice(1)).toEqual(events);
    expect(written).toBe(events);
    expectOwnerOnly(path);
  });

  it('replaces a public existing log with an owner-only file', () => {
    dir = mkdtempSync(join(tmpdir(), 'amphionlive-session-log-'));
    const path = join(dir, 'rec.jsonl');
    writeFileSync(path, 'old log');
    chmodSync(path, 0o644);
    writeSessionLog(session(), path);
    expectOwnerOnly(path);
    expect(readFileSync(path, 'utf8')).not.toContain('old log');
  });

  it('replaces the output link without overwriting the linked file', context => {
    dir = mkdtempSync(join(tmpdir(), 'amphionlive-session-log-'));
    const target = join(dir, 'other-file');
    const path = join(dir, 'rec.jsonl');
    writeFileSync(target, 'keep this file');
    try {
      symlinkSync(target, path);
    } catch (error) {
      // Windows lets only administrators and Developer Mode create symbolic links.
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return context.skip();
      throw error;
    }
    writeSessionLog(session(), path);
    expect(readFileSync(target, 'utf8')).toBe('keep this file');
    expectOwnerOnly(path);
    expect(JSON.parse(readFileSync(path, 'utf8').split('\n')[0]).id).toBe('session-1');
  });

  it('writes a minimal header when the session exposes none', () => {
    dir = mkdtempSync(join(tmpdir(), 'amphionlive-session-log-'));
    const path = join(dir, 'rec.jsonl');
    writeSessionLog(session(), path);
    expect(JSON.parse(readFileSync(path, 'utf8').split('\n')[0])).toEqual({
      type: 'session',
      id: 'session-1',
    });
  });

  it('finds the seq range stamped inside a time window', () => {
    expect(seqRange(events, 1_500, 4_000)).toEqual({first_seq: 1, last_seq: 2});
    expect(seqRange(events, 0, Infinity)).toEqual({first_seq: 0, last_seq: 3});
    expect(seqRange(events, 5_000, Infinity)).toBeUndefined();
  });

  it('freezes native messages, surface metadata and final log-only captures', () => {
    const log: DshAnyEvent[] = [
      {type: 'user/message', seq: 0, time: 1_000, data: {content: [{type: 'text', text: 'old'}]}},
      {type: 'command/done', seq: 1, time: 2_001, data: {text: 'final voice capture'}},
    ];
    const message = {role: 'user' as const, content: [{type: 'text', text: 'old'}]};
    const header = {cwd: '/repo'};
    const native = {
      ...session(header),
      snapshotEvents: () => log,
      deriveMessages: () => [message],
      deriveEventMessage: (event: DshAnyEvent) => (event.seq === 0 ? message : null),
      surface: {nodes: [0]},
    };
    const frozen = freezeDshSession(native, 2_000);
    log.push({type: 'user/message', seq: 2, time: 3_000, data: {}});
    (log[0].data as {content: {text: string}[]}).content[0].text = 'changed';
    message.content[0].text = 'changed';
    header.cwd = '/elsewhere';
    native.surface.nodes.push(2);

    expect(frozen.snapshotEvents()).toHaveLength(2);
    expect(frozen.snapshotEvents()[0]).toMatchObject({data: {content: [{text: 'old'}]}});
    expect(frozen.snapshotEvents()[1]).toMatchObject({data: {text: 'final voice capture'}});
    expect(frozen.deriveMessages?.()).toEqual([
      {role: 'user', content: [{type: 'text', text: 'old'}]},
    ]);
    expect(frozen.deriveEventMessage?.(log[0])).toMatchObject({content: [{text: 'old'}]});
    expect(frozen.surface?.nodes).toEqual([0]);
    expect(frozen.header?.cwd).toBe('/repo');
    expect(() => frozen.append('user/message', {})).toThrow('read-only');
  });

  it('does not reuse a live projection that already includes post-stop model input', () => {
    const frozen = freezeDshSession(
      {
        ...session(),
        snapshotEvents: () => [
          {type: 'user/message', seq: 0, time: 3_000, data: {}, surfaceOp: 'append'} as DshAnyEvent,
        ],
        deriveMessages: () => [{role: 'user', content: [{type: 'text', text: 'too late'}]}],
        surface: {nodes: [0]},
      },
      2_000
    );
    expect(frozen.deriveMessages).toBeUndefined();
    expect(frozen.surface).toBeUndefined();
  });
});

const written = vi.hoisted(() => [] as Array<{options: Record<string, unknown>}>);
const exporting = vi.hoisted(() => ({
  write:
    vi.fn<
      (
        session: DshSession,
        outDir: string,
        options: Record<string, unknown>
      ) => Promise<{path: string; warnings: string[]}>
    >(),
  tracks: vi.fn<(recordDir: string, outDir: string, id: string) => Promise<RecordingTracks>>(),
  afterDataset: undefined as (() => void) | undefined,
}));
vi.mock('../harness/hosts/dsh/src/export.js', () => ({
  writeDshAmphionLiveExport: exporting.write,
}));
vi.mock('@amphionlive/recording', async importOriginal => ({
  ...(await importOriginal<object>()),
  writeDatasetSession: async (_turns: unknown, options: Record<string, unknown>) => {
    written.push({options});
    exporting.afterDataset?.();
  },
  writeRecordingTracks: exporting.tracks,
}));

describe('DshLiveRecorder session log', () => {
  let dir: string | undefined;
  beforeEach(() => {
    exporting.write.mockReset().mockImplementation(async (_session, outDir, options) => ({
      path: join(outDir, `${(options.recording as {id: string}).id}.json`),
      warnings: [],
    }));
    exporting.tracks.mockReset().mockImplementation(async (_recordDir, _outDir, id) => ({
      sampleRate: 16_000,
      durationSeconds: 2,
      audio: {user: `${id}.user.flac`, assistant: `${id}.assistant.flac`},
    }));
    exporting.afterDataset = undefined;
  });
  afterEach(() => {
    if (dir) rmSync(dir, {recursive: true, force: true});
    dir = undefined;
    written.length = 0;
    exporting.afterDataset = undefined;
  });

  it('writes the dsh session log beside the dataset and points the session at it', async () => {
    dir = mkdtempSync(join(tmpdir(), 'amphionlive-record-log-'));
    const epoch = Date.now() - 10_000;
    const log: DshAnyEvent[] = [
      {type: 'user/message', seq: 0, time: epoch - 60_000, data: {}},
      {type: 'user/message', seq: 1, time: epoch + 1_500, data: {}},
      {type: 'tool/result', seq: 2, time: epoch + 4_000, data: {message: {content: []}}},
    ];
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const providerListeners: Array<(event: unknown) => void> = [];
    const audio = {
      recordingEpochMs: epoch,
      onTransportEvent: () => ({dispose() {}}),
      onPlaybackEvent: () => ({dispose() {}}),
    };
    const provider = {
      onEvent: (listener: (event: unknown) => void) => {
        providerListeners.push(listener);
        return {dispose() {}};
      },
      deliver: () => ({spoken: false, context: []}),
    };
    const recorder = new DshLiveRecorder(
      {on: (name: string, listener: never) => (listeners.set(name, listener), () => {})} as never,
      {session: {id: 'session-1', header: {version: 4}, snapshotEvents: () => log}} as never,
      {onBackendEvent: () => ({dispose() {}})} as never,
      dir
    );
    recorder.attach(audio as never, provider as never);
    // One second of speech at 48 kHz, after half a second of silence.
    mkdirSync(recorder.rawDir, {recursive: true});
    const pcm = Buffer.alloc(48_000 * 2 * 2);
    for (let i = 24_000; i < 72_000; i++) pcm.writeInt16LE(i % 2 ? 8000 : -8000, i * 2);
    writeFileSync(join(recorder.rawDir, 'user.pcm'), pcm);
    writeFileSync(join(recorder.rawDir, 'assistant.pcm'), Buffer.alloc(pcm.length));
    const clock = vi.spyOn(Date, 'now').mockReturnValue(epoch + 1_200);
    for (const listener of providerListeners) {
      listener({type: 'turn.done', role: 'user', transcript: 'fix the build'});
    }
    clock.mockRestore();

    const result = await recorder.finish({endedAt: epoch + 5_000, voiceSessionId: 'voice-1'});
    expect(result.sessions).toBe(1);
    await expect(result.exported).resolves.toMatchObject({warnings: []});
    expect(exporting.write).toHaveBeenCalledWith(
      expect.anything(),
      dir,
      expect.objectContaining({
        window: {from: epoch, to: epoch + 5_000},
        voiceSessionId: 'voice-1',
        recording: expect.objectContaining({
          id: recorder.id,
          epochMs: epoch,
          sampleRate: 16_000,
          durationSeconds: 2,
          audio: {user: `${recorder.id}.user.flac`, assistant: `${recorder.id}.assistant.flac`},
          datasetSessions: [`${recorder.id}_0000`],
        }),
      })
    );
    expect(exporting.tracks).toHaveBeenCalledWith(recorder.rawDir, dir, recorder.id);
    expect(existsSync(recorder.rawDir)).toBe(false);

    const file = `${recorder.id}.dsh-session.jsonl`;
    expect(written).toHaveLength(1);
    expect(written[0].options).toMatchObject({
      harness: 'dsh',
      recordingId: recorder.id,
      harnessLog: {file, first_seq: 1, last_seq: 2},
    });
    const lines = readFileSync(join(dir, file), 'utf8').trimEnd().split('\n');
    expect(lines).toHaveLength(1 + log.length);
  });

  function makeRecorder(log: DshAnyEvent[], epoch: number, lateContext = false) {
    const listeners: Array<(event: unknown) => void> = [];
    const recorder = new DshLiveRecorder(
      {on: () => () => {}} as never,
      {session: {id: 'session-1', header: {version: 4}, snapshotEvents: () => log}} as never,
      {onBackendEvent: () => ({dispose() {}})} as never,
      dir
    );
    const provider = {
      onEvent: (listener: (event: unknown) => void) => {
        listeners.push(listener);
        return {dispose() {}};
      },
    };
    let tell: ((notice: unknown, delivery: unknown) => void) | undefined;
    const session = {
      onNotice: (listener: (notice: unknown, delivery: unknown) => void) => {
        tell = listener;
        return {dispose() {}};
      },
    };
    recorder.attach(
      {
        recordingEpochMs: epoch,
        onTransportEvent: () => ({dispose() {}}),
        onPlaybackEvent: () => ({dispose() {}}),
      } as never,
      provider as never
    );
    recorder.observe(session as never);
    mkdirSync(recorder.rawDir, {recursive: true});
    const pcm = Buffer.alloc(48_000 * 2 * 2);
    for (let i = 24_000; i < 72_000; i++) pcm.writeInt16LE(i % 2 ? 8000 : -8000, i * 2);
    writeFileSync(join(recorder.rawDir, 'user.pcm'), pcm);
    writeFileSync(join(recorder.rawDir, 'assistant.pcm'), Buffer.alloc(pcm.length));
    const clock = vi.spyOn(Date, 'now').mockReturnValue(epoch + 1_200);
    for (const listener of listeners)
      listener({type: 'turn.done', role: 'user', transcript: 'fix the build'});
    if (lateContext) {
      clock.mockReturnValue(epoch + 6_000);
      tell?.(
        {type: 'working', delegationId: 'd1', text: 'work after audio stopped'},
        {spoken: false, context: [{channel: 'commentary', text: 'work after audio stopped'}]}
      );
    }
    clock.mockRestore();
    return recorder;
  }

  it('freezes the native prefix and stop time before dataset encoding', async () => {
    dir = mkdtempSync(join(tmpdir(), 'amphionlive-record-cutoff-'));
    const epoch = Date.now() - 10_000;
    const endedAt = epoch + 5_000;
    const log: DshAnyEvent[] = [
      {type: 'user/message', seq: 0, time: epoch + 1_000, data: {}},
      {type: 'assistant/message', seq: 1, time: epoch + 4_000, data: {stream: []}},
      {type: 'assistant/message', seq: 2, time: endedAt + 1, data: {stream: []}},
      {type: 'command/done', seq: 3, time: endedAt + 2, data: {text: 'final capture'}},
    ];
    const recorder = makeRecorder(log, epoch, true);
    exporting.afterDataset = () =>
      log.push({
        type: 'user/message',
        seq: 4,
        time: endedAt + 10_000,
        data: {content: [{type: 'text', text: 'new work'}]},
      });
    const result = await recorder.finish({endedAt});
    expect(result.sessions).toBe(1);
    await result.exported;

    expect(written[0].options).toMatchObject({harnessLog: {first_seq: 0, last_seq: 1}});
    const captured = exporting.write.mock.calls[0][0].snapshotEvents();
    expect(captured).toHaveLength(4);
    expect(captured.at(-1)).toMatchObject({data: {text: 'final capture'}});
    expect(exporting.write.mock.calls[0][2]).toMatchObject({window: {from: epoch, to: endedAt}});
    expect(exporting.write.mock.calls[0][2].voice).not.toEqual(
      expect.arrayContaining([expect.objectContaining({text: 'work after audio stopped'})])
    );
    expect(exporting.write.mock.calls[0][2].notices).toEqual([]);
    expect(readFileSync(join(dir, `${recorder.id}.dsh-session.jsonl`), 'utf8')).not.toContain(
      'new work'
    );
  });

  it('returns completed datasets while full-track encoding is still pending', async () => {
    dir = mkdtempSync(join(tmpdir(), 'amphionlive-record-pending-'));
    const epoch = Date.now() - 10_000;
    const recorder = makeRecorder([], epoch);
    let release!: (tracks: RecordingTracks) => void;
    let encodingStarted!: () => void;
    const started = new Promise<void>(resolve => {
      encodingStarted = resolve;
    });
    exporting.tracks.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          release = resolve;
          encodingStarted();
        })
    );
    const result = await recorder.finish({endedAt: epoch + 5_000});
    expect(result.sessions).toBe(1);
    expect(result.exported).toBeDefined();
    await started;
    expect(exporting.write).not.toHaveBeenCalled();
    expect(existsSync(recorder.rawDir)).toBe(true);
    release({
      sampleRate: 16_000,
      durationSeconds: 2,
      audio: {user: 'user.flac', assistant: 'assistant.flac'},
    });
    await result.exported;
    expect(existsSync(recorder.rawDir)).toBe(false);
  });

  it('keeps raw audio and the native log when session export fails', async () => {
    dir = mkdtempSync(join(tmpdir(), 'amphionlive-record-export-failure-'));
    const recorder = makeRecorder([], Date.now() - 10_000);
    exporting.write.mockRejectedValueOnce(new Error('export is read-only'));
    const result = await recorder.finish();
    expect(result.sessions).toBe(1);
    await expect(result.exported).rejects.toThrow('export is read-only');
    expect(existsSync(join(recorder.rawDir, 'user.pcm'))).toBe(true);
    expect(existsSync(join(dir, `${recorder.id}.dsh-session.jsonl`))).toBe(true);
    expectOwnerOnly(join(dir, `${recorder.id}.dsh-session.jsonl`));
    expect(written).toHaveLength(1);
  });

  it('exports valid silent recordings even when no dataset turns were formed', async () => {
    dir = mkdtempSync(join(tmpdir(), 'amphionlive-record-silent-'));
    const recorder = makeRecorder([], Date.now() - 10_000);
    writeFileSync(join(recorder.rawDir, 'user.pcm'), Buffer.alloc(48_000 * 2));
    const result = await recorder.finish();
    expect(result.sessions).toBe(0);
    await result.exported;
    expect(exporting.write).toHaveBeenCalled();
    expect(exporting.write.mock.calls[0][2]).toMatchObject({recording: {datasetSessions: []}});
    expect(existsSync(recorder.rawDir)).toBe(false);
  });

  it('keeps raw tracks after full-track encoding fails', async () => {
    dir = mkdtempSync(join(tmpdir(), 'amphionlive-record-track-failure-'));
    const recorder = makeRecorder([], Date.now() - 10_000);
    exporting.tracks.mockRejectedValueOnce(new Error('encoder failed'));
    const result = await recorder.finish();
    await expect(result.exported).rejects.toThrow('encoder failed');
    expect(exporting.write).not.toHaveBeenCalled();
    expect(existsSync(join(recorder.rawDir, 'user.pcm'))).toBe(true);
  });

  it('keeps scratch directories distinct when recordings start in the same millisecond', () => {
    dir = mkdtempSync(join(tmpdir(), 'amphionlive-record-identities-'));
    vi.useFakeTimers();
    try {
      const create = () => new DshLiveRecorder({} as never, {} as never, {} as never, dir);
      const first = create();
      const second = create();
      expect(first.id).not.toBe(second.id);
      expect(first.rawDir).not.toBe(second.rawDir);
    } finally {
      vi.useRealTimers();
    }
  });
});
