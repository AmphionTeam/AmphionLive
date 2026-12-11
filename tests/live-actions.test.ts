import {afterEach, expect, it, vi} from 'vitest';
import {
  liveActions,
  liveCompletions,
  liveUsage,
  refreshLanguage,
  setupActions,
} from '@amphionlive/controller';
import {LIVE_ACTIONS} from '../harness/hosts/claude-code/plugin/hooks/protocol.js';
import {CLAUDE_SHELL} from '../harness/hosts/claude-code/src/shell.js';

afterEach(() => {
  vi.unstubAllEnvs();
  refreshLanguage();
});

it("keeps the Claude Code mod's copy of the /live actions equal to the controller's", () => {
  vi.stubEnv('AMPHIONLIVE_LANGUAGE', 'en');
  refreshLanguage();
  expect(LIVE_ACTIONS).toEqual(liveActions(CLAUDE_SHELL));
});

it('offers talk, mute and setup, and leaves every other setting to setup', () => {
  vi.stubEnv('AMPHIONLIVE_LANGUAGE', 'en');
  refreshLanguage();
  expect(liveActions(CLAUDE_SHELL).map(action => action.value)).toEqual(['talk', 'mute', 'setup']);
  // Pi holds a key to talk, so it has no talk action.
  const keyed = {...CLAUDE_SHELL, talk: {...CLAUDE_SHELL.talk, key: 'F8'}};
  expect(liveActions(keyed).map(action => action.value)).toEqual(['mute', 'setup']);
  expect(liveUsage(CLAUDE_SHELL)).toBe(
    '/live turns voice on or off; also /live talk, /live mute, /live setup. /live setup holds every other setting.'
  );
  // `config` is not offered, but its fields complete once it is typed.
  expect(liveCompletions('', CLAUDE_SHELL).map(item => item.value)).toEqual([
    'talk',
    'mute',
    'setup',
  ]);
  expect(liveCompletions('config v', CLAUDE_SHELL).map(item => item.value)).toEqual([
    'config voice',
  ]);
  expect(setupActions().map(action => action.id)).toEqual([
    'devices',
    'voice',
    'config',
    'account',
    'developer',
  ]);
});
