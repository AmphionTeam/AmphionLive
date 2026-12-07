"""New-call profile permissions and mixed worker kinds during an affinity lease."""
import tempfile
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from auth_store import AuthStore
from auth_gateway import Worker
from node_affinity import NodeAffinity

class AffinityReviewTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory(); root = Path(self.temp.name)
        self.store = AuthStore(root / 'auth.db', root / 'signing-key')
        self.store.create_user('alice', 'Alice', max_sessions=2)
        self.payloads, self.servers, self.threads = [], [], []
        workers = []
        outer = self
        for kind in ('workspace', 'service'):
            def handler_for(kind):
                class Handler(BaseHTTPRequestHandler):
                    def log_message(self, *_): pass
                    def do_POST(self):
                        outer.assertEqual(self.path, '/internal/grant')
                        outer.assertEqual(self.headers['Authorization'], 'Bearer synthetic-control-secret')
                        payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                        outer.payloads.append((kind, payload))
                        data = json.dumps(dict(access_token='synthetic-node-token-' + str(len(outer.payloads)))).encode()
                        self.send_response(200); self.send_header('Content-Length', str(len(data))); self.end_headers(); self.wfile.write(data)
                return Handler
            server = ThreadingHTTPServer(('127.0.0.1', 0), handler_for(kind))
            thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
            self.servers.append(server); self.threads.append(thread)
            workers.append(Worker(kind, f'ws://127.0.0.1:{server.server_port}/internal/mux', 4, kind=kind))
        for worker in workers: worker.harness = worker.ready = True
        gateway = SimpleNamespace(store=self.store, workers=workers, sessions={}, status_max_age=6,
            registry=SimpleNamespace(token='synthetic-control-secret', eligible=lambda _: True),
            any_ready=AsyncMock(return_value=True))
        self.affinity = NodeAffinity(gateway)

    async def asyncTearDown(self):
        import asyncio
        for server, thread in zip(self.servers, self.threads):
            await asyncio.to_thread(server.shutdown)
            server.server_close(); thread.join()
        self.temp.cleanup()

    async def test_admin_block_clears_previously_projected_profile_before_next_call(self):
        self.store.save_call_prompt('alice', 'qa', 'append', 'previous custom instruction')
        self.store.save_agent_style('alice', 'previous agent style')
        await self.affinity.ensure('alice')
        self.assertEqual(self.payloads[-1][1]['prompts']['qa']['instructions'], 'previous custom instruction')
        self.store.set_prompt_block('alice', True, actor='synthetic-admin')
        await self.affinity.ensure('alice')
        self.assertEqual(self.payloads[-1][1]['prompts'], {})
        self.assertEqual(self.payloads[-1][1]['agent_style'], '')

    async def test_workspace_and_service_one_account_use_matching_kinds(self):
        self.assertEqual((await self.affinity.ensure('alice', 'workspace'))['worker'].kind, 'workspace')
        self.assertEqual((await self.affinity.ensure('alice', 'service'))['worker'].kind, 'service')
        self.assertEqual((await self.affinity.ensure('alice', 'workspace'))['worker'].kind, 'workspace')

    async def test_profile_edit_is_projected_without_waiting_for_affinity_expiry(self):
        self.store.save_call_prompt('alice', 'qa', 'append', 'first profile')
        first = await self.affinity.ensure('alice')
        self.store.save_call_prompt('alice', 'qa', 'replace', 'second profile')
        self.store.save_agent_style('alice', 'new agent style')
        second = await self.affinity.ensure('alice')
        self.assertEqual(self.payloads[-1][1]['prompts']['qa']['instructions'], 'second profile')
        self.assertEqual(self.payloads[-1][1]['agent_style'], 'new agent style')
        self.assertNotEqual(first['token'], second['token'])

    async def test_call_admission_remints_full_grant_after_preconnect(self):
        preconnected = await self.affinity.ensure('alice')
        cached = await self.affinity.ensure('alice')
        self.assertEqual(cached['token'], preconnected['token'])
        self.assertEqual(len(self.payloads), 1)
        admitted = await self.affinity.ensure('alice', fresh=True)
        self.assertEqual(len(self.payloads), 2)
        self.assertEqual(self.payloads[-1][1]['expires_in'], 120)
        self.assertNotEqual(admitted['token'], preconnected['token'])
