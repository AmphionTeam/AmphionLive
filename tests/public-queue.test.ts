import {describe, it, expect} from 'vitest';
import {createServer, request} from 'node:http';
import {once} from 'node:events';
import {AddressInfo} from 'node:net';
// @ts-expect-error plain Node module
import {createCallQueue, publicQueuedProxy, webSocketJson} from '../harness/hosts/web/public-queue.mjs';

async function listen(server: ReturnType<typeof createServer>) {server.listen(0, '127.0.0.1'); await once(server, 'listening'); return (server.address() as AddressInfo).port;}
async function tick() {await new Promise(resolve => setTimeout(resolve, 25));}
function frame(text: string) {
  const data = Buffer.from(text), key = Buffer.from([1, 2, 3, 4]);
  for (let i = 0; i < data.length; i++) data[i] ^= key[i % 4];
  return Buffer.concat([Buffer.from([129, 128 | data.length]), key, data]);
}
async function client(port: number) {
  const req = request({host: '127.0.0.1', port, headers: {Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13'}});
  const upgraded = once(req, 'upgrade'); req.end();
  const [, socket, head] = await upgraded;
  const chunks: Buffer[] = [head]; socket.on('data', (data: Buffer) => chunks.push(data));
  return {socket, chunks};
}
describe('public concurrent call queue', () => {
  it('admits eight and keeps FIFO after queue cancellation and duplicate release', async () => {
    const queue = createCallQueue(8), started: number[] = [];
    const releases = Array.from({length: 11}, (_, n) => queue.enter(() => started.push(n), () => {}));
    await tick(); expect(started).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    releases[8](); releases[0](); releases[0](); await tick();
    expect(started).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 9]);
    expect(queue.active).toBe(8); expect(queue.waiting).toBe(1);
    releases[1](); await tick(); expect(started.at(-1)).toBe(10);
  });
  it('opens waiting sockets immediately, forwards startup on admission, and frees failed slots', async () => {
    const peers = new Set<any>(), received: Buffer[] = [];
    const upstream = createServer();
    upstream.on('upgrade', (_req, socket) => {
      peers.add(socket); socket.on('close', () => peers.delete(socket)); socket.on('end', () => socket.destroy());
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: test\r\n\r\n');
      socket.on('data', data => {received.push(data); socket.write(webSocketJson({type: 'session.ready'}));});
    });
    const upstreamPort = await listen(upstream), queue = createCallQueue(8), proxy = createServer();
    const downstream = new Set<any>();
    proxy.on('upgrade', (req, socket, head) => {
      downstream.add(socket); socket.on('close', () => downstream.delete(socket));
      publicQueuedProxy({request: req, socket, head, model: new URL(`ws://127.0.0.1:${upstreamPort}`), key: '', queue, protocol: 'livecode.pcm.v1'});
    });
    const port = await listen(proxy), clients: Awaited<ReturnType<typeof client>>[] = [];
    try {
      for (let i = 0; i < 9; i++) clients.push(await client(port));
      clients[8].socket.write(frame('{"type":"session.start"}'));
      await tick(); expect(queue.active).toBe(8); expect(queue.waiting).toBe(1); expect(peers.size).toBe(8);
      expect(Buffer.concat(clients[8].chunks).toString()).toContain('"position":1');
      clients[0].socket.destroy(); await tick(); await tick();
      expect(queue.active).toBe(8); expect(queue.waiting).toBe(0);
      expect(received.length).toBe(1);
      expect(Buffer.concat(clients[8].chunks).toString()).toContain('session.ready');
      peers.values().next().value.destroy(); await tick(); expect(queue.active).toBe(7);
    } finally {
      clients.forEach(value => value.socket.destroy()); downstream.forEach(value => value.destroy()); peers.forEach(value => value.destroy());
      proxy.close(); upstream.close();
    }
  });
});
