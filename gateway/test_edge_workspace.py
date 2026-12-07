"""Real HTTP edge -> node harness -> scoped workspace-capability contract, no Docker/GPU."""
import asyncio
import base64
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import secrets
import tempfile
import threading
import time
import unittest
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request as HttpRequest, urlopen

from auth_gateway import Gateway, Worker
from auth_http import Request, Response
from auth_store import AuthStore
from node_affinity import NodeAffinity
from worker_harness import WorkerHarness
from worker_registry import WorkerRegistry

ORIGIN = 'https://livecode.amphiondev.com'
SECRET = 'local-test-registry-secret-' * 2
CSP = "sandbox allow-scripts; frame-ancestors https://livecode.amphiondev.com"


def http_call(url, method='GET', token=None, data=None):
    headers = {} if urlsplit(url).path.startswith('/admin/workers') else {'Origin': ORIGIN}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    if data is not None:
        headers['Content-Type'] = 'application/json'
    request = HttpRequest(url, method=method, headers=headers,
                          data=json.dumps(data).encode() if data is not None else None)
    try:
        result = urlopen(request, timeout=5)
    except HTTPError as error:
        result = error
    with result:
        return result.status, result.read(), {key.lower(): value for key, value in result.headers.items()}


class WorkspaceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.servers, self.stores, self.nodes, self.calls = [], [], [], []
        self.loop = asyncio.get_running_loop()
        root = Path(self.temp.name)
        self.edge_store = self.store(root / 'edge')
        self.edge = Gateway(self.edge_store, [])
        self.edge.registry = WorkerRegistry(self.edge, Worker, SECRET, '127.0.0.0/8')
        self.edge.affinity = NodeAffinity(self.edge)
        self.edge_url = self.bridge(self.edge.api.handle)
        self.tokens = {}
        for name in ('alice', 'bob'):
            self.edge_store.create_user(name, name, max_sessions=1)
            self.tokens[name] = self.edge_store.sign_access(name)
        for index in range(2):
            node = WorkerHarness(self.store(root / f'node{index}'), 'ws://127.0.0.1:1', 2, SECRET)
            node_url = self.bridge(node.handle_http)
            self.nodes.append(node)
            node.workspace_url = self.workspace(index, node_url)
            status, raw, _ = await self.call('/admin/workers/register', 'POST', SECRET,
                {'name': f'node{index}', 'url': node_url.replace('http:', 'ws:') + '/internal/mux', 'capacity': 2, 'harness': True})
            self.assertEqual(status, 201, raw)
        # Establish actual account grants sequentially; subsequent concurrent mints use these affinities.
        self.initial = {}
        for user in ('alice', 'bob'):
            status, raw, _ = await self.call('/demo/session', 'POST', self.tokens[user], {})
            self.assertEqual(status, 200, raw)
            self.initial[user] = json.loads(raw)
        self.assertIsNot(self.edge.affinity.worker('alice'), self.edge.affinity.worker('bob'))

    def store(self, root):
        root.mkdir()
        store = AuthStore(root / 'auth.db', root / 'signing', legacy_enabled=False)
        self.stores.append(store)
        return store

    def server(self, handler):
        server = ThreadingHTTPServer(('127.0.0.1', 0), handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.servers.append((server, thread))
        return f'http://127.0.0.1:{server.server_port}'

    def bridge(self, handle):
        loop = self.loop
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass
            def do_GET(self):
                self.route()
            def do_POST(self):
                self.route()
            def route(self):
                if self.path == '/healthz':
                    response = Response(200, {'ready': True})
                else:
                    body = self.rfile.read(int(self.headers.get('Content-Length', 0)))
                    request = Request(self.command, self.path, {k.lower(): v for k, v in self.headers.items()}, body, '127.0.0.1')
                    response = asyncio.run_coroutine_threadsafe(handle(request), loop).result(10)
                self.wfile.write(response.encode())
        return self.server(Handler)

    def workspace(self, index, node_url):
        key = secrets.token_bytes(32)
        calls = self.calls
        def sign(user, scope):
            payload = base64.urlsafe_b64encode(json.dumps([user, scope, time.time() + 3600, secrets.token_hex(6)]).encode()).decode()
            return payload + '.' + hmac.new(key, payload.encode(), hashlib.sha256).hexdigest()
        def verify(token, scope):
            payload, signature = token.rsplit('.', 1)
            if not hmac.compare_digest(signature, hmac.new(key, payload.encode(), hashlib.sha256).hexdigest()):
                raise ValueError
            user, actual, expiry, _ = json.loads(base64.urlsafe_b64decode(payload))
            if actual != scope or expiry <= time.time():
                raise ValueError
            return user
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass
            def do_GET(self):
                self.route()
            def do_POST(self):
                self.route()
            def route(self):
                path = urlsplit(self.path).path
                calls.append((index, path))
                token = self.headers.get('Authorization', '').removeprefix('Bearer ')
                try:
                    if path == '/demo/session':
                        status, raw, _ = http_call(node_url + '/auth/me', token=token)
                        if status != 200:
                            raise ValueError
                        user = json.loads(raw)['user']['id']
                        result = {'expires': time.time() + 3600, 'manage': sign(user, 'manage'),
                                  'previews': {'blank': sign(user, 'blank')}}
                    elif path == '/demo/workspaces':
                        result = {'node': index, 'workspaces': ['blank']}
                    elif path.startswith('/demo-preview/'):
                        result = {'node': index, 'user': verify(path.split('/')[2], 'blank')}
                    else:
                        result = {'node': index, 'user': verify(token, 'manage')}
                    response = Response(200, result, headers={'Content-Security-Policy': CSP})
                except (ValueError, KeyError, TypeError):
                    response = Response(403, {'error': 'capability_denied'})
                self.wfile.write(response.encode())
        return self.server(Handler)

    async def call(self, path, method='GET', token=None, data=None):
        return await asyncio.to_thread(http_call, self.edge_url + path, method, token, data)

    async def asyncTearDown(self):
        await self.edge.transport.close()
        for node in self.nodes:
            await node.gateway.transport.close()
        for server, thread in self.servers:
            await asyncio.to_thread(server.shutdown)
            server.server_close()
            thread.join()
        for store in self.stores:
            store.db.close()
        self.temp.cleanup()

    async def test_catalog_and_scoped_capabilities_follow_the_selected_node(self):
        for user in ('alice', 'bob'):
            expected = self.edge.workers.index(self.edge.affinity.worker(user))
            status, raw, _ = await self.call('/demo/workspaces', token=self.tokens[user])
            self.assertEqual((status, json.loads(raw)['node']), (200, expected))
            issued = self.initial[user]
            status, raw, _ = await self.call('/demo/workspaces/blank/files', token=issued['manage'])
            self.assertEqual((status, json.loads(raw)['node'], json.loads(raw)['user']), (200, expected, user))
            status, raw, headers = await self.call('/demo-preview/' + issued['previews']['blank'] + '/index.html')
            self.assertEqual((status, json.loads(raw)['node'], json.loads(raw)['user']), (200, expected, user))
            self.assertEqual(headers['content-security-policy'], CSP)
            self.assertNotIn(self.tokens[user], raw.decode())
            self.assertNotIn('access_token', json.dumps(issued))

    async def test_unknown_expired_and_cross_scope_tickets_never_reach_nodes(self):
        issued = self.initial['alice']
        before = len(self.calls)
        for path, token in [('/demo-preview/' + issued['manage'] + '/', None),
                            ('/demo/workspaces/blank/files', issued['previews']['blank']),
                            ('/demo-preview/unknown/', None)]:
            self.assertEqual((await self.call(path, token=token))[0], 403)
        ticket = issued['previews']['blank']
        self.edge.affinity.workspace_tickets[ticket]['expires'] = 0
        self.assertEqual((await self.call('/demo-preview/' + ticket + '/'))[0], 403)
        self.assertEqual(len(self.calls), before)

    async def test_concurrent_mints_keep_both_accounts_capability_routes(self):
        replies = await asyncio.gather(*(self.call('/demo/session', 'POST', self.tokens[user], {})
                                         for user in ('alice', 'bob')))
        for user, (status, raw, _) in zip(('alice', 'bob'), replies):
            self.assertEqual(status, 200, raw)
            issued = json.loads(raw)
            status, body, _ = await self.call('/demo-preview/' + issued['previews']['blank'] + '/')
            self.assertEqual((status, json.loads(body)['user']), (200, user))


if __name__ == '__main__':
    unittest.main()
