import {createServer, request as httpRequest} from 'node:http';
import {request as httpsRequest, Agent} from 'node:https';
import {pathToFileURL} from 'node:url';
import {Transform} from 'node:stream';
import {StringDecoder} from 'node:string_decoder';
import {createGunzip} from 'node:zlib';

const HOSTS = new Map([
  ['live.fourhz.ai', 'https://live.fourhz.cn'],
  ['preview.live.fourhz.ai', 'https://preview.live.fourhz.cn'],
]);
const HOP = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'];
const agent = new Agent({keepAlive: true, maxSockets: 128, maxFreeSockets: 16});
export const relocate = value => String(value)
  .replaceAll('https://preview.live.fourhz.cn', 'https://preview.live.fourhz.ai')
  .replaceAll('https://live.fourhz.cn', 'https://live.fourhz.ai')
  .replaceAll('wss://live.fourhz.cn', 'wss://live.fourhz.ai');

export function createRelocationStream() {
  const decoder = new StringDecoder('utf8'); let pending = '', size = 0;
  return new Transform({
    transform(chunk, encoding, callback) {
      size += chunk.length;
      if (size > 8 * 1024 * 1024) return callback(new Error('upstream_text_too_large'));
      pending += decoder.write(chunk);
      let cut = Math.max(0, pending.length - 128);
      for (const prefix of ['https://', 'wss://']) {
        const at = pending.lastIndexOf(prefix, cut);
        if (at >= 0 && at + 64 > cut) cut = at;
      }
      if (cut && /[\uD800-\uDBFF]/.test(pending[cut - 1])) cut--;
      this.push(relocate(pending.slice(0, cut))); pending = pending.slice(cut); callback();
    },
    flush(callback) {this.push(relocate(pending + decoder.end())); callback();},
  });
}

function withoutHop(headers) {
  const result = {...headers};
  for (const field of [...HOP, ...String(headers.connection || '').toLowerCase().split(',').map(x => x.trim())]) delete result[field];
  return result;
}

