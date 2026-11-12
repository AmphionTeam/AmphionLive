import {join} from 'node:path';
import type {
  HostShell,
  SessionRecorder,
  SetupRow,
  SetupSwitch,
  Switches,
} from '@amphionlive/controller';
import type {CodexHarnessAdapter} from './adapter.js';
import {dataDir} from './session-log.js';

export type Elicit = (
  title: string,
  schema: Record<string, unknown>
) => Promise<Record<string, unknown> | null>;
/** Settings use the official MCP elicitation surface, never a private TUI API. */
export class CodexShell implements HostShell {
  readonly product = 'Codex';
  readonly composer = 'Codex prompt';
  readonly command = '$live';
  readonly talk = {instruction: 'invoke the LiveCode talk action', hint: 'Ask LiveCode to talk.'};
  readonly actions = {
    export: async () => {
      if (!this.adapter.sessionLogPath) throw new Error('No LiveCode session log');
      const {writeLiveCodeExport} = await import('./export.js');
      const path = await writeLiveCodeExport(this.adapter.sessionLogPath, exportDir());
      this.adapter.ui.notify(`Exported ${path}`, 'info');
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
  async setup(
    rows: SetupRow[],
    hint: string,
    apply: (id: SetupSwitch, enabled: boolean) => Promise<void>
  ): Promise<void> {
    const supported = rows.filter(row => row.id !== 'draft');
    const result = await this.elicit(`LiveCode settings · ${hint}`, {
      type: 'object',
      properties: Object.fromEntries(
        supported.map(row => [row.id, {type: 'boolean', title: row.label, default: row.enabled}])
      ),
    });
    if (!result) return;
    for (const row of supported)
      if (result[row.id] !== undefined) {
        if (typeof result[row.id] !== 'boolean') throw new Error('Invalid settings value');
        await apply(row.id, result[row.id] as boolean);
      }
  }
  async createRecorder(): Promise<SessionRecorder> {
    const {LiveRecorder} = await import('./recording.js');
    return new LiveRecorder(
      this.adapter,
      process.env.LIVECODE_RECORD_DIR ?? join(dataDir(), 'recordings')
    );
  }
}

/** Where `export` writes: `LIVECODE_EXPORT_DIR`, or under LiveCode's Codex CLI dir. */
export function exportDir(): string {
  return process.env.LIVECODE_EXPORT_DIR ?? join(dataDir(), 'exports');
}
