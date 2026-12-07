import asyncio
import contextlib
import json
import uuid
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'model_serving'))
from amphionlive1.session_transport import serve_multiplex
from websockets.asyncio.server import serve
from websockets.asyncio.client import connect
from worker_transport import WorkerPool, MUX_PROTOCOL


class PoolTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.connections = 0
        self.active = set()
        self.seconds = 2

        async def echo(session):
            self.active.add(session.id)
            try:
                async for message in session:
                    await session.send(message)
            finally:
                self.active.discard(session.id)

        async def handler(ws):
            self.connections += 1
            await serve_multiplex(ws, echo, capacity=2, max_seconds=self.seconds)

        self.server = await serve(handler, '127.0.0.1', 0, subprotocols=[MUX_PROTOCOL])
        port = self.server.sockets[0].getsockname()[1]
        self.worker = SimpleNamespace(url=f'ws://127.0.0.1:{port}/', capacity=2)
        self.pool = WorkerPool()

    async def asyncTearDown(self):
        await self.pool.close()
        self.server.close()
        await self.server.wait_closed()
        self.assertFalse(self.active)

    async def test_two_concurrent_and_repeated_calls_share_one_physical_connection(self):
        a = await self.pool.connect(self.worker)
        b = await self.pool.connect(self.worker, 'livecode.opus.v1')
        await a.send('account-a')
        await b.send(b'opus-packet-untouched')
        self.assertEqual(await a.recv(), 'account-a')
        self.assertEqual(await b.recv(), b'opus-packet-untouched')
        await a.close()
        # Wait for model cleanup acknowledgement, never reuse an unacknowledged slot.
        for _ in range(20):
            if a.id not in a.link.sessions:
                break
            await asyncio.sleep(.01)
        c = await self.pool.connect(self.worker)
        await c.send('new-context')
        self.assertEqual(await c.recv(), 'new-context')
        await b.send('still-b')
        self.assertEqual(await b.recv(), 'still-b')
        self.assertEqual(self.connections, 1)
        await b.close()
        await c.close()

    async def test_shared_connection_loss_ends_calls_and_only_new_calls_reconnect(self):
        a = await self.pool.connect(self.worker)
        b = await self.pool.connect(self.worker)
        await a.link.ws.close()
        with self.assertRaises(Exception):
            await a.recv()
        with self.assertRaises(Exception):
            await b.recv()
        await a.link.task
        c = await self.pool.connect(self.worker)
        await c.send('fresh')
        self.assertEqual(await c.recv(), 'fresh')
        self.assertEqual(self.connections, 2)
        await c.close()

    async def test_duplicate_id_bad_protocol_and_capacity_are_rejected(self):
        for mode in ('duplicate', 'protocol', 'capacity'):
            async with connect(self.worker.url, subprotocols=[MUX_PROTOCOL]) as ws:
                first = str(uuid.uuid4())
                await ws.send(json.dumps({'type': 'open', 'id': first}))
                self.assertEqual(json.loads(await ws.recv())['type'], 'opened')
                if mode == 'capacity':
                    await ws.send(json.dumps({'type': 'open', 'id': str(uuid.uuid4())}))
                    self.assertEqual(json.loads(await ws.recv())['type'], 'opened')
                bad = {'type': 'open', 'id': first if mode == 'duplicate' else str(uuid.uuid4())}
                if mode == 'protocol':
                    bad['protocol'] = 'unknown-codec'
                await ws.send(json.dumps(bad))
                if mode == 'capacity':
                    self.assertEqual(json.loads(await ws.recv())['type'], 'close')
                    await ws.send(json.dumps({'type': 'data', 'id': first, 'text': 'still-live'}))
                    self.assertEqual(json.loads(await ws.recv())['text'], 'still-live')
                else:
                    await ws.wait_closed()
                    self.assertEqual(ws.close_code, 1008)

    async def test_endpoint_eviction_waits_for_model_cleanup(self):
        a = await self.pool.connect(self.worker)
        self.assertFalse(await self.pool.close_worker(self.worker))
        await a.close()
        for _ in range(20):
            if a.id not in a.link.sessions:
                break
            await asyncio.sleep(.01)
        self.assertTrue(await self.pool.close_worker(self.worker))
        self.assertNotIn(self.worker.url, self.pool.links)

    async def test_model_enforces_session_lifetime(self):
        self.seconds = .05
        a = await self.pool.connect(self.worker)
        with self.assertRaises(Exception):
            await asyncio.wait_for(a.recv(), 1)
        self.assertFalse(self.active)


if __name__ == '__main__':
    unittest.main()
