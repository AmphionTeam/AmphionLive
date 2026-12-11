import {mkdtemp, readFile, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {writeFile} from 'node:fs/promises';
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import {AmphionLiveController} from '@amphionlive/controller';
import {
  AccountError,
  accountAccessToken,
  accountPath,
  gatewayOrigin,
  loadAccount,
  saveAccount,
  signOut,
  startDeviceLogin,
  waitForApproval,
} from '@amphionlive/core';
// @ts-expect-error: the mock gateway is plain JavaScript
import {startMockServer} from '../harness/hosts/web/mock_server.mjs';

const fast = {sleep: () => Promise.resolve()};

describe('account sign-in (device flow)', () => {
  let mock: {url: string; close: () => Promise<void>};
  let dir: string;
  let config: string;

  beforeAll(async () => {
    mock = await startMockServer({port: 0, deviceInterval: 0, invites: ['LC-TEST-0001', 'LC-TEST-0002', 'LC-TEST-0003']});
    dir = await mkdtemp(join(tmpdir(), 'amphionlive-account-'));
    config = join(dir, 'config.json');
  });
  afterAll(async () => {
    await mock.close();
    await rm(dir, {recursive: true, force: true});
  });

  /** Someone signed in on the web page: an account access token, as the page holds it. */
  async function webAccess(code: string): Promise<string> {
    const response = await fetch(`${mock.url}/auth/invite/redeem`, {method: 'POST', headers: {'content-type': 'application/json'},
      body: JSON.stringify({code, display_name: 'Ada', client: 'web'})});
    return ((await response.json()) as {access_token: string}).access_token;
  }

  it('maps the voice socket to the gateway origin', () => {
    expect(gatewayOrigin('wss://live.example.com/v1/realtime?model=x')).toBe('https://live.example.com');
    expect(gatewayOrigin('ws://127.0.0.1:8765/')).toBe('http://127.0.0.1:8765');
  });

  it('signs in once the code is approved, then makes voice tokens from the saved account', async () => {
    const grant = await startDeviceLogin(mock.url, 'Pi · test');
    expect(grant.user_code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(grant.verification_uri_complete).toContain(grant.user_code);
    // Not approved yet: the host keeps waiting.
    const pending = await fetch(`${mock.url}/auth/device/token`, {method: 'POST', headers: {'content-type': 'application/json'},
      body: JSON.stringify({device_code: grant.device_code})});
    expect(((await pending.json()) as {error: string}).error).toBe('authorization_pending');
    // The page approves it, as the person signed in there.
    const access = await webAccess('LC-TEST-0001');
    const approved = await fetch(`${mock.url}/auth/device/approve`, {method: 'POST',
      headers: {'content-type': 'application/json', authorization: `Bearer ${access}`},
      body: JSON.stringify({user_code: grant.user_code, approve: true})});
    expect(approved.status).toBe(200);
    const tokens = await waitForApproval(mock.url, grant, fast);
    expect(tokens.refresh_token).toMatch(/^rt_/);
    expect(tokens.user?.display_name).toBe('Ada');

    await saveAccount(accountPath(config), {server: mock.url, refresh_token: tokens.refresh_token, user: tokens.user, saved: 1});
    expect((await stat(accountPath(config))).mode & 0o777).toBe(0o600);
    const token = await accountAccessToken(config, mock.url.replace('http', 'ws'));
    expect(token).toMatch(/^at_/);
    // The refresh token rotates, and the new one is kept.
    const saved = await loadAccount(accountPath(config));
    expect(saved?.refresh_token).not.toBe(tokens.refresh_token);
    expect(await accountAccessToken(config, mock.url.replace('http', 'ws'))).toMatch(/^at_/);
    // Another server's front end does not get this account.
    expect(await accountAccessToken(config, 'ws://127.0.0.1:1/')).toBeUndefined();

    const gone = await signOut(config);
    expect(gone?.server).toBe(mock.url);
    await expect(readFile(accountPath(config), 'utf8')).rejects.toThrow();
  });

  it('reports a declined code', async () => {
    const grant = await startDeviceLogin(mock.url, 'Pi · test');
    const access = await webAccess('LC-TEST-0002');
    await fetch(`${mock.url}/auth/device/approve`, {method: 'POST',
      headers: {'content-type': 'application/json', authorization: `Bearer ${access}`},
      body: JSON.stringify({user_code: grant.user_code, approve: false})});
    await expect(waitForApproval(mock.url, grant, fast)).rejects.toMatchObject({code: 'access_denied'});
  });

  it('slows down when asked and gives up when the code expires', async () => {
    let calls = 0;
    const replies = [{error: 'slow_down'}, {error: 'authorization_pending'}, {error: 'expired_token'}];
    const waits: number[] = [];
    const fetchImpl = (async () => {
      const body = replies[Math.min(calls++, replies.length - 1)];
      return new Response(JSON.stringify(body), {status: 400});
    }) as typeof fetch;
    const grant = {device_code: 'lcd_x', user_code: 'ABCD-EFGH', verification_uri: 'x', expires_in: 600, interval: 5};
    const error = await waitForApproval('http://gateway', grant, {fetchImpl, sleep: async ms => void waits.push(ms)}).catch(e => e);
    expect(error).toBeInstanceOf(AccountError);
    expect(error.code).toBe('expired_token');
    expect(waits).toEqual([5000, 10000, 10000]);
  });

  it('runs /live login through the controller: waits in the background, saves the account, /live logout clears it', async () => {
    const home = await mkdtemp(join(tmpdir(), 'amphionlive-login-'));
    const configPath = join(home, 'config.json');
    await writeFile(configPath, JSON.stringify({frontend: {provider: 'amphionlive-1', websocketUrl: mock.url.replace('http', 'ws')}}));
    const notes: string[] = [];
    const stub = (extra: Record<string, unknown>) => new Proxy(extra, {get: (target, key) => key in target ? target[key as string] : () => undefined});
    const adapter = stub({ui: stub({notify: (message: string) => void notes.push(message)}), completionModel: undefined});
    const shell = stub({product: 'Pi', composer: 'editor', talk: {}, interactive: () => false});
    vi.stubEnv('AMPHIONLIVE_LOGIN_BROWSER', '0');
    try {
      const controller = new AmphionLiveController(adapter as never, shell as never, {configPath});
      await controller.run('login');
      const pendingFile = join(home, 'login-pending.json');
      const pending = JSON.parse(await readFile(pendingFile, 'utf8')) as {user_code: string; server: string};
      expect(pending.server).toBe(mock.url);
      expect(notes.at(-1)).toContain(pending.user_code);
      // The page (signed in to the same server) approves the waiting code.
      const access = await (await fetch(`${mock.url}/auth/invite/redeem`, {method: 'POST', headers: {'content-type': 'application/json'},
        body: JSON.stringify({code: 'LC-TEST-0003', display_name: 'Grace', client: 'web'})})).json() as {access_token: string};
      await fetch(`${mock.url}/auth/device/approve`, {method: 'POST',
        headers: {'content-type': 'application/json', authorization: `Bearer ${access.access_token}`},
        body: JSON.stringify({user_code: pending.user_code, approve: true})});
      await vi.waitFor(async () => expect((await loadAccount(join(home, 'account.json')))?.user?.display_name).toBe('Grace'),
        {timeout: 8000, interval: 100});
      await vi.waitFor(() => expect(notes.at(-1)).toContain('Grace'), {timeout: 2000});
      await expect(readFile(pendingFile, 'utf8')).rejects.toThrow();
      await controller.run('logout');
      expect(await loadAccount(join(home, 'account.json'))).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
      await rm(home, {recursive: true, force: true});
    }
  }, 20000);
});
