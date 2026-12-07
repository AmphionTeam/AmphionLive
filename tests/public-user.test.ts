import {describe, it, expect} from 'vitest';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
// @ts-expect-error plain Node module
import {createPublicUser, observeWebSocket} from '../harness/hosts/web/public-user.mjs';

function response() {
  return {headers: {} as Record<string, string>, status: 0, body: '', setHeader(k: string, v: string) {this.headers[k] = v;}, writeHead(s: number) {this.status = s;}, end(b: string) {this.body = b;}};
}
function request(body: unknown, headers = {}) {
  return Object.assign(Readable.from([JSON.stringify(body)]), {method: 'POST', headers: {host: 'localhost:8791', ...headers}, socket: {encrypted: false}});
}
describe('public demo usage', () => {
  it('sets a host-only partitioned HTTPS visitor cookie without allowing parent origins as socket origins', () => {
    const service = createPublicUser({file: '/unused', secret: 'synthetic-fixed-secret'});
    const req = request({}, {host: 'live.fourhz.cn', origin: 'https://live.fourhz.cn'});
    const res = response();
    const visitor = service.identity(req, res);
    const parts = res.headers['Set-Cookie'].split(';').map((part: string) => part.trim());
    expect(parts.slice(1).sort()).toEqual(['HttpOnly', 'Max-Age=31536000', 'Partitioned', 'Path=/', 'SameSite=None', 'Secure'].sort());
    expect(parts.some((part: string) => part.toLowerCase().startsWith('domain='))).toBe(false);
    expect(service.identity(request({}, {host: 'live.fourhz.cn', cookie: parts[0]}))).toBe(visitor);
    expect(service.sameOrigin(req)).toBe(true);
    for (const origin of ['https://fourhz.ai', 'https://fourhz.cn', 'null', 'https://evil.example']) {
      expect(service.sameOrigin(request({}, {host: 'live.fourhz.cn', origin}))).toBe(false);
    }
  });
  it('keeps signed visitor identity, persists transcripts, protects stats and rejects forged cookies', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'public-user-'));
    try {
      const file = join(dir, 'events.jsonl');
      const service = createPublicUser({file, adminKey: 'private-key', secret: 'persisted-secret'});
      const res = response();
      await service.handle(request({type: 'message', role: 'user', text: 'hello', scene: 'plain'}), res, '/user/events');
      expect(res.status).toBe(200);
      const cookie = res.headers['Set-Cookie'].split(';')[0];
      const visitor = JSON.parse(res.body).visitorId;
      expect(service.identity(request({}, {cookie}))).toBe(visitor);
      expect(service.identity(request({}, {cookie: cookie + 'x'}))).toBeUndefined();
      expect(service.identity(request({}, {cookie: cookie.replace(/.$/, 'é')}))).toBeUndefined();
      await service.handle(request({type: 'scene', scene: '__proto__'}, {cookie}), response(), '/user/events');
      expect(JSON.parse((await readFile(file, 'utf8')).trim().split('\n')[0])).toMatchObject({visitorId: visitor, role: 'user', text: 'hello'});
      const denied = response();
      await service.handle(Object.assign(request({}), {method: 'GET'}), denied, '/user/stats');
      expect(denied.status).toBe(403);
      const stats = response();
      await service.handle(Object.assign(request({}, {authorization: 'Bearer private-key'}), {method: 'GET'}), stats, '/user/stats');
      expect(JSON.parse(stats.body)).toMatchObject({visitors: 1, messages: 1});
      expect(JSON.parse(stats.body).scenes['__proto__']).toBe(1);
      const cross = response();
      await service.handle(request({type: 'visit'}, {origin: 'https://evil.test'}), cross, '/user/events');
      expect(cross.status).toBe(403);
    } finally {await rm(dir, {recursive: true, force: true});}
  });
  it('observes split and fragmented websocket text without recording audio', () => {
    const messages: unknown[] = [];
    const observe = observeWebSocket((value: unknown) => messages.push(value));
    const data = Buffer.from(JSON.stringify({type: 'reply.done', text: 'hello'}));
    const frame = Buffer.concat([Buffer.from([129, data.length]), data]);
    observe(frame.subarray(0, 4)); observe(frame.subarray(4));
    const a = Buffer.from('{"x":'), b = Buffer.from('1}');
    observe(Buffer.concat([Buffer.from([1, a.length]), a, Buffer.from([128, b.length]), b]));
    observe(Buffer.from([130, 2, 1, 2]));
    expect(messages).toEqual([{type: 'reply.done', text: 'hello'}, {x: 1}]);
  });
});
