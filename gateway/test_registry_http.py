"""Real loopback HTTP parsing and registry authorization; synthetic temporary accounts, no GPU."""
import asyncio
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from websockets.asyncio.server import serve
from auth_gateway import Gateway
from auth_http import SniffingConnection
from auth_store import AuthStore

TOKEN = 'synthetic-registry-secret-longer-than-32-characters'


class RegistryHttpTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        token = root / 'registry-token'
        token.write_text(TOKEN); token.chmod(0o600)
        self.env = patch.dict(os.environ, {'DUPLEX_REGISTRY_TOKEN_FILE': str(token),
            'DUPLEX_REGISTRY_NETWORKS': '127.0.0.0/8', 'DUPLEX_REGISTRY_TTL_SECONDS': '6',
            'DUPLEX_HOSTED_URL': '', 'DUPLEX_METRICS_HISTORY': '0'})
        self.env.start()
        self.store = AuthStore(root / 'auth.db', root / 'signing-key')
        self.gateway = Gateway(self.store, [])
        self.now = 100
        self.gateway.registry.clock = lambda: self.now
        self.previous_api = getattr(SniffingConnection, 'api', None)
        SniffingConnection.api = self.gateway.api
        self.server = await serve(self.gateway.handle, '127.0.0.1', 0,
            process_request=self.gateway.process_request, create_connection=SniffingConnection)
        self.port = self.server.sockets[0].getsockname()[1]

    async def asyncTearDown(self):
        self.server.close(); await self.server.wait_closed()
        await self.gateway.transport.close()
        self.gateway.history.close()
        SniffingConnection.api = self.previous_api
        self.env.stop(); self.temp.cleanup()

    async def request(self, path, data=None, token=TOKEN, origin=None, raw=None):
        reader, writer = await asyncio.open_connection('127.0.0.1', self.port)
        method = 'GET' if data is None and raw is None else 'POST'
        body = raw if raw is not None else json.dumps(data).encode() if data is not None else b''
        lines = [f'{method} {path} HTTP/1.1', f'Host: 127.0.0.1:{self.port}',
                 'Connection: close', 'Content-Type: application/json', f'Content-Length: {len(body)}']
        if token is not None: lines.append('Authorization: Bearer ' + token)
        if origin is not None: lines.append('Origin: ' + origin)
        writer.write(('\r\n'.join(lines) + '\r\n\r\n').encode() + body); await writer.drain()
        try:
            response = await asyncio.wait_for(reader.read(), 3)
        finally:
            writer.close(); await writer.wait_closed()
        head, _, payload = response.partition(b'\r\n\r\n')
        return int(head.split(b' ')[1]), json.loads(payload)

    def registration(self, **override):
        return dict(name='gpu-1', url='ws://127.0.0.1:8765/internal/mux', capacity=2,
                    kind='workspace', **override)

    async def test_real_http_registration_heartbeat_and_drain(self):
        status, registered = await self.request('/admin/workers/register', self.registration())
        self.assertEqual(status, 201)
        lease = registered['lease']
        identity = dict(name='gpu-1', lease=lease)
        worker = self.gateway.workers[0]
        worker.active = 1; worker.ready = True
        self.assertEqual((await self.request('/admin/workers/heartbeat', identity))[0], 200)
        status, drained = await self.request('/admin/workers/drain', identity)
        self.assertEqual((status, drained['active']), (200, 1))
        self.assertFalse(self.gateway.registry.eligible(worker))
        status, listed = await self.request('/admin/workers')
        self.assertEqual(status, 200)
        self.assertTrue(listed['workers'][0]['draining'])
        self.assertNotIn(lease, json.dumps(listed))
        self.assertNotIn(TOKEN, json.dumps(listed))
        self.assertEqual((await self.request('/admin/workers/heartbeat', identity))[0], 200)

    async def test_registry_is_not_an_account_admin_or_browser_api(self):
        for token, origin in [(None, None), ('synthetic-account-admin-key', None), (TOKEN, 'https://livecode.amphiondev.com')]:
            status, _ = await self.request('/admin/workers/register', self.registration(), token, origin)
            self.assertEqual(status, 403)
        self.assertEqual(self.gateway.workers, [])
        status, _ = await self.request('/admin/workers/register', self.registration(), raw=b'{')
        self.assertEqual(status, 400)

    async def test_expiry_preserves_existing_worker_and_rejects_takeover(self):
        status, registered = await self.request('/admin/workers/register', self.registration())
        self.assertEqual(status, 201)
        worker = self.gateway.workers[0]; worker.active = 1
        self.now += 7
        self.assertFalse(self.gateway.registry.eligible(worker))
        status, _ = await self.request('/admin/workers/heartbeat', dict(name='gpu-1', lease=registered['lease']))
        self.assertEqual(status, 409)
        self.assertIs(self.gateway.workers[0], worker)
        self.assertEqual((await self.request('/admin/workers/register', self.registration()))[0], 409)
        worker.active = 0
        self.assertEqual((await self.request('/admin/workers/register', self.registration()))[0], 201)
        self.assertIsNot(self.gateway.workers[0], worker)

    async def test_private_address_and_capacity_validation_reaches_http_boundary(self):
        for data in [dict(name='gpu-x', url='ws://192.0.2.1:8765/internal/mux', capacity=2),
                     dict(name='gpu-x', url='ws://127.0.0.1:8765/internal/mux', capacity=True),
                     dict(name='gpu-x', url='ws://secret@127.0.0.1:8765/internal/mux', capacity=2)]:
            self.assertEqual((await self.request('/admin/workers/register', data))[0], 400)
        self.assertEqual(self.gateway.workers, [])
