"""call_log.CallTrace: the per-call trace.jsonl of every delegation hop (model, gateway, agent)."""
import asyncio
import json
import os
from pathlib import Path
import shutil
import stat
import tempfile
import unittest
from unittest.mock import patch

from websockets.asyncio.client import connect

import call_log
from agent_bridge import scrub_secrets
from call_log import CallLog, TRACE_MAX_PAYLOAD
from test_auth_gateway import DelegationHarness, FakeModel

RECORD_ID = "20261119-101500_delegation-0123abcd"


class CallTraceUnitTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def lines(self, calls, record_id=RECORD_ID):
        calls.flush()
        return [json.loads(line) for line in (self.root / record_id / "trace.jsonl").read_text().splitlines()]

    def test_off_without_record_dir_or_with_a_foreign_id(self):
        self.assertIsNone(CallLog("").trace(RECORD_ID))
        self.assertIsNone(CallLog(str(self.root)).trace("../../etc"))
        self.assertEqual(list(self.root.iterdir()), [])

    def test_line_shape_redaction_and_mode(self):
        calls = CallLog(str(self.root))
        trace = calls.trace(RECORD_ID, scrub_secrets)
        trace.write("gateway", "model", "session.start", {
            "type": "session.start", "record_id": RECORD_ID, "memories": ["likes tabs"],
            "account_instructions": "Always answer in haiku.", "gateway_token": "lch1.supersecretvalue",
            "nested": {"api_key": "abc123456789", "max_tokens": 8192},
            "text": "use key sk-abcdefghijklmnopqrstuvwxyz0123 and Bearer abcdefghijklmnop"},
            memories_count=1)
        trace.write("agent", "gateway", "input.text", {"type": "input.text", "text": "result done\nok"},
                    call_id="s_1:c1", turn_id=2, task_id=None)
        first, second = self.lines(calls)
        self.assertEqual(set(first) - {"memories_count"}, {"ts", "record_id", "call_uid", "hop", "from", "to", "type",
                                                           "call_id", "turn_id", "task_id", "payload"})
        self.assertEqual((first["call_uid"], first["hop"], first["memories_count"]),
                         (RECORD_ID, "gateway->model", 1))
        payload = first["payload"]
        self.assertEqual(payload["memories"], ["likes tabs"])
        self.assertEqual(payload["gateway_token"], "[redacted]")
        self.assertEqual(payload["nested"], {"api_key": "[redacted]", "max_tokens": 8192})
        self.assertEqual(payload["account_instructions"]["chars"], len("Always answer in haiku."))
        self.assertEqual(len(payload["account_instructions"]["sha256"]), 64)
        raw = (self.root / RECORD_ID / "trace.jsonl").read_text()
        for secret in ("supersecretvalue", "abcdefghijklmnopqrstuvwxyz0123", "abcdefghijklmnop", "haiku"):
            self.assertNotIn(secret, raw)
        self.assertEqual((second["hop"], second["call_id"], second["turn_id"]), ("agent->gateway", "s_1:c1", 2))
        self.assertEqual(stat.S_IMODE(os.stat(self.root / RECORD_ID / "trace.jsonl").st_mode), 0o600)

    def test_payload_cap_and_line_budget(self):
        calls = CallLog(str(self.root))
        trace = calls.trace(RECORD_ID)
        trace.write("agent", "gateway", "input.text", {"text": "长" * 40000})
        line = self.lines(calls)[0]
        self.assertTrue(line["payload"]["truncated"])
        self.assertGreater(line["payload"]["bytes"], TRACE_MAX_PAYLOAD)
        self.assertLessEqual(len(json.dumps(line["payload"], ensure_ascii=False).encode()), TRACE_MAX_PAYLOAD + 1024)
        with patch.object(call_log, "TRACE_MAX_LINES", 3):
            for _ in range(5):
                trace.write("agent", "gateway", "task.update", {"status": "running"})
        self.assertEqual((trace.lines, trace.dropped), (3, 3))
        self.assertEqual(len(self.lines(calls)), 3)

    def test_trace_lines_land_before_gateway_json(self):
        calls = CallLog(str(self.root))
        trace = calls.trace(RECORD_ID)
        trace.write("gateway", "model", "session.end", {"reason": "closed"})
        future = calls.executor.submit(calls.write, RECORD_ID, {"record_id": RECORD_ID})
        future.result()
        self.assertEqual(self.lines(calls)[-1]["type"], "session.end")


