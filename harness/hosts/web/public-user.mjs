/** Anonymous visitor identities and append-only public-demo usage history. */
import {randomUUID, randomBytes, createHmac, timingSafeEqual} from 'node:crypto';
import {mkdir, appendFile, readFile} from 'node:fs/promises';
import {dirname} from 'node:path';

export function createPublicUser({file, adminKey = '', secret = randomBytes(32)}) {
  let writes = Promise.resolve();
  const sign = value => createHmac('sha256', secret).update(value).digest('hex');
  const equal = (a, b) => typeof a === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  function identity(request, response) {
    const cookie = /(?:^|;\s*)amphion_visitor=([^;]+)/.exec(request.headers.cookie ?? '')?.[1] ?? '';
    const [id, signature] = cookie.split('.');
    if (/^[\da-f-]{36}$/.test(id ?? '') && equal(signature, sign(id))) return id;
    if (!response) return undefined;
    const visitor = randomUUID();
    response.setHeader('Set-Cookie', `amphion_visitor=${visitor}.${sign(visitor)}; Path=/; HttpOnly; SameSite=None; Secure; Partitioned; Max-Age=31536000`);
    return visitor;
  }
  function record(event) {
    const work = writes.catch(() => {}).then(async () => {
      await mkdir(dirname(file), {recursive: true, mode: 0o700});
      await appendFile(file, `${JSON.stringify({...event, at: new Date().toISOString()})}\n`, {mode: 0o600});
    });
    writes = work;
    return work;
  }
  function sameOrigin(request) {
    const origin = request.headers.origin;
    if (!origin) return request.headers['sec-fetch-site'] !== 'cross-site';
    try { return new URL(origin).host === request.headers.host; } catch { return false; }
  }
  async function handle(request, response, pathname) {
    const send = (status, value) => {response.writeHead(status, {'content-type': 'application/json', 'cache-control': 'no-store'}); response.end(JSON.stringify(value));};
    if (!sameOrigin(request)) return send(403, {error: 'origin'});
    if (pathname === '/user/events' && request.method === 'POST') {
      const visitorId = identity(request, response);
      let body = '';
      try {
        for await (const chunk of request) {
          body += chunk;
          if (Buffer.byteLength(body) > 65536) return send(413, {error: 'too_large'});
        }
        const event = JSON.parse(body);
        if (!['visit', 'scene', 'session.start', 'session.end', 'message'].includes(event.type)) return send(400, {error: 'event_type'});
        if (event.type === 'message' && (!['user', 'assistant'].includes(event.role) || typeof event.text !== 'string')) return send(400, {error: 'message'});
        await record({visitorId, type: event.type, scene: String(event.scene ?? '').slice(0, 200), sessionId: String(event.sessionId ?? '').slice(0, 100), ...(event.type === 'message' ? {role: event.role, text: event.text.slice(0, 32000)} : {})});
        return send(200, {ok: true, visitorId});
      } catch (error) { return send(error instanceof SyntaxError ? 400 : 500, {error: error instanceof SyntaxError ? 'json' : 'storage'}); }
    }
    if (['/user/stats', '/user/history'].includes(pathname) && request.method === 'GET') {
      if (!adminKey || !equal(request.headers.authorization, `Bearer ${adminKey}`)) return send(403, {error: 'forbidden'});
      await writes.catch(() => {});
      const events = (await readFile(file, 'utf8').catch(error => {if (error.code === 'ENOENT') return ''; throw error;})).split('\n').filter(Boolean).map(line => JSON.parse(line));
      if (pathname === '/user/history') return send(200, {events});
      const scenes = Object.create(null);
      for (const event of events) if (event.type === 'scene') scenes[event.scene] = (scenes[event.scene] ?? 0) + 1;
      return send(200, {visitors: new Set(events.map(event => event.visitorId)).size, sessions: events.filter(event => event.type === 'session.start').length, messages: events.filter(event => event.type === 'message').length, scenes});
    }
    send(404, {error: 'not_found'});
  }
  return {identity, sameOrigin, handle, record};
}

/** Observe JSON WebSocket text frames without changing the byte stream, including fragmented frames. */
export function observeWebSocket(onMessage) {
  let pending = Buffer.alloc(0), fragments = [], fragmentType = 0, total = 0;
  return chunk => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 2) {
      const first = pending[0], masked = Boolean(pending[1] & 128);
      let size = pending[1] & 127, offset = 2;
      if (size === 126) {if (pending.length < 4) return; size = pending.readUInt16BE(2); offset = 4;}
      if (size === 127) {if (pending.length < 10) return; const n = pending.readBigUInt64BE(2); if (n > 16_777_216n) {pending = Buffer.alloc(0); return;} size = Number(n); offset = 10;}
      if (masked) offset += 4;
      if (pending.length < offset + size) return;
      let payload = pending.subarray(offset, offset + size);
      if (masked) {const key = pending.subarray(offset - 4, offset); payload = Buffer.from(payload); for (let i = 0; i < payload.length; i++) payload[i] ^= key[i % 4];}
      pending = pending.subarray(offset + size);
      const opcode = first & 15;
      if (opcode >= 8) continue;
      if (opcode !== 0) {fragments = []; total = 0; fragmentType = opcode;}
      if (fragmentType !== 1) continue;
      total += payload.length;
      if (total > 1_048_576) {fragments = []; fragmentType = 0; continue;}
      fragments.push(payload);
      if (first & 128) {
        const text = Buffer.concat(fragments).toString('utf8'); fragments = []; fragmentType = 0;
        try {onMessage(JSON.parse(text));} catch { /* Ignore non-JSON protocol messages. */ }
      }
    }
  };
}
