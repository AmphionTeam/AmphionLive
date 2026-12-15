"""Both native WebSocket senders preserve the model event and the caption stream."""
import asyncio
import contextlib
import json
import time
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from amphionlive1 import delegation_asr
from amphionlive1.batched_server import BatchedServer
from amphionlive1.server import Server


@pytest.mark.parametrize('batched', [False, True])
@pytest.mark.parametrize('enabled', [False, True])
def test_delegation_asr_only_changes_outbound_task_text(monkeypatch, batched, enabled):
    original = 'Look up order W4802'
    corrected = 'Look up order W4082.'
    caption = {'type': 'user.text', 'delta': '', 'final': True, 'text': original}
    call = {'type': 'tool_call', 'name': 'delegate', 'frame': 18, 'delegate_mode': 'steer',
            'text': '<tool_call>raw</tool_call>', 'arguments': {'kind': 'task', 'text': original}}
    expected = deepcopy(call)
    recognize = AsyncMock(return_value={'status': 'ok', 'text': corrected, 'begin': 0, 'end': 7000})
    monkeypatch.setattr(delegation_asr, 'recognize', recognize)

    async def run():
        asr = delegation_asr.DelegationASR('/fake.sock') if enabled else None
        if asr:
            asr.feed(bytes(16000))
        out, wire = asyncio.Queue(), asyncio.Queue()

        async def send(message):
            wire.put_nowait(json.loads(message))

        ws = SimpleNamespace(send=send)
        if batched:
            server = SimpleNamespace(args=SimpleNamespace(verbose=False))
            hold = SimpleNamespace(observe=Mock(), release=lambda now: [], log=False)
            out.put_nowait([{'type': '_ready'}, dict(caption)])
            sender = BatchedServer._send(server, ws, out, asyncio.Event(), asyncio.Event(), 1,
                                          hold=hold, delegation_asr=asr)
        else:
            server = SimpleNamespace(send_delays=[])
            out.put_nowait(dict(caption, _t=time.time()))
            sender = Server._send(server, ws, out, delegation_asr=asr)

        task = asyncio.create_task(sender)
        try:
            assert await asyncio.wait_for(wire.get(), 2) == caption
            if asr:
                await asyncio.gather(*asr.pending)
            if not batched:
                call['_t'] = time.time()
            out.put_nowait([call] if batched else call)
            received = await asyncio.wait_for(wire.get(), 2)
            assert call == expected
            if batched:
                hold.observe.assert_called_once()
                assert hold.observe.call_args.args[0] == expected
            if enabled:
                recognize.assert_awaited_once()
                expected['arguments']['text'] = corrected
                expected['delegate_text_source'] = 'qwen_asr'
            else:
                recognize.assert_not_awaited()
            assert received == expected
            assert wire.empty()
        finally:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
            if asr:
                await asr.close()

    asyncio.run(run())
