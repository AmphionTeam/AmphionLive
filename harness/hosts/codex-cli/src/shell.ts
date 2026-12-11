import {amphionLiveEnv} from '@amphionlive/core/local-config';
import {join} from 'node:path';
import type {
  HostShell,
  SessionRecorder,
  SetupAction,
  SetupRow,
  SetupSwitch,
  Switches,
} from '@amphionlive/controller';
import type {CodexHarnessAdapter} from './adapter.js';
import {text} from './messages.js';
import {dataDir} from './session-log.js';

export type Elicit = (
  title: string,
  schema: Record<string, unknown>
) => Promise<Record<string, unknown> | null>;
/** Settings use the official MCP elicitation surface, never a private TUI API. */
export class CodexShell implements HostShell {
  readonly product = 'Codex';
  readonly command = '$live';
  readonly talk = {
    get instruction(): string {
      return text('talk.instruction');
    },
    get hint(): string {
      return text('talk.hint');
    },
  };
  get composer(): string {
    return text('composer');
  }
  readonly actions = {
    export: async () => {
      if (!this.adapter.sessionLogPath) throw new Error('No AmphionLive session log');
      const {writeAmphionLiveExport} = await import('./export.js');
      const path = await writeAmphionLiveExport(this.adapter.sessionLogPath, exportDir());
      this.adapter.ui.notify(text('exported', {path}), 'info');
    },
  };
  constructor(
    private readonly adapter: CodexHarnessAdapter,
    private readonly elicit: Elicit
  ) {}
  interactive(): boolean {
    return true;
  }
  switchesChanged(switches: Switches): void {
    this.adapter.reportTypedRuns = switches.notify;
    this.adapter.noticesEnabled = switches.notify;
  }
  async select(title: string, options: string[]): Promise<number> {
    const result = await this.elicit(title, {
      type: 'object',
      properties: {choice: {type: 'string', enum: options}},
      required: ['choice'],
    });
    if (!result) return -1;
    const index = options.indexOf(String(result.choice));
    if (index === -1) throw new Error('Invalid MCP selection');
    return index;
  }
  async input(
    title: string,
    options: {value?: string; placeholder?: string}
  ): Promise<string | null> {
    const result = await this.elicit(title, {
      type: 'object',
      properties: {
        value: {type: 'string', ...(options.value !== undefined ? {default: options.value} : {})},
      },
      required: ['value'],
    });
    if (!result) return null;
    if (typeof result.value !== 'string') throw new Error('Invalid MCP input');
    return result.value;
  }
  /** A form of the switches; the settings that open dialogs are run by name instead. */
  async setup(
    rows: SetupRow[],
    _actions: SetupAction[],
    hint: string,
    apply: (id: SetupSwitch, enabled: boolean) => Promise<void>
  ): Promise<undefined> {
    const supported = rows.filter(row => row.id !== 'draft');
    const result = await this.elicit(text('setup.title', {hint}), {
      type: 'object',
      properties: Object.fromEntries(
        supported.map(row => [row.id, {type: 'boolean', title: row.label, default: row.enabled}])
      ),
    });
    if (!result) return undefined;
    for (const row of supported)
      if (result[row.id] !== undefined) {
        if (typeof result[row.id] !== 'boolean') throw new Error('Invalid settings value');
        await apply(row.id, result[row.id] as boolean);
      }
    return undefined;
  }
  async createRecorder(): Promise<SessionRecorder> {
    const {LiveRecorder} = await import('./recording.js');
    return new LiveRecorder(
      this.adapter,
      amphionLiveEnv('AMPHIONLIVE_RECORD_DIR') ?? join(dataDir(), 'recordings')
    );
  }
}

/** Where `export` writes: `AMPHIONLIVE_EXPORT_DIR`, or under AmphionLive's Codex CLI dir. */
export function exportDir(): string {
  return amphionLiveEnv('AMPHIONLIVE_EXPORT_DIR') ?? join(dataDir(), 'exports');
}
