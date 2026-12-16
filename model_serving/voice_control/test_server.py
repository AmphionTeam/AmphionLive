"""Offline bridge tests on an ephemeral loopback socket, without a GPU or desktop."""
import json
import queue
import secrets
import threading
import unittest
from contextlib import ExitStack

from websockets.exceptions import ConnectionClosed, InvalidStatus
from websockets.sync.client import connect

if __package__:
    from . import server
else:
    import server


def tool(name, description, field=None, values=()):
    properties = {field: {"type": "string", "enum": list(values)}} if field else {}
    return dict(name=name, description=description, parameters=dict(
        type="object", additionalProperties=False, properties=properties, required=list(properties)))


def start(tools=None):
    if tools is None:
        tools = [
            tool("scroll", "Scroll the document", "direction", ["up", "down"]),
            tool("zoom", "Zoom the page", "scale", ["in", "out"]),
            tool("view_reset", "Reset the view"),
        ]
    return dict(type="session.start", lang="zh", session_tools=tools)


class FakeSession:
    def __init__(self, emit):
        self.emit = emit
        self.events = queue.Queue()
        self.inputs = queue.Queue()
        self.closed = threading.Event()

    def push(self, payload):
        self.inputs.put(("audio", payload))

    def insert(self, role, text):
        self.inputs.put((role, text))

    def poll(self):
        # Only the server thread calls emit, as in the decoder.
        try:
            event = self.events.get_nowait()
        except queue.Empty:
            return
        self.emit(event)

    def close(self):
        self.closed.set()


class FakeModel:
    step = 8000

    def __init__(self):
        self.sessions = queue.Queue()

    def session(self, tools, lang, emit):
        session = FakeSession(emit)
        self.sessions.put((tools, lang, session))
        return session


