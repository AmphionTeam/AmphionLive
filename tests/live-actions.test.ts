import {afterEach, expect, it, vi} from 'vitest';
import {liveActions, liveUsage, refreshLanguage} from '@amphionlive/controller';
import {LIVE_ACTIONS} from '../harness/hosts/claude-code/plugin/hooks/protocol.js';
import {CLAUDE_SHELL} from '../harness/hosts/claude-code/src/shell.js';

afterEach(() => {
  vi.unstubAllEnvs();
  refreshLanguage();
});

it("keeps the Claude Code mod's copy of the /live actions equal to the controller's", () => {
  vi.stubEnv('LIVECODE_LANGUAGE', 'en');
  refreshLanguage();
  expect(LIVE_ACTIONS).toEqual(liveActions(CLAUDE_SHELL));
});

it('offers the short /live list and names the switches setup holds', () => {
  vi.stubEnv('LIVECODE_LANGUAGE', 'en');
  refreshLanguage();
  expect(liveActions(CLAUDE_SHELL).map(action => action.value)).toEqual([
    'talk',
    'mute',
    'unmute',
    'setup',
    'devices',
    'voice',
    'config',
    'login',
    'logout',
    'record',
    'export',
    'mode',
  ]);
  // Pi holds a key to talk, so it has no talk action.
  const keyed = {...CLAUDE_SHELL, talk: {...CLAUDE_SHELL.talk, key: 'F8'}};
  expect(liveActions(keyed).map(action => action.value)).not.toContain('talk');
  expect(liveUsage(CLAUDE_SHELL)).toBe(
    'Use /live talk, mute, unmute, setup, devices, voice, config, login, logout; the lab adds record, export, mode. The switches (ptt, draft, text, notify, remember, record) take on or off.'
  );
});
