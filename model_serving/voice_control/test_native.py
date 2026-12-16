"""CPU contracts for the native Thinker adapter and unpaced output worker."""
import threading
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

if __package__:
    from . import native, runtime
else:
    import native
    import runtime


def drain(events):
    out = []
    while not events.empty():
        out.append(events.get_nowait())
    return out


class NativeDecoderTest(unittest.TestCase):
    def setUp(self):
        self.thinker = Mock()
        self.d = native.Decoder.__new__(native.Decoder)
        self.d.thinker = self.thinker
        self.d.pad, self.d.start, self.d.end = 0, 1, 2
        self.d.limit, self.d.header = 4, [1, 5, 6]

    def test_frames_and_yield_slot(self):
        self.thinker.step.return_value = ([1], [1], [-.4], [0], ["hidden"])
        self.assertEqual(self.d.physical("audio", 0, False), ("hidden", True))
        self.assertTrue(self.thinker.step.call_args.args[0][0]["closed"])
        self.assertEqual(self.d.physical("audio", 2, True), ("hidden", False))
        self.assertEqual(self.thinker.step.call_args.args[0][0],
                         dict(row=0, token=2, closed=False, yield_in=True, user="audio", bias=0.))
        self.thinker.step.return_value = ([1], [1], [0], [0], ["tie"])
        self.assertEqual(self.d.physical("audio", 0, False), ("tie", False))

    def test_fast_start_is_a_binary_decision_only(self):
        class Score(float):
            def float(self):
                return self

        # A higher unrelated vocabulary logit must not manufacture a START.
        project = Mock(return_value=[Score(1), Score(9.5)])
        torch = SimpleNamespace(nn=SimpleNamespace(functional=SimpleNamespace(linear=project)))
        self.d.start_margin = 8.5
        self.d.decision = object()
        self.thinker.step.return_value = ([7], [7], [-1], [0], ["state"])
        with patch.dict("sys.modules", torch=torch):
            self.assertEqual(self.d.physical("audio", 0, False), ("state", False))
            project.return_value = [Score(1), Score(9.25)]
            self.assertEqual(self.d.physical("audio", 0, False), ("state", True))
            self.assertEqual(self.d.physical("audio", 0, True), ("state", False))
            self.thinker.step.return_value = ([0], [1], [9], [0], ["state"])
            self.assertEqual(self.d.physical("audio", 0, False), ("state", False))
        self.assertEqual(project.call_count, 2)
        self.d._slot(4)
        self.assertEqual(self.thinker.step.call_args.args[0][0]["bias"], 0.0)

    def test_header_and_reply_no_audio(self):
        tokens = iter([18, 19, 7, 8, 2])
        self.thinker.step.side_effect = lambda *_args, **_kwargs: ([next(tokens)], [], [0], [], ["h"])
        self.assertEqual(list(self.d.generate(threading.Event())), [7, 8, 2])
        slots = [c.args[0][0] for c in self.thinker.step.call_args_list]
        self.assertEqual([s["token"] for s in slots], [1, 5, 6, 7, 8])
        self.assertTrue(all(s["user"] is None and not s["closed"] for s in slots))

    def test_buffered_boundary(self):
        self.thinker.step.return_value = ([0], [5], [.4], [0], ["state"])
        self.d.replay(2, [1, 2])
        self.assertEqual([c.args[0][0]["closed"] for c in self.thinker.step.call_args_list], [False, True])
        self.d.replay(0, list(range(7)))
        self.thinker.replay_user_frames.assert_called_once_with(0, 0, list(range(7)))

    def test_prompt_cache(self):
        v = runtime.VoiceControl.__new__(runtime.VoiceControl)
        v.thinker = self.thinker
        v.prompts = {}
        d = Mock()
        v._prepare(d, [1, 2])
        v._prepare(d, [1, 2])
        v._prepare(d, [1, 3])
        self.assertEqual(d.step.call_count, 2)
        self.assertEqual(self.thinker.snapshot.call_count, 2)
        self.thinker.restore.assert_called_once_with(0, self.thinker.snapshot.return_value)
        self.assertEqual(self.thinker.reset_row.call_count, 3)
        v._prepare(d, [1, 4])
        v._prepare(d, [1, 2])
        v._prepare(d, [1, 5])
        self.assertEqual(list(v.prompts), [(1, 4), (1, 2), (1, 5)])
        self.assertEqual(d.step.call_count, 4)
        self.assertEqual(self.thinker.restore.call_count, 2)
        v._prepare(d, [1, 3])
        self.assertEqual(d.step.call_count, 5)
        self.assertEqual(len(v.prompts), 3)


