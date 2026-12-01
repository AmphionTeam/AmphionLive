// The stand-in gateway's preview invites (harness/hosts/web/mock_server.mjs): a code handed to testers never runs out
// and always signs in to the same account.
import {afterAll, beforeAll, expect, it} from 'vitest';
// @ts-expect-error: the mock gateway is plain JavaScript
import {startMockServer} from '../harness/hosts/web/mock_server.mjs';

let mock: {url: string; close: () => Promise<void>};

beforeAll(async () => {
  mock = await startMockServer({port: 0, invites: ['LC-DEMO-0001', 'LC-DEMO-0002']});
});
afterAll(async () => {
  await mock.close();
});

async function redeem(code: string, name: string) {
  const response = await fetch(`${mock.url}/auth/invite/redeem`, {method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({code, display_name: name, client: 'app'})});
  return {status: response.status, body: (await response.json()) as {user?: {id: string; display_name: string}; error?: string}};
}

it('lets a preview code sign in again and again, to the same account', async () => {
  const first = await redeem('LC-DEMO-0001', 'Ada');
  const again = await redeem('lc-demo-0001', 'Ada L.');
  expect([first.status, again.status]).toEqual([200, 200]);
  expect(again.body.user?.id).toBe(first.body.user?.id);
  expect(again.body.user?.display_name).toBe('Ada L.');
  const other = await redeem('LC-DEMO-0002', 'Grace');
  expect(other.body.user?.id).not.toBe(first.body.user?.id);
  expect((await redeem('LC-DEMO-9999', 'Eve')).body.error).toBe('invalid_invite');
});
