import {createHash} from 'node:crypto';
import {PUBLIC_ASSISTANT_IDENTITY} from '../public-web/public-identity.js';
import {readFile} from 'node:fs/promises';
/** Exchange the server-only service key for isolated visitor credentials; nothing here is browser storage. */
export function createPublicDelegation({pageModel, fetchImpl = fetch, workspaceUrl = '', workspaceOrigin = 'https://livecode.amphiondev.com'}) {
  const credentials = new Map();
  const originFor = model => {const url = new URL(model.url); url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'; return url;};
  async function token(visitorId) {
    if (!visitorId) throw new Error('visitor_required');
    const cached = credentials.get(visitorId);
    if (cached && cached.expires > Date.now() + 60000) return cached.token;
    if (cached?.pending) return cached.pending;
    const pending = (async () => {
      const model = await pageModel();
      if (!model.key) throw new Error('service_credential_required');
      const response = await fetchImpl(new URL('/auth/public/visitor', originFor(model)), {method: 'POST',
        headers: {'content-type': 'application/json', authorization: `Bearer ${model.key}`},
        body: JSON.stringify({visitor_id: visitorId}), signal: AbortSignal.timeout(15000)});
      const data = await response.json();
      if (!response.ok || typeof data.access_token !== 'string') throw new Error(data.error || 'visitor_exchange_failed');
      if (!/^public-[a-f0-9]{40}$/.test(data.user_id ?? '')) throw new Error('public_identity_scope');
      // Set the account's append slot, preserving existing text and avoiding repeated appends on token refresh.
      const headers = {'content-type': 'application/json', authorization: `Bearer ${data.access_token}`, origin: workspaceOrigin};
      const current = await fetchImpl(new URL('/auth/call-prompts', originFor(model)), {headers, signal: AbortSignal.timeout(15000)});
      const saved = await current.json();
      if (!current.ok || saved.admin_blocked || !saved.prompts) throw new Error('public_identity_unavailable');
      for (const mode of ['qa', 'delegation']) {
        const previous = saved.prompts[mode];
        if (previous && (previous.kind !== 'append' || typeof previous.instructions !== 'string')) throw new Error('public_identity_conflict');
        let text = previous?.instructions ?? '';
        const boundary = text.indexOf('\n\n');
        const first = boundary < 0 ? text : text.slice(0, boundary);
        // Replace only our exact previously deployed unmarked paragraph; preserve the user's following rules.
        if (createHash('sha256').update(first).digest('hex') === '2952055a4d60c86d34980ef45ce0a4e616525f1264fb11ac05cb81402c0028b7')
          text = boundary < 0 ? '' : text.slice(boundary + 2);
        if (text === PUBLIC_ASSISTANT_IDENTITY || text.startsWith(PUBLIC_ASSISTANT_IDENTITY + '\n\n')) continue;
        const instructions = PUBLIC_ASSISTANT_IDENTITY + (text ? '\n\n' + text : '');
        const result = await fetchImpl(new URL(`/auth/call-prompts/${mode}`, originFor(model)), {method: 'POST', headers,
          body: JSON.stringify({kind: 'append', instructions}), signal: AbortSignal.timeout(15000)});
        const profile = await result.json();
        if (!result.ok || profile.admin_blocked || profile.prompts?.[mode]?.kind !== 'append'
            || profile.prompts[mode].instructions !== instructions) throw new Error('public_identity_unavailable');
      }
      credentials.set(visitorId, {token: data.access_token, expires: Date.now() + Number(data.expires_in || 900) * 1000});
      return data.access_token;
    })();
    credentials.set(visitorId, {pending});
    try {return await pending;} catch (error) {credentials.delete(visitorId); throw error;}
  }
  async function proxy(request, response, pathname, visitorId) {
    const allowed = (pathname === '/auth/agents' && request.method === 'GET') || (pathname === '/auth/hosted' && ['GET', 'POST'].includes(request.method));
    if (!allowed) {response.writeHead(404); return response.end();}
    try {
      const credential = await token(visitorId), model = await pageModel();
      const result = await fetchImpl(new URL(pathname, originFor(model)), {method: request.method,
        headers: {authorization: `Bearer ${credential}`, 'content-type': 'application/json'},
        ...(request.method === 'POST' ? {body: '{}'} : {}), signal: AbortSignal.timeout(45000)});
      const data = await result.json();
      response.writeHead(result.status, {'content-type': 'application/json', 'cache-control': 'no-store'});
      response.end(JSON.stringify(data));
    } catch {
      response.writeHead(503, {'content-type': 'application/json', 'cache-control': 'no-store'});
      response.end(JSON.stringify({ok: false, error: 'delegation_unavailable'}));
    }
  }
  async function workspace(request, response, path, visitorId) {
    if (!workspaceUrl) {response.writeHead(404); return response.end();}
    try {
      const preview = path.startsWith('/demo-preview/');
      const headers = {};
      if (request.headers['content-type']) headers['content-type'] = request.headers['content-type'];
      if (preview && request.headers.origin) headers.origin = request.headers.origin;
      if (!preview) {headers.authorization = `Bearer ${await token(visitorId)}`; headers.origin = workspaceOrigin;}
      // Manage and preview tickets are scoped capabilities; never disclose the visitor access token.
      if (request.headers.authorization && !path.startsWith('/demo/session')) headers.authorization = request.headers.authorization;
      let body;
      if (!['GET', 'HEAD'].includes(request.method)) {
        const chunks = []; let size = 0;
        for await (const chunk of request) {size += chunk.length; if (size > 1048576) {response.writeHead(413); return response.end();} chunks.push(chunk);}
        body = Buffer.concat(chunks);
      }
      const result = await fetchImpl(new URL(path, workspaceUrl), {method: request.method, headers, ...(body ? {body} : {}), redirect: 'manual', signal: AbortSignal.timeout(30000)});
      const outgoing = {'cache-control': 'no-store'};
      for (const field of ['content-type', 'content-security-policy', 'x-content-type-options', 'content-disposition', 'location', 'access-control-allow-origin']) if (result.headers.has(field)) outgoing[field] = result.headers.get(field);
      let content = Buffer.from(await result.arrayBuffer());
      if (preview) {
        const publicOrigin = process.env.AMPHIONLIVE_PUBLIC_ORIGIN || 'https://live.fourhz.cn';
        if (outgoing['content-security-policy']) outgoing['content-security-policy'] = outgoing['content-security-policy']
          .replaceAll('https://live.amphiondev.com', publicOrigin)
          .replace(/frame-ancestors[^;]*/, `frame-ancestors ${publicOrigin} https://fourhz.cn https://fourhz.ai https://test.fourhz.cn https://test.fourhz.ai`);
        if (/text\/|javascript|json/.test(outgoing['content-type'] || '')) content = Buffer.from(content.toString('utf8')
          .replaceAll('https://live.amphiondev.com/demo-preview/', `${publicOrigin}/demo-preview/`));
      }
      if (preview && /\.robot-yard\.[^/]+\/style\.css(?:\?|$)/.test(path) && result.ok) {
        const layout = await readFile(new URL('../public-web/scene-game.css', import.meta.url), 'utf8');
        content = Buffer.concat([content, Buffer.from('\n' + layout)]);
      }
      response.writeHead(result.status, outgoing);
      response.end(content);
    } catch {
      response.writeHead(503, {'content-type': 'application/json'}); response.end(JSON.stringify({ok: false, error: 'workspace_unavailable'}));
    }
  }
  return {token, proxy, workspace};
}
