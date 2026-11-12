import {join} from 'node:path';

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
  recordDir: string,
  outDir: string,
  mkdirSync(outDir, {recursive: true});
  for (const role of ['user', 'assistant'] as const) {
