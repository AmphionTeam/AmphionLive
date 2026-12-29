"""Protocol checks only. Real model and MuJoCo results come from bench_routes."""
import asyncio
import json
import unittest
from unittest.mock import patch

from gateway import interact, Session


class Peer:
    def __init__(self):
        self.inbox = asyncio.Queue()
        self.outbox = asyncio.Queue()

    def __aiter__(self):
        return self

    async def __anext__(self):
        return await self.recv()

    async def recv(self):
        return await self.inbox.get()

    async def send(self, value):
        await self.outbox.put(value)

    def emit(self, **event):
        self.inbox.put_nowait(json.dumps(event))

    async def next(self):
        return await asyncio.wait_for(self.outbox.get(), 2)


class NativeStream(unittest.IsolatedAsyncioTestCase):
    def test_model_progress_and_capture_are_distinct(self):
        s = Session()
        s.frames = 122
        s.digest.phase = 'moving'
        s.route(dict(type='stats', frame=78))
        s.route(dict(type='user.text', delta='在一点'))
        s.route(dict(type='user.text', final=True, text='在一点'))
        tool = dict(type='tool_call', name='delegate',
                    arguments=dict(text='再一点', kind='interrupt'))
        s.route(dict(tool, frame=64))
        self.assertEqual(s.seq, 1)  # only the hold
        s.route(dict(tool, frame=89))
        self.assertEqual(json.loads(s.pending[-1])['action']['op'], 'relative')
        s.frames = 300
        s.route(dict(type='user.text', final=True, text='向右转'))
        s.route(dict(tool, frame=120))
        self.assertEqual(json.loads(s.pending[-1])['action']['op'], 'reject')

    def test_interrupt_before_next_caption(self):
        for final, delay, expected in [('在一点', .1, 'relative'), ('在一点', 3, None),
                                       ('左转', .1, None), ('停下', .1, 'stop')]:
            with self.subTest(final=final, delay=delay):
                session = Session()
                def tool(kind, text):
                    session.route(dict(type='tool_call', name='delegate',
                                       arguments=dict(kind=kind, text=text)))
                session.route(dict(type='user.text', delta='向右转'))
                tool('task', '向右转')
                session.route(dict(type='user.text', final=True, text='向右转'))
                # In the recorded ordering the first target was already reached.
                session.feedback(dict(seq=1, phase='reached', pose=[0, 0, -1.56]))
                session.pending.clear()
                with patch('gateway.time.monotonic', return_value=5):
                    tool('interrupt', '再一点')
                self.assertEqual(session.seq, 1)
                with patch('gateway.time.monotonic', return_value=5+delay):
                    session.route(dict(type='user.text', final=True, text=final))
                actions = [json.loads(x)['action']['op'] for x in session.pending
                           if json.loads(x)['type'] == 'action']
                self.assertEqual(actions, [expected] if expected else [])

    def test_turn_homophone_still_needs_direction_agreement(self):
        for text,expected in [('改成向左转','move'), ('改成向右转','reject')]:
            s=Session()
            s.route(dict(type='user.text',text='不对, 改成像左转',final=True))
            self.assertEqual(s.seq,0)
            s.route(dict(type='tool_call',name='delegate',arguments={'kind':'interrupt','text':text}))
            self.assertEqual(json.loads(s.pending[-1])['action']['op'],expected)

    def test_post_stop_delegate_without_new_caption_has_feedback(self):
        s = Session()
        s.route(dict(type='user.text',text='停下',final=True))
        s.route(dict(type='tool_call',name='delegate',arguments={'kind':'task','text':'向右转'}))
        self.assertIn('保持停止',json.loads(s.pending[-1])['blocked'])
        self.assertEqual(s.seq,1)
        s.route(dict(type='user.text',text='向右转',final=True))
        with patch('gateway.time.monotonic',return_value=s.last_stop+2):
            s.route(dict(type='tool_call',name='delegate',arguments={'kind':'task','text':'向右转'}))
        self.assertEqual(json.loads(s.pending[-1])['action']['direction'],'right')

    def test_clipped_stop_phrase(self):
        for word in ('动','懂'):
            session = Session()
            session.digest.phase = 'moving'
            for part in ('下','别',word):
                session.route(dict(type='user.text', delta=part, final=False))
            self.assertEqual([json.loads(p)['action']['op'] for p in session.pending], ['stop'])

    def test_late_final_does_not_create_a_second_stop(self):
        session = Session()
        session.digest.phase = 'moving'
        with patch('gateway.time.monotonic', return_value=1):
            session.route(dict(type='user.text', delta='停下', final=False))
        with patch('gateway.time.monotonic', return_value=4):
            session.route(dict(type='user.text', text='停下', final=True))
        actions = [json.loads(msg)['action']['op'] for msg in session.pending
                   if json.loads(msg)['type']=='action']
        self.assertEqual(actions, ['stop'])
        session.route(dict(type='user.text', delta='向右转', final=False))
        self.assertEqual(session.turn, 2)

    async def test_one_audio_stream_native_stop_and_no_late_motion(self):
        browser, model = Peer(), Peer()
        model.emit(type='session.ready', input_sample_rate=16000, output_sample_rate=48000, frame_ms=80)
        with patch('websockets.unix_connect', side_effect=AssertionError('external ASR')) as connect:
            session = asyncio.create_task(interact(browser, model))
            try:
                self.assertFalse(json.loads(await model.next())['delegation_asr'])
                self.assertEqual(json.loads(await browser.next())['caption_source'], 'amphion_live')
                for pcm in [bytes(2560), bytes([2])*2560]:
                    browser.inbox.put_nowait(pcm)
                    self.assertEqual(await model.next(), pcm)
                self.assertTrue(model.outbox.empty())
                model.emit(type='user.text', delta='向右转', final=False)
                model.emit(type='user.text', text='向右转一点', final=True)
                self.assertEqual(json.loads(await browser.next())['text'], '向右转')
                self.assertTrue(json.loads(await browser.next())['final'])
                model.emit(type='tool_call', name='delegate', id='a', arguments={'kind':'task','text':'向右转'})
                self.assertEqual(json.loads(await browser.next())['type'], 'delegate')
                self.assertAlmostEqual(json.loads(await browser.next())['action']['amount'], 0.5235987755982988)
                model.emit(type='user.text', delta='停', final=False)
                self.assertEqual(json.loads(await browser.next())['action']['op'], 'hold')
                self.assertEqual(json.loads(await browser.next())['text'], '停')
                model.emit(type='user.text', delta='下', final=False)
                self.assertEqual(json.loads(await browser.next())['action']['op'], 'stop')
                self.assertEqual(json.loads(await browser.next())['text'], '停下')
                model.emit(type='tool_call', name='delegate', id='b', arguments={'kind':'task','text':'向右转'})
                model.emit(type='reply.done', text='收到')
                self.assertEqual(json.loads(await browser.next())['type'], 'delegate')
                self.assertEqual(json.loads(await browser.next())['type'], 'reply.done')
                connect.assert_not_called()
            finally:
                session.cancel()
                await asyncio.gather(session, return_exceptions=True)
