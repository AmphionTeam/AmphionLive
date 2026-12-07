"""管理后台趋势图 (metrics_history.py): sampling, buckets with gaps, health events, retention, failures, the API.

Run like test_auth_gateway: ``python -B -m unittest test_metrics_history`` (DUPLEX_CONVERSATION_ROOT as there).
"""
import asyncio
import json
import os
import sqlite3
import stat
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace

from auth_gateway import Worker, parse_worker_status
from metrics_history import ALL, MetricsHistory
from test_auth_gateway import FakeWorker, GatewayHarness, manage, new_store

T0 = 1_800_000_000   # a bucket boundary for 60 s, 300 s and 900 s buckets


class Clock:
    def __init__(self, now):
        self.now = now

    def __call__(self):
        return self.now


class FakeCaptions:
    base = "http://127.0.0.1:9"

    def __init__(self):
        self.up = True

    async def available(self):
        return self.up


class FakeGateway:
    def __init__(self):
        self.workers = [Worker("std:8767", "ws://127.0.0.1:8767", 8), Worker("para:8791", "ws://127.0.0.1:8791", 2)]
        self.status_max_age = 6
        self.queue = []
        self.health = {w.name: True for w in self.workers}
        self.caption_asr = FakeCaptions()
        self.hosted = SimpleNamespace(enabled=False)

    async def probe(self, worker, force=False):
        worker.ready = self.health[worker.name]
        return worker.ready

    def report(self, worker, active=None, lag=None, frame=None):
        worker.reported_active, worker.reported_input_lag_p99, worker.reported_frame_p99 = active, lag, frame
        worker.reported_at = time.monotonic()


class HistoryTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.dir = Path(self.temp.name)
        self.logs = []
        self.gateway = FakeGateway()
        self.clock = Clock(T0)

    def tearDown(self):
        self.temp.cleanup()

    def history(self, env=None, path=None):
        history = MetricsHistory(self.gateway, path or self.dir / "metrics.sqlite", env=env or {},
                                 log=lambda event, **f: self.logs.append((event, f)), clock=self.clock)
        self.addCleanup(history.close)
        return history

    async def test_samples_become_buckets_and_gaps_stay_null(self):
        history = self.history()
        std, para = self.gateway.workers
        await history.call(history._start, self.clock())
        for i, (active, lag) in enumerate([(2, 40.0), (4, 60.0), (3, None)]):
            self.clock.now = T0 + 15 * i   # all in the first 60 s bucket
            self.gateway.report(std, active=active, lag=lag, frame=12.5)
            await history.sample_once()
        self.clock.now = T0 + 300   # bucket 5; buckets 1-4 have no data
        self.gateway.queue = [object()]
        await history.sample_once()

        view = await history.view("1h")
        self.assertEqual((view["bucket_s"], view["to"] - view["from"], len(view["times"])), (60, 3600, 60))
        start = view["from"]
        first, later = (T0 - start) // 60, (T0 + 300 - start) // 60
        total, s_std, s_para = view["series"]
        self.assertEqual((total["scope"], s_std["instance"], s_para["instance"]), ("all", "std:8767", "para:8791"))
        self.assertEqual(s_std["samples"][first], 3)
        self.assertEqual((s_std["active_avg"][first], s_std["active_max"][first], s_std["capacity"][first]), (3, 4, 8))
        self.assertEqual((s_std["load_avg"][first], s_std["load_max"][first]), (0.375, 0.5))
        # p99 null in one sample: the average is over the samples that had it
        self.assertEqual((s_std["input_lag_ms_p99_avg"][first], s_std["input_lag_ms_p99_max"][first]), (50.0, 60.0))
        self.assertEqual(s_std["ready_min"][first], 1)
        self.assertIsNone(s_para["input_lag_ms_p99_max"][first])   # it never reported one
        self.assertEqual((total["active_max"][first], total["capacity"][first], total["input_lag_ms_p99_max"][first]),
                         (4, 10, 60.0))
        self.assertNotIn("ready_min", total)
        self.assertNotIn("queued_max", s_std)
        for gap in range(first + 1, later):   # no data: null and 0 samples, never a 0 reading
            self.assertEqual(total["samples"][gap], 0)
            self.assertIsNone(total["active_avg"][gap])
            self.assertIsNone(s_std["load_max"][gap])
        self.assertEqual(total["queued_max"][later], 1)
        self.assertIsNone(total["active_avg"][first - 1])   # before the first sample
        self.assertEqual(view["data_since"], T0)

    async def test_long_ranges_downsample_with_avg_and_max(self):
        history = self.history()
        std = self.gateway.workers[0]
        await history.call(history._start, self.clock())
        for i in range(30):   # 30 samples over 15 min, one 900 s bucket
            self.clock.now = T0 + 30 * i
            self.gateway.report(std, active=i % 5, frame=10.0 + i)
            await history.sample_once()
        view = await history.view("7d")
        self.assertEqual((view["bucket_s"], len(view["times"])), (900, 672))
        s_std = view["series"][1]
        index = view["times"].index(T0)
        self.assertEqual((s_std["samples"][index], s_std["active_avg"][index], s_std["active_max"][index]), (30, 2, 4))
        self.assertEqual((s_std["frame_ms_p99_avg"][index], s_std["frame_ms_p99_max"][index]), (24.5, 39.0))
        self.assertEqual(sum(1 for n in s_std["samples"] if n), 1)
        day = await history.view("24h")
        self.assertEqual((day["bucket_s"], len(day["times"])), (300, 288))
        one = await history.view("24h", "para:8791")
        self.assertEqual([s.get("instance") for s in one["series"]], ["para:8791"])
        self.assertEqual(one["health"]["targets"], ["voice:para:8791"])

    async def test_health_events_only_on_change_and_restart_marks_the_gap(self):
        history = self.history()
        await history.call(history._start, self.clock())
        await history.sample_once()                       # first sight of every target
        self.clock.now += 30
        await history.sample_once()                       # nothing changed
        self.clock.now += 30
        self.gateway.health["para:8791"] = False
        self.gateway.caption_asr.up = False
        await history.sample_once()
        self.clock.now += 30
        self.gateway.health["para:8791"] = True
        await history.sample_once()
        events = (await history.view("1h"))["health"]["events"]
        seen = [(e["target"], e["prev"], e["state"]) for e in events]
        self.assertEqual(seen[0], ("gateway", None, "ok"))
        self.assertEqual(events[0]["detail"], {"event": "start", "last_sample": None})
        self.assertEqual(seen[1:5], [("voice:std:8767", None, "ok"), ("voice:para:8791", None, "ok"),
                                     ("captions", None, "ok"), ("agent", None, "off")])
        self.assertEqual(seen[5:], [("voice:para:8791", "ok", "down"), ("captions", "ok", "down"),
                                    ("voice:para:8791", "down", "ok")])
        last_sample = self.clock.now
        history.close()

        # A restart an hour later: the new process keeps the old states and says where the data stopped.
        self.clock.now += 3600
        again = self.history()
        await again.call(again._start, self.clock())
        await again.sample_once()
        view = await again.view("1h")
        events = view["health"]["events"]
        self.assertEqual([(e["target"], e["state"]) for e in events], [("gateway", "ok")])
        self.assertEqual(events[0]["detail"], {"event": "start", "last_sample": int(last_sample)})
        self.assertEqual(view["health"]["initial"]["voice:para:8791"], "ok")
        self.assertEqual(view["health"]["initial"]["captions"], "down")
        self.assertEqual(sum(view["series"][0]["samples"]), 1)   # nothing from before the restart in this hour

    async def test_retention_deletes_old_rows(self):
        history = self.history({"DUPLEX_METRICS_RETENTION_DAYS": "1"})
        await history.call(history._start, self.clock())
        await history.sample_once()
        self.clock.now += 86400 + 3600 + 60
        await history.sample_once()   # more than an hour after the last purge: purges
        db = sqlite3.connect(self.dir / "metrics.sqlite")
        self.assertEqual(db.execute("SELECT MIN(ts) FROM samples").fetchone()[0], int(self.clock.now))
        self.assertEqual(db.execute("SELECT COUNT(*) FROM events WHERE ts < ?", (self.clock.now - 86400,)).fetchone()[0], 0)
        db.close()
        self.assertEqual(stat.S_IMODE(os.stat(self.dir / "metrics.sqlite").st_mode), 0o600)

    async def test_write_failures_are_logged_once_and_never_raise(self):
        blocker = self.dir / "file"
        blocker.write_text("x")
        history = self.history(path=blocker / "metrics.sqlite")   # its folder is a file
        task = asyncio.create_task(history.run())
        await asyncio.sleep(0.2)
        await history.sample_once()
        await history.sample_once()
        task.cancel()
        errors = [f for e, f in self.logs if e == "metrics_history" and f.get("result") == "error"]
        self.assertEqual(len(errors), 1)
        self.assertEqual(errors[0]["step"], "start")
        with self.assertRaises(Exception):
            await history.view("1h")

    async def test_switch_and_bad_settings(self):
        off = self.history({"DUPLEX_METRICS_HISTORY": "0"})
        self.assertEqual(await off.view("24h"), {"ok": True, "enabled": False, "state": "disabled"})
        await off.run()   # returns at once, writes nothing
        self.assertFalse((self.dir / "metrics.sqlite").exists())
        bad = self.history({"DUPLEX_METRICS_INTERVAL": "1", "DUPLEX_METRICS_RETENTION_DAYS": "x"})
        self.assertEqual((bad.interval, bad.retention), (30, 7 * 86400))
        self.assertEqual(bad.problems, ["DUPLEX_METRICS_INTERVAL", "DUPLEX_METRICS_RETENTION_DAYS"])
        self.assertEqual(self.history({"DUPLEX_METRICS_INTERVAL": "15"}).interval, 15)

    def test_worker_status_p99(self):
        parsed = parse_worker_status({"frame_ms_p99": 15.2, "input_lag_ms_p99": 41})
        self.assertEqual((parsed["frame_ms_p99"], parsed["input_lag_ms_p99"]), (15.2, 41.0))
        parsed = parse_worker_status({"frame_ms_p99": "15", "input_lag_ms_p99": True})
        self.assertEqual((parsed["frame_ms_p99"], parsed["input_lag_ms_p99"]), (None, None))


