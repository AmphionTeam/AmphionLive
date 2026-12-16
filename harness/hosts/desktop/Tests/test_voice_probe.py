"""Offline tests. Run python3 -B Tests/test_voice_probe.py from the desktop host."""

import json
import secrets
import threading
import unittest
from unittest.mock import patch

from websockets.sync.server import serve

import desktop_replay as replay
import voice_probe as probe


TOOL = {"name": "scroll", "description": "Scroll once.", "parameters": {
    "type": "object", "properties": {"direction": {"type": "string", "enum": ["up", "down"]}},
    "required": ["direction"], "additionalProperties": False}}
ARGS = {"direction": "down"}
ACTION = {"request": "Scroll down once.", "expected": "scroll", "arguments": ARGS}
QUESTION = {"request": probe.DEMO[-1][0], "expected": None, "arguments": {}}
PACKETS = 10


def clip(row):
    return row, bytes(probe.PACKET * PACKETS), 0.12


class DesktopReplay(unittest.TestCase):
    def test_reference_plan(self):
        plan = list(replay.sessions())
        self.assertEqual(len(plan), 70)
        rows = [case for _, _, batch in plan for case in batch]
        self.assertEqual(len(rows), 78)
        self.assertEqual(sum(name is not None for _, name, _ in rows), 66)
        self.assertEqual(sum(text.startswith("Don't") for text, _, _ in rows), 4)
        self.assertEqual(sum(len(batch) for _, _, batch in plan if len(batch) > 1), 10)

    def test_score_requires_one_valid_call_with_the_requested_arguments(self):
        call = {"name": "open_website", "arguments": {"site": "GitHub"}}
        row = dict(expected=call["name"], arguments=call["arguments"], rejected=0, unacknowledged_calls=0)
        self.assertTrue(replay.passed(dict(row, calls=[call])))
        for calls in ([], [call, call], [{"name": "delegate"}],
                      [{"name": "open_website", "arguments": {"site": "YouTube"}}]):
            self.assertFalse(replay.passed(dict(row, calls=calls)))
        self.assertFalse(replay.passed(dict(row, calls=[call], rejected=1)))
        self.assertFalse(replay.passed(dict(row, calls=[call], unacknowledged_calls=1)))

    def test_no_action_and_identity_scores_are_separate(self):
        row = dict(expected=None, condition="fresh", rejected=0, unacknowledged_calls=0, calls=[],
                   names_amphionlive=False, request="Don't close this tab.")
        self.assertTrue(replay.passed(row))
        self.assertFalse(replay.passed(dict(row, calls=[{"name": "close_tab"}])))
        who = dict(row, request="Who are you?")
        self.assertFalse(replay.passed(who))
        self.assertTrue(replay.passed(dict(who, names_amphionlive=True)))
        delegated = dict(who, names_amphionlive=True, calls=[{"name": "delegate"}])
        self.assertFalse(replay.passed(delegated))
        stats = replay.summary([dict(r, matched=replay.passed(r)) for r in (row, who, delegated)])
        self.assertEqual(stats["negated_close"], [1, 1])
        self.assertEqual(stats["identity_with_tool"], 1)
        self.assertIsNone(stats["successful_call_ms"])


