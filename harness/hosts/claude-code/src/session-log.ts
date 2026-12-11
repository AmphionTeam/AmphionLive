/**
 * AmphionLive's own log of one Claude Code session: what the voice session added
 * around the agent's transcript (marks, settled exchanges, the voice model's
 * conversation, the agent's prompt and tools). Claude Code keeps the agent's
 * side in its own transcript file; an export reads both.
 */
import {amphionLiveEnv, hostDataDirectory} from '@amphionlive/core/local-config';
import {appendFileSync, mkdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';
import type {ExchangeLine, SessionMark, TranscriptEntry} from '@amphionlive/core';
import type {VoiceLogItem} from '@amphionlive/recording/voice-log';
import type {AgentSetup} from './protocol.js';

export type SessionLogEntry =
  | {type: 'header'; at: number; sessionId: string; cwd: string; transcriptPath?: string}
  | {type: 'mark'; at: number; mark: SessionMark}
  | {type: 'exchange'; at: number; lines: ExchangeLine[]; startedAt?: number; endedAt?: number}
  | {type: 'transcript'; at: number; entries: TranscriptEntry[]}
  | {type: 'voice'; at: number; item: VoiceLogItem}
  | {type: 'agent-setup'; at: number; setup: AgentSetup};

/** `~/.claude/amphionlive`, or `AMPHIONLIVE_CLAUDE_DIR`. */
export function amphionLiveClaudeDir(): string {
  return amphionLiveEnv('AMPHIONLIVE_CLAUDE_DIR') ?? hostDataDirectory(join(homedir(), '.claude'));
}

export function sessionLogPath(sessionId: string, root = amphionLiveClaudeDir()): string {
  return join(root, 'sessions', `${sessionId}.jsonl`);
}

/**
 * Appends entries for the session it was opened for. Nothing is written until
 * voice is used, so sessions that never talked leave no file.
 */
export class SessionLog {
  private headerWritten = false;
  /** A failed write is reported once; the session goes on. */
  onError: ((error: unknown) => void) | undefined;

  constructor(
    readonly path: string,
    private readonly header: Omit<Extract<SessionLogEntry, {type: 'header'}>, 'type' | 'at'>
  ) {}

  append(entry: SessionLogEntry): void {
    try {
      if (!this.headerWritten) {
        mkdirSync(dirname(this.path), {recursive: true});
        const header: SessionLogEntry = {type: 'header', at: Date.now(), ...this.header};
        appendFileSync(this.path, `${JSON.stringify(header)}\n`, {mode: 0o600});
        this.headerWritten = true;
      }
      appendFileSync(this.path, `${JSON.stringify(entry)}\n`);
    } catch (error) {
      const report = this.onError;
      this.onError = undefined;
      report?.(error);
    }
  }
}
