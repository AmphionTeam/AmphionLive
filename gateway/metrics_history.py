"""管理后台趋势图: the gateway samples its own state on a fixed interval into a local SQLite file, kept 7 days.

  GET /admin/metrics?range=1h|24h|7d[&instance=<worker name>]   (any admin; audited as admin.metrics)
    -> {ok, enabled:true, range, bucket_s, interval_s, from, to, now, times:[bucket start], data_since,
        retention_s, series:[Series], health:{targets, initial, events, truncated}}
    -> {ok, enabled:false, state:"disabled"}           DUPLEX_METRICS_HISTORY=0
    400 invalid_range · 404 unknown_instance · 503 metrics_unavailable (the file cannot be read)

  Series (arrays aligned with ``times``; ``null`` = no sample in that bucket, never 0: the gateway was stopped,
  sampling was off, or the bucket is before the first sample — e.g. before a restart that created the file):
    {scope:"all"}                 every instance summed; latency = the highest instance in each sample
    {scope:"instance", instance}  one voice worker (current configuration only)
    samples         samples in the bucket (0 where the others are null)
    active_avg/max  calls on the instance(s) (worker.load: max(own sessions, reported active))
    capacity        effective capacity (max in the bucket)
    load_avg/max    active / capacity per sample, 0..1 (null while capacity is 0)
    input_lag_ms_p99_avg/max, frame_ms_p99_avg/max   the worker's own /status p99 (null: not reported / stale)
    queued_max      ("all" only) callers waiting for a slot
    ready_min       (instance only) 1: every sample in the bucket passed /healthz, 0: at least one failed

  Buckets: 1h -> 60 s, 24h -> 300 s, 7d -> 900 s (avg and max of the raw samples). ``to`` is the end of the bucket
  holding ``now`` (that last bucket is still filling); ``from`` = ``to`` - range.

  health.targets: "gateway", "voice:<name>" per worker, "agent" (服务端 Agent supervisor), "captions" (独立语音识别).
  health.events: [{ts, target, state, prev, detail}] in time order, state "ok" | "down" | "off" (未配置);
  only changes are stored. ``initial``: each target's state at ``from`` (its last event before it), null = unknown.
  A "gateway" event with detail.event "start" marks every gateway start; detail.last_sample is the newest sample
  written before that start (null: none), so the page can show the gap as 「网关未运行 / 无数据」 rather than guessing.
  At most 2000 events are returned (``truncated``: true when more matched).

Sampling (in-process, DUPLEX_METRICS_INTERVAL seconds, default 30, 5..300): reads only in-memory gateway state
(worker load / capacity / fresh /status p99, the queue), plus the same health checks the gateway already makes:
each worker's /healthz through Gateway.probe (its cache), the caption sidecar's /healthz and the hosted supervisor's
model status, each with a short timeout. Nothing in the call path waits for it. Every SQLite statement runs on one
dedicated thread (reads for the API too), so the event loop never blocks on disk; a failed write is logged
(``metrics_history`` result=error, once per failure streak) and dropped — calls and the rest of the gateway carry on.
Rows older than the retention (DUPLEX_METRICS_RETENTION_DAYS, default 7) are deleted at start and then hourly.

Storage: DUPLEX_METRICS_DB, default ``metrics.sqlite`` next to DUPLEX_AUTH_DB (``$DUPLEX_ROOT/config/``), mode 0600,
WAL. Independent of auth.db: deleting it only loses history.

  samples(ts INTEGER, scope TEXT, active INTEGER, capacity INTEGER, queued INTEGER, input_lag_p99 REAL,
          frame_p99 REAL, ready INTEGER, PRIMARY KEY (scope, ts)) WITHOUT ROWID
          scope "_all" or the worker name; ts unix seconds
  events(id INTEGER PRIMARY KEY, ts REAL, target TEXT, state TEXT, prev TEXT, detail TEXT /* JSON */)
          index (ts), (target, ts)

Disk: one row per scope per sample, ~60 bytes with the key and index overhead. 30 s, 2 workers (3 scopes):
2880 samples/day x 3 = 8640 rows/day, x 7 days ~ 60k rows ~ 4-6 MB; 15 s doubles it. Events are a few per day.

Turning it on needs a gateway restart (read once at start); so does changing the interval or the file.
"""
import asyncio
import concurrent.futures
import contextlib
import json
import math
import os
from pathlib import Path
import sqlite3
import time

ALL = "_all"
RANGES = {"1h": (3600, 60), "24h": (86400, 300), "7d": (7 * 86400, 900)}
STATES = ("ok", "down", "off")
MAX_EVENTS = 2000
PURGE_EVERY = 3600