class NativeStreamTest(unittest.TestCase):
    def setUp(self):
        model = SimpleNamespace(audio_yield_head=SimpleNamespace(null_hidden=object()),
                                tool_call_ids=(11, 12), im_start=1, im_end=2, pad_id=0)
        self.parse = Mock(return_value={"name": "scroll", "arguments": {"direction": "up"}})
        self.w = native.Writer(model, lambda ids: "".join(map(chr, ids)), self.parse)
        self.w._score = Mock(return_value=.1)

    def play(self, tokens):
        worker = self.w.start(lambda stop: iter(tokens))
        worker.join(2)
        self.assertFalse(worker.is_alive())
        return drain(self.w.events)

    def test_clean_call_before_text(self):
        result = self.play([11, 101, 12, 65, 66, 2])
        self.assertEqual([r["type"] for r in result], ["tool_call", "reply.text", "reply.text", "reply.done"])
        self.assertEqual("".join(r.get("delta", "") for r in result), "AB")
        self.assertEqual(result[0]["call"], self.parse.return_value)

    def test_no_dispatch_for_memory_or_truncated_call(self):
        self.parse.return_value = None
        self.assertEqual([e["type"] for e in self.play([11, 7, 12, 2])], ["reply.done"])
        for seq in ([11, 3, 2], [11, 11], [12], [11, 7]):
            self.assertEqual([e["type"] for e in self.play(seq)], ["tool_call.rejected", "reply.done"])

    def test_progress_is_only_a_hint_and_never_exposes_call_content(self):
        self.w.progress_names = frozenset(["scroll"])
        self.w.decode = lambda ids: "<tool_call>" + "".join(chr(i) for i in ids[1:] if i != 12)
        call = [11, *map(ord, "<function=scroll>"), 55, 12, 2]
        events = self.play(call)
        self.assertEqual(events[0], {"type": "tool_call.started"})
        self.assertEqual([e["type"] for e in events[1:]], ["tool_call", "reply.done"])
        self.assertEqual([e["type"] for e in self.play(call[:-2])],
                         ["tool_call.started", "tool_call.rejected", "reply.done"])
        self.parse.return_value = None
        for name in ("memory", "scroll_more"):
            events = self.play([11, *map(ord, f"<function={name}>"), 12, 2])
            self.assertEqual([e["type"] for e in events], ["reply.done"])

    def test_yield_can_win_during_parse(self):
        parsing, release = threading.Event(), threading.Event()
        def delayed(_):
            parsing.set()
            release.wait(3)
            return {"name": "scroll", "arguments": {"direction": "down"}}
        self.parse.side_effect = delayed
        self.w.audio_frame(0, "a", "hidden")
        self.w.audio_frame(1, "b", "hidden", generation_boundary=True)
        worker = self.w.start(lambda stop: iter([11, 30, 12, 2]))
        self.assertTrue(parsing.wait(2))
        try:
            self.w._score.return_value = .945
            self.w.audio_frame(2, "c", only_if_writing=True)
        finally:
            release.set()
            worker.join(2)
        self.assertEqual(drain(self.w.events), [{"type":"yield", "frame":2, "prob":.945}])
        self.assertIsNone(self.w.audio_frame(3, "d", only_if_writing=True))
        self.w.audio_frame(3, "d", "after")
        self.assertEqual([c.args[2] for c in self.w._score.call_args_list], [False, True, True, False])
        with self.assertRaises(ValueError):
            self.w.audio_frame(3, "repeat", "after")
        self.assertTrue(self.w.events.empty())


if __name__ == "__main__":
    unittest.main()
