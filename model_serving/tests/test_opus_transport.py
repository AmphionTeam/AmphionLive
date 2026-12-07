"""CPU-only model boundary tests; no checkpoint or inference dependencies."""
import asyncio
import json
import math
import struct
import unittest

from amphionlive1.opus_transport import (OpusCodec, OpusTransport, model_transport,
                                         opus_available, select_subprotocol, OPUS_PROTOCOL, PCM_PROTOCOL)


class Socket:
    subprotocol = OPUS_PROTOCOL

    def __init__(self):
        self.sent = []
        self.closed = None

    async def send(self, data):
        self.sent.append(data)

    async def close(self, **kwargs):
        self.closed = kwargs


def sine(samples=960):
    return struct.pack('<' + 'h' * samples,
                       *(int(12000 * math.sin(2 * math.pi * 440 * i / 48000)) for i in range(samples)))


@unittest.skipUnless(opus_available(), 'PyAV libopus required')
class ModelOpusTests(unittest.IsolatedAsyncioTestCase):
    async def test_reply_tail_precedes_done_and_yield_discards_stale_tail(self):
        socket = Socket()
        transport = OpusTransport(socket)
        await transport.send(sine(500))
        self.assertEqual(socket.sent, [])
        done = json.dumps({'type': 'reply.done'})
        await transport.send(done)
        self.assertIsInstance(socket.sent[0], bytes)
        self.assertEqual(socket.sent[-1], done)
        count = len(socket.sent)
        await transport.send(sine(300))
        interrupted = json.dumps({'type': 'yield'})
        await transport.send(interrupted)
        await transport.send(done)
        self.assertEqual(socket.sent[count:], [interrupted, done])
        self.assertEqual(transport.codec.pending, b'')

    async def test_real_websocket_compressed_uplink_and_downlink(self):
        from websockets.asyncio.client import connect
        from websockets.asyncio.server import serve
        received = []

        async def handle(ws):
            ws = model_transport(ws)
            received.append(await ws.recv())
            received.append(await ws.recv())
            await ws.send(sine(960 * 4))
            await ws.send(json.dumps({'type': 'reply.done'}))

        async with serve(handle, '127.0.0.1', 0, select_subprotocol=select_subprotocol) as server:
            port = server.sockets[0].getsockname()[1]
            async with connect(f'ws://127.0.0.1:{port}', subprotocols=[OPUS_PROTOCOL, PCM_PROTOCOL]) as ws:
                self.assertEqual(ws.subprotocol, OPUS_PROTOCOL)
                await ws.send('{"type":"session.start"}')
                encoder = OpusCodec()
                for packet in encoder.encode(sine(960 * 4)):
                    await ws.send(packet)
                decoder = OpusCodec()
                output = bytearray()
                while True:
                    data = await ws.recv()
                    if isinstance(data, str):
                        self.assertEqual(json.loads(data)['type'], 'reply.done')
                        break
                    self.assertLess(len(data), 1920)
                    output.extend(decoder.decode(data))
                self.assertGreater(len(output), 1600)
                self.assertTrue(any(output))
        self.assertEqual(received[0], '{"type":"session.start"}')
        self.assertIsInstance(received[1], bytes)
        self.assertGreater(len(received[1]), 0)
        self.assertLessEqual(len(received[1]), 640)

    async def test_malformed_opus_closes_with_data_error(self):
        socket = Socket()
        async def recv():
            return b'\xff' * 100
        socket.recv = recv
        transport = OpusTransport(socket)
        with self.assertRaises(transport.codec.av.error.FFmpegError):
            await transport.recv()
        self.assertEqual(socket.closed['code'], 1007)

    async def test_independent_calls_and_pcm_identity(self):
        first, second = OpusTransport(Socket()), OpusTransport(Socket())
        await first.send(sine(100))
        self.assertEqual(len(second.codec.pending), 0)
        pcm = Socket()
        pcm.subprotocol = PCM_PROTOCOL
        self.assertIs(model_transport(pcm), pcm)
        self.assertEqual(select_subprotocol(None, [PCM_PROTOCOL]), PCM_PROTOCOL)


if __name__ == '__main__':
    unittest.main()
