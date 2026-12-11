// harness/hosts/web/mode-prefs.js: where calls go, as remembered in the browser, and the app's rule that only the
// user's own choices are written. Renders while things load (服务电话 stores before sign-in is restored, demo
// workspaces, a gateway without delegation) never are: that race used to drop "connect my own computer" on reload.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {describe, expect, it} from 'vitest';
// @ts-expect-error a plain browser module without types
import {rememberMode, restoreMode} from '../harness/hosts/web/mode-prefs.js';

const KEYS = {
  mode: 'amphionlive.app.mode',
  execution: 'amphionlive.app.execution',
  serverAgent: 'amphionlive.app.serverAgent',
};

function store(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    get: (key: string) => values.get(key) ?? '',
    set: (key: string, value: string) => (value ? values.set(key, value) : values.delete(key)),
  };
}

describe('mode-prefs', () => {
  it('defaults to the server Agent on a first visit', () => {
    expect(restoreMode(store(), KEYS)).toEqual({mode: 'delegation', execution: 'server'});
  });

  it("keeps the user's own computer across a reload", () => {
    const pref = store();
    rememberMode(pref, KEYS, 'delegation', 'computer');
    expect(restoreMode(pref, KEYS)).toEqual({mode: 'delegation', execution: 'computer'});
  });

  it('keeps 问答 chosen by turning the server Agent off', () => {
    const pref = store();
    rememberMode(pref, KEYS, 'qa', 'server');
    pref.set(KEYS.serverAgent, 'off');
    expect(restoreMode(pref, KEYS)).toEqual({mode: 'qa', execution: 'server'});
  });

  it('keeps the server Agent on when it is turned back on after being off (a call that ends restores it)', () => {
    const pref = store();
    pref.set(KEYS.serverAgent, 'off'); // delegation turned off in Chat
    rememberMode(pref, KEYS, 'qa', 'server');
    rememberMode(pref, KEYS, 'delegation', 'server'); // and on again, from Chat or by voice
    expect(restoreMode(pref, KEYS)).toEqual({mode: 'delegation', execution: 'server'});
    rememberMode(pref, KEYS, 'qa', 'server');
    expect(restoreMode(pref, KEYS)).toEqual({mode: 'qa', execution: 'server'});
  });

  it('writes nothing while restoring', () => {
    const pref = store({
      [KEYS.mode]: 'delegation',
      [KEYS.execution]: 'computer',
      [KEYS.serverAgent]: 'off',
    });
    const before = [...pref.values];
    restoreMode(pref, KEYS);
    expect([...pref.values]).toEqual(before);
  });

  it('uses the standalone Web proxy even with a saved browser address override', () => {
    const app = readFileSync(resolve(__dirname, '../harness/hosts/web/app.js'), 'utf8');
    const definition = app.match(/function serverUrl\(\) \{[\s\S]*?\n\}/)?.[0];
    expect(definition).toBeDefined();
    const choose = new Function('methods', 'publicDemo', 'pref', 'PREFS', 'location', 'defaultServerUrl',
      `${definition}\nreturn serverUrl();`);
    const pref = store({server: 'wss://voice.example/api/preview/voice'});
    const pageUrl = () => 'ws://localhost:8790/';
    expect(choose({local: true}, false, pref, {server: 'server'}, {}, pageUrl)).toBe(pageUrl());
    expect(choose({local: false}, false, pref, {server: 'server'}, {}, pageUrl)).toBe(pref.get('server'));
  });

  it('is the only writer of the mode in app.js, and only for explicit choices', () => {
    const app = readFileSync(resolve(__dirname, '../harness/hosts/web/app.js'), 'utf8');
    const setMode = app.slice(
      app.indexOf('function setMode('),
      app.indexOf('\nfunction renderHostedConnection')
    );
    expect(setMode).toContain('{remember = false} = {}');
    expect(setMode).toContain('if (remember) rememberMode(pref, PREFS, mode, execution);');
    expect(app).not.toMatch(/pref\.set\(PREFS\.(mode|execution)\b/);
    // The Workspace page renders whenever something loads (the service-call stores can come before sign-in): it shows
    // the choice and never writes it.
    const page = app.slice(
      app.indexOf('function renderWorkspacePage('),
      app.indexOf('\nfunction shortPath')
    );
    expect(page).toContain('selectedTarget()');
    expect(page).not.toContain('remember');
    expect(page).not.toContain('setMode(');
  });
});
