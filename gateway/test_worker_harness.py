import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from auth_store import AuthStore
from auth_http import Request, SniffingConnection
from worker_harness import WorkerHarness
from worker_transport import WorkerPool, MUX_PROTOCOL
from amphionlive1.session_transport import serve_multiplex
from websockets.asyncio.server import serve


class HarnessTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.directory = tempfile.TemporaryDirectory()
        root = Path(self.directory.name)
        self.store = AuthStore(root / 'auth.db', root / 'signing', legacy_enabled=False)
        self.starts = []
        async def model_call(ws):
            frame = json.loads(await ws.recv())
            self.starts.append(frame)
            await ws.send(json.dumps({'type': 'session.ready', 'account_prompt_sha256': self.store.call_prompt('alice')['sha256']}))
            async for message in ws:
                if isinstance(message, bytes):
                    await ws.send(message)
                elif json.loads(message).get('type') == 'session.end':
                    break
        async def model(ws):
            await serve_multiplex(ws, model_call, 2)
        async def ready(connection, request):
            if request.path == '/healthz':
                return connection.respond(200, 'ready')
        self.model = await serve(model, '127.0.0.1', 0, subprotocols=[MUX_PROTOCOL], process_request=ready)
        port = self.model.sockets[0].getsockname()[1]
        self.harness = WorkerHarness(self.store, f'ws://127.0.0.1:{port}/', 2, 'secret' * 8)
        class Api:
            async def handle(inner, request):
                return await self.harness.handle_http(request)
        self.previous_api = SniffingConnection.api
        SniffingConnection.api = Api()
        self.node = await serve(self.harness.handle, '127.0.0.1', 0,
                                process_request=self.harness.process_request,
                                select_subprotocol=self.harness.select_subprotocol,
                                create_connection=SniffingConnection)
        node_port = self.node.sockets[0].getsockname()[1]
        self.worker = SimpleNamespace(url=f'ws://127.0.0.1:{node_port}', capacity=2)
        self.pool = WorkerPool()

    async def asyncTearDown(self):
        await self.pool.close()
        self.node.close()
        await self.node.wait_closed()
        await self.harness.gateway.transport.close()
        self.model.close()
        await self.model.wait_closed()
        SniffingConnection.api = self.previous_api
        self.store.db.close()
        self.directory.cleanup()

    async def grant(self, uid, secret=None):
        body = {'user': {'id': uid, 'max_sessions': 1},
                'prompts': {'qa': {'kind': 'append', 'instructions': 'trusted account instruction'}},
                'expires_in': 120}
        request = Request('POST', '/internal/grant', {'authorization': 'Bearer ' + (secret or 'secret' * 8)},
                          json.dumps(body).encode(), '127.0.0.1')
        response = await self.harness.handle_http(request)
        return response.status, json.loads(response.body)

    async def test_real_projected_account_and_prompt_are_used_in_local_harness(self):
        status, grant = await self.grant('alice')
        self.assertEqual(status, 200)
        call = await self.pool.connect(self.worker, token=grant['access_token'])
        await call.send(json.dumps({'type': 'session.start', 'mode': 'qa',
                                    'account_instructions': 'untrusted client override'}))
        reply = json.loads(await asyncio.wait_for(call.recv(), 2))
        self.assertEqual(reply['type'], 'session.ready')
        self.assertEqual(self.starts[-1]['account_instructions'], 'trusted account instruction')
        self.assertEqual(self.store.active_user('alice')['role'], 'user')
        await call.send(b'unchanged pcm')
        self.assertEqual(await call.recv(), b'unchanged pcm')
        await call.close()

    async def test_agent_attachment_is_handled_by_the_worker_bridge(self):
        _, grant = await self.grant('alice')
        agent = await self.pool.connect(self.worker, 'livecode.agent.v1', token=grant['access_token'])
        await agent.send(json.dumps({'type': 'agent.hello', 'agent_id': 'desktop-test', 'name': 'test'}))
        self.assertEqual(json.loads(await agent.recv())['type'], 'agent.ready')
        call = await self.pool.connect(self.worker, token=grant['access_token'])
        await call.send(json.dumps({'type': 'session.start', 'mode': 'delegation', 'agent_id': 'desktop-test'}))
        attached = json.loads(await asyncio.wait_for(agent.recv(), 2))
        self.assertEqual(attached['type'], 'session.attach')
        await agent.send(json.dumps({'type': 'session.memories', 'session_id': attached['session_id'], 'memories': []}))
        while True:
            frame = json.loads(await asyncio.wait_for(call.recv(), 2))
            if frame['type'] == 'session.ready':
                break
        self.assertIn(('alice', 'desktop-test'), self.harness.gateway.agents.online)
        self.assertIsNotNone(self.harness.gateway.agents.online[('alice', 'desktop-test')].link)
        await call.close()
        await agent.close()

    async def test_service_worker_preserves_service_routing(self):
        self.harness.gateway.workers[0].kind = 'service'
        self.worker.kind = 'service'
        _, grant = await self.grant('alice')
        call = await self.pool.connect(self.worker, token=grant['access_token'])
        await call.send(json.dumps({'type': 'session.start', 'mode': 'qa', 'memories': ['do not inject'],
                                    'agent_id': 'untrusted-agent', 'demo_workspace': 'blank'}))
        # Service calls do not use account prompt overrides, so the fake model's echo is ignored.
        frame = json.loads(await asyncio.wait_for(call.recv(), 2))
        self.assertEqual(frame['type'], 'session.ready')
        self.assertNotIn('agent_id', self.starts[-1])
        self.assertNotIn('memories', self.starts[-1])
        self.assertEqual(next(iter(self.harness.gateway.sessions.values())).kind, 'service')
        await call.close()

    async def test_expired_idle_projection_and_memory_are_deleted(self):
        await self.grant('alice')
        self.store.add_memory('alice', 'temporary memory')
        self.harness.expires['alice'] = 0
        reaper = asyncio.create_task(self.harness.reap())
        await asyncio.sleep(0)
        try:
            self.assertIsNone(self.store.get_user('alice'))
            self.assertEqual(self.store.list_memories('alice'), [])
        finally:
            reaper.cancel()
            await asyncio.gather(reaper, return_exceptions=True)

    async def test_no_grant_and_wrong_control_secret_are_rejected(self):
        status, _ = await self.grant('alice', 'wrong')
        self.assertEqual(status, 403)
        self.assertIsNone(self.store.get_user('alice'))
        call = await self.pool.connect(self.worker)
        frame = json.loads(await call.recv())
        self.assertEqual(frame['code'], 'worker_grant_required')
        self.assertFalse(self.starts)


if __name__ == '__main__':
    unittest.main()