SCHEMA = """
CREATE TABLE IF NOT EXISTS samples (ts INTEGER NOT NULL, scope TEXT NOT NULL, active INTEGER, capacity INTEGER,
    queued INTEGER, input_lag_p99 REAL, frame_p99 REAL, ready INTEGER, PRIMARY KEY (scope, ts)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, ts REAL NOT NULL, target TEXT NOT NULL,
    state TEXT NOT NULL, prev TEXT, detail TEXT);
CREATE INDEX IF NOT EXISTS events_ts ON events (ts);
CREATE INDEX IF NOT EXISTS events_target ON events (target, ts);
"""


def env_bounded(env, name, default, low, high, problems):
    """A number from the environment; out of range or malformed -> the default (logged at start, never fatal:
    a typo here must not keep the gateway from taking calls)."""
    raw = env.get(name)
    if raw in (None, ""):
        return default
    try:
        value = float(raw)
    except ValueError:
        value = math.nan
    if not math.isfinite(value) or not low <= value <= high:
        problems.append(name)
        return default
    return value


def number(value):
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) else None


def rounded(value, digits=2):
    return None if value is None else round(value, digits)


class MetricsHistory:
    def __init__(self, gateway, path=None, env=None, log=lambda *a, **kw: None, clock=time.time):
        env = os.environ if env is None else env
        self.gateway, self.log, self.clock = gateway, log, clock
        self.enabled = env.get("DUPLEX_METRICS_HISTORY", "1").strip().lower() not in ("0", "false", "no", "off")
        self.problems = []
        self.interval = env_bounded(env, "DUPLEX_METRICS_INTERVAL", 30, 5, 300, self.problems)
        self.retention = env_bounded(env, "DUPLEX_METRICS_RETENTION_DAYS", 7, 1, 90, self.problems) * 86400
        self.path = Path(env.get("DUPLEX_METRICS_DB") or path or "metrics.sqlite")
        self.db = None
        self.states = {}  # target -> last state written (or loaded at start)
        self.failing = False
        self.last_purge = 0.0
        self._executor = None

    # --- one SQLite thread -----------------------------------------------------------------
    @property
    def executor(self):
        if self._executor is None:
            self._executor = concurrent.futures.ThreadPoolExecutor(max_workers=1, thread_name_prefix="metrics-db")
        return self._executor

    async def call(self, func, *args):
        return await asyncio.get_running_loop().run_in_executor(self.executor, func, *args)

    def _open(self):
        if self.db is None:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            fresh = not self.path.exists()
            if fresh:   # created private, like auth.db
                os.close(os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
            db = sqlite3.connect(self.path)
            try:
                db.execute("PRAGMA journal_mode=WAL")
                db.execute("PRAGMA synchronous=NORMAL")
                db.executescript(SCHEMA)
                db.commit()
            except Exception:
                db.close()
                raise
            self.db = db
        return self.db

    def close(self):
        if self._executor is not None:
            def shut():
                if self.db is not None:
                    self.db.close()
                    self.db = None
            with contextlib.suppress(Exception):
                self._executor.submit(shut).result(5)
            self._executor.shutdown(wait=True)
            self._executor = None

    def failed(self, step, error):
        if not self.failing:   # once per streak: a full disk would otherwise log every interval
            self.log("metrics_history", result="error", step=step, error=type(error).__name__)
        self.failing = True

    def recovered(self):
        if self.failing:
            self.log("metrics_history", result="recovered")
        self.failing = False

    # --- writes ----------------------------------------------------------------------------
    def _start(self, now):
        db = self._open()
        last = db.execute("SELECT MAX(ts) FROM samples").fetchone()[0]
        self.states = {target: state for target, state in db.execute(
            "SELECT target, state FROM events e WHERE id = (SELECT MAX(id) FROM events WHERE target = e.target)")}
        self._purge(now)
        db.execute("INSERT INTO events (ts, target, state, prev, detail) VALUES (?, 'gateway', 'ok', ?, ?)",
                   (now, self.states.get("gateway"), json.dumps({"event": "start", "last_sample": last})))
        db.commit()
        self.states["gateway"] = "ok"
        return last

    def _purge(self, now):
        cutoff = now - self.retention
        db = self._open()
        db.execute("DELETE FROM samples WHERE ts < ?", (int(cutoff),))
        db.execute("DELETE FROM events WHERE ts < ?", (cutoff,))
        db.commit()
        self.last_purge = now

    def _write(self, now, rows, health):
        db = self._open()
        db.executemany("INSERT OR REPLACE INTO samples (ts, scope, active, capacity, queued, input_lag_p99, frame_p99,"
                       " ready) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [(int(now), *row) for row in rows])
        changes = []
        for target, state in health.items():
            prev = self.states.get(target)
            if state != prev:
                changes.append((now, target, state, prev, None))
        db.executemany("INSERT INTO events (ts, target, state, prev, detail) VALUES (?, ?, ?, ?, ?)", changes)
        db.commit()
        for _, target, state, _, _ in changes:   # only after the commit: a failed write is retried next time
            self.states[target] = state
        if now - self.last_purge >= PURGE_EVERY:
            self._purge(now)
        return len(changes)

    # --- sampling --------------------------------------------------------------------------
    def snapshot(self):
        """The rows of one sample, from in-memory state only: [(scope, active, capacity, queued, lag, frame, ready)]."""
        gateway = self.gateway
        age = gateway.status_max_age
        rows, total_active, total_capacity, lags, frames = [], 0, 0, [], []
        for w in gateway.workers:
            fresh = w.reported_fresh(age)
            lag = number(getattr(w, "reported_input_lag_p99", None)) if fresh else None
            frame = number(getattr(w, "reported_frame_p99", None)) if fresh else None
            active, capacity = w.load(age), w.effective_capacity(age)
            rows.append((w.name, active, capacity, None, lag, frame, None if w.ready is None else int(bool(w.ready))))
            total_active += active
            total_capacity += capacity
            lags += [lag] if lag is not None else []
            frames += [frame] if frame is not None else []
        rows.insert(0, (ALL, total_active, total_capacity, len(gateway.queue), max(lags, default=None),
                        max(frames, default=None), None))
        return rows

    async def health(self):
        """Current state of every health target; only the checks the gateway or 模型与服务 already make."""
        gateway = self.gateway
        with contextlib.suppress(Exception):
            await asyncio.wait_for(asyncio.gather(*(gateway.probe(w) for w in gateway.workers)), 5)
        states = {f"voice:{w.name}": "ok" if w.ready else "down" for w in gateway.workers}
        captions = getattr(gateway, "caption_asr", None)
        if captions is None or not getattr(captions, "base", ""):
            states["captions"] = "off"
        else:
            try:
                states["captions"] = "ok" if await asyncio.wait_for(captions.available(), 3) else "down"
            except Exception:
                states["captions"] = "down"
        hosted = getattr(gateway, "hosted", None)
        if hosted is None or not hosted.enabled:
            states["agent"] = "off"
        else:
            try:
                await asyncio.wait_for(hosted.model(), 5)
                states["agent"] = "ok"
            except Exception:
                states["agent"] = "down"
        return states

    async def sample_once(self):
        health = await self.health()
        rows = self.snapshot()   # after the probes, so ready is this sample's
        try:
            await self.call(self._write, self.clock(), rows, health)
            self.recovered()
        except Exception as error:
            self.failed("write", error)

    async def run(self):
        if not self.enabled:
            return
        try:
            await self.call(self._start, self.clock())
            self.recovered()
        except Exception as error:
            self.failed("start", error)
        self.log("metrics_history", result="started", interval=self.interval, retention_days=self.retention / 86400,
                 **({"ignored_env": self.problems} if self.problems else {}))
        loop = asyncio.get_running_loop()
        next_at = loop.time()
        while True:
            try:
                await self.sample_once()
            except asyncio.CancelledError:
                raise
            except Exception as error:   # never let the sampler die
                self.failed("sample", error)
            next_at += self.interval
            delay = next_at - loop.time()
            if delay < 0:   # fell behind (a slow probe): skip, do not burst
                next_at, delay = loop.time() + self.interval, self.interval
            await asyncio.sleep(delay)

    # --- reads -----------------------------------------------------------------------------
    def _query(self, start, end, bucket, scopes, targets):
        db = self._open()
        marks = ",".join("?" * len(scopes))
        rows = db.execute(
            "SELECT scope, (ts - ?) / ?, COUNT(*), AVG(active), MAX(active), MAX(capacity),"
            " AVG(CASE WHEN capacity > 0 THEN 1.0 * active / capacity END),"
            " MAX(CASE WHEN capacity > 0 THEN 1.0 * active / capacity END),"
            " AVG(input_lag_p99), MAX(input_lag_p99), AVG(frame_p99), MAX(frame_p99), MAX(queued), MIN(ready)"
            f" FROM samples WHERE ts >= ? AND ts < ? AND scope IN ({marks}) GROUP BY 1, 2",
            (start, bucket, start, end, *scopes)).fetchall()
        since = db.execute("SELECT MIN(ts) FROM samples").fetchone()[0]
        tmarks = ",".join("?" * len(targets))
        initial = dict(db.execute(
            f"SELECT target, state FROM events e WHERE target IN ({tmarks}) AND id = (SELECT MAX(id) FROM events"
            " WHERE target = e.target AND ts < ?)", (*targets, start)).fetchall())
        events = db.execute(
            f"SELECT ts, target, state, prev, detail FROM events WHERE ts >= ? AND ts < ? AND target IN ({tmarks})"
            " ORDER BY ts, id LIMIT ?", (start, end, *targets, MAX_EVENTS + 1)).fetchall()
        return rows, since, initial, events

    async def view(self, range_key, instance=None):
        if not self.enabled:
            return {"ok": True, "enabled": False, "state": "disabled"}
        span, bucket = RANGES[range_key]
        now = self.clock()
        end = int(math.floor(now / bucket) + 1) * bucket
        start = end - span
        count = span // bucket
        workers = [w.name for w in self.gateway.workers]
        names = [instance] if instance else workers
        scopes = names if instance else [ALL] + names
        targets = [f"voice:{instance}"] if instance else ["gateway"] + [f"voice:{n}" for n in names] + ["agent", "captions"]
        rows, since, initial, events = await self.call(self._query, start, end, bucket, scopes, targets)

        keys = ("samples", "active_avg", "active_max", "capacity", "load_avg", "load_max", "input_lag_ms_p99_avg",
                "input_lag_ms_p99_max", "frame_ms_p99_avg", "frame_ms_p99_max", "queued_max", "ready_min")
        series = {}
        for scope in scopes:
            entry = {"scope": "all"} if scope == ALL else {"scope": "instance", "instance": scope}
            entry.update({k: [0 if k == "samples" else None] * count for k in keys
                          if not (k == "queued_max" and scope != ALL) and not (k == "ready_min" and scope == ALL)})
            series[scope] = entry
        for (scope, index, n, a_avg, a_max, cap, l_avg, l_max, lag_avg, lag_max, f_avg, f_max, queued, ready) in rows:
            if not 0 <= index < count:
                continue
            s = series[scope]
            values = {"samples": n, "active_avg": rounded(a_avg), "active_max": a_max, "capacity": cap,
                      "load_avg": rounded(l_avg, 3), "load_max": rounded(l_max, 3),
                      "input_lag_ms_p99_avg": rounded(lag_avg), "input_lag_ms_p99_max": rounded(lag_max),
                      "frame_ms_p99_avg": rounded(f_avg), "frame_ms_p99_max": rounded(f_max),
                      "queued_max": queued, "ready_min": ready}
            for key, value in values.items():
                if key in s:
                    s[key][index] = value

        def event(row):
            ts, target, state, prev, detail = row
            with contextlib.suppress(TypeError, ValueError):
                detail = json.loads(detail) if detail else None
            return {"ts": round(ts, 3), "target": target, "state": state, "prev": prev, "detail": detail}

        return {"ok": True, "enabled": True, "range": range_key, "bucket_s": bucket, "interval_s": self.interval,
                "retention_s": self.retention, "now": round(now, 3), "from": start, "to": end,
                "times": [start + i * bucket for i in range(count)], "data_since": since,
                "series": [series[s] for s in scopes],
                "health": {"targets": targets, "initial": {t: initial.get(t) for t in targets},
                           "events": [event(r) for r in events[:MAX_EVENTS]], "truncated": len(events) > MAX_EVENTS}}


async def route(api, request, admin, response, error_cls):
    """GET /admin/metrics, called from AuthApi.admin_route after the admin check."""
    history = getattr(api.gateway, "history", None)
    range_key = request.query_one("range") or "24h"
    if range_key not in RANGES:
        raise error_cls("invalid_range", 400)
    instance = request.query_one("instance") or None
    if instance is not None and instance not in [w.name for w in api.gateway.workers]:
        raise error_cls("unknown_instance", 404)
    api.admin_audit_call(admin, request, "admin.metrics", instance, range=range_key)
    if history is None:
        return response(200, {"ok": True, "enabled": False, "state": "disabled"})
    try:
        return response(200, await history.view(range_key, instance))
    except Exception as failure:
        history.log("metrics_history", result="error", step="read", error=type(failure).__name__)
        raise error_cls("metrics_unavailable", 503)
