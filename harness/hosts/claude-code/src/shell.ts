/**
 * Claude Code's side of `/live`: questions go to the mod as dialog requests,
 * push-to-talk is a command rather than a key, the say tool is offered through
 * the mod's switches, and an autostart file tells the mod to start the host
 * with the session while remembered agent notices want the say tool offered.
 */
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {failureReason} from '@amphionlive/core/host-support';
import {
  diagnosticLog,
  type ActionShell,
  type ControllerDependencies,
  type HostShell,
  type SetupAction,
  type SetupActionId,
  type SetupRow,
  type Switches,
} from '@amphionlive/controller';
import type {ClaudeHarnessAdapter} from './adapter.js';
import {runExport} from './export-command.js';
import {text} from './messages.js';
import type {ModLink} from './link.js';
import {AUTOSTART_FILE} from './protocol.js';
import type {LiveRecorder} from './recording.js';
import {amphionLiveClaudeDir} from './session-log.js';

/** How `/live` reads in Claude Code: its name, and that `/live talk` is run to talk. */
export const CLAUDE_SHELL: ActionShell = {
  product: 'Claude Code',
  talk: {
    get instruction() {
      return text('talk.instruction');
    },
    get hint() {
      return text('talk.hint');
    },
  },
  get composer() {
    return text('composer');
  },
};

export interface HostDependencies extends ControllerDependencies {
  /** Where `/live export` writes. Production uses `~/.claude/amphionlive/exports`. */
  exportDir?: string;
  /** Where AmphionLive keeps its per-session logs; production uses `~/.claude/amphionlive`. */
  dataDir?: string;
  /** Where `/live record on` writes datasets. Production uses `AMPHIONLIVE_RECORD_DIR` or `~/.claude/amphionlive/recordings`. */
  recordDir?: string;
}

export class ClaudeShell implements HostShell {
  readonly product = CLAUDE_SHELL.product;
  readonly talk = CLAUDE_SHELL.talk;
  get composer(): string {
    return CLAUDE_SHELL.composer;
  }
  readonly actions: HostShell['actions'];
  /** Whether a person is at the prompt to answer dialogs; the mod says at hello. */
  interactive = (): boolean => this.interactiveSession;
  private interactiveSession = true;

  constructor(
    private readonly adapter: ClaudeHarnessAdapter,
    private readonly link: ModLink,
    private readonly dependencies: HostDependencies
  ) {
    this.actions = {
      export: () =>
        runExport(this.link, this.adapter.ui, {
          dataDir: this.dependencies.dataDir,
          exportDir: this.dependencies.exportDir,
          log: this.dependencies.log ?? diagnosticLog,
        }),
    };
  }

  setInteractive(interactive: boolean): void {
    this.interactiveSession = interactive;
  }

  /** Tells the mod what to offer, and whether to start the host with the next session. */
  switchesChanged(switches: Switches): void {
    // A waiting draft is sent from the prompt, so the host must see what is typed.
    this.adapter.setSwitches({say: switches.notify, typed: switches.text || switches.draft});
    this.markAutostart(switches.remember && switches.notify);
  }

  select(title: string, options: string[]): Promise<number> {
    return this.link.request<number>({kind: 'select', title, options});
  }

  input(title: string, options: {value?: string; placeholder?: string}): Promise<string | null> {
    return this.link.request<string | null>({kind: 'input', title, ...options});
  }

  /**
   * The mod shows the list; each switch change arrives as a `setup.toggle` event the host
   * applies, and the reply names the setting picked.
   */
  async setup(
    rows: SetupRow[],
    actions: SetupAction[],
    hint: string
  ): Promise<SetupActionId | undefined> {
    const picked = await this.link.request<SetupActionId | null>({
      kind: 'setup',
      title: text('setup.title'),
      hint,
      rows,
      actions,
    });
    return picked ?? undefined;
  }

  async createRecorder(): Promise<LiveRecorder> {
    const {LiveRecorder} = await import('./recording.js');
    return new LiveRecorder(this.adapter, this.dependencies.recordDir);
  }

  /**
   * The mod starts the host with the session only while a file says so: when
   * remembered agent notices want the say tool offered from the start. Anything
   * else, `/live talk` included, starts the host on demand.
   */
  private markAutostart(wanted: boolean): void {
    const path = join(this.dependencies.dataDir ?? amphionLiveClaudeDir(), AUTOSTART_FILE);
    try {
      if (wanted) {
        mkdirSync(dirname(path), {recursive: true});
        writeFileSync(path, '');
      } else {
        rmSync(path, {force: true});
      }
    } catch (error) {
      (this.dependencies.log ?? diagnosticLog)?.(
        `updating ${path} failed: ${failureReason(error)}`
      );
    }
  }
}
