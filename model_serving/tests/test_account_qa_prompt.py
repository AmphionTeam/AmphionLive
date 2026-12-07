"""Verify the account QA override at the server and session boundaries."""
import asyncio
from hashlib import sha256
import json
from types import SimpleNamespace
import wave

import pytest
import torch

pytest.importorskip('websockets')  # the serving runtime has it; the CPU CI image does not
from websockets.asyncio.client import connect  # noqa: E402
from websockets.asyncio.server import serve  # noqa: E402

from amphionlive1.batched_engine import BatchedSession
from amphionlive1.batched_server import BatchedServer
from amphionlive1.layout import CONTRACT, SERVING_QA_PROMPT, MimoSessionLayout


class ControlledEngine:
    native_listening = None
    header_tail = []
    model = SimpleNamespace(pad_id=0, im_start=1, im_end=2, tool_call_ids=(3, 4))
    thinker = SimpleNamespace(yield_readout='either', yield_null_logit_penalty=0.0)  # read by recording metadata

    def __init__(self, layout):
        self.layout = layout
        self.sessions = {}

    def open(self, emit, *, mode, memories, account_instructions, qa_system, system_text, **_):
        self.sessions[1] = BatchedSession(self, 1, emit=emit, mode=mode, memories=memories,
                                          account_instructions=account_instructions, qa_system=qa_system, system_text=system_text)
        emit([{'type': '_ready'}])
        return 1

    def audio(self, sid, _pcm):
        self.sessions[sid].emit([{'type': 'pcm', 'frame': 1, 'pcm48k': torch.full((3840,), 0.25)}])

    def close(self, sid):
        self.sessions.pop(sid).emit([{'type': '_closed'}])


def test_account_qa_prompt_replaces_system_text_and_records_only_digest(tmp_path):
    async def check():
        layout = MimoSessionLayout.__new__(MimoSessionLayout)
        layout.contract = CONTRACT
        layout.assistant_instructions, layout.qa_assistant_prompt, layout.header_ids = '', False, [7]
        layout.tokenizer = None
        system_messages = []
        def encode_system(content, tools):
            system_messages.append((content, tools))
            return [9]
        layout.system_ids = encode_system

        server = BatchedServer.__new__(BatchedServer)
        server.args = SimpleNamespace(allow_prompt_overrides=False, account_prompt_test=True, talker_initial_silence_patches=2,
                                      allow_long_overrides=False, user_asr=False, qa_assistant_prompt=False,
                                      prompt_language='en', idle_pause=False, reply_overlap='queue', reply_gap_ms=200,
                                      hold_tool_while_speaking_ms=600, max_backlog_frames=125,
                                      record_dir=tmp_path, record_min_free_gb=0, record_stereo=False, verbose=False)
        server.engine, server.contract, server.layout = ControlledEngine(layout), layout.contract, layout
        server.voice_path = lambda _: 'fixture.wav'
        server.decode_settings = lambda _: {}
        server.checkpoint, server.commit, server.run = 'fixture-checkpoint', 'fixture', {}
        server.interruption, server.instructions_sha256 = 'model_yield', sha256(b'').hexdigest()

        original = SERVING_QA_PROMPT['en']
        chinese = SERVING_QA_PROMPT['zh']
        edited = 'You answer in one sentence.\nBegin with the result.'
        replacement_hash = sha256(('qa_system\0' + edited).encode()).hexdigest()
        cases = [({'account_qa_system': edited}, edited, replacement_hash), ({}, original, None),
                 ({'account_instructions': edited}, original + '\n\nConversation guidelines:\n' + edited,
                  sha256(edited.encode()).hexdigest())]
        cases.append(({'prompt_language': 'zh', 'account_instructions': edited},
                      chinese + '\n\nConversation guidelines:\n' + edited,
                      sha256(edited.encode()).hexdigest()))
        async with serve(server.handle, '127.0.0.1', 0) as listener:
            url = f'ws://127.0.0.1:{listener.sockets[0].getsockname()[1]}'
            for index, (fields, expected, digest) in enumerate(cases):
                record_id = f'20261118-114000_qa-{index:08d}'
                async with connect(url) as ws:
                    await ws.send(json.dumps(dict(type='session.start', mode='qa', record_id=record_id, **fields)))
                    ready = json.loads(await asyncio.wait_for(ws.recv(), 5))
                    assert ready['type'] == 'session.ready'
                    assert ready.get('account_prompt_sha256') == digest
                    assert system_messages[-1] == (expected, False)
                    await ws.send(b'\x05\x01' * 1280)
                    assert isinstance(await asyncio.wait_for(ws.recv(), 5), bytes)
                    await ws.send(json.dumps({'type': 'session.end'}))
                    await asyncio.wait_for(ws.wait_closed(), 5)
                folder = tmp_path / record_id
                assert 'qa_system' not in json.loads((folder / 'meta.json').read_text())
                events = (folder / 'events.jsonl').read_text()
                assert edited.splitlines()[0] not in events
                if digest:
                    assert digest in events
                for filename, rate in [('user_16k.wav', 16000), ('assistant_48k.wav', 48000)]:
                    with wave.open(str(folder / filename)) as audio:
                        assert audio.getframerate() == rate and any(audio.readframes(audio.getnframes()))

            for enabled, mode, text in [(True, 'delegation', edited), (True, 'qa', ''), (False, 'qa', edited)]:
                server.args.account_prompt_test = enabled
                async with connect(url) as ws:
                    await ws.send(json.dumps(dict(type='session.start', mode=mode, account_qa_system=text)))
                    assert json.loads(await asyncio.wait_for(ws.recv(), 5))['code'] == 'prompt_test_unavailable'
        assert len(system_messages) == len(cases)

    asyncio.run(check())


