"""No speech server, MuJoCo or hardware required."""

import json
import math
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from motion import Motion, Router, intent


def caption(text, final=True):
    return {"type": "user.text", "text" if final else "delta": text, "final": final}


def delegate(text, kind="task", key="a"):
    return {"type": "tool_call", "name": "delegate", "id": key,
            "arguments": {"text": text, "kind": kind}}


class RoutingTests(unittest.TestCase):
    def test_requires_both_inputs(self):
        router = Router()
        self.assertIsNone(router.event(delegate("右转"), 0))
        self.assertIsNone(router.event(caption("向右转"), 1))
        self.assertIsNone(router.event(delegate("左转", key="b"), 2))
        self.assertIsNone(router.event(delegate("右转", key="c"), 3))

    def test_json_arguments_and_duplicate(self):
        router = Router()
        call = delegate("turn right")
        call["arguments"] = json.dumps(call["arguments"])
        router.event(caption("向右转。"), 1)
        self.assertEqual(router.event(call, 2), "right")
        router.event(caption("向右转。"), 3)
        self.assertIsNone(router.event(call, 4))

    def test_stop_invalidates_old_request(self):
        router = Router()
        router.event(caption("右转"), 0)
        self.assertEqual(router.event(caption("停", False), 1), "pause")
        self.assertIsNone(router.event(delegate("右转"), 2))
        self.assertEqual(router.event(caption("停下，别动"), 3), "stop")
        self.assertIsNone(router.event(delegate("右转", key="b"), 4))
        self.assertIsNone(router.event(caption("别停"), 5))

    def test_partial_correction(self):
        router = Router()
        self.assertIsNone(router.event(caption("不", False), 1))
        self.assertEqual(router.event(caption("对", False), 2), "pause")
        self.assertIsNone(router.event(caption("不对，改成向左转"), 3))
        self.assertEqual(router.event(delegate("左转", "interrupt"), 4), "left")

    def test_delegate_before_final(self):
        router = Router()
        self.assertEqual(router.event(caption("不对", False), 1), "pause")
        self.assertIsNone(router.event(delegate("不对，改成向左转", "interrupt"), 2))
        self.assertEqual(router.event(caption(", 改成像左转", False), 3), "pause")
        self.assertEqual(router.event(caption("不对, 改成像左转"), 4), "left")
        self.assertIsNone(intent("像左转"))

    def test_early_delegate_is_not_carried_across_turns(self):
        for final, at in [("别右转", 2), ("向右转", 9), ("左转", 2)]:
            router = Router()
            router.event(caption("向", False), 0)
            self.assertIsNone(router.event(delegate("右转"), 1))
            self.assertIsNone(router.event(caption(final), at))
            self.assertIsNone(router.event(caption("向右转"), at + 1))

    def test_stop_delegate_can_only_reduce_motion(self):
        router = Router()
        self.assertEqual(router.event(caption("停", False), 0), "pause")
        self.assertIsNone(router.event(caption("停下别懂"), 1))
        self.assertEqual(router.event(delegate("停下，别动。"), 2), "stop")

    def test_more_needs_confirmation(self):
        router = Router()
        self.assertEqual(router.event(caption("在一点", False), 0), "pause")
        self.assertIsNone(router.event(caption("在一点"), 1))
        self.assertEqual(router.event(delegate("再一点"), 2), "more")

    def test_cancel_clears_pending(self):
        router = Router()
        router.event(caption("向右", False), 0)
        router.event(delegate("向右转"), 1)
        self.assertEqual(router.event(delegate("停", "cancel", "b"), 2), "stop")
        self.assertIsNone(router.event(caption("向右转"), 3))

    def test_stale_or_malformed(self):
        router = Router()
        router.event(caption("前进"), 0)
        self.assertIsNone(router.event(delegate("往前走"), 7))
        self.assertEqual(router.event(dict(delegate("", key="b"), arguments="{"), 8), "stop")
        self.assertIsNone(intent("不要前进"))
        self.assertIsNone(intent("turn right and go forward"))
        self.assertIsNone(intent("向右转十度"))


class MotionTests(unittest.TestCase):
    def setUp(self):
        self.m = Motion()
        self.origin = (0, 0, 0)

    def test_correct_from_measured_pose_across_wrap(self):
        self.m.apply("right", self.origin, 0)
        pose = (0, 0, math.radians(-160))
        self.m.apply("more", pose, 1)
        self.assertLess(self.m.tick(pose, 1)[1], 0)
        self.assertEqual(self.m.tick((0, 0, math.radians(170)), 3), (0, 0, "reached"))
        self.assertIsNone(self.m.tick(pose, 4)[2])

    def test_reverse_and_cancel(self):
        self.m.apply("right", self.origin, 0)
        self.m.apply("pause", self.origin, 1)
        self.assertEqual(self.m.tick(self.origin, 1), (0, 0, None))
        self.m.apply("left", (0, 0, -0.7), 2)
        self.assertGreater(self.m.tick(self.origin, 2)[1], 0)
        self.m.apply("stop", self.origin, 3)
        self.assertIsNone(self.m.apply("resume", self.origin, 4))
        self.assertIsNone(self.m.apply("more", self.origin, 5))

    def test_resume_retains_world_target(self):
        self.m.apply("forward", (0, 0, math.pi / 2), 0)
        self.m.apply("pause", (0, 0.4, math.pi / 2), 2)
        self.m.apply("resume", (0, 0.4, math.pi / 2), 5)
        self.assertEqual(self.m.tick((0, 1, math.pi / 2), 8)[2], "reached")

    def test_stalled_motion_expires(self):
        self.m.apply("back", self.origin, 0)
        self.assertLess(self.m.tick(self.origin, 1)[0], 0)
        self.assertEqual(self.m.tick(self.origin, 12), (0, 0, "timeout"))
