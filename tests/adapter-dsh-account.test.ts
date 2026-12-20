/**
 * /live login and /live logout in DSH, as in the other hosts: the device flow against the
 * mock gateway, and the account's token as the key of an AmphionLive frontend on a server.
 */
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Context} from '@deepseek-ai/cordis';
import {afterAll, beforeAll, expect, it, vi} from 'vitest';
import {loadAccount} from '@amphionlive/core';
import {FakeAgent, FakeCommands} from './support/dsh-host.js';
import {FakeAudioEngine, FakeProvider} from './support/testkit/index.js';
import {liveCommand} from '../harness/hosts/dsh/src/commands.js';
import {AmphionLiveController} from '../harness/hosts/dsh/src/controller.js';
import type {DshAgent} from '../harness/hosts/dsh/src/dsh-types.js';
// @ts-expect-error: the mock gateway is plain JavaScript
import {startMockServer} from '../harness/hosts/web/mock_server.mjs';

let mock: {url: string; close: () => Promise<void>};
let home: string;

beforeAll(async () => {
  mock = await startMockServer({port: 0, deviceInterval: 0, invites: ['LC-TEST-0004']});
  home = await mkdtemp(join(tmpdir(), 'amphionlive-dsh-login-'));
});
afterAll(async () => {
  await mock.close();
  await rm(home, {recursive: true, force: true});
});

function dsh(dependencies: ConstructorParameters<typeof AmphionLiveController>[1]) {
  const ctx = new Context();
  const commands = new FakeCommands();
  ctx.provide('commands', commands);
  const controller = new AmphionLiveController(ctx, dependencies);
  commands.register(liveCommand(controller));
  const agent = new FakeAgent() as unknown as DshAgent;
  const run = async (line: string) =>
    (await commands.execute(agent, line, [], new AbortController().signal))!.result as {
      kind: string;
      text: string;
    };
  return {controller, agent, run};
}

it('says where to name a server before signing in without one', async () => {
  const configPath = join(home, 'none.json');
  await writeFile(configPath, JSON.stringify({frontend: {provider: 'codex'}}));
  const {controller, run} = dsh({configPath});
  try {
    const reply = await run('/live login');
    expect(reply.kind).toBe('success');
    expect(reply.text).toContain('frontend.websocketUrl');
    expect(reply.text).toContain(configPath);
  } finally {
    await controller.dispose();
  }
});

it('signs in with /live login, gives the voice frontend the account, and /live logout signs out', async () => {
  const configPath = join(home, 'config.json');
  const websocketUrl = mock.url.replace('http', 'ws');
  await writeFile(
    configPath,
    JSON.stringify({frontend: {provider: 'amphionlive-1', websocketUrl}})
  );
  const keys: (string | undefined)[] = [];
  const {controller, agent, run} = dsh({
    configPath,
    createAudioEngine: () => new FakeAudioEngine(),
    createFrontendProvider: config => {
      keys.push(config.apiKey);
      return new FakeProvider();
    },
  });
  vi.stubEnv('AMPHIONLIVE_LOGIN_BROWSER', '0');
  try {
    const started = await run('/live login');
    const pending = JSON.parse(await readFile(join(home, 'login-pending.json'), 'utf8')) as {
      user_code: string;
      server: string;
      client_name: string;
    };
    expect(pending).toMatchObject({server: mock.url, client_name: 'DSH'});
    expect(started.text).toContain(pending.user_code);
    expect((await run('/live login')).text).toContain('already waiting');

    // The page, signed in to the same server, approves the waiting code.
    const access = (await (
      await fetch(`${mock.url}/auth/invite/redeem`, {
        method: 'POST',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify({code: 'LC-TEST-0004', display_name: 'Lin', client: 'web'}),
      })
    ).json()) as {access_token: string};
    await fetch(`${mock.url}/auth/device/approve`, {
      method: 'POST',
      headers: {'content-type': 'application/json', authorization: `Bearer ${access.access_token}`},
      body: JSON.stringify({user_code: pending.user_code, approve: true}),
    });
    await vi.waitFor(
      async () =>
        expect((await loadAccount(join(home, 'account.json')))?.user?.display_name).toBe('Lin'),
      {timeout: 8000, interval: 100}
    );
    await vi.waitFor(() => expect(controller['loginCode']).toBeUndefined(), {timeout: 2000});
    await expect(readFile(join(home, 'login-pending.json'), 'utf8')).rejects.toThrow();

    await controller.startOwned(agent);
    await controller.stopOwned(agent);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^at_/);

    expect((await run('/live logout')).text).toBe(`Signed out of ${mock.url}.`);
    expect(await loadAccount(join(home, 'account.json'))).toBeUndefined();
    expect((await run('/live logout')).text).toContain('not signed in');
  } finally {
    vi.unstubAllEnvs();
    await controller.dispose();
  }
}, 20000);
