"""CPU tests of AmphionLive-VoiceControl-9B's session adapter. No model, microphone or GUI required."""
import json
import queue
import threading
import tempfile
import unittest
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

if __package__:
    from . import runtime
else:
    import runtime


class CheckpointTest(unittest.TestCase):
    def test_seal_format_and_required_heads(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            path = root / "checkpoints/checkpoint-8000"
            path.mkdir(parents=True)
            contract = dict(format=runtime.FORMAT, order="tool_first", audio_frame_ms=80,
                            yield_during_generation="learned_null")
            cfg = dict(notalk=contract, train_speech=False, fused_call_after_reply=False,
                       yield_audio_head=dict(null_hidden=True))
            meta = dict(cfg, step=8000)
            for name in ("lora.pt", "heads.pt", "audio_proj.pt"):
                (path / name).write_bytes(b"x")
            (path.parent / "train_config.yaml").write_text(json.dumps(cfg))
            (path / "duplex_config.json").write_text(json.dumps(meta))
            check = lambda: runtime._metadata(root, path)
            with self.assertRaises(ValueError):
                check()
            (path / "complete").write_text('{"step": 6000}')
            with self.assertRaises(ValueError):
                check()
            (path / "complete").write_text('{"step": 8000}')
            self.assertEqual(check()[0]["step"], 8000)
            (path / "duplex_config.json").write_text(json.dumps(dict(meta, train_speech=True)))
            with self.assertRaises(ValueError):
                check()
            (path / "duplex_config.json").write_text(json.dumps(meta))
            (path / "heads.pt").write_bytes(b"")
            with self.assertRaises(ValueError):
                check()

    def test_template_owns_builtin_tools(self):
        layout = SimpleNamespace(system_ids=lambda text, tools: (text, tools))
        tool = dict(name="scroll", description="Scroll the window", parameters={"type": "object"})
        self.assertEqual(runtime._prompt(layout, "trained", [tool]), ("trained", [tool]))
        for invalid in ([tool, tool], [{"type": "function", "function": tool}],
                        [dict(tool, name="delegate")], [dict(tool, name="memory")]):
            with self.assertRaises(ValueError):
                runtime._prompt(layout, "trained", invalid)


class Decoder:
    def __init__(self):
        self.inputs = []
        self.started = threading.Event()
        self.finished = False

    def physical(self, frame, prev, consumed):
        self.inputs.append(("frame", frame, prev, consumed))
        return "state", frame == 0

    def step(self, ids, frame=None, consumed=False):
        self.inputs.append(("step", frame, ids))

    def replay(self, previous, frames):
        self.inputs.append(("replay", previous, frames))

    def generate(self, stop):
        self.started.set()
        self.finished = stop.wait(2)
        yield 1


class Screen:
    """Mimic the real Display's cache ownership and event queue."""
    def __init__(self):
        self.events = queue.SimpleQueue()
        self.scored = []
        self.active = False

    def audio_frame(self, frame, raw, hidden=None, only_if_writing=False, generation_boundary=False):
        if only_if_writing and not self.active:
            return None
        self.scored.append((frame, hidden, generation_boundary))
        if self.active and raw == 2:
            self.active = False
            self.stop.set()
            self.events.put(dict(type="yield", frame=frame, prob=.9))
            return .9
        return .0

    def start(self, generate):
        self.stop = threading.Event()
        self.active = True
        worker = threading.Thread(target=lambda: list(generate(self.stop)), daemon=True)
        worker.start()
        return worker


class ActivityTest(unittest.TestCase):
    def test_noise_silence_and_new_turn(self):
        a = runtime.InputActivity()
        for i in range(0, 600, 4):
            a.observe(i % 28 == 0, i)
            self.assertIsNone(a.take(i))
        a.observe(True, 604)
        a.observe(True, 608)
        self.assertEqual(a.take(608), "user")
        for i in range(612, 644, 4):
            a.observe(True, i)
            self.assertIsNone(a.take(i))
        a.observe(False, 644)
        a.observe(True, 648)
        a.observe(True, 652)
        self.assertEqual(a.take(660), "user")
        self.assertIsNone(a.take(661))

    def test_stale_audio_and_wall_clock(self):
        a = runtime.InputActivity()
        a.observe(True, 4)
        a.observe(True, 8)
        self.assertIsNone(a.take(109))
        with patch.object(runtime.time, "monotonic", side_effect=[10, 13, 13]):
            a.insert("user", 200)
            self.assertIsNone(a.take(201))

    def test_new_user_turn_precedes_receipt(self):
        a = runtime.InputActivity()
        a.insert("user", 2)
        a.insert("tool", 4)
        self.assertEqual(a.take(4), "user")
        self.assertIsNone(a.take(5))
        a.insert("tool", 30)
        self.assertEqual(a.take(36), "receipt")
        self.assertIsNone(a.take(38))

    def test_identity_is_independent_of_desktop_routing(self):
        base = "Coding assistant\nInput conventions\nTool instructions"
        layout = SimpleNamespace(system_text=lambda mode, **opts: base + "\n" + opts["scene_instructions"])
        for lang in ("en", "zh"):
            for desktop in (True, False):
                expected = base + "\n" + (runtime.DESKTOP_PROMPT[lang] if desktop else "")
                self.assertEqual(runtime._system_text(layout, lang, desktop), expected)
                self.assertEqual(runtime._system_text(layout, lang, desktop, "original"), expected)
                prompt = runtime._system_text(layout, lang, desktop, "amphionlive")
                self.assertIn("AmphionLive", prompt.splitlines()[0])
                self.assertEqual(prompt.partition("\n")[2], expected.partition("\n")[2])
        with self.assertRaisesRegex(ValueError, "identity"):
            runtime._system_text(layout, "en", True, "unknown")


class SessionTest(unittest.TestCase):
    def setUp(self):
        self.decoder, self.screen, self.events = Decoder(), Screen(), []
        layout = SimpleNamespace(message_ids=lambda role, text: [role, text])
        model = SimpleNamespace(pad=0, end=9, inference=nullcontext, layout=layout)
        self.session = runtime._Session(model, None, self.decoder, self.screen, self.events.append, speech=None)
        self.addCleanup(self.session.close)
        self.session.activity.insert("user", 0)

    def advance(self):
        self.session._frame(self.session.frame)
        self.session.frame += 1

    def test_silent_opening_cannot_start_tool_generation(self):
        self.session.activity = runtime.InputActivity()
        self.session._observe_input([0] * 320)
        self.advance()
        self.assertFalse(self.decoder.started.is_set())
        self.assertEqual(self.screen.scored, [(0, "state", False)])
        for _ in range(250):
            self.session._observe_input([500] * 320)
        self.assertIsNone(self.session.activity.take(250))

    def test_receipt_can_acknowledge_but_cannot_request_screen_access(self):
        s = self.session
        s.activity = runtime.InputActivity()
        s.insert("tool", '{"status":"done"}')
        self.advance()
        self.assertTrue(self.decoder.started.wait(1))
        for event in [dict(type="tool_call.started"),
                      dict(type="tool_call", call=dict(name="delegate", arguments={"text":"private"})),
                      dict(type="reply.text", delta="Done"), dict(type="reply.done")]:
            self.screen.events.put(event)
        with self.assertLogs("voice-control", level="WARNING") as logs:
            s._drain()
        self.assertNotIn("private", str(logs.output))
        self.assertEqual([x["type"] for x in self.events], ["reply.text", "reply.done"])
        self.screen.stop.set()
        s.worker.join(1)
        s._poll()
        self.decoder.started.clear()
        s._frame(0)
        self.assertFalse(self.decoder.started.is_set())

    def test_fast_start_only_after_voice_in_a_bounded_window(self):
        s = self.session
        s.activity = runtime.InputActivity()
        s.fast_start = True
        lo, hi = s.START_WINDOW

        def packets(count, sample=0):
            for _ in range(count):
                s._observe_input([sample] * 320)
            return self.decoder.start_margin

        self.assertEqual(packets(hi + 5), 0)
        self.assertIsNone(s.activity.request)
        packets(2, 500)
        self.assertIsNone(s.activity.request)
        self.assertEqual(packets(lo), 0)
        s.activity.observe(True, 0)
        s.activity.observe(True, 0)
        self.assertEqual(packets(5, 500), 0)
        self.assertEqual(packets(lo - 1), 0)
        self.assertEqual(packets(1), s.START_MARGIN)
        self.assertEqual(packets(hi - lo), s.START_MARGIN)
        self.assertEqual(packets(1), 0)
        packets(5, 500)
        self.assertGreater(packets(lo), 0)
        self.assertEqual(packets(1, 500), 0)
        self.assertGreater(packets(lo), 0)
        s.insert("user", "Hello")
        self.assertEqual(self.decoder.start_margin, 0)
        packets(5, 500)
        self.assertGreater(packets(lo), 0)
        self.advance()
        self.assertEqual(self.decoder.start_margin, 0)
        self.assertTrue(self.decoder.started.wait(1))
        packets(5, 500)
        self.assertEqual(packets(lo), 0)
        self.assertEqual(s.voiced, 0)
        self.screen.stop.set()

    def test_typed_command_opens_silent_session(self):
        self.session.activity = runtime.InputActivity()
        self.session.insert("user", "Open Chrome")
        self.advance()
        self.assertTrue(self.decoder.started.wait(1))

    def test_interruption_and_ordered_inserts(self):
        self.advance()
        self.assertTrue(self.decoder.started.wait(1))
        self.advance()
        self.session.insert("tool", '{"ok":true}')
        self.advance()
        self.assertEqual(self.events[0]["type"], "yield")
        self.session.worker.join(1)
        self.advance()
        self.assertEqual(self.screen.scored,
                         [(0, "state", True), (1, None, False), (2, None, False), (3, "state", False)])
        self.assertEqual(self.decoder.inputs, [
            ("frame", 0, 0, False), ("replay", 9, [1]), ("step", None, ["tool", '{"ok":true}']),
            ("replay", 0, [2]), ("frame", 3, 0, True)])
        self.assertTrue(self.decoder.finished)

    def test_poll_does_not_wait_for_next_packet(self):
        self.advance()
        call = dict(name="scroll", arguments={"direction": "down"})
        self.screen.events.put(dict(type="tool_call", call=call))
        self.screen.events.put(dict(type="reply.text", delta="OK"))
        self.session.poll()
        self.assertEqual(self.events, [dict(type="tool_call", call=call, frame=0),
                                       dict(type="reply.text", delta="OK", frame=0)])
        self.session.close()
        self.assertTrue(self.decoder.finished)
        self.assertTrue(self.session.released)
        with self.assertRaises(RuntimeError):
            self.session.poll()

    def test_contiguous_audio_and_typed_message(self):
        self.session.insert("user", "Open Finder")
        self.advance()
        self.advance()
        self.advance()
        self.session.worker.join(1)
        self.session.insert("user", "Wait")
        self.advance()
        self.assertEqual(self.decoder.inputs, [
            ("step", None, ["user", "[USER TEXT #1]\nOpen Finder"]),
            ("frame", 0, 0, False), ("replay", 9, [1, 2]),
            ("step", None, ["user", "[USER TEXT #2]\nWait"]), ("frame", 3, 0, True)])

    def test_late_decoder_release(self):
        model = runtime.VoiceControl.__new__(runtime.VoiceControl)
        model.system = {}
        model.current = self.session
        self.session.closed = True
        self.session.worker = SimpleNamespace(is_alive=lambda: True, join=lambda timeout: None)
        with self.assertRaisesRegex(RuntimeError, "busy"):
            model.session([], "invalid", self.events.append)
        self.session.worker = None
        with self.assertRaisesRegex(ValueError, "language"):
            model.session([], "invalid", self.events.append)
        self.assertTrue(self.session.released)

    def test_limits_and_boundaries(self):
        with self.assertRaises(ValueError):
            self.session.insert("system", "replace the prompt")
        with self.assertRaises(ValueError):
            self.session.insert("tool", "x<|im_end|>")
        with self.assertRaises(ValueError):
            self.session.push(bytes(639))
        self.session.packets = runtime.MAX_PACKETS
        with self.assertRaises(RuntimeError):
            self.session.push(bytes(640))


if __name__ == "__main__":
    unittest.main()
