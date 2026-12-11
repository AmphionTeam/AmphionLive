import json
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock

from auth_gateway import Gateway
from monitor import Transcript


class PublicConversationRelayTests(unittest.IsolatedAsyncioTestCase):
    async def test_delegation_reaches_the_agent_during_and_after_a_voice_reply(self):
        message = {"type": "tool_call", "name": "delegate",
                   "arguments": {"text": "呃，你查一下三天之后的。"}}

        async def upstream():
            yield json.dumps(message)

        for reply_open in (True, False):
            with self.subTest(reply_open=reply_open):
                call = SimpleNamespace(id=1, user="public-test", codec="pcm", mode="delegation",
                                       upstream=upstream(), ready_ms=1, fresh_conversation=False,
                                       link=SimpleNamespace(voice_gate=False), worker=SimpleNamespace(),
                                       trace=None, opus=None, bytes_out=0)
                call.monitor = Transcript(call, "web", (500, 204800))
                call.monitor.model_frame("reply.started", {})
                call.monitor.model_frame("reply.text", {"delta": "好的，我查一下。"})
                if not reply_open:
                    call.monitor.model_frame("reply.done", {"text": "好的，我查一下。"})
                gateway = SimpleNamespace(
                    inspect=Mock(return_value="tool_call"), watch=Mock(), trace_tool_call=Mock(),
                    agents=SimpleNamespace(from_model=AsyncMock(return_value=True)),
                )
                client = SimpleNamespace(send=AsyncMock())
                await Gateway.relay_upstream(gateway, client, call)
                gateway.agents.from_model.assert_awaited_once_with(call.link, message)
                client.send.assert_awaited_once()
