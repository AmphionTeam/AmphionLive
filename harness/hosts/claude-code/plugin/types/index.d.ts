/**
 * The AmphionLive mod's state. Self-contained, as a contract must be: these
 * shapes mirror `HostRequest` and `SetupRow` in hooks/protocol.ts and change
 * with them.
 */

export type LiveCodeSetupRow = {id: string; label: string; description: string; enabled: boolean};
export type LiveCodeSetupAction = {id: string; label: string; description: string};

/** A host request only the person can answer, shown in the dialog pane. */
export type LiveCodeDialogRequest =
  | {kind: 'select'; title: string; options: string[]}
  | {kind: 'input'; title: string; value?: string; placeholder?: string}
  | {kind: 'confirm'; title: string; message: string}
  | {
      kind: 'setup';
      title: string;
      hint: string;
      rows: LiveCodeSetupRow[];
      actions: LiveCodeSetupAction[];
    };

export type LiveCodeDialog = {
  id: number;
  request: LiveCodeDialogRequest;
  /** `setup`: the rows as last toggled. */
  rows?: LiveCodeSetupRow[];
};

declare module 'claude-code' {
  interface PluginState {
    amphionlive: {
      /** AmphionLive's status line above the prompt; null while voice is off. */
      footer: string | null;
      dialog: LiveCodeDialog | null;
    };
  }
}
