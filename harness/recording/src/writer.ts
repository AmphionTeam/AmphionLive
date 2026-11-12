import {appendFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  DATASET_SAMPLE_RATE,
  RECORDED_SAMPLE_RATE,
  buildSession,
  splicePcm,
  type RecordedTurn,
  type SessionOptions,
} from './dataset.js';
import {encodeFlac} from '@amphionlive/audio-io';

/**
 * Writes one session from a recording directory (`user.pcm`, `assistant.pcm`)
 * into `outDir`: both FLAC tracks, plus a line appended to `sessions.jsonl`.
 */
export async function writeDatasetSession(
  turns: RecordedTurn[],
  options: SessionOptions,
  recordDir: string,
  outDir: string,
  binaryPath?: string
): Promise<void> {
  const {session, keep} = buildSession(turns, options);
  mkdirSync(outDir, {recursive: true});
  for (const role of ['user', 'assistant'] as const) {
    const spliced = join(recordDir, `${role}.${options.id}.pcm`);
    writeFileSync(spliced, splicePcm(readFileSync(join(recordDir, `${role}.pcm`)), keep));
    try {
      await encodeFlac(spliced, join(outDir, session.channels[role]), binaryPath);
    } finally {
      rmSync(spliced, {force: true});
    }
  }
  appendFileSync(join(outDir, 'sessions.jsonl'), JSON.stringify(session) + '\n');
}

export interface RecordingTracks {
  sampleRate: number;
  /** Length of the longer track. Both tracks start at the recording's time 0. */
  durationSeconds: number;
  /** File names inside `outDir`. */
  audio: {user: string; assistant: string};
}

/**
 * Encodes the whole recording, both tracks from time 0, so times in a
 * session export index straight into the files.
 */
export async function writeRecordingTracks(
  recordDir: string,
  outDir: string,
  id: string,
  binaryPath?: string
): Promise<RecordingTracks> {
  mkdirSync(outDir, {recursive: true});
  const audio = {user: `${id}.user.flac`, assistant: `${id}.assistant.flac`};
  let bytes = 0;
  for (const role of ['user', 'assistant'] as const) {
    const pcm = join(recordDir, `${role}.pcm`);
    bytes = Math.max(bytes, statSync(pcm).size);
    await encodeFlac(pcm, join(outDir, audio[role]), binaryPath);
  }
  return {
    sampleRate: DATASET_SAMPLE_RATE,
    durationSeconds: Math.round((bytes / 2 / RECORDED_SAMPLE_RATE) * 1e6) / 1e6,
    audio,
  };
}
