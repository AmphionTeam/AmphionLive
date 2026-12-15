"""Per-call selection, benchmark isolation and asynchronous fallback without a GPU."""
import argparse
import asyncio
import unittest
from unittest.mock import AsyncMock, patch

import pytest

from amphionlive1 import delegation_asr as asr
from amphionlive1.long_session import add_long_arguments
from amphionlive1.layout import SessionTools

ORIGINAL = 'Check order W4802.'
CORRECTED = 'Check order W4082.'
OK = dict(status='ok', text=CORRECTED, begin=10, end=7000)
FINAL = dict(type='user.text', final=True, text=ORIGINAL)
PARTIAL = dict(type='user.text', final=False, delta='Check')
CALL = dict(type='tool_call', name='delegate', frame=23, arguments=dict(text=ORIGINAL))


def config(*options):
    parser = argparse.ArgumentParser()
    add_long_arguments(parser)
    asr.add_arguments(parser)
    args = parser.parse_args(list(options))
    asr.validate_arguments(parser, args)
    return args


def test_socket_is_server_only_and_needs_caption_boundaries():
    assert asr.for_session(config(), {'delegation_asr': True, 'delegation_asr_socket': '/fake'}) is None
    with pytest.raises(SystemExit):
        config('--delegation-asr-socket', '/fake')
    args = config('--user-asr', '--delegation-asr-socket', '/configured')
    args.prompt_profile = 'auto'
    assert asr.for_session(args, {'delegation_asr_socket': '/fake'}).path == '/configured'
    for first in ({'benchmark': True, 'delegation_asr': True}, {'delegation_asr': False},
                  {'mode': 'qa'}, {'base_prompt': False}, {'voiceprint': 'selected'},
                  {'caption_asr': 'separate'}, {'user_asr': False}):
        assert asr.for_session(args, first) is None
    for profile in ('reproduction', '9b_reproduction'):
        args.prompt_profile = profile
        assert asr.for_session(args, {'mode': 'delegation', 'delegation_asr': True}) is None
    args = config('--user-asr', '--delegation-asr-socket', '/configured', '--no-delegation-asr')
    assert asr.for_session(args, {'delegation_asr': True}) is None


class SelectionTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.turns = asr.DelegationASR('/fake')
        self.addAsyncCleanup(self.turns.close)
        self.recognize = AsyncMock(return_value=OK)
        mock = patch.object(asr, 'recognize', self.recognize)
        mock.start()
        self.addCleanup(mock.stop)

    async def speak(self, **fields):
        self.recognize.return_value = {**OK, **fields}
        self.turns.feed(bytes(16000))
        self.turns.outgoing(FINAL)
        await asyncio.gather(*self.turns.pending)

    def test_non_task_frames(self):
        for frame in (dict(CALL, name='lookup'), dict(type='tool_call.rejected'), PARTIAL):
            self.assertIs(self.turns.outgoing(frame), frame)
        self.recognize.assert_not_called()

    async def test_duplicate_task_reuses_only_its_own_choice(self):
        await self.speak()
        chosen = self.turns.latest
        self.assertEqual(self.turns.outgoing(CALL)['arguments']['text'], CORRECTED)
        chosen.created -= 6  # the result ages out after dispatch, before the model echoes
        self.assertEqual(self.turns.outgoing(dict(CALL, frame=25))['arguments']['text'], CORRECTED)
        self.turns.outgoing(PARTIAL)
        self.assertIs(self.turns.outgoing(CALL), CALL)
        await self.speak()
        self.assertIs(self.turns.outgoing(CALL), CALL)  # early call never arms another
        await self.speak(text=ORIGINAL)
        self.assertEqual(self.turns.outgoing(CALL)['delegate_text_source'], 'qwen_asr')

    async def test_control_messages_and_attachment_references_invalidate_voice(self):
        for args in [dict(kind=k, text=ORIGINAL) for k in ('interrupt', 'cancel')] + [
            {'text': text} for text in ('[paste #2]', '[image #1]', '[USER TEXT #3]', '/stop', '')
        ]:
            await self.speak()
            frame = dict(CALL, arguments=args)
            self.assertIs(self.turns.outgoing(frame), frame)
            self.assertIs(self.turns.outgoing(CALL), CALL)
        for frame in (dict(type='input.text', role='user'), dict(type='task.cancel')):
            await self.speak()
            self.turns.client(frame)
            self.assertIs(self.turns.outgoing(CALL), CALL)
        await self.speak()
        self.turns.client(dict(type='input.text', role='tool'))
        self.assertEqual(self.turns.outgoing(CALL)['arguments']['text'], CORRECTED)

    async def test_no_wait_no_resend_and_no_stale_or_bad_result(self):
        self.turns.feed(bytes(16000))
        self.turns.outgoing(FINAL)
        self.assertIs(self.turns.outgoing(CALL), CALL)
        await asyncio.gather(*self.turns.pending)
        self.assertIs(self.turns.outgoing(CALL), CALL)
        await self.speak()
        self.turns.latest.created -= 6
        self.assertIs(self.turns.outgoing(CALL), CALL)
        for result in [dict(status='busy'), dict(end=8001), dict(text=''), dict(text='天气怎么样'),
                       dict(text='Open [paste #1]'), dict(text='abc' * 20)]:
            await self.speak(**result)
            self.assertIs(self.turns.outgoing(CALL), CALL)
        self.recognize.side_effect = ConnectionRefusedError()
        await self.speak()
        self.assertIs(self.turns.outgoing(CALL), CALL)

    async def test_new_turn_wins_even_if_old_result_finishes_later(self):
        gate = asyncio.Event()

        async def transcribe(path, raw, first):
            if raw[0]:
                await gate.wait()
                return dict(OK, text='Previous order')
            return OK

        self.recognize.side_effect = transcribe
        self.turns.feed(b'\x01' * 16000)
        self.turns.outgoing(FINAL)
        earlier = set(self.turns.pending)
        self.turns.feed(bytes(16000))
        self.turns.outgoing(FINAL)
        await asyncio.gather(*(self.turns.pending - earlier))
        gate.set()
        await asyncio.gather(*earlier)
        self.assertEqual(self.turns.outgoing(CALL)['arguments']['text'], CORRECTED)

    async def test_split_requires_continuous_speech_across_native_finals(self):
        for spans, expected in [([[0, 15500]], CORRECTED), ([[0, 7600], [8500, 15500]], ORIGINAL)]:
            self.turns.outgoing(PARTIAL)
            await self.speak(status='open_audio', end=7900)
            self.turns.outgoing(PARTIAL)
            self.turns.outgoing({'type': 'reply.started'})
            await self.speak(end=15500, spans=spans)
            self.assertEqual(len(self.recognize.await_args.args[1]), 32000)
            self.assertEqual(self.turns.outgoing(CALL)['arguments']['text'], expected)

    async def test_tool_switches_and_session_cleanup(self):
        await self.speak()
        self.turns.update_tools(SessionTools([], without={'delegate'}))
        self.turns.feed(bytes(64000))
        self.turns.outgoing(FINAL)
        self.assertFalse(self.turns.pending)
        self.assertFalse(self.turns.audio)
        self.turns.update_tools(SessionTools([], without=set()))
        self.turns.outgoing(dict(type='session.updated', voice='other'))
        self.turns.feed(bytes(16000))
        self.turns.outgoing(FINAL)
        self.assertFalse(self.turns.pending)
        self.turns.outgoing(dict(type='session.updated', session_tools=[]))
        self.assertIs(self.turns.outgoing(CALL), CALL)
        self.turns.feed(bytes(4 * asr.MAX_SAMPLES))
        self.assertEqual(len(self.turns.audio), 2 * asr.MAX_SAMPLES)
        self.turns.outgoing(FINAL)
        await self.turns.close()
        self.assertFalse(self.turns.pending)
        self.assertFalse(self.turns.audio)