class MetricsApiTests(GatewayHarness):
    def accounts(self):
        for uid, role in (("alice", "admin"), ("carol", "user")):
            manage(self.dir, "user", "add", uid, "--name", uid.title(), "--role", role)
        store = new_store(self.dir)
        tokens = [store.sign_access(u) for u in ("alice", "carol")]
        store.db.close()
        self.secrets += tokens
        return tokens

    async def test_admin_metrics_endpoint(self):
        status = {"active_sessions": 1, "capacity": 4, "frame_ms_p99": 15.2, "input_lag_ms_p99": 41.4}
        async with FakeWorker(status=status) as worker:
            alice, carol = self.accounts()
            await self.start(f"{worker.url}=4", DUPLEX_WORKER_STATUS="1", DUPLEX_METRICS_INTERVAL="5",
                             DUPLEX_STATUS_INTERVAL="0.2")
            name = f"127.0.0.1:{worker.port}"
            self.assertEqual(await self.status("/admin/metrics", carol), 403)
            self.assertEqual(await self.status("/admin/metrics"), 401)
            status_code, _, body = await self.request("GET", "/admin/metrics?range=2d", alice)
            self.assertEqual((status_code, body["error"]), (400, "invalid_range"))
            status_code, _, body = await self.request("GET", "/admin/metrics?instance=nope", alice)
            self.assertEqual((status_code, body["error"]), (404, "unknown_instance"))
            deadline, body = time.monotonic() + 15, None
            while time.monotonic() < deadline:   # the first sample is taken at start, p99 once /status was read
                status_code, _, body = await self.request("GET", f"/admin/metrics?range=1h&instance={name}", alice)
                self.assertEqual(status_code, 200)
                if any(v is not None for v in body["series"][0]["frame_ms_p99_max"]):
                    break
                await asyncio.sleep(0.5)
            series = body["series"][0]
            self.assertEqual((body["enabled"], body["bucket_s"], body["interval_s"]), (True, 60, 5))
            filled = [i for i, n in enumerate(series["samples"]) if n]
            self.assertTrue(filled)
            self.assertIn(15.2, [series["frame_ms_p99_max"][i] for i in filled])
            self.assertIn(41.4, [series["input_lag_ms_p99_max"][i] for i in filled])
            self.assertEqual(series["capacity"][filled[-1]], 4)
            self.assertIsNone(series["active_avg"][0])   # an hour ago: before the gateway existed
            status_code, _, full = await self.request("GET", "/admin/metrics", alice)
            self.assertEqual((full["range"], [s["scope"] for s in full["series"]]), ("24h", ["all", "instance"]))
            targets = full["health"]["targets"]
            self.assertEqual(targets, ["gateway", f"voice:{name}", "agent", "captions"])
            states = {e["target"]: e["state"] for e in full["health"]["events"]}
            self.assertEqual(states, {"gateway": "ok", f"voice:{name}": "ok", "agent": "off", "captions": "off"})
            self.assertEqual(stat.S_IMODE(os.stat(self.dir / "metrics.sqlite").st_mode), 0o600)
            _, _, audit = await self.request("GET", "/admin/audit?action=admin.metrics", alice)
            self.assertGreaterEqual(len(audit["entries"]), 2)
            _, _, settings = await self.request("GET", "/admin/settings", alice)
            item = next(i for i in settings["items"] if i["key"] == "metrics_history")
            self.assertEqual(item["value_text"], "开 · 每 5 秒采样 · 保留 7 天")

            await self.start(f"{worker.url}=4", DUPLEX_METRICS_HISTORY="0")
            status_code, _, body = await self.request("GET", "/admin/metrics", alice)
            self.assertEqual((status_code, body), (200, {"ok": True, "enabled": False, "state": "disabled"}))
            async with self.ws(alice) as ws:   # calls are unaffected either way
                await self.echo_ok(ws)


if __name__ == "__main__":
    unittest.main()
