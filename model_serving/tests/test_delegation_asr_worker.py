"""CPU-only tests for the optional local ASR worker, without importing any GPU dependencies."""
import asyncio
import importlib.util
import json
import os
from pathlib import Path
import socket
import stat
import struct
import tempfile
import time
import unittest
from unittest.mock import Mock

spec = importlib.util.spec_from_file_location(
    'delegation_asr_server', Path(__file__).resolve().parents[1] / 'scripts/delegation_asr_server.py')
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


class BoundaryTests(unittest.TestCase):
    def test_complete_turn_omits_previous_phrase_and_clips_pcm(self):
        recognizer = worker.Recognizer.__new__(worker.Recognizer)
        recognizer.detect = Mock(return_value=[
            {'start': 0, 'end': 5000}, {'start': 15000, 'end': 28000}])
        recognizer.engine = Mock()
        recognizer.engine.transcribe.return_value = ('Chinese', '北京')
        raw = bytes(range(256)) * 250
        result = recognizer.run(raw, 17000, time.monotonic())
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(result['text'], '北京')
        self.assertEqual(result['spans'], [(15000, 28000)])
        recognizer.engine.transcribe.assert_called_once_with(raw[30000:56000])
        expired = recognizer.run(raw, 17000, time.monotonic() - 1)
        self.assertEqual(expired['status'], 'queue_expired')
        recognizer.detect.assert_called_once()

    def test_ambiguous_audio_never_becomes_an_ok_candidate(self):
        for expected, samples, first, spans in [
            ('no_speech', 32000, 0, []),
            ('stale_audio', 48000, 8000, [(5000, 15000)]),
            ('too_long', 256000, 5000, [(0, 230000)]),
            ('open_audio', 32000, 8000, [(5000, 31500)]),
            ('unclear_start', 32000, 0, [(9000, 22000)]),
            ('multiple_segments', 48000, 6000, [(0, 12000), (24000, 40000)]),
        ]:
            with self.subTest(expected=expected):
                segments = [dict(start=lo, end=hi) for lo, hi in spans]
                self.assertEqual(worker.limits(samples, first, segments)[0], expected)


@unittest.skipUnless(hasattr(socket, 'AF_UNIX') and os.name == 'posix', 'requires Unix sockets')
class SocketTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / 'asr.sock'

    def test_exclusive_bind_and_cleanup(self):
        self.path.write_text('unrelated')
        with self.assertRaises(OSError), worker.bind_socket(self.path):
            self.fail('replaced a file')
        self.assertEqual(self.path.read_text(), 'unrelated')
        self.path.unlink()
        with worker.bind_socket(self.path):
            self.assertEqual(stat.S_IMODE(self.path.stat().st_mode), 0o600)
            with self.assertRaises(OSError), worker.bind_socket(self.path):
                self.fail('replaced an existing socket')
            self.path.unlink()
            self.path.write_text('new owner')
        self.assertEqual(self.path.read_text(), 'new owner')

    async def request(self, size, first, raw=b''):
        reader, writer = await asyncio.open_unix_connection(str(self.path))
        try:
            writer.write(struct.pack('!II', size, first) + raw)
            await writer.drain()
            return json.loads(await asyncio.wait_for(reader.readline(), 2))
        finally:
            writer.close()
            await writer.wait_closed()

    async def test_wire_protocol_and_load_shedding(self):
        recognizer = Mock()
        recognizer.run.return_value = dict(status='ok', text='北京', begin=120, end=4400)
        handler = worker.Server(None, recognizer)
        with worker.bind_socket(self.path) as sock:
            async with await asyncio.start_unix_server(handler.handle, sock=sock):
                self.assertEqual(await self.request(0, 0), dict(status='ready', model=worker.MODEL, pending=0))
                for size, first in [(3, 0), (32, 17), (worker.MAX_PCM_BYTES + 2, 0)]:
                    self.assertEqual(await self.request(size, first), {'status': 'invalid_audio'})
                handler.pending = worker.MAX_PENDING
                self.assertEqual(await self.request(32000, 0), {'status': 'busy'})
                handler.pending = 0
                recognizer.run.assert_not_called()
                raw = bytes(32000)
                self.assertEqual(await self.request(len(raw), 1200, raw), recognizer.run.return_value)
                self.assertEqual(recognizer.run.call_args.args[:2], (raw, 1200))
                self.assertEqual(handler.pending, 0)
        self.assertFalse(self.path.exists())
