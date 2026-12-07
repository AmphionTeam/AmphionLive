"""Account edge -> registered worker AgentBridge -> local model mux, no GPU or Docker."""
import asyncio
import contextlib
import hashlib
import http
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest

from test_auth_gateway import (GatewayHarness, ClientOpus, ADMIN, new_store, tone,
                               unused_port, write_secret)
from websockets.asyncio.client import connect
from websockets.asyncio.server import serve
from amphionlive1.opus_transport import model_transport, select_subprotocol, opus_available
from amphionlive1.session_transport import serve_multiplex


@unittest.skipUnless(opus_available(), 'Model PyAV/libopus required')
class EdgeWorkerHarnessTests(GatewayHarness):
    async def recv_type(self, ws, kind):
        async with asyncio.timeout(5):
            while True:
                frame = await ws.recv()
                if isinstance(frame, str):
                    frame = json.loads(frame)
                    if frame.get('type') == kind:
                        return frame

    async def test_accounts_prompts_agent_controls_audio_and_shared_connections(self):
        model_connections, edge_connections, starts, inputs = [], [], [], []
        async def inference(session):
            ws = model_transport(session)
            start = json.loads(await ws.recv())
            starts.append(start)
            rule = start.get('account_instructions', '')
            await ws.send(json.dumps({'type': 'session.ready', 'mode': start['mode'], 'start': start,
                'account_prompt_sha256': hashlib.sha256(rule.encode()).hexdigest()}))
            async for value in ws:
                if isinstance(value, bytes):
                    await ws.send(tone(700, 48000, .04))
                    await ws.send(json.dumps({'type': 'reply.done', 'reason': 'eos', 'text': rule}))
                    continue
                frame = json.loads(value)
                inputs.append(frame)
                if frame.get('text') == 'DELEGATE integration task':
                    await ws.send(json.dumps({'type': 'tool_call', 'name': 'delegate', 'frame': 7,
                        'arguments': {'task': 'integration task'}, 'text': 'integration task'}))
                else:
                    await ws.send(json.dumps({'type': 'debug.input', 'input': frame}))

        async def model(ws):
            model_connections.append(ws)
            await serve_multiplex(ws, inference, capacity=2)

        async def health(connection, request):
            if request.path == '/healthz':
                return connection.respond(http.HTTPStatus.OK, 'ready\n')
            if request.path == '/status':
                return connection.respond(http.HTTPStatus.OK, '{"capacity":2,"ready":true}')

        model_port, node_port = unused_port(), unused_port()
        registry_key = 'test-edge-worker-registry-secret-32-characters'
        registry_file = self.dir / 'registry-key'
        write_secret(registry_file, registry_key)
        # Count actual edge -> node upgrades through a byte-transparent TCP tap.
        async def tap(reader, writer):
            upstream = None
            try:
                remote, upstream = await asyncio.open_connection('127.0.0.1', node_port)
                head = await reader.readuntil(b'\r\n\r\n')
                if head.startswith(b'GET /internal/mux '):
                    edge_connections.append(writer)
                upstream.write(head)
                await upstream.drain()
                async def copy(source, target):
                    try:
                        while chunk := await source.read(65536):
                            target.write(chunk)
                            await target.drain()
                    finally:
                        target.close()
                await asyncio.gather(copy(reader, upstream), copy(remote, writer))
            except (OSError, asyncio.IncompleteReadError):
                pass
            finally:
                writer.close()
                if upstream:
                    upstream.close()
        edge_tap = await asyncio.start_server(tap, '127.0.0.1', 0)
        tap_port = edge_tap.sockets[0].getsockname()[1]
        node_log = self.dir / 'node.log'
        env = dict(os.environ, DUPLEX_LEAD_IN_SECONDS='0', DUPLEX_METRICS_HISTORY='0')
        node = None
        async with edge_tap, serve(model, '127.0.0.1', model_port, process_request=health,
                         select_subprotocol=select_subprotocol):
            with node_log.open('w') as logfile:
                node = subprocess.Popen([sys.executable, str(Path(__file__).with_name('worker_harness.py')),
                    '--model', f'ws://127.0.0.1:{model_port}/internal/mux', '--capacity', '2',
                    '--port', str(node_port), '--secret-file', str(registry_file)], env=env,
                    stdout=logfile, stderr=subprocess.STDOUT)
                try:
                    async with asyncio.timeout(5):
                        while True:
                            try:
                                _, writer = await asyncio.open_connection('127.0.0.1', node_port)
                                writer.close()
                                await writer.wait_closed()
                                break
                            except OSError:
                                if node.poll() is not None:
                                    self.fail(node_log.read_text())
                                await asyncio.sleep(.02)
                    await self.start('', DUPLEX_REGISTRY_TOKEN_FILE=registry_file,
                        DUPLEX_REGISTRY_NETWORKS='127.0.0.0/8', DUPLEX_LEAD_IN_SECONDS=0)
                    status, _, registered = await self.request('POST', '/admin/workers/register', registry_key,
                        {'name': 'node-1', 'url': f'ws://127.0.0.1:{tap_port}/internal/mux',
                         'capacity': 2, 'harness': True})
                    self.assertEqual(status, 201, registered)
                    alice, bob = self.add_user('alice'), self.add_user('bob')
                    store = new_store(self.dir)
                    store.save_call_prompt('alice', 'delegation', 'append', 'trusted alice rule')
                    store.save_call_prompt('bob', 'qa', 'append', 'trusted bob rule')
                    store.db.close()
                    for key in (alice, bob):
                        status, _, agents = await self.request('GET', '/auth/agents', key)
                        self.assertEqual(status, 200, agents)
                        self.assertEqual(agents['agents'], [])
                        status, _, hosted = await self.request('GET', '/auth/hosted', key)
                        self.assertEqual(status, 200, hosted)
                        self.assertFalse(hosted['enabled'])
                    async with contextlib.AsyncExitStack() as stack:
                        agent = await stack.enter_async_context(connect(f'ws://127.0.0.1:{self.port}/agent',
                            subprotocols=['livecode.agent.v1'], additional_headers={'Authorization': 'Bearer ' + alice}))
                        await agent.send(json.dumps({'type': 'agent.hello', 'agent_id': 'pc-integration',
                            'name': 'test agent', 'workspace': '/test', 'version': '1.0'}))
                        await self.recv_type(agent, 'agent.ready')
                        phone = await stack.enter_async_context(connect(f'ws://127.0.0.1:{self.port}/',
                            subprotocols=['livecode.opus.v1'], additional_headers={'Authorization': 'Bearer ' + alice}))
                        await phone.send(json.dumps({'type': 'session.start', 'mode': 'delegation',
                            'agent_id': 'pc-integration', 'account_instructions': 'forged client rule'}))
                        attach = await self.recv_type(agent, 'session.attach')
                        sid = attach['session_id']
                        await agent.send(json.dumps({'type': 'session.memories', 'session_id': sid, 'memories': []}))
                        alice_ready = await self.recv_type(phone, 'session.ready')
                        self.assertEqual(alice_ready['start']['account_instructions'], 'trusted alice rule')
                        self.assertNotIn('agent_id', alice_ready['start'])
                        other = await stack.enter_async_context(connect(f'ws://127.0.0.1:{self.port}/',
                            subprotocols=['livecode.pcm.v1'], additional_headers={'Authorization': 'Bearer ' + bob}))
                        await other.send(json.dumps({'type': 'session.start', 'mode': 'qa',
                            'account_instructions': 'forged bob rule'}))
                        bob_ready = await self.recv_type(other, 'session.ready')
                        self.assertEqual(bob_ready['start']['account_instructions'], 'trusted bob rule')
                        self.assertEqual(len(model_connections), 1)
                        self.assertEqual(len(edge_connections), 1)
                        status, _, metrics = await self.request('GET', '/status', ADMIN)
                        self.assertEqual(status, 200, metrics)
                        await phone.send(json.dumps({'type': 'input.text', 'role': 'user', 'text': 'DELEGATE integration task'}))
                        call = await self.recv_type(agent, 'tool_call')
                        self.assertEqual(call['arguments']['task'], 'integration task')
                        await self.recv_type(phone, 'tool_call')
                        await agent.send(json.dumps({'type': 'task.update', 'session_id': sid,
                            'task_id': 'task-1', 'status': 'running', 'title': 'Integration'}))
                        await self.recv_type(phone, 'task.update')
                        await agent.send(json.dumps({'type': 'confirm.request', 'session_id': sid,
                            'task_id': 'task-1', 'confirm_id': 'confirm-1', 'summary': 'Confirm test action'}))
                        await self.recv_type(phone, 'confirm.request')
                        await phone.send(json.dumps({'type': 'confirm.response', 'confirm_id': 'confirm-1', 'approve': True}))
                        approved = await self.recv_type(agent, 'confirm.response')
                        self.assertTrue(approved['approve'])
                        await phone.send(json.dumps({'type': 'task.cancel', 'task_id': 'task-1'}))
                        cancelled = await self.recv_type(agent, 'task.cancel')
                        self.assertEqual(cancelled['task_id'], 'task-1')
                        for packet in ClientOpus().encode(tone(440, 16000, .02)):
                            await phone.send(packet)
                        await other.send(bytes(640))
                        self.assertEqual((await self.recv_type(phone, 'reply.done'))['text'], 'trusted alice rule')
                        self.assertEqual((await self.recv_type(other, 'reply.done'))['text'], 'trusted bob rule')
                        self.assertFalse([f for f in inputs if f.get('type') in ('confirm.response', 'task.cancel')])
                    async with asyncio.timeout(3):
                        while True:
                            store = new_store(self.dir)
                            used = [store.used_seconds(uid) for uid in ('alice', 'bob')]
                            store.db.close()
                            if all(value > 0 for value in used):
                                break
                            await asyncio.sleep(.01)
                    self.assertEqual(len(model_connections), 1)
                    self.assertEqual(len(starts), 2)
                    self.assertEqual(len(edge_connections), 1)
                except BaseException:
                    print('NODE LOG:', node_log.read_text())
                    if self.log.exists(): print('EDGE LOG:', self.log.read_text())
                    raise
                finally:
                    node.terminate()
                    await asyncio.to_thread(node.wait, 5)


if __name__ == '__main__':
    unittest.main()
