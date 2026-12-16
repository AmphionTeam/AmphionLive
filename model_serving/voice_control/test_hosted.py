"""Offline hosted adapter tests. Only the authenticated loopback bridge uses a real socket."""
import json
import queue
import secrets
import threading
import unittest
from contextlib import ExitStack, nullcontext
from unittest.mock import patch

from websockets.sync.client import connect

if __package__:
    from . import hosted, server
    from .test_server import start
else:
    import hosted
    import server
    from test_server import start


def ready(legacy=False, lang="zh"):
    contract = json.loads((hosted.CONFIG / "frontend_contract_v5_1.json").read_text(encoding="utf-8"))
    prompt = json.loads((hosted.CONFIG / "prompts/9b_deployment.json").read_text(encoding="utf-8"))["delegation"][lang]
    tools = contract["tool_schemas"]
    if legacy:
        tools[0]["description"] = contract["delegate_tool_override"]["description"]
        tools[0]["parameters"]["required"] = ["text"]
    event = dict(type="session.ready", mode="delegation", prompt_language=lang, input_sample_rate=16000,
                 output_sample_rate=48000, frame_ms=80, model="checkpoint-14000",
                 system_prompt=prompt, tools=tools + start()["session_tools"])
    if not legacy:
        event["memory_enabled"] = False
    return event


class Upstream:
    def __init__(self, handshake):
        self.sent, self.events = queue.Queue(), queue.Queue()
        self.closed = threading.Event()
        self.events.put(dict(type="queue"))
        self.events.put(handshake)

    def send(self, data):
        self.sent.put(data if isinstance(data, bytes) else json.loads(data))

    def recv(self, timeout):
        try:
            item = self.events.get(timeout=timeout)
        except queue.Empty:
            raise TimeoutError from None
        return item if isinstance(item, bytes) else json.dumps(item)

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.closed.set()