/** Fixed upstreams only. No service keys or visitor state are stored on the relay. */
export function createRelay({origins = HOSTS, upstreamHosts = new Map(), requestImpl, upstreamAgent = agent} = {}) {
  function prepare(req) {
    const origin = origins.get(req.headers.host);
    if (!origin || !req.url?.startsWith('/') || req.url.startsWith('//') || req.method === 'CONNECT') return;
    // Sandboxed workspace pages have an opaque origin. Their scoped preview ticket is
    // verified by the upstream for each request; never extend this exception to app/auth/WS paths.
    const opaquePreview = req.headers.origin === 'null' && ['GET', 'HEAD', 'OPTIONS', 'PUT'].includes(req.method)
      && /^\/demo-preview\/[A-Za-z0-9_.-]+\//.test(req.url);
    if (req.headers.host === 'live.fourhz.ai' && req.headers.origin
      && req.headers.origin !== 'https://live.fourhz.ai' && !opaquePreview) return;
    const target = new URL(origin), headers = withoutHop(req.headers);
    headers.host = upstreamHosts.get(req.headers.host) || target.host;
    // Preserve the original server's same-origin checks after TLS termination at our fixed public host.
    if (headers.origin === 'https://live.fourhz.ai') headers.origin = 'https://live.fourhz.cn';
    if (headers.origin === 'https://preview.live.fourhz.ai') headers.origin = 'https://preview.live.fourhz.cn';
    // Compress the large, capability-scoped preview assets on the cross-border hop.
    headers['accept-encoding'] = req.url.startsWith('/demo-preview/') ? 'gzip' : 'identity';
    for (const field of Object.keys(headers)) if (field.startsWith('x-forwarded-') || field === 'forwarded') delete headers[field];
    headers['x-forwarded-proto'] = 'https';
    return {target, headers};
  }
  function forward(req, prepared, cb) {
    const {target, headers} = prepared;
    const send = requestImpl || (target.protocol === 'https:' ? httpsRequest : httpRequest);
    return send({protocol: target.protocol, hostname: target.hostname, port: target.port || undefined,
      path: req.url, method: req.method, headers, timeout: 65000,
      ...(target.protocol === 'https:' ? {agent: upstreamAgent} : {})}, cb);
  }
  const server = createServer((req, res) => {
    const prepared = prepare(req);
    if (!prepared) {res.writeHead(403); res.end(); return;}
    const fail = () => {if (!res.headersSent) {res.writeHead(502, {'content-type': 'application/json', 'cache-control': 'no-store'}); res.end('{"error":"live_origin_unavailable"}');} else res.destroy();};
    const pathname = new URL(req.url, 'http://relay').pathname;
    const shell = req.headers.host === 'live.fourhz.ai' && req.method === 'GET' && pathname === '/public-shell';
    const bootstrap = req.headers.host === 'live.fourhz.ai' && req.method === 'POST' && pathname === '/user/bootstrap';
    if (bootstrap && req.headers.origin !== 'https://live.fourhz.ai') {res.writeHead(403); res.end(); return;}
    if (bootstrap) delete prepared.headers['content-length'];
    const outgoing = shell || bootstrap ? {...req, url: '/app/', method: 'GET'} : req;
    const upstream = forward(outgoing, prepared, reply => {
      if (bootstrap) {
        if (reply.statusCode !== 200) {reply.resume(); fail(); return;}
        const headers = {'cache-control': 'no-store'};
        if (reply.headers['set-cookie']) headers['set-cookie'] = reply.headers['set-cookie'];
        res.writeHead(204, headers); res.end(); reply.destroy(); return;
      }
      const headers = withoutHop(reply.headers);
      if (shell && reply.statusCode === 200) {
        delete headers['set-cookie'];
        headers['cache-control'] = 'public, max-age=0, s-maxage=600, must-revalidate';
      }
      for (const field of ['content-security-policy', 'location', 'access-control-allow-origin', 'refresh'])
        if (typeof headers[field] === 'string') headers[field] = relocate(headers[field]);
      // Keep CSP/sandbox directives intact; relocate only the two exact service origins.
      const text = /^(text\/|application\/(?:javascript|json|manifest\+json|x-javascript))/i.test(headers['content-type'] || '');
      if (!text || req.method === 'HEAD' || [204, 304].includes(reply.statusCode)) {
        res.writeHead(reply.statusCode || 502, headers); reply.pipe(res); return;
      }
      const encoding = String(headers['content-encoding'] || 'identity').toLowerCase();
      if (!['identity', 'gzip'].includes(encoding)) {reply.resume(); fail(); return;}
      if (encoding === 'gzip') delete headers['content-length'];
      delete headers['content-encoding']; delete headers.etag; delete headers['content-md5'];
      // The fixed .cn -> .ai replacements have identical byte length.
      // Stream HTML immediately so its CSS/module requests need not wait for the full backhaul transfer.
      res.writeHead(reply.statusCode || 502, headers);
      const rewritten = createRelocationStream();
      rewritten.on('error', fail);
      if (encoding === 'gzip') {
        const decoded = createGunzip(); decoded.on('error', fail);
        reply.pipe(decoded).pipe(rewritten).pipe(res);
      } else reply.pipe(rewritten).pipe(res);
      reply.on('error', fail);
    });
    upstream.on('timeout', () => upstream.destroy()); upstream.on('error', fail);
    req.on('aborted', () => upstream.destroy());
    res.on('close', () => {if (!res.writableEnded) upstream.destroy();});
    req.pipe(upstream);
  });
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    const prepared = prepare(req);
    if (!prepared || String(req.headers.upgrade).toLowerCase() !== 'websocket') {socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return;}
    prepared.headers.connection = 'Upgrade'; prepared.headers.upgrade = 'websocket';
    const upstream = forward(req, prepared);
    let peer;
    upstream.on('upgrade', (reply, remote, remoteHead) => {
      peer = remote;
      upstream.setTimeout(0); remote.setTimeout(3600000, () => remote.destroy());
      remote.setNoDelay(true); socket.setNoDelay(true);
      const lines = [`HTTP/1.1 ${reply.statusCode} ${reply.statusMessage}`];
      for (const [key, value] of Object.entries(reply.headers))
        for (const item of Array.isArray(value) ? value : [value]) if (item !== undefined) lines.push(`${key}: ${item}`);
      socket.write(lines.join('\r\n') + '\r\n\r\n');
      if (remoteHead.length) socket.write(remoteHead);
      if (head.length) remote.write(head);
      remote.on('error', () => socket.destroy()); remote.on('close', () => socket.destroy());
      socket.pipe(remote); remote.pipe(socket);
    });
    upstream.on('response', reply => {socket.end(`HTTP/1.1 ${reply.statusCode || 502} Live unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); reply.resume();});
    upstream.on('error', () => {if (!peer) socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'); else socket.destroy();});
    upstream.on('timeout', () => upstream.destroy());
    socket.on('close', () => {upstream.destroy(); peer?.destroy();});
    upstream.end();
  });
  server.headersTimeout = 15000;
  server.requestTimeout = 70000;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createRelay();
  server.listen(Number(process.env.PORT || 18900), '127.0.0.1', () => console.log('FourHz Live relay listening on loopback'));
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {server.close(); setTimeout(() => process.exit(0), 30000).unref();});
}
