import type {ExtensionContext} from '@earendil-works/pi-coding-agent';
import {Container, SettingsList, type SettingItem} from '@earendil-works/pi-tui';
import type {SetupAction, SetupActionId, SetupRow, SetupSwitch} from '@amphionlive/controller';
import {text} from './messages.js';

const ON = 'on';
const OFF = 'off';
/** The value a setting row shows; Enter on it "cycles" to it again, which opens it. */
const OPEN = '›';

/** The rows of `/live setup` as Pi's settings list shows them: switches, then settings. */
export function setupItems(
  rows: readonly SetupRow[],
  actions: readonly SetupAction[]
): SettingItem[] {
  return [
    ...rows.map(({id, label, description, enabled}) => ({
      id,
      label,
      description,
      currentValue: enabled ? ON : OFF,
      values: [ON, OFF],
    })),
    ...actions.map(({id, label, description}) => ({
      id,
      label,
      description,
      currentValue: OPEN,
      values: [OPEN],
    })),
  ];
}

/**
 * Shows the switches as a settings list, as Pi's own settings do, and the settings under
 * them. Each switch change applies at once; Enter on a setting closes the list and resolves
 * to it; Escape closes the list.
 */
export async function openSetup(
  context: ExtensionContext,
  rows: readonly SetupRow[],
  actions: readonly SetupAction[],
  hint: string,
  apply: (id: SetupSwitch, enabled: boolean) => Promise<void>
): Promise<SetupActionId | undefined> {
  const settings = new Set<string>(actions.map(action => action.id));
  return context.ui.custom<SetupActionId | undefined>((tui, theme, _keybindings, done) => {
    const container = new Container();
    container.addChild({
      render: () => [
        theme.fg('accent', theme.bold(text('setup.title'))),
        theme.fg('dim', hint),
        '',
      ],
      invalidate: () => undefined,
    });
    // Changes run one at a time, in the order they were made.
    let applying = Promise.resolve();
    const list = new SettingsList(
      setupItems(rows, actions),
      rows.length + actions.length + 2,
      {
        label: (text, selected) => (selected ? theme.fg('accent', text) : text),
        value: (text, selected) => (selected ? theme.fg('accent', text) : theme.fg('muted', text)),
        description: text => theme.fg('dim', text),
        cursor: theme.fg('accent', '→ '),
        hint: text => theme.fg('dim', text),
      },
      (id, value) => {
        if (settings.has(id)) {
          void applying.then(() => done(id as SetupActionId));
          return;
        }
        applying = applying
          .then(() => apply(id as SetupSwitch, value === ON))
          .catch(() => undefined);
      },
      () => {
        void applying.then(() => done(undefined));
      }
    );
    container.addChild(list);
    return {
      render: width => container.render(width),
      invalidate: () => container.invalidate(),
      handleInput: data => {
        list.handleInput(data);
        tui.requestRender();
      },
    };
  });
}
