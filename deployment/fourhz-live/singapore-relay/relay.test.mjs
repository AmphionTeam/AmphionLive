import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer, request} from 'node:http';
import {once} from 'node:events';
import {createRelay} from './relay.mjs';

async function listen(server) {server.listen(0, '127.0.0.1'); await once(server, 'listening'); return server.address().port;}
function get(port, {path = '/', host = 'live.fourhz.ai', origin, cookie, method = 'GET'} = {}) {
  return new Promise((resolve, reject) => {
    const req = request({hostname: '127.0.0.1', port, path, method, headers: {host, ...(origin ? {origin} : {}), ...(cookie ? {cookie} : {})}}, res => {
      const chunks = []; res.on('data', b => chunks.push(b)); res.on('end', () => resolve({status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks)}));
    }); req.on('error', reject); req.end();
  });
}
test('relocates public and opaque preview origins while preserving isolation and binary bytes', async () => {
  const seen = [];
  const upstream = createServer((req, res) => {
    seen.push(req.headers);
    if (req.url === '/image') {res.writeHead(200, {'content-type': 'image/png'}); return res.end(Buffer.from([0, 255, 128, 32]));}
    res.writeHead(200, {'content-type': 'application/json', 'content-security-policy': "sandbox allow-scripts; script-src https://live.fourhz.cn/demo-preview/ticket/; frame-ancestors https://live.fourhz.cn", 'set-cookie': 'amphion_visitor=signed; Secure; HttpOnly; SameSite=None; Partitioned; Path=/', 'location': 'https://preview.live.fourhz.cn/project/'});
    res.end('{"preview_origin":"https://preview.live.fourhz.cn","socket":"wss://live.fourhz.cn/"}');
  });
  const upstreamPort = await listen(upstream);
  const origins = new Map(['live.fourhz.ai', 'preview.live.fourhz.ai'].map(h => [h, `http://127.0.0.1:${upstreamPort}`]));
  const relay = createRelay({origins}); const port = await listen(relay);
  try {
    const result = await get(port, {origin: 'https://live.fourhz.ai', cookie: 'amphion_visitor=private-a'});
    assert.equal(result.status, 200);
    assert.deepEqual(JSON.parse(result.body), {preview_origin: 'https://preview.live.fourhz.ai', socket: 'wss://live.fourhz.ai/'});
    assert.equal(result.headers.location, 'https://preview.live.fourhz.ai/project/');
    assert.match(result.headers['content-security-policy'], /^sandbox allow-scripts;/);
    assert.match(result.headers['content-security-policy'], /script-src https:\/\/live.fourhz.ai\/demo-preview\/ticket\//);
    assert.match(result.headers['set-cookie'][0], /HttpOnly; SameSite=None; Partitioned/);
    assert.equal(seen[0].origin, 'https://live.fourhz.cn'); assert.equal(seen[0].cookie, 'amphion_visitor=private-a');
    await get(port, {cookie: 'amphion_visitor=private-b'});
    assert.equal(seen[1].cookie, 'amphion_visitor=private-b');
    assert.equal((await get(port, {host: 'evil.example'})).status, 403);
    assert.equal((await get(port, {origin: 'https://evil.example'})).status, 403);
    assert.equal((await get(port, {path: '//evil.example/'})).status, 403);
    assert.deepEqual((await get(port, {path: '/image'})).body, Buffer.from([0, 255, 128, 32]));
    const preview = await get(port, {host: 'preview.live.fourhz.ai', origin: 'null'});
    assert.equal(preview.status, 200); assert.equal(seen.at(-1).origin, 'null');
  } finally {relay.close(); upstream.close();}
});
test('streams a websocket handshake, subprotocol, head bytes and duplex binary without rewriting frames', async () => {
  const upstream = createServer(), sockets = [];
  let upstreamHeaders;
  upstream.on('upgrade', (req, socket, head) => {
    sockets.push(socket); upstreamHeaders = req.headers;
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: test\r\nSec-WebSocket-Protocol: livecode.pcm.v1\r\n\r\n');
    socket.write(Buffer.from([130, 2, 9, 8]));
    if (head.length) socket.write(head);
    socket.on('data', b => socket.write(b));
  });
  const upstreamPort = await listen(upstream), relay = createRelay({origins: new Map([['live.fourhz.ai', `http://127.0.0.1:${upstreamPort}`]])});
  const port = await listen(relay);
  let client;
  try {
    const req = request({hostname: '127.0.0.1', port, headers: {host: 'live.fourhz.ai', origin: 'https://live.fourhz.ai', cookie: 'amphion_visitor=signed', connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', 'sec-websocket-version': '13', 'sec-websocket-protocol': 'livecode.pcm.v1'}});
    const upgraded = once(req, 'upgrade'); req.end();
    const [reply, socket, head] = await upgraded; client = socket;
    assert.equal(reply.statusCode, 101); assert.equal(reply.headers['sec-websocket-protocol'], 'livecode.pcm.v1');
    assert.equal(upstreamHeaders.origin, 'https://live.fourhz.cn'); assert.equal(upstreamHeaders.cookie, 'amphion_visitor=signed');
    const first = head.length ? head : (await once(socket, 'data'))[0];
    assert.deepEqual(first, Buffer.from([130, 2, 9, 8]));
    const frame = Buffer.from([130, 128, 1, 2, 3, 4]); const echoed = once(socket, 'data'); socket.write(frame);
    assert.deepEqual((await echoed)[0], frame);
  } finally {client?.destroy(); sockets.forEach(s => s.destroy()); relay.closeAllConnections(); relay.close(); upstream.close();}
});

test('streams rewritten text early and preserves Unicode across arbitrary chunk boundaries', async()=>{
 const {createRelocationStream,relocate}=await import('./relay.mjs');
 const text='前缀😀'.repeat(100)+'https://preview.live.fourhz.cn/path wss://live.fourhz.cn/ '+ '后缀🎙️'.repeat(100);
 const stream=createRelocationStream(),chunks=[];stream.on('data',c=>chunks.push(c));
 const data=Buffer.from(text);
 for(const byte of data)stream.write(Buffer.from([byte]));
 assert.ok(chunks.length>0,'HTML must be emitted before the upstream finishes');
 stream.end();await once(stream,'end');assert.equal(Buffer.concat(chunks).toString(),relocate(text));
});

test('public shell never shares cookies; uncached bootstrap preserves separate visitor identities', async()=>{
 const upstream=createServer((req,res)=>{assert.equal(req.url,'/app/');assert.equal(req.method,'GET');res.writeHead(200,{'content-type':'text/html','set-cookie':'amphion_visitor='+(req.headers.cookie||'new')+'; Secure; HttpOnly; Partitioned'});res.end('<main>public template</main>')});
 const at=await listen(upstream),relay=createRelay({origins:new Map([['live.fourhz.ai',`http://127.0.0.1:${at}`]])}),port=await listen(relay);
 try {
  const shell=await get(port,{path:'/public-shell'});assert.equal(shell.status,200);assert.equal(shell.headers['set-cookie'],undefined);assert.match(shell.headers['cache-control'],/s-maxage=600/);assert.match(shell.body.toString(),/public template/);
  const a=await get(port,{path:'/user/bootstrap',method:'POST',origin:'https://live.fourhz.ai',cookie:'visitor-a'});
  const b=await get(port,{path:'/user/bootstrap',method:'POST',origin:'https://live.fourhz.ai',cookie:'visitor-b'});
  assert.equal(a.status,204);assert.equal(a.headers['cache-control'],'no-store');assert.notEqual(a.headers['set-cookie'][0],b.headers['set-cookie'][0]);
  assert.equal((await get(port,{path:'/user/bootstrap',method:'POST'})).status,403);
 } finally {relay.close();upstream.close();}
});


test('allows opaque sandbox assets only on capability-scoped preview routes', async () => {
  const seen = [];
  const upstream = createServer((req, res) => {
    seen.push({path: req.url, origin: req.headers.origin, method: req.method});
    if (!req.url.startsWith('/demo-preview/valid-ticket/')) {res.writeHead(403); return res.end();}
    res.writeHead(200, {'content-type': 'application/javascript', 'access-control-allow-origin': 'null',
      'content-security-policy': 'sandbox allow-scripts'});res.end('export const ready=true;');
  });
  const upstreamPort = await listen(upstream);
  const relay = createRelay({origins: new Map([['live.fourhz.ai', `http://127.0.0.1:${upstreamPort}`]])});
  const port = await listen(relay);
  try {
    for (const method of ['GET', 'HEAD', 'OPTIONS', 'PUT']) {
      const r = await get(port, {path: '/demo-preview/valid-ticket/app.js', origin: 'null', method});
      assert.equal(r.status, 200);assert.equal(r.headers['access-control-allow-origin'], 'null');
      assert.equal(r.headers['content-security-policy'], 'sandbox allow-scripts');
      assert.equal(seen.at(-1).origin, 'null');assert.equal(seen.at(-1).method, method);
    }
    assert.equal((await get(port, {path: '/demo-preview/invalid-ticket/app.js', origin: 'null'})).status, 403);
    const count = seen.length;
    for (const path of ['/app/app.js', '/auth/agents', '/', '/demo-preview/', '/demo-preview//app.js'])
      assert.equal((await get(port, {path, origin: 'null'})).status, 403);
    assert.equal((await get(port, {path: '/demo-preview/valid-ticket/app.js', origin: 'https://evil.example'})).status, 403);
    assert.equal(seen.length, count);
  } finally {relay.closeAllConnections();relay.close();upstream.closeAllConnections();upstream.close();}
});


test('compresses preview backhaul, decodes before relocation, and preserves sandbox headers', async () => {
  const {gzipSync} = await import('node:zlib');
  const text = 'const home="https://live.fourhz.cn"; // 语音预览😀\n'.repeat(1200);
  const compressed = gzipSync(text);const seen = [];
  const upstream = createServer((req, res) => {
    seen.push(req.headers['accept-encoding']);
    if (!req.url.startsWith('/demo-preview/')) {res.writeHead(200, {'content-type':'text/plain'});return res.end('ok');}
    res.writeHead(200, {'content-type': 'application/javascript', 'content-encoding': 'gzip',
      'content-length': compressed.length, 'access-control-allow-origin': 'null', 'cache-control': 'no-store',
      'content-security-policy': 'sandbox allow-scripts; connect-src https://live.fourhz.cn/demo-preview/ticket/'});
    res.end(compressed);
  });
  const upstreamPort = await listen(upstream);
  const relay = createRelay({origins:new Map([['live.fourhz.ai', `http://127.0.0.1:${upstreamPort}`]])});
  const port = await listen(relay);
  try {
    const r = await get(port, {path:'/demo-preview/ticket/app.js', origin:'null'});
    assert.equal(r.status,200);assert.equal(r.body.toString(),text.replaceAll('live.fourhz.cn','live.fourhz.ai'));
    assert.equal(r.headers['content-encoding'],undefined);assert.equal(r.headers['content-length'],undefined);
    assert.equal(r.headers['access-control-allow-origin'],'null');assert.equal(r.headers['cache-control'],'no-store');
    assert.match(r.headers['content-security-policy'],/^sandbox allow-scripts;/);
    assert.equal(seen[0],'gzip');assert.ok(compressed.length < Buffer.byteLength(text)/10);
    await get(port,{path:'/auth/agents'});assert.equal(seen[1],'identity');
  } finally {relay.closeAllConnections();relay.close();upstream.closeAllConnections();upstream.close();}
});


test('domestic aliases use loopback transport with the canonical upstream Host and Origin', async () => {
  let seen;
  const upstream = createServer((req, res) => {
    seen=req.headers;res.writeHead(200, {'content-type':'application/json'});
    res.end(JSON.stringify({socket:'wss://live.fourhz.cn/'}));
  });
  const upstreamPort=await listen(upstream),relay=createRelay({
    origins:new Map([['live.fourhz.ai',`http://127.0.0.1:${upstreamPort}`]]),
    upstreamHosts:new Map([['live.fourhz.ai','live.fourhz.cn']]),
  });const port=await listen(relay);
  try {
    const r=await get(port,{path:'/auth/methods',origin:'https://live.fourhz.ai'});
    assert.equal(r.status,200);assert.equal(seen.host,'live.fourhz.cn');assert.equal(seen.origin,'https://live.fourhz.cn');
    assert.equal(JSON.parse(r.body).socket,'wss://live.fourhz.ai/');
    assert.equal((await get(port,{host:'evil.example'})).status,403);
  } finally {relay.closeAllConnections();relay.close();upstream.closeAllConnections();upstream.close();}
});
