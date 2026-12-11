/**
 * The AmphionLive mod's state. Self-contained, as a contract must be: these
 * shapes mirror `HostRequest` and `SetupRow` in hooks/protocol.ts and change
 * with them.
 */

export type AmphionLiveSetupRow = {
  id: string;
  label: string;
  description: string;
  enabled: boolean;
};
export type AmphionLiveSetupAction = {id: string; label: string; description: string};

/** A host request only the person can answer, shown in the dialog pane. */
export type AmphionLiveDialogRequest =
  | {kind: 'select'; title: string; options: string[]}
  | {kind: 'input'; title: string; value?: string; placeholder?: string}
  | {kind: 'confirm'; title: string; message: string}
  | {
      kind: 'setup';
      title: string;
      hint: string;
      rows: AmphionLiveSetupRow[];
      actions: AmphionLiveSetupAction[];
    };

export type AmphionLiveDialog = {
  id: number;
  request: AmphionLiveDialogRequest;
  /** `setup`: the rows as last toggled. */
  rows?: AmphionLiveSetupRow[];
};

declare module 'claude-code' {
  interface PluginState {
    amphionlive: {
      /** AmphionLive's status line above the prompt; null while voice is off. */
      footer: string | null;
      dialog: AmphionLiveDialog | null;
    };
  }
}
