"""Real authenticated gateway -> registered model mux -> per-call model codec, CPU only."""
import asyncio
import contextlib
import http
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'model_serving'))
from amphionlive1.opus_transport import model_transport, select_subprotocol, opus_available
from amphionlive1.session_transport import serve_multiplex
from websockets.asyncio.server import serve
from websockets.asyncio.client import connect
from test_auth_gateway import GatewayHarness, ClientOpus, tone, write_secret, unused_port


@unittest.skipUnless(opus_available(), 'Model PyAV/libopus required')
class GatewayModelMuxTests(GatewayHarness):
    async def test_mixed_calls_share_transport_with_isolated_codecs_and_contexts(self):
        physical = []
        heard = {}
        ready = asyncio.Event()

        async def inference(session):
            ws = model_transport(session)
            start = json.loads(await ws.recv())
            label = start['test_label']
            heard[label] = []
            await ws.send(json.dumps({'type': 'session.ready', 'mode': 'qa', 'label': label}))
            async for value in ws:
                heard[label].append(value)
                if isinstance(value, bytes):
                    if label == 'pcm' and value == bytes(2560):
                        continue  # the gateway's 80 ms PCM lead-in is unchanged
                    await ws.send(tone(1000 if label == 'opus' else 440, 48000, .04))
                    await ws.send(json.dumps({'type': 'reply.done', 'text': label, 'reason': 'eos'}))
                else:
                    await ws.send(value)

        async def model(ws):
            physical.append(ws)
            ready.set()
            await serve_multiplex(ws, inference, capacity=2)

        async def health(connection, request):
            if request.path == '/healthz':
                return connection.respond(http.HTTPStatus.OK, 'ready\n')
            if request.path == '/status':
                return connection.respond(http.HTTPStatus.OK, '{"ready":true,"capacity":2}')

        model_port = unused_port()
        registry_key = 'registry-test-secret-with-at-least-32-characters'
        keyfile = self.dir / 'registry-key'
        write_secret(keyfile, registry_key)
        async with serve(model, '127.0.0.1', model_port, process_request=health,
                         select_subprotocol=select_subprotocol):
            await self.start('', DUPLEX_REGISTRY_TOKEN_FILE=keyfile,
                             DUPLEX_REGISTRY_NETWORKS='127.0.0.0/8', DUPLEX_LEAD_IN_SECONDS=.08)
            status, _, receipt = await self.request('POST', '/admin/workers/register', registry_key,
                dict(name='model-1', url=f'ws://127.0.0.1:{model_port}/internal/mux', capacity=2))
            self.assertEqual(status, 201)
            self.assertEqual((await self.request('POST', '/admin/workers/heartbeat', registry_key,
                dict(name='model-1', lease=receipt['lease'])))[0], 200)
            alice, bob = self.add_user('alice'), self.add_user('bob')
            async with contextlib.AsyncExitStack() as stack:
                clients = []
                for label, key, protocol in [('opus', alice, 'livecode.opus.v1'),
                                              ('pcm', bob, 'livecode.pcm.v1')]:
                    ws = await stack.enter_async_context(connect(f'ws://127.0.0.1:{self.port}/',
                         subprotocols=[protocol], additional_headers={'Authorization': 'Bearer ' + key}))
                    await ws.send(json.dumps(dict(type='session.start', mode='qa', test_label=label)))
                    self.assertEqual(json.loads(await asyncio.wait_for(ws.recv(), 3))['label'], label)
                    clients.append(ws)
                await asyncio.wait_for(ready.wait(), 3)
                self.assertEqual(len(physical), 1)
                # A text barrier proves no raw PCM lead-in was injected into the Opus decoder.
                barrier = '{"type":"input.text","role":"user","text":"opus barrier"}'
                await clients[0].send(barrier)
                self.assertEqual(await asyncio.wait_for(clients[0].recv(), 3), barrier)
                self.assertEqual(heard['opus'], [barrier])
                text = '{"type":"input.text","role":"tool","text":"isolated task result"}'
                await clients[1].send(text)
                self.assertEqual(await asyncio.wait_for(clients[1].recv(), 3), text)
                packets = ClientOpus().encode(tone(440, 16000, .02))
                await clients[0].send(packets[0])
                await clients[1].send(bytes(640))
                for index, label in enumerate(['opus', 'pcm']):
                    audio = await asyncio.wait_for(clients[index].recv(), 3)
                    self.assertIsInstance(audio, bytes)
                    if label == 'opus':
                        self.assertLess(len(audio), 1920)
                        self.assertIsInstance(await asyncio.wait_for(clients[index].recv(), 3), bytes)
                    else:
                        self.assertEqual(len(audio), 3840)
                    self.assertEqual(json.loads(await asyncio.wait_for(clients[index].recv(), 3))['text'], label)
                self.assertTrue(all(isinstance(x, bytes) for x in heard['opus'][1:]))
                self.assertIn(text, heard['pcm'])
                self.assertNotIn(text, heard['opus'])
                self.assertEqual(len(physical), 1)


if __name__ == '__main__':
    unittest.main()