class HostedTest(unittest.TestCase):
    url = "wss://voice.invalid/preview"
    tools = start()["session_tools"]

    def setUp(self):
        self.key = secrets.token_urlsafe(32)
        self.model = hosted.Hosted(self.url, self.key)
        self.upstream = Upstream(ready())
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.sock = object()
        self.tcp = stack.enter_context(patch.object(hosted, "socket")).create_connection
        self.tcp.return_value = nullcontext(self.sock)
        self.connect = stack.enter_context(patch.object(hosted, "connect", return_value=self.upstream))

    def test_explicit_wss_only(self):
        for url in ("", "https://voice.invalid", "ws://127.0.0.1", "wss://user@voice.invalid",
                    self.url + "?secret=abc", self.url + "#other", "wss://voice.invalid:0", self.url + "\n"):
            with self.subTest(url=url), self.assertRaises(ValueError):
                hosted.Hosted(url, self.key)
        for key in ("", "a b", "abc\n"):
            with self.assertRaises(ValueError):
                hosted.Hosted(self.url, key)
        self.tcp.assert_not_called()

    def test_hosted_requires_explicit_choice(self):
        for msg in (start(), dict(start(), model=server.MODEL)):
            with self.assertRaises(ValueError):
                server.session_options(msg, self.model.name)

    def test_prompt_and_schema_contract(self):
        for legacy in (True, False):
            info = ready(legacy, "en")
            self.assertEqual(hosted.check_ready(info, self.tools, "en", ""), (14000, legacy))
            changes = [dict(mode="qa"), dict(agent_id="active"), dict(memory_enabled=True), dict(memory_enabled=None),
                       dict(input_sample_rate=44100), dict(frame_ms=50), dict(model="anonymous"),
                       dict(prompt_language="zh"), dict(system_prompt=info["system_prompt"] + "note"),
                       dict(tools=ready(not legacy)["tools"]), dict(tools=self.tools),
                       dict(tools=list(reversed(info["tools"])))]
            for change in changes:
                with self.subTest(field=list(change), legacy=legacy), self.assertRaises(ValueError):
                    hosted.check_ready({**info, **change}, self.tools, "en", "")
            info["tools"][-1]["parameters"]["additionalProperties"] = 0
            with self.assertRaises(ValueError):
                hosted.check_ready(info, self.tools, "en", "")

    def test_no_audio_before_scene_is_confirmed(self):
        self.model.desktop_prompt = True
        with self.assertRaises(ValueError):
            self.model.session(self.tools, "zh", lambda e: None)
        self.assertTrue(self.upstream.closed.is_set())
        self.assertEqual(self.upstream.sent.get_nowait()["scene_instructions"], hosted.runtime.DESKTOP_PROMPT["zh"])
        self.assertTrue(self.upstream.sent.empty())
        info = ready()
        info["system_prompt"] += "\n\nConversation guidelines:\n桌面"
        self.assertEqual(hosted.check_ready(info, self.tools, "zh", "桌面"), (14000, False))

    def test_legacy_delegate(self):
        ws = self.connect.return_value = Upstream(ready(legacy=True))
        events = []
        session = self.model.session(self.tools, "zh", events.append)
        self.addCleanup(session.close)
        ws.events.put(dict(type="tool_call", name="delegate", arguments={"text": "Compare prices"}))
        session.poll()
        self.assertEqual(events[0]["call"]["arguments"], {"text": "Compare prices", "kind": "task"})

    def test_loopback_roundtrip(self):
        token = secrets.token_urlsafe(32)
        with server.listener(self.model, token, 0) as bridge:
            worker = threading.Thread(target=bridge.serve_forever, daemon=True)
            worker.start()
            url = f"ws://127.0.0.1:{bridge.socket.getsockname()[1]}{server.PATH}"
            ws = self.upstream
            with connect(url, additional_headers={"Authorization": "Bearer " + token}, proxy=None) as client:
                client.send(json.dumps(dict(start(), model="AmphionLive-1.0")))
                info = json.loads(client.recv(timeout=4))
                self.assertEqual((info["model"], info["step"]), ("AmphionLive-1.0", 14000))
                self.tcp.assert_called_once_with(("voice.invalid", 443), timeout=5)
                kwargs = self.connect.call_args.kwargs
                self.assertIs(kwargs["sock"], self.sock)
                self.assertIsNone(kwargs["proxy"])
                self.assertTrue(kwargs["additional_headers"]["Authorization"] == "Bearer " + self.key)
                self.assertEqual(ws.sent.get(timeout=2), dict(type="session.start", prompt_language="zh",
                                 mode="delegation", session_tools=self.tools, show_prompt=True, greeting=False))
                client.send(bytes(640))
                client.send(json.dumps(dict(type="input.text", role="user", text="向下滚动")))
                self.assertEqual(ws.sent.get(timeout=2), bytes(640))
                self.assertEqual(ws.sent.get(timeout=2), dict(type="input.text", role="user", text="向下滚动"))
                ws.events.put(bytes(7680))
                ws.events.put(dict(type="tool_call", name="memory", arguments={"op": "add", "text": "ignore"}))
                ws.events.put(dict(type="tool_call", name="scroll", arguments={"direction": "down"},
                                   call_id="untrusted", text="untrusted"))
                call = json.loads(client.recv(timeout=2))
                self.assertEqual(call["name"], "scroll")
                self.assertNotIn("untrusted", json.dumps(call))
                client.send(json.dumps(dict(type="tool.result", call_id=call["call_id"], status="done")))
                receipt = ws.sent.get(timeout=2)
                self.assertEqual((receipt["type"], receipt["role"]), ("input.text", "tool"))
                self.assertEqual(json.loads(receipt["text"]), {"status": "done", "detail": ""})
                ws.events.put(dict(type="tool_call", name="scroll", arguments={"direction": "invalid"}))
                ws.events.put(dict(type="reply.text", delta="ok", extra="private"))
                ws.events.put(dict(type="reply.done", text="private"))
                ws.events.put(dict(type="yield"))
                events = [json.loads(client.recv(timeout=2)) for _ in range(4)]
                self.assertEqual([e["type"] for e in events], ["tool_call.rejected", "reply.text", "reply.done", "yield"])
                self.assertNotIn("private", json.dumps(events))
            self.assertTrue(ws.closed.wait(3))
            self.assertEqual(ws.sent.get(timeout=2), {"type": "session.end"})
        worker.join(timeout=2)


if __name__ == "__main__":
    unittest.main()
