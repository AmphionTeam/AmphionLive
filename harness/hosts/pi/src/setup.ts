import type {ExtensionContext} from '@earendil-works/pi-coding-agent';
import {Container, SettingsList, type SettingItem} from '@earendil-works/pi-tui';
import type {SetupRow, SetupSwitch} from '@amphionlive/controller';
import {text} from './messages.js';

const ON = 'on';
const OFF = 'off';

/** The rows of `/live setup` as Pi's settings list shows them. */
export function setupItems(rows: readonly SetupRow[]): SettingItem[] {
  return rows.map(({id, label, description, enabled}) => ({
    id,
    label,
    description,
    currentValue: enabled ? ON : OFF,
    values: [ON, OFF],
  }));
}

/**
 * Shows the switches as a settings list, as Pi's own settings do. Each change
 * applies at once; Escape closes the list.
 */
export async function openSetup(
  context: ExtensionContext,
  rows: readonly SetupRow[],
  hint: string,
  apply: (id: SetupSwitch, enabled: boolean) => Promise<void>
): Promise<void> {
  await context.ui.custom<void>((tui, theme, _keybindings, done) => {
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
      setupItems(rows),
      rows.length + 2,
      {
        label: (text, selected) => (selected ? theme.fg('accent', text) : text),
        value: (text, selected) => (selected ? theme.fg('accent', text) : theme.fg('muted', text)),
        description: text => theme.fg('dim', text),
        cursor: theme.fg('accent', '→ '),
        hint: text => theme.fg('dim', text),
      },
      (id, value) => {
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
