import array
import asyncio
import json
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock
from caption_asr import CaptionAsr, CaptionStream, MODEL
from auth_gateway import Gateway, Session

class CaptionTests(unittest.IsolatedAsyncioTestCase):
    async def test_latest_snapshots_finish_and_never_emit_yield_or_model_input(self):
        events = []
        service = SimpleNamespace(_call=lambda path, pcm: {'text': '深圳到广州怎么走'})
        async def emit(event): events.append(event)
        stream = CaptionStream(service, emit)
        try:
            # A quiet voiced segment plus silence closes one caption utterance.
            pcm = array.array('h', [2000, -2000] * 160).tobytes()
            for _ in range(120): stream.feed(pcm)
            for _ in range(30): stream.feed(bytes(640))
            await asyncio.sleep(.1)
            self.assertTrue(any(e.get('final') for e in events))
            self.assertEqual(set(e['type'] for e in events), {'caption.state', 'user.text'})
            self.assertTrue(all(e.get('snapshot') for e in events if e['type'] == 'user.text'))
            self.assertLessEqual(stream.queue.qsize(), 4)
        finally: await stream.close()

    async def test_disabled_invalid_remote_origin_and_backend_failure(self):
        self.assertFalse(await CaptionAsr('').available())
        for url in ['https://remote.example', 'http://127.0.0.1@remote.example', 'http://localhost:8802/private']:
            with self.assertRaises(ValueError): CaptionAsr(url)
        events = []
        def fail(*args): raise OSError('private diagnostic')
        async def emit(event): events.append(event)
        stream = CaptionStream(SimpleNamespace(_call=fail), emit)
        stream._schedule(True)
        await asyncio.sleep(.1)
        self.assertFalse(stream.live)
        self.assertEqual(events[-1], {'type': 'caption.state', 'state': 'off', 'reason': 'unavailable'})
        await stream.close()

    async def test_gateway_strips_choice_and_captions_only_observe_transcript(self):
        gateway = Gateway.__new__(Gateway)
        gateway.calls = SimpleNamespace(enabled=False)
        gateway.prompt_tests_enabled = False
        gateway.caption_asr = SimpleNamespace(available=AsyncMock(return_value=True),
            _call=lambda *args: {'text': '字幕'})
        gateway.inspect = lambda *_: self.fail('captions must not enter model routing')
        gateway.watch = lambda session, method, *args: method(*args)
        user = {'id': 'alice', 'daily_seconds': 100}
        session = Session(1, user, None, None)
        frames = []
        async def send(raw): frames.append(json.loads(raw))
        upstream = SimpleNamespace(send=AsyncMock())
        raw = json.dumps({'type': 'session.start', 'mode': 'qa', 'caption_asr': MODEL})
        result = await gateway.route_client_text(session, SimpleNamespace(send=send), upstream, raw)
        try:
            self.assertNotIn('caption_asr', json.loads(result))
            session.captions._schedule(True)
            await asyncio.sleep(.1)
            self.assertTrue(any(f['type'] == 'user.text' for f in frames))
            upstream.send.assert_not_called()
            # the call record names the recognizer that wrote the user's words
            from call_log import CallLog
            session.record_id = 'r'
            doc = CallLog.document(session, None, 'client_closed', 1.0, 0.0, None)
            self.assertEqual(doc['asr'], MODEL)
        finally: await session.captions.close()
