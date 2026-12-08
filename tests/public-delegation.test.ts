import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';
// @ts-expect-error plain Node module
import {createPublicDelegation} from '../harness/hosts/web/public-delegation.mjs';
// @ts-expect-error plain browser module
import {PUBLIC_ASSISTANT_IDENTITY} from '../harness/hosts/public-web/public-identity.js';
// @ts-expect-error plain browser module
import {Auth as PublicAuth} from '../harness/hosts/public-web/auth.js';
describe('isolated public delegation credentials', () => {
  it('preserves server delegation capability in the anonymous client', async () => {
    const auth = new PublicAuth({fetchImpl: async () => Response.json({local: true, publicDelegation: true})});
    expect((await auth.methods()).publicDelegation).toBe(true);
  });
  it('relocates preview assets and framing policy while retaining the opaque sandbox', async () => {
    const service = createPublicDelegation({pageModel: async () => ({url: 'ws://localhost/', key: 'secret'}), workspaceUrl: 'http://localhost:18869',
      fetchImpl: async () => new Response('<script src="https://live.amphiondev.com/demo-preview/scoped/script.js"></script>', {
        headers: {'content-type': 'text/html', 'content-security-policy': "sandbox allow-scripts; script-src https://live.amphiondev.com/demo-preview/scoped/; frame-ancestors https://live.amphiondev.com"},
      })});
    const response = {headers: {} as Record<string, string>, body: Buffer.alloc(0), writeHead(_status: number, headers: Record<string, string>) {this.headers = headers;}, end(body: Buffer) {this.body = body;}};
    await service.workspace({method: 'GET', headers: {}}, response, '/demo-preview/scoped/', undefined);
    expect(response.headers['content-security-policy']).toContain('sandbox allow-scripts');
    expect(response.headers['content-security-policy']).toContain('frame-ancestors https://live.fourhz.cn');
    expect(response.headers['content-security-policy']).not.toContain('live.amphiondev.com');
    expect(response.body.toString()).toContain('https://live.fourhz.cn/demo-preview/scoped/script.js');
  });
  it('exchanges service credential server-side and isolates concurrent visitors', async () => {
    const calls: Array<{url: string; init: any}> = [];
    const service = createPublicDelegation({pageModel: async () => ({url: 'ws://localhost:8765/', key: 'private-service'}),
      fetchImpl: async (url: URL, init: any) => {calls.push({url: String(url), init}); if (String(url).endsWith('/auth/public/visitor')) return Response.json({user_id: 'public-' + 'a'.repeat(40), access_token: `child-${JSON.parse(init.body).visitor_id}`, expires_in: 900});
        if (String(url).endsWith('/auth/call-prompts')) return Response.json({prompts: {qa: null, delegation: null}});
        const mode = String(url).split('/').at(-1)!; return Response.json({admin_blocked: false, prompts: {[mode]: {kind: 'append', instructions: JSON.parse(init.body).instructions}}});}});
    const [a, b, a2] = await Promise.all([service.token('visitor-a'), service.token('visitor-b'), service.token('visitor-a')]);
    expect(a).toBe(a2); expect(a).not.toBe(b); expect(calls.filter(call => call.url.endsWith('/auth/public/visitor'))).toHaveLength(2); expect(calls).toHaveLength(8);
    expect(calls[0].init.headers.authorization).toBe('Bearer private-service');
    expect(calls[0].url).toBe('http://localhost:8765/auth/public/visitor');
    expect(await service.token('visitor-a')).toBe(a); expect(calls).toHaveLength(8);
    const profiles = calls.filter(call => call.url.includes('/auth/call-prompts/'));
    expect(profiles).toHaveLength(4);
    for (const call of profiles) {
      expect(call.init.headers.authorization).toMatch(/^Bearer child-visitor-/);
      expect(JSON.parse(call.init.body)).toEqual({kind: 'append', instructions: PUBLIC_ASSISTANT_IDENTITY});
      expect(call.init.headers.origin).toBe('https://livecode.amphiondev.com');
    }
  });
  it('proxies scoped workspace tickets while keeping child credentials server-side', async () => {
    const calls: Array<{url: string; init: any}> = [];
    const service = createPublicDelegation({pageModel: async () => ({url: 'ws://localhost:8765/', key: 'service-secret'}), workspaceUrl: 'http://localhost:18869',
      fetchImpl: async (url: URL, init: any) => {calls.push({url: String(url), init}); return String(url).endsWith('/auth/public/visitor') ? Response.json({user_id: 'public-' + 'b'.repeat(40), access_token: 'private-child', expires_in: 900}) : String(url).endsWith('/auth/call-prompts') ? Response.json({prompts: {qa: null, delegation: null}}) : String(url).includes('/auth/call-prompts/') ? Response.json({admin_blocked: false, prompts: {[String(url).split('/').at(-1)!]: {kind: 'append', instructions: JSON.parse(init.body).instructions}}}) : Response.json({version: 1});}});
    const response = {status: 0, body: Buffer.alloc(0), writeHead(status: number) {this.status = status;}, end(body: Buffer) {this.body = body;}};
    await service.workspace({method: 'GET', headers: {authorization: 'Bearer scoped-manage'}}, response, '/demo/workspaces/blank/version', 'visitor-a');
    const workspace = calls.find(call => call.url.includes('/demo/workspaces/blank/version'))!;
    expect(workspace.url).toBe('http://localhost:18869/demo/workspaces/blank/version');
    expect(workspace.init.headers.authorization).toBe('Bearer scoped-manage');
    expect(workspace.init.headers.origin).toBe('https://livecode.amphiondev.com');
    expect(response.body.toString()).toContain('version'); expect(response.body.toString()).not.toContain('private-child');
  });
  it('does not cache or admit a visitor before both native identity profiles are acknowledged', async () => {
    let blocked = true, exchanges = 0;
    const service = createPublicDelegation({pageModel: async () => ({url: 'ws://localhost/', key: 'private-service'}),
      fetchImpl: async (url: URL, init: any) => {
        if (String(url).endsWith('/auth/public/visitor')) {exchanges++; return Response.json({user_id: 'public-' + 'c'.repeat(40), access_token: 'private-child', expires_in: 900});}
        if (String(url).endsWith('/auth/call-prompts')) return Response.json({prompts: {qa: null, delegation: null}});
        const mode = String(url).split('/').at(-1)!;
        return Response.json({admin_blocked: blocked && mode === 'delegation', prompts: {[mode]: {kind: 'append', instructions: JSON.parse(init.body).instructions}}});
      }});
    await expect(service.token('visitor-a')).rejects.toThrow('public_identity_unavailable');
    blocked = false;
    expect(await service.token('visitor-a')).toBe('private-child');
    expect(exchanges).toBe(2);
  });
  it('preserves existing appended user rules and sets identity only once across token refresh', async () => {
    const prompts: any = {qa: {kind: 'append', instructions: 'Keep my original synthetic preference.'}, delegation: null};
    let writes = 0;
    const fakeFetch = async (url: URL, init: any) => {
      if (String(url).endsWith('/auth/public/visitor')) return Response.json({user_id: 'public-' + 'd'.repeat(40), access_token: 'private-child', expires_in: 900});
      if (String(url).endsWith('/auth/call-prompts')) return Response.json({prompts});
      writes++; const mode = String(url).split('/').at(-1)!; prompts[mode] = JSON.parse(init.body); return Response.json({prompts});
    };
    for (let refresh = 0; refresh < 2; refresh++) {
      const service = createPublicDelegation({pageModel: async () => ({url: 'ws://localhost/', key: 'private-service'}), fetchImpl: fakeFetch});
      expect(await service.token('visitor-a')).toBe('private-child');
    }
    expect(writes).toBe(2);
    expect(prompts.qa.instructions).toBe(PUBLIC_ASSISTANT_IDENTITY + '\n\nKeep my original synthetic preference.');
  });
  it('replaces the deployed own identity block while preserving user rules and remaining idempotent', async () => {
    const initial = readFileSync(new URL('./fixtures/public-identity-initial.txt', import.meta.url), 'utf8');
    const userRule = 'Preserve this original synthetic account rule.';
    const prompts: any = {qa: {kind: 'append', instructions: initial + '\n\n' + userRule}, delegation: {kind: 'append', instructions: initial}};
    let writes = 0;
    const fetchImpl = async (url: URL, init: any) => {
      if (String(url).endsWith('/auth/public/visitor')) return Response.json({user_id: 'public-' + 'f'.repeat(40), access_token: 'private-child', expires_in: 900});
      if (String(url).endsWith('/auth/call-prompts')) return Response.json({prompts});
      writes++; const mode = String(url).split('/').at(-1)!; prompts[mode] = JSON.parse(init.body); return Response.json({prompts});
    };
    for (let refresh = 0; refresh < 2; refresh++) {
      const service = createPublicDelegation({pageModel: async () => ({url: 'ws://localhost/', key: 'private-service'}), fetchImpl});
      await service.token('visitor-a');
    }
    expect(writes).toBe(2);
    expect(prompts.qa.instructions).toBe(PUBLIC_ASSISTANT_IDENTITY + '\n\n' + userRule);
    expect(prompts.delegation.instructions).toBe(PUBLIC_ASSISTANT_IDENTITY);
    expect(prompts.qa.instructions).not.toContain(initial);
  });
  it('does not replace a visitor-owned replacement prompt with an appended identity slot', async () => {
    let writes = 0;
    const service = createPublicDelegation({pageModel: async () => ({url: 'ws://localhost/', key: 'private-service'}),
      fetchImpl: async (url: URL, init: any) => {
        if (String(url).endsWith('/auth/public/visitor')) return Response.json({user_id: 'public-' + 'e'.repeat(40), access_token: 'private-child', expires_in: 900});
        if (init.method === 'POST') writes++;
        return Response.json({prompts: {qa: {kind: 'replace', instructions: 'Preserve the original synthetic replacement.'}, delegation: null}});
      }});
    await expect(service.token('visitor-a')).rejects.toThrow('public_identity_conflict');
    expect(writes).toBe(0);
  });
  it('never writes identity rules to an account outside the public visitor scope', async () => {
    let requests = 0;
    const service = createPublicDelegation({pageModel: async () => ({url: 'ws://localhost/', key: 'private-service'}),
      fetchImpl: async () => {requests++; return Response.json({user_id: 'someone-else', access_token: 'private-token'});}});
    await expect(service.token('visitor-a')).rejects.toThrow('public_identity_scope');
    expect(requests).toBe(1);
  });
  it('does not expose token exchange failures and rejects missing visitor identity', async () => {
    const service = createPublicDelegation({pageModel: async () => ({url: 'ws://localhost:8765/', key: 'secret'}), fetchImpl: async () => Response.json({error: 'disabled'}, {status: 403})});
    await expect(service.token('')).rejects.toThrow('visitor_required');
    const response = {status: 0, body: '', writeHead(status: number) {this.status = status;}, end(body: string) {this.body = body;}};
    await service.proxy({method: 'GET'}, response, '/auth/agents', 'visitor-a');
    expect(response.status).toBe(503); expect(response.body).toContain('delegation_unavailable'); expect(response.body).not.toContain('secret');
  });
});
