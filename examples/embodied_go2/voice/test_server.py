"""Exercise actual HTTP and WebSocket handshakes without a browser or GPU."""

import asyncio
from http import HTTPStatus
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

import websockets
from websockets.exceptions import InvalidStatus

import server


class WebServerTests(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        self.enterContext(patch.object(server, 'ROOT', root))
        (root / 'index.html').write_text('go2')
        (root / 'src').mkdir()
        (root / 'src/demo.js').write_text('export default 1')
        (root / 'secret').write_text('private')
        (root / 'src/.hidden').write_text('private')

        async def connected(ws):
            await ws.send('connected')

        self.site = await websockets.serve(
            connected, '127.0.0.1', 0, process_request=server.request_handler
        )
        self.addAsyncCleanup(self.site.wait_closed)
        self.addCleanup(self.site.close)
        self.port = self.site.sockets[0].getsockname()[1]
        self.host = f'127.0.0.1:{self.port}'

    async def get(self, url):
        reader, writer = await asyncio.open_connection('127.0.0.1', self.port)
        try:
            writer.write(f'GET {url} HTTP/1.1\r\nHost: {self.host}\r\n\r\n'.encode())
            await writer.drain()
            return await asyncio.wait_for(reader.read(), 3)
        finally:
            writer.close()
            await writer.wait_closed()

    async def test_simulation_only(self):
        for path in ['/', '/index.html?backend=native', '/?robot=go2&bridge=on']:
            self.assertIn(f'Location: {server.HOME}'.encode(), await self.get(path))
        self.assertTrue((await self.get(server.HOME)).endswith(b'go2'))
        self.assertTrue((await self.get('/src/demo.js?v=1')).endswith(b'export default 1'))
        for path in ['/secret', '/.git/config', '/src/%2e%2e/secret', '/src/.hidden']:
            self.assertIn(b'404 Not Found', await self.get(path))

    async def test_host_must_match_bound_port(self):
        self.host = 'localhost:0'
        self.assertIn(b'403 Forbidden', await self.get(server.HOME))
        self.host = f'localhost:{self.port}'
        self.assertTrue((await self.get(server.HOME)).endswith(b'go2'))

    async def test_same_origin_only(self):
        url = f'ws://{self.host}/go2-voice'
        for origin in [None, 'http://example.invalid']:
            with self.assertRaises(InvalidStatus) as err:
                async with websockets.connect(url, origin=origin, proxy=None):
                    self.fail('unexpected connection')
            self.assertEqual(err.exception.response.status_code, HTTPStatus.FORBIDDEN)
        async with websockets.connect(url, origin=f'http://{self.host}', proxy=None) as ws:
            self.assertEqual(await ws.recv(), 'connected')