class ContractTest(unittest.TestCase):
    def test_native_model_id(self):
        self.assertEqual(server.MODEL, "AmphionLive-VoiceControl-9B")
        self.assertEqual(server.session_options(dict(start(), model=server.MODEL)), (start()["session_tools"], "zh"))
        with self.assertRaises(ValueError):
            server.session_options(dict(start(), model="AmphionLive-1.0"))

    def test_wrong_model(self):
        with self.assertRaises(ValueError):
            server.session_options(dict(start(), model="other"))

    def test_hosted_requires_explicit_selection(self):
        name = "AmphionLive-1.0"
        for msg in (start(), dict(start(), model=server.MODEL)):
            with self.assertRaises(ValueError):
                server.session_options(msg, name)
        self.assertEqual(server.session_options(dict(start(), model=name), name), (start()["session_tools"], "zh"))

    def test_auth_token_limits(self):
        for value in ("", "x" * 23, "x" * 257, " " * 24, "中" * 24):
            with self.subTest(length=len(value)), self.assertRaises(ValueError):
                with server.listener(FakeModel(), value, 0):
                    pass

    def test_progress_has_no_action_id_or_arguments(self):
        event = {"type": "tool_call.started", "name": "anything", "arguments": {"text": "private"}, "frame": 4}
        for selected in (False, True):
            packets = []
            class Socket:
                def send(self, raw):
                    packets.append(json.loads(raw))
            channel = server.Channel(Socket(), [], 3, tool_progress=selected)
            channel.emit(event)
            self.assertEqual(channel.issued, 0)
            self.assertFalse(channel.pending)
            self.assertEqual(packets, [{"type": "tool_call.started", "frame": 4, "context_id": 3}] if selected else [])

    def test_rejections_report_only_fixed_categories_to_progress_clients(self):
        packets = []
        class Socket:
            def send(self, raw):
                packets.append(json.loads(raw))
        channel = server.Channel(Socket(), [tool("open_chrome", "Open Chrome")], 4, tool_progress=True)
        with self.assertLogs(server.LOG, "WARNING") as logs:
            channel.emit(dict(type="tool_call", frame=3, call=dict(name="private_name", arguments={})))
            channel.emit(dict(type="tool_call", frame=4, call=dict(name="open_chrome", arguments={"x":"private_text"})))
            channel.emit(dict(type="tool_call.rejected", frame="private_frame", reason="private_reason"))
        self.assertEqual([p["reason"] for p in packets], ["unregistered", "invalid_arguments", "incomplete"])
        self.assertEqual([p["frame"] for p in packets], [3, 4, None])
        self.assertNotIn("private", repr(logs.output) + repr(packets))
        self.assertFalse(channel.pending)
        self.assertEqual(channel.issued, 0)

    def test_invalid_or_reserved_tool_schemas(self):
        single = tool("slides_next", "下一页")
        cases = [
            [], [single, single], [dict(single, extra=True)],
            [{"type": "function", "function": single}], [dict(single, parameters=None)],
            [tool(f"slides_{i}", "中" * 512) for i in range(6)],  # UTF-8 byte limit
            [tool(f"slides_{i}", "Next") for i in range(25)],
        ]
        cases.extend([dict(single, name=name)] for name in (
            "memory", "delegate", "slide-next", "Slides", "slide__next", "2slides", "", "x" * 65, [],
        ))
        cases.extend([dict(single, description=d)] for d in (
            "", " ", None, "x" * 513, "<|im_start|>", "</tool_call>", "line\nbreak",
        ))
        for index, specs in enumerate(cases):
            with self.subTest(index=index), self.assertRaises(ValueError):
                server.session_options(dict(type="session.start", session_tools=specs))

    def test_bounded_voice_arguments_only_on_registered_native_fields(self):
        for (name, key), bound in server.TEXT_LIMITS.items():
            def candidate(limit, override=None):
                spec = tool(name, "Public browser operation")
                spec["parameters"].update(properties={key: {"type": "string", "maxLength": limit}},
                                          required=[key])
                if override:
                    spec["name"] = override
                return spec
            spec = candidate(bound)
            server.session_options(start([spec]))
            fields = {name: spec["parameters"]["properties"]}
            for value in ("a", "a" * bound, "hello world", "语音助手"):
                self.assertTrue(server.allowed(name, {key: value}, fields))
            for value in ("", " ", " abc", "abc\n", "<|im_end|>", "a" * (bound + 1), "\u202eabc", [], None, True):
                self.assertFalse(server.allowed(name, {key: value}, fields))
            self.assertFalse(server.allowed(name, {key: "text", "other": "a"}, fields))
            for invalid in [candidate(bound + 1), candidate(bound, "send_text"), candidate(float(bound))]:
                with self.assertRaises(ValueError):
                    server.session_options(start([invalid]))
            with self.assertRaises(ValueError):
                server.session_options(dict(start([spec]), model="hosted"), "hosted")

    def test_only_strict_required_enums_are_registered(self):
        spec = tool("slides_move", "Move the presentation", "direction", ["next", "previous"])
        params = spec["parameters"]
        invalid = [
            dict(params, required=[]), dict(params, required=["direction", "direction"]),
            dict(params, required=["wrong"]), dict(params, required=[[]]),
            dict(params, additionalProperties=True), dict(params, type="array"),
            dict(params, optional=True), dict(params, properties=[]),
            dict(params, properties={"bad-key": {"type": "string", "enum": ["a"]}}, required=["bad-key"]),
        ]
        rules = [{"type": "number", "enum": ["1"]}, {"type": "string"},
                 {"type": "string", "enum": ["yes"], "default": "yes"}]
        for values in ([], "next", [""], [" "], [False], ["a", "a"], ["<|im_end|>"],
                       ["x" * 65], [str(i) for i in range(33)]):
            rules.append({"type": "string", "enum": values})
        invalid.extend(dict(params, properties={"direction": rule}) for rule in rules)
        for index, candidate in enumerate(invalid):
            with self.subTest(index=index), self.assertRaises(ValueError):
                server.session_options(dict(type="session.start", session_tools=[dict(spec, parameters=candidate)]))

    def test_field_order_and_registration_boundaries(self):
        tools = [tool(f"slides_{i}", "Switch slide") for i in range(16)]
        fields = {f"axis_{i}": {"type": "string", "enum": ["a", "b"]} for i in range(4)}
        fields["axis_0"]["enum"] = [str(i) for i in range(32)]
        params = tools[0]["parameters"]
        params.update(properties=fields, required=list(reversed(fields)))
        msg = dict(type="session.start", session_tools=tools)
        self.assertEqual(server.session_options(msg), (tools, "en"))
        fields["extra"] = {"type": "string", "enum": ["a"]}
        params["required"].append("extra")
        with self.assertRaises(ValueError):
            server.session_options(msg)

    def test_repeated_json_keys_do_not_override_values(self):
        with self.assertRaises(ValueError):
            server.parse('{"args":{"direction":"up","direction":"down"}}')