class CallTraceGatewayTests(DelegationHarness):
    """One delegation round trip through the real gateway: every hop lands in <record dir>/trace.jsonl."""

    async def test_delegation_round_trip_trace(self):
        rec = self.dir / "recordings"
        async with FakeModel() as model:
            await self.start(f"{model.url}=4", DUPLEX_RECORD_DIR=rec)
            pc = await self.agent()
            phone = await self.phone(memories=["phone memory"])
            attach = await self.recv(pc)
            sid = attach["session_id"]
            await pc.send(json.dumps({"type": "session.memories", "session_id": sid, "memories": ["likes tabs"]}))
            ready = await self.recv_type(phone, "session.ready")
            record_id = ready["start"]["record_id"]
            await phone.send(json.dumps({"type": "input.text", "role": "user", "text": "SAY 读一下 README|好的"}))
            await self.recv_type(phone, "reply.done")
            await phone.send(json.dumps({"type": "input.text", "role": "user", "text": "DELEGATE 读 README 第一行"}))
            call = await self.recv_type(pc, "tool_call")
            # Ids for the computer's trace travel with the frame (older bridges ignore them).
            self.assertEqual((call["record_id"], call["call_id"]), (record_id, call["conversation"]["call_id"]))
            self.assertEqual(call["turn_id"], call["conversation"]["turn_id"])
            conversation = call["conversation"]
            await pc.send(json.dumps({"type": "task.update", "session_id": sid, "task_id": "t_1", "status": "running",
                                      "title": "Read README", "detail": "reading", "conversation": conversation}))
            await self.recv_type(phone, "task.update")
            await pc.send(json.dumps({"type": "task.update", "session_id": sid, "task_id": "t_1", "status": "done",
                                      "title": "Read README", "detail": "done", "conversation": conversation}))
            await pc.send(json.dumps({"type": "input.text", "session_id": sid, "role": "tool", "conversation": conversation,
                                      "text": "result done\n第一行是 # LiveCode（key sk-abcdefghijklmnopqrstuvwxyz0123）"}))
            injected = await self.recv_type(phone, "debug.input")
            while injected["role"] != "tool":
                injected = await self.recv_type(phone, "debug.input")
            self.assertTrue(injected["text"].startswith("result done"))
            await phone.close()
            await pc.close()
            folder = rec / record_id
            for _ in range(50):
                if (folder / "gateway.json").is_file():
                    break
                await asyncio.sleep(0.1)
            lines = [json.loads(line) for line in (folder / "trace.jsonl").read_text().splitlines()]
            if os.environ.get("TRACE_SAMPLE_OUT"):
                shutil.copy(folder / "trace.jsonl", os.environ["TRACE_SAMPLE_OUT"])
            hops = [(line["hop"], line["type"]) for line in lines]
            expected = [("gateway->model", "session.start"), ("model->gateway", "session.ready"),
                        ("gateway->agent", "user.text"), ("gateway->agent", "user.text"),
                        ("model->gateway", "tool_call"), ("gateway->agent", "tool_call"),
                        ("agent->gateway", "task.update"), ("agent->gateway", "task.update"),
                        ("agent->gateway", "input.text"), ("gateway->model", "input.text"),
                        ("gateway->model", "session.end")]
            for hop in expected:
                self.assertIn(hop, hops)
            self.assertLess(hops.index(("model->gateway", "tool_call")), hops.index(("gateway->agent", "tool_call")))
            self.assertLess(hops.index(("agent->gateway", "input.text")), len(hops) - 1 - hops[::-1].index(
                ("gateway->model", "input.text")))
            # The computer is attached (and told the call's record_id) before the start goes to the model.
            self.assertEqual(hops[:2], [("gateway->agent", "session.attach"), ("gateway->model", "session.start")])
            self.assertEqual((attach["record_id"], lines[0]["payload"]["record_id"]), (record_id, record_id))
            self.assertEqual(hops[-1], ("gateway->model", "session.end"))
            self.assertTrue(all(line["call_uid"] == record_id == line["record_id"] for line in lines))
            start = lines[1]
            self.assertEqual((start["memories_count"], start["agent_id"]), (2, "pc-1"))
            self.assertEqual(start["payload"]["memories"], ["phone memory", "likes tabs"])
            by = {hop: line for line in lines for hop in [(line["hop"], line["type"])]}
            model_call = by[("model->gateway", "tool_call")]
            self.assertEqual((model_call["call_id"], model_call["payload"]["arguments"]),
                             (conversation["call_id"], {"task": "读 README 第一行"}))
            self.assertNotIn("conversation", model_call["payload"])  # as received, before the runtime's ids
            sent = by[("gateway->agent", "tool_call")]
            self.assertEqual(sent["payload"]["conversation_context"]["session_id"], sid)
            self.assertEqual(sent["payload"]["record_id"], record_id)
            self.assertEqual(sent["call_id"], conversation["call_id"])
            result_in = by[("agent->gateway", "input.text")]
            result_out = [line for line in lines if line["hop"] == "gateway->model" and line["type"] == "input.text"][-1]
            self.assertEqual((result_in["call_id"], result_out["call_id"]), (conversation["call_id"],) * 2)
            self.assertTrue(result_out["payload"]["text"].startswith("result done\n第一行是 # LiveCode"))
            self.assertNotIn("abcdefghijklmnopqrstuvwxyz0123", (folder / "trace.jsonl").read_text())
            doc = json.loads((folder / "gateway.json").read_text())
            self.assertIsInstance(doc["ready_at"], float)
            self.assertLessEqual(doc["started_at"], doc["ready_at"])
            self.assertIn("tts_line", doc)
            self.assertIn("tts_requested", doc)
            self.assertEqual((doc["trace_lines"], doc["trace_dropped"]), (len(lines), 0))
        journal = [json.loads(line) for line in self.log.read_text().splitlines() if line.startswith("{")]
        for event in ("call_record", "agent_attach", "agent_tool_call", "agent_task", "agent_tool_input", "session_end"):
            joined = [line for line in journal if line.get("event") == event]
            self.assertTrue(joined, event)
            self.assertTrue(all(line.get("call_uid") == record_id for line in joined), event)
        # session_start carries it when the start was already known (sent while queued); else call_record joins.
        for line in journal:
            if line.get("event") == "session_start" and "call_uid" in line:
                self.assertEqual(line["call_uid"], record_id)

    async def test_no_trace_without_recording(self):
        async with FakeModel() as model:
            await self.start(f"{model.url}=4")
            ws = await connect(f"ws://127.0.0.1:{self.port}/?ticket={await self.ticket('alice', None)}")
            await ws.send(json.dumps({"type": "session.start", "mode": "qa"}))
            ready = await self.recv_type(ws, "session.ready")
            self.assertEqual(ready["start"], {"type": "session.start", "mode": "qa"})
            await ws.close()


if __name__ == "__main__":
    unittest.main()