class VoiceProbe(unittest.TestCase):
    def test_chrome_short_website_command_requires_the_right_target(self):
        cases = {text: (name, args) for text, _, name, args in probe.CHROME}
        website = cases["Open GitHub."]
        self.assertEqual(website, ("open_website", {"site": "GitHub"}))
        self.assertEqual(cases["Open Notes."], ("open_app", {"app": "Notes"}))
        def event(case):
            return (780, {"type": "tool_call", "name": case[0], "arguments": case[1]})
        self.assertTrue(probe.score([event(website)], *website)["passed"])
        for events in [[event(cases["Open Notes."])], [event(website), event(cases["Open Notes."])],
                       [event(website), event(website)], [(100, {"type":"tool_call.rejected"})]]:
            self.assertFalse(probe.score(events, *website)["passed"])

    def test_two_websites_require_both_calls_in_order(self):
        def site(name):
            return (100, {"type": "tool_call", "name": "open_website", "arguments": {"site": name}})
        first, second = site("GitHub"), site("YouTube")
        def passes(events):
            return probe.score(events, "open_website", {"site": "GitHub"}, {"site": "YouTube"})["passed"]
        self.assertTrue(passes([first, second]))
        for events in ([first], [second], [second, first], [first, first], [first, second, first],
                       [first, (120, {"type": "reply.text", "delta": "Opening YouTube"})],
                       [first, second, (150, {"type": "tool_call.rejected"})]):
            self.assertFalse(passes(events))

    def test_model_ids(self):
        self.assertEqual(probe.MODELS, ("AmphionLive-VoiceControl-9B", "AmphionLive-1.0"))

    def run_script(self, demo, items, calls, *, catalog=None):
        starts, receipts = [], []
        token = secrets.token_urlsafe()
        model = probe.MODELS[0 if catalog is not None else int(demo)]
        revision = {"context_id": 0} if catalog is not None else {}

        def handle(ws):
            start = json.loads(ws.recv(timeout=2))
            starts.append(start)
            ws.send(json.dumps({"type": "session.ready", "model": model, "tools": ["scroll"], "step": 123, **revision}))
            count = 0
            for raw in ws:
                if isinstance(raw, bytes):
                    count += 1
                    if count % PACKETS != 2:
                        continue
                    index = len(starts) - 1 if len(starts) <= len(items) else count // PACKETS
                    batch = calls[index]
                    if not batch:
                        ws.send(json.dumps({"type": "reply.text", "delta": "Yellow", **revision}))
                    for call in batch:
                        ws.send(json.dumps({"type": "tool_call", "name": "scroll", "arguments": ARGS,
                                            "call_id": "first", **revision, **call}))
                else:
                    receipts.append(json.loads(raw))
                    ws.send(json.dumps({"type": "reply.text", "delta": "Done", **revision}))

        with serve(handle, "127.0.0.1", 0) as server:
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            url = f"ws://127.0.0.1:{server.socket.getsockname()[1]}/v1/voice-control"
            try:
                with patch.object(probe, "LEAD_PACKETS", 1):
                    rows = probe.benchmark(url, token, model, "en", [TOOL], list(map(clip, items)), demo, catalog=catalog)
            finally:
                server.shutdown()
                worker.join(2)
        start = {"type": "session.start", "lang": "en", "model": model, "session_tools": [TOOL]}
        if model == probe.MODELS[0]:
            start["tool_progress"] = True
        if catalog is not None:
            start.update(session_tools=catalog, context_tools=[TOOL])
        self.assertEqual(starts, [start] * (len(items) + int(demo)))
        return rows, receipts

    def test_desktop_session_registers_catalog_but_expects_only_active_profile(self):
        catalog = [dict(TOOL, name="another_tool"), dict(TOOL, description="Scroll the active document.")]
        rows, _ = self.run_script(False, [ACTION], [[{}]], catalog=catalog)
        self.assertTrue(rows[0]["passed"])
        with patch.object(probe, "probe_socket") as connect:
            with self.assertRaisesRegex(ValueError, "exceeds the registered catalog"):
                probe.benchmark("", "", probe.MODELS[0], "en", [TOOL], [clip(ACTION)], False, catalog=catalog[:1])
            connect.assert_not_called()

    def test_contextual_demo_returns_receipts_for_the_active_app(self):
        rows, receipts = self.run_script(True, [ACTION], [[{}]], catalog=[TOOL])
        self.assertEqual([r["context_id"] for r in receipts], [0, 0])
        self.assertTrue(all(row["passed"] for row in rows))
        for event in ({}, {"context_id": False}, {"context_id": 1}):
            with self.assertRaisesRegex(RuntimeError, "context"):
                probe.verify_context(event, 0)

    def test_full_provider_catalogs(self):
        # Newer Desktop versions export app profiles and more tools than the original six.
        required = {n for *_, n, _ in probe.CASES + probe.CHROME if n and n != "delegate"}
        tools = [{"name": n} for n in sorted(required | {"open_domain", "open_folder"})]
        self.assertEqual(probe.select_cases(tools), probe.CASES)
        self.assertEqual(probe.select_cases(tools, demo=True), probe.DEMO)
        self.assertEqual(probe.select_cases(tools, chrome=True, demo=True), probe.CHROME)
        with self.assertRaises(ValueError):
            probe.select_cases([s for s in tools if s["name"] != "search_web"], chrome=True)
        with self.assertRaises(ValueError):
            probe.select_cases(tools + [tools[0]], demo=True)
        fixed = [{"name": n} for n in ("open_chrome", "open_github", "scroll_down", "next_tab", "go_back", "stop_action")]
        self.assertEqual(probe.select_cases(fixed, demo=True)[4][2:], ("go_back", {}))
        with self.assertRaises(ValueError):
            probe.select_cases(fixed, chrome=True, demo=True)

    def test_matched_demo(self):
        self.assertEqual([c[0] for c in probe.DEMO], [
            "Open Chrome.", "Open the GitHub website.", "Scroll down once.",
            "Switch to the next browser tab.", "Go back.", "What color is a ripe banana?"])
        rows, receipts = self.run_script(True, [ACTION], [[{}]])
        self.assertEqual([r["condition"] for r in rows], ["fresh", "continuous"])
        self.assertEqual(receipts, [{"type": "tool.result", "call_id": "first", "status": "done",
                                     "detail": "Action dispatched"}] * 2)
        for row in rows:
            self.assertTrue(row["passed"])
            self.assertEqual(row["checkpoint_step"], 123)
            self.assertLessEqual(row["first_tool_ms"], row["receipt_sent_ms"][0])
            self.assertLessEqual(row["receipt_sent_ms"][0], row["first_reply_ms"])

    def test_progress_is_neither_reply_nor_execution(self):
        working = (445., {"type": "tool_call.started"})
        row = probe.score([working], None, {})
        self.assertFalse(row["passed"])
        self.assertIsNone(row["first_tool_ms"])
        self.assertIsNone(row["first_reply_ms"])
        self.assertEqual(row["first_working_ms"], 445.)
        row = probe.score([working, (801., {"type": "reply.text", "delta": "One"})], None, {})
        self.assertEqual(row["first_reply_ms"], 801.)
        self.assertEqual(row["first_working_ms"], 445.)

    def test_no_feedback(self):
        rows, receipts = self.run_script(False, [ACTION], [[{}]])
        self.assertTrue(rows[0]["passed"])
        self.assertEqual(receipts, [])

    def test_continuous_no_action(self):
        rows, receipts = self.run_script(True, [ACTION, QUESTION], [[{}], []])
        self.assertEqual([r["condition"] for r in rows], ["fresh", "fresh", "continuous", "continuous"])
        self.assertTrue(all(r["passed"] for r in rows))
        self.assertEqual(len(receipts), 2)
        self.assertEqual(rows[-1]["receipt_sent_ms"], [])
        self.assertIsNone(rows[-1]["first_tool_ms"])
        self.assertFalse(probe.score([], None, {})["passed"])

    def test_replayed_and_malformed_calls(self):
        rows, receipts = self.run_script(True, [ACTION], [[
            {}, {}, {"call_id": ""}, {"call_id": "invalid", "arguments": {"direction": "sideways"}},
            {"name": "delegate", "call_id": "d", "arguments": {"kind": "task", "text": "check"}},
            {"call_id": "stale", "frame": -1}]])
        for row in rows:
            self.assertFalse(row["passed"])
            self.assertEqual(row["unacknowledged_calls"], 5)
        self.assertEqual([r["call_id"] for r in receipts], ["first", "first"])

    def test_loopback_only(self):
        for url in ("ws://example.com", "wss://example.com", "ws://u@localhost", "ws://localhost/?key=x"):
            with self.assertRaises(ValueError):
                probe.endpoint(url)


if __name__ == "__main__":
    unittest.main()