def test_session_ready_names_a_delegate_left_in_by_without_tools(tmp_path):
    """without_tools cannot take delegate out of a session with its own tools; session.ready says it was ignored."""
    async def check():
        layout = MimoSessionLayout.__new__(MimoSessionLayout)
        layout.contract = CONTRACT
        layout.assistant_instructions, layout.qa_assistant_prompt, layout.header_ids = '', False, [7]
        layout.tokenizer = None
        layout.system_ids = lambda content, tools: [9]
        server = BatchedServer.__new__(BatchedServer)
        server.args = SimpleNamespace(allow_prompt_overrides=False, account_prompt_test=False, talker_initial_silence_patches=2,
                                      allow_long_overrides=False, user_asr=False, qa_assistant_prompt=False,
                                      prompt_language='en', idle_pause=False, reply_overlap='queue', reply_gap_ms=200,
                                      hold_tool_while_speaking_ms=600, max_backlog_frames=125,
                                      record_dir=tmp_path, record_min_free_gb=0, record_stereo=False, verbose=False)
        server.engine, server.contract, server.layout = ControlledEngine(layout), layout.contract, layout
        server.voice_path = lambda _: 'fixture.wav'
        server.decode_settings = lambda _: {}
        server.checkpoint, server.commit, server.run = 'fixture-checkpoint', 'fixture', {}
        server.interruption, server.instructions_sha256 = 'model_yield', sha256(b'').hexdigest()
        order = {'name': 'place_order', 'description': 'Place the order.', 'parameters': {'type': 'object'}}
        async with serve(server.handle, '127.0.0.1', 0) as listener:
            url = f'ws://127.0.0.1:{listener.sockets[0].getsockname()[1]}'
            for index, (without, ignored) in enumerate(((['delegate', 'memory'], ['delegate']), (['memory'], None))):
                async with connect(url) as ws:
                    await ws.send(json.dumps({'type': 'session.start', 'mode': 'delegation', 'base_prompt': False,
                                              'record_id': f'20261207-120000_delegation-{index:08d}',
                                              'instructions': 'You take orders for Sunrise Greens.',
                                              'session_tools': [order], 'without_tools': without}))
                    ready = json.loads(await asyncio.wait_for(ws.recv(), 5))
                    assert ready['type'] == 'session.ready' and ready.get('ignored_without_tools') == ignored
                    await ws.send(json.dumps({'type': 'session.end'}))
                    await asyncio.wait_for(ws.wait_closed(), 5)

    asyncio.run(check())
