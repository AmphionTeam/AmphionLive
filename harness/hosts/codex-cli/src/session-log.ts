import {amphionLiveEnv, hostDataDirectory} from '@amphionlive/core/local-config';
import {appendFileSync, mkdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';

export function dataDir(): string {
  return (
    amphionLiveEnv('AMPHIONLIVE_CODEX_DIR') ??
    hostDataDirectory(process.env.CODEX_HOME ?? join(homedir(), '.codex'))
  );
}

export class SessionLog {
  readonly path: string;
  constructor(
    readonly threadId: string,
    cwd: string,
    root = dataDir()
  ) {
    if (!/^[a-zA-Z0-9-]+$/.test(threadId)) throw new Error('Invalid Codex thread id');
    this.path = join(root, 'sessions', `${threadId}.jsonl`);
    mkdirSync(dirname(this.path), {recursive: true, mode: 0o700});
    this.append({type: 'header', threadId, cwd});
  }
  append(entry: Record<string, unknown>): void {
    appendFileSync(this.path, `${JSON.stringify({at: Date.now(), ...entry})}\n`, {mode: 0o600});
  }
}
