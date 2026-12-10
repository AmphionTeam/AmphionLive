// harness/hosts/web/auth.js in local mode: no accounts, no credential on the socket.
import {describe, expect, it} from 'vitest';
// @ts-expect-error a plain browser module without types
import {Auth} from '../harness/hosts/web/auth.js';

function fakeFetch(routes: Record<string, {status: number; body: unknown}>) {
  const calls: Array<{path: string; headers: Record<string, string>}> = [];
  const fetchImpl = async (url: string, init: {headers?: Record<string, string>} = {}) => {
    calls.push({path: url, headers: init.headers ?? {}});
    const route = routes[url] ?? {status: 404, body: {ok: false, error: 'not_found'}};
    return new Response(JSON.stringify(route.body), {
      status: route.status,
      headers: {'content-type': 'application/json'},
    });
  };
  return {fetchImpl, calls};
}

describe('Auth', () => {
  it('reads a local server from /auth/methods', async () => {
    const {fetchImpl} = fakeFetch({'/auth/methods': {status: 200, body: {local: true}}});
    expect(await new Auth({fetchImpl}).methods()).toEqual({local: true, feishu: false, invite: false});
  });

  it('carries the standalone editor capability without granting Local setup', async () => {
    const model = {url: 'wss://voice.example/api/preview/voice', key: false, editable: true};
    const {fetchImpl} = fakeFetch({'/auth/methods': {status: 200, body: {local: true, model}}});
    expect(await new Auth({fetchImpl}).methods()).toEqual({local: true, feishu: false, invite: false, model});
  });

  it('keeps reading a gateway as before', async () => {
    const {fetchImpl} = fakeFetch({'/auth/methods': {status: 200, body: {feishu: true}}});
    expect(await new Auth({fetchImpl}).methods()).toEqual({feishu: true, invite: true});
    expect(await new Auth({fetchImpl: fakeFetch({}).fetchImpl}).methods()).toEqual({feishu: false, invite: true});
  });

  it('signs in locally without a credential', async () => {
    const {fetchImpl, calls} = fakeFetch({});
    const auth = new Auth({fetchImpl});
    auth.useLocal();
    expect(auth.signedIn).toBe(true);
    expect(auth.displayName).toBe('This computer');
    expect(await auth.bearer()).toBe('');
    expect(await auth.socketCredential()).toEqual({});
    await expect(auth.api('GET', '/auth/agents')).rejects.toMatchObject({status: 404});
    expect(calls.every(call => !('Authorization' in call.headers))).toBe(true);
  });
});
