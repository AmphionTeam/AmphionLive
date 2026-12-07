"""Regression tests for asynchronous scene results arriving between microphone packets."""
import base64
import json
import runpy
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch


def new_call():
    modules = {
        "google.colab": SimpleNamespace(output=None),
        "IPython.display": SimpleNamespace(HTML=str, JSON=lambda value: value, display=None),
        "websockets.sync.client": SimpleNamespace(connect=None),
    }
    with patch.dict(sys.modules, modules):
        call_type = runpy.run_path(str(Path(__file__).resolve().parents[1] / "call.py"))["Call"]
    call = call_type(1234)
    call.socket = Mock()
    call.session = "current"
    return call


class SceneResultsTest(unittest.TestCase):
    def test_prompt_selection(self):
        call = new_call()
        namespace = call.start.__globals__
        store = next(iter(namespace["scenes"]["stores"]))
        for scene, mock_tools in [("plain", False), ("plain", True), ("robot-yard", False),
                                  ("fourhz", False), ("voice-cloning", False), (store, False)]:
            with self.subTest(scene=scene, mock_tools=mock_tools):
                socket = Mock()
                socket.recv.return_value = json.dumps({"type": "session.ready"})
                with patch.dict(namespace, {"connect": Mock(return_value=socket)}), patch("threading.Thread.start"):
                    call.start(use_tools=mock_tools, scene=scene)
                frame = json.loads(socket.send.call_args_list[0].args[0])
                if scene == store:
                    self.assertTrue(frame["instructions"].startswith(
                        namespace["scenes"]["stores"][store]["instructions"].rstrip()))
                    self.assertTrue(any(frame["instructions"].endswith(line)
                                        for line in namespace["scenes"]["NO_COMPUTER"].values()))
                    self.assertFalse(frame["base_prompt"])
                    self.assertEqual(frame["without_tools"], ["memory"])
                elif scene == "plain" and not mock_tools:
                    self.assertEqual(frame["mode"], "qa")
                else:
                    self.assertEqual(frame["mode"], "delegation")
                    self.assertTrue(frame["session_tools"] and frame["memories"])
                    self.assertTrue({"instructions", "base_prompt", "without_tools"}.isdisjoint(frame))

    def test_scene_keeps_onset_then_streams_continuously(self):
        call = new_call()
        call.preroll = bytearray()
        call.socket.recv.side_effect = TimeoutError()
        silence = bytes(2560)
        for _ in range(5):
            self.assertEqual(call.exchange("current", base64.b64encode(silence))["events"], [])
        call.socket.send.assert_not_called()
        onset = b"\x00\x04" * 640
        call.exchange("current", base64.b64encode(onset))
        call.socket.send.assert_called_once_with(bytes(6400) + onset)
        call.exchange("current", base64.b64encode(silence))
        self.assertEqual(call.socket.send.call_args.args, (silence,))

    def test_a_delegate_call_is_answered_there_is_no_computer(self):
        call = new_call()
        call.scene, call.tools = "store", {"place_order"}
        call.socket.recv.side_effect = [json.dumps({"type": "tool_call", "name": "delegate", "frame": 9,
                                                    "arguments": {"text": "Book me a taxi."}}), TimeoutError()]
        events = call.exchange("current", base64.b64encode(bytes(2560)))["events"]
        self.assertEqual([(e["name"], e["outcome"]) for e in events], [("delegate", "failed")])
        packet = json.loads(call.socket.send.call_args.args[0])
        self.assertTrue(packet["text"].startswith("result failed\nThere is no computer on this call."))

    def test_late_or_duplicate_result_cannot_answer_another_turn(self):
        call = new_call()
        call.scene = "robot-yard"
        call.pending["ticket"] = {"name": "look", "frame": 123}
        self.assertEqual(call.resolve("old", "ticket", {})["events"], [])
        self.assertIn("ticket", call.pending)
        result = call.resolve("current", "ticket", {"robot": "B2"})
        self.assertEqual(result["events"][0]["outcome"], "done")
        packet = json.loads(call.socket.send.call_args.args[0])
        self.assertEqual(packet["tool_call_frame"], 123)
        self.assertEqual(call.resolve("current", "ticket", {})["events"], [])
        call.socket.send.assert_called_once()

    def test_voice_result_waits_for_server_and_reports_rejection(self):
        for event, outcome in [
            ({"type": "session.updated", "voice": "default"}, "done"),
            ({"type": "error", "code": "session_update_invalid", "message": "invalid voice"}, "failed"),
        ]:
            with self.subTest(outcome=outcome):
                call = new_call()
                call.scene = "voice-cloning"
                call.pending["ticket"] = {"name": "change_setting", "frame": 42}
                self.assertEqual(call.resolve("current", "ticket", {"voice": "default"})["events"], [])
                self.assertEqual(json.loads(call.socket.send.call_args.args[0]), {"type": "session.update", "voice": "default"})
                call.socket.recv.side_effect = [json.dumps(event), TimeoutError()]
                events = call.exchange("current", "")["events"]
                self.assertEqual(events[0]["outcome"], outcome)
                self.assertEqual(json.loads(call.socket.send.call_args.args[0])["tool_call_frame"], 42)


if __name__ == "__main__":
    unittest.main()