class BridgeTest(unittest.TestCase):
    def setUp(self):
        self.model = FakeModel()
        secret = secrets.token_urlsafe(24)
        self.auth = ("Authorization", "Bearer " + secret)
        listener = server.listener(self.model, secret, 0)
        host, port = listener.socket.getsockname()
        self.assertEqual(host, "127.0.0.1")
        self.address = f"ws://{host}:{port}"
        thread = threading.Thread(target=listener.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join, 3)
        self.addCleanup(listener.shutdown)
        self.clients = ExitStack()
        self.addCleanup(self.clients.close)

    def socket(self, path="/v1/voice-control", headers=None, origin=None):
        return self.clients.enter_context(connect(
            self.address + path, proxy=None, origin=origin, open_timeout=3, close_timeout=2,
            additional_headers=[self.auth] if headers is None else headers,
        ))

    def ready(self, tools=None):
        ws = self.socket()
        msg = start(tools)
        ws.send(json.dumps(msg))
        self.assertEqual(json.loads(ws.recv(timeout=3)), {
            "type": "session.ready", "model": server.MODEL, "step": self.model.step,
            "tools": [spec["name"] for spec in msg["session_tools"]],
        })
        specs, lang, session = self.model.sessions.get(timeout=3)
        self.assertEqual((specs, lang), (msg["session_tools"], "zh"))
        return ws, session

    def expect_closed(self, ws, code=1008):
        with self.assertRaises(ConnectionClosed):
            ws.recv(timeout=3)
        self.assertEqual(ws.close_code, code)

    def call(self, ws, session, name, **arguments):
        session.events.put(dict(type="tool_call", call=dict(name=name, arguments=arguments), frame=12))
        event = json.loads(ws.recv(timeout=3))
        call_id = event.pop("call_id")
        self.assertIsInstance(call_id, str)
        self.assertTrue(call_id)
        self.assertEqual(event, dict(type="tool_call", name=name, arguments=arguments, frame=12))
        return call_id

    def test_refresh_scopes_tools_retires_old_turn_and_keeps_socket(self):
        ws = self.socket()
        catalog = start()["session_tools"]
        ws.send(json.dumps(dict(start(), context_tools=catalog[:1])))
        ready = json.loads(ws.recv(timeout=3))
        self.assertEqual((ready["context_id"], ready["tools"]), (0, ["scroll"]))
        _, _, old = self.model.sessions.get(timeout=3)
        old.events.put(dict(type="tool_call", call=dict(name="scroll", arguments={"direction": "up"})))
        call = json.loads(ws.recv(timeout=3))
        self.assertEqual(call["context_id"], 0)
        newer = dict(catalog[1], description="Zoom the document. Active app is Preview.")
        ws.send(json.dumps(dict(type="session.context", context_id=1, context_tools=[newer])))
        self.assertEqual(json.loads(ws.recv(timeout=3)), dict(type="session.updated", context_id=1, tools=["zoom"]))
        specs, lang, current = self.model.sessions.get(timeout=3)
        self.assertEqual((specs, lang), ([newer], "zh"))
        self.assertTrue(old.closed.is_set())
        old.emit(dict(type="reply.text", delta="old"))
        ws.send(json.dumps(dict(type="tool.result", context_id=0, call_id=call["call_id"], status="done")))
        ws.send(bytes(640))
        self.assertEqual(current.inputs.get(timeout=3), ("audio", bytes(640)))
        current.events.put(dict(type="tool_call", call=dict(name="scroll", arguments={"direction":"up"})))
        event = json.loads(ws.recv(timeout=3))
        self.assertEqual((event["context_id"], event["type"]), (1, "tool_call.rejected"))
        ws.send(json.dumps(dict(type="input.text", context_id=1, role="user", text="Zoom in")))
        self.assertEqual(current.inputs.get(timeout=3), ("user", "Zoom in"))
        ws.send(json.dumps(dict(type="session.context", context_id=1, context_tools=catalog)))
        self.expect_closed(ws)

    def test_refresh_cannot_expand_permissions(self):
        catalog = start()["session_tools"]
        for invalid in ([], [tool("new_tool", "Other")], [tool("zoom", "Zoom", "scale", ["any"])],
                        [dict(catalog[0], description="<|im_start|>")]):
            with self.assertRaises(ValueError):
                server.context_tools({"context_tools":invalid}, catalog)
        ws = self.socket()
        ws.send(json.dumps(dict(start(), context_tools=[tool("launch", "Open")])))
        self.expect_closed(ws)
        self.assertTrue(self.model.sessions.empty())

    def test_handshake_denies_missing_wrong_duplicate_auth_origin_and_wrong_path(self):
        for options in (dict(headers=[]), dict(headers=[("Authorization", "Bearer wrong")]),
                        dict(headers=[self.auth, self.auth]), dict(origin="https://example.org"),
                        dict(path="/v1/other")):
            with self.subTest(fields=list(options)), self.assertRaises(InvalidStatus) as error:
                self.socket(**options)
            self.assertEqual(error.exception.response.status_code, 403)
        self.assertTrue(self.model.sessions.empty())

    def test_invalid_schema_never_creates_a_session(self):
        ws = self.socket()
        msg = start()
        msg["session_tools"][0]["parameters"]["additionalProperties"] = True
        ws.send(json.dumps(msg))
        self.expect_closed(ws)
        self.assertTrue(self.model.sessions.empty())

    def test_slides_provider_is_scoped_to_its_session(self):
        first, old = self.ready()
        self.call(first, old, "scroll", direction="up")
        first.close()
        self.assertTrue(old.closed.wait(3))
        tools = [tool("slides_move", "切换幻灯片", "direction", ["next", "previous"])]
        ws, session = self.ready(tools)
        bad = [dict(name="open_app", arguments={"app": "Finder"}),
               dict(name="scroll", arguments={"direction": "up"}),
               dict(name="slides_move", arguments={}),
               dict(name="slides_move", arguments={"direction": "up"}),
               dict(name="slides_move", arguments={"direction": "next", "extra": "x"})]
        with self.assertLogs(server.LOG, "WARNING"):
            for call in bad:
                session.events.put(dict(type="tool_call", call=call, frame=1))
                self.assertEqual(json.loads(ws.recv(timeout=3)), dict(type="tool_call.rejected", frame=1))
        cid = self.call(ws, session, "slides_move", direction="next")
        ws.send(json.dumps(dict(type="tool.result", call_id=cid, status="done")))
        role, message = session.inputs.get(timeout=3)
        self.assertEqual(role, "tool")
        self.assertEqual(json.loads(message), {"status": "done", "detail": ""})
        self.call(ws, session, "delegate", kind="task", text="整理这份报告")

    def test_audio_user_input_and_live_events(self):
        ws, session = self.ready()
        pcm = b"\x10\x20" * 320
        ws.send(pcm)
        ws.send(json.dumps(dict(type="input.text", role="user", text="下一页")))
        self.assertEqual(session.inputs.get(timeout=3), ("audio", pcm))
        self.assertEqual(session.inputs.get(timeout=3), ("user", "下一页"))
        for event in (dict(type="reply.text", delta="好"), dict(type="yield", frame=3, prob=0.95),
                      dict(type="reply.done", reason="eos")):
            session.events.put(event)
            self.assertEqual(json.loads(ws.recv(timeout=3)), event)

    def test_direct_results_match_their_own_ids_and_are_single_use(self):
        ws, session = self.ready()
        ids = [self.call(ws, session, "scroll", direction="down"),
               self.call(ws, session, "zoom", scale="in")]
        self.assertNotEqual(*ids)
        for call_id, status in zip(reversed(ids), ["done", "failed"]):
            result = dict(type="tool.result", call_id=call_id, status=status, detail="反馈")
            ws.send(json.dumps(result))
            role, body = session.inputs.get(timeout=3)
            self.assertEqual(role, "tool")
            self.assertEqual(json.loads(body), {"status": status, "detail": "反馈"})
        ws.send(json.dumps(result))
        self.expect_closed(ws)
        self.assertTrue(session.inputs.empty())

    def test_delegate_feedback_uses_training_format(self):
        ws, session = self.ready()
        for kind, status, expected in (("task", "done", "result done\n完成"),
                                       ("interrupt", "failed", "result failed\n完成"),
                                       ("cancel", "stopped", "result stopped")):
            cid = self.call(ws, session, "delegate", kind=kind, text="帮我打开浏览器")
            ws.send(json.dumps(dict(type="tool.result", call_id=cid, status=status, detail="完成")))
            self.assertEqual(session.inputs.get(timeout=3), ("tool", expected))

    def test_memory_is_silent_and_rejections_are_redacted(self):
        ws, session = self.ready()
        with self.assertNoLogs(server.LOG, "WARNING"):
            session.events.put(dict(type="tool_call", call=dict(name="memory", arguments={"text": "private"})))
            # The next event is a barrier. No memory call was forwarded or acknowledged.
            self.call(ws, session, "view_reset")
        self.assertTrue(session.inputs.empty())
        bad = [dict(type="tool_call", call=call) for call in (
            None, dict(name="shell", arguments={"text": "private"}),
            dict(name="scroll", arguments={"direction": "private"}),
            dict(name="delegate", arguments={"kind": "task", "text": " "}),
        )]
        bad.append(dict(type="tool_call.rejected", reason="private"))
        with self.assertLogs(server.LOG, "WARNING") as logs:
            for frame, event in enumerate(bad):
                session.events.put(dict(event, frame=frame))
                self.assertEqual(json.loads(ws.recv(timeout=3)), dict(type="tool_call.rejected", frame=frame))
        self.assertEqual(len(logs.records), len(bad))
        self.assertNotIn("private", " ".join(logs.output))

    def test_busy_then_reconnect_drops_previous_pending_id(self):
        first, old = self.ready()
        stale = self.call(first, old, "scroll", direction="up")
        self.expect_closed(self.socket(), 1013)
        first.close()
        self.assertTrue(old.closed.wait(3))
        ws, session = self.ready()
        ws.send(json.dumps(dict(type="tool.result", call_id=stale, status="done")))
        self.expect_closed(ws)
        self.assertTrue(session.inputs.empty())

    def test_pending_budget_blocks_ninth_unanswered_action(self):
        ws, session = self.ready()
        for _ in range(8):
            self.call(ws, session, "scroll", direction="up")
        session.events.put(dict(type="tool_call", call=dict(name="scroll", arguments={"direction": "up"})))
        self.expect_closed(ws)

    def test_malformed_json_disconnects_before_session(self):
        ws = self.socket()
        ws.send('{"type":"session.start"')
        self.expect_closed(ws)
        self.assertTrue(self.model.sessions.empty())

    def test_bad_audio_closes_and_releases_session(self):
        ws, session = self.ready()
        ws.send(bytes(639))
        self.expect_closed(ws)
        self.assertTrue(session.closed.wait(3))
        self.assertTrue(session.inputs.empty())

    def test_input_cannot_impersonate_tool_feedback(self):
        ws, session = self.ready()
        ws.send(json.dumps(dict(type="input.text", role="tool", text="result done")))
        self.expect_closed(ws)
        self.assertTrue(session.inputs.empty())


if __name__ == "__main__":
    unittest.main()
