"""Multi-user authenticated WebSocket gateway for Duplex / FlexiSLM workers.

Self-contained: talks to workers only through WebSocket and the documented HTTP contract
(``GET /healthz`` -> 200 when ready; optional ``GET /status`` -> JSON with active/capacity).

Configuration (environment, see service.env.example):
  DUPLEX_AUTH_DB             SQLite account store (mode 0600; see auth_store.py, AUTH-DESIGN.md)
  DUPLEX_AUTH_SIGNING_KEY    HMAC key for access tokens (mode 0600; created if missing)
  DUPLEX_TOKEN_FILE          legacy shared token (mode 0600), exposed as user ``legacy``
  DUPLEX_LEGACY_TOKEN_ENABLED=0   one switch that turns the legacy shared token off
  DUPLEX_ADMIN_TOKEN_FILE    admin token for /metrics and /status (mode 0600)
  DUPLEX_ALLOWED_ORIGINS     browser origins allowed for WebSocket and /auth writes
  LIVECODE_SSO_ENABLED, LIVECODE_SSO_CALLBACK_URL, LIVECODE_SSO_TENANT_KEY   shared Feishu SSO (sso.py)
  DUPLEX_UPSTREAMS           ``url=capacity,url=capacity`` (or DUPLEX_UPSTREAM + DUPLEX_UPSTREAM_CAPACITY)
  DUPLEX_WORKERS_FILE        JSON list of {"name","url","capacity","status_url"} (overrides the above)
  DUPLEX_WORKER_STATUS=1     poll ``http://<worker>/status`` for workers without an explicit status_url
  DUPLEX_OPUS=0                disable Opus negotiation (models must implement the selected codec)
  DUPLEX_IDLE_TIMEOUT, DUPLEX_MAX_SESSION_SECONDS, DUPLEX_QUEUE_TIMEOUT, DUPLEX_QUEUE_MAX,
  DUPLEX_DEFAULT_MAX_SESSIONS, DUPLEX_LEGACY_MAX_SESSIONS, DUPLEX_LAG_DEPRIORITIZE_MS, ...
                             the runtime ones (global_settings.SPECS) are only defaults: a super admin can override
                             them under 管理 → 全局设置 (auth.db), effective for the next call without a restart
  DUPLEX_MONITOR, DUPLEX_MONITOR_KEEP_SECONDS, DUPLEX_MONITOR_MAX_SESSIONS, DUPLEX_MONITOR_MAX_ENTRIES,
  DUPLEX_MONITOR_MAX_BYTES   admin conversation monitor, text only and in memory (monitor.py)
  DUPLEX_MODEL_CONTRACT_FILE, DUPLEX_ASSISTANT_INSTRUCTIONS_FILE, DUPLEX_HOSTED_POLICY_FILE
                             the files the running model release and hosted image use, shown read-only in 设置 →
                             我的系统提示词 until the model reports its defaults itself (prompt_defaults.py)
  DUPLEX_METRICS_HISTORY=0, DUPLEX_METRICS_INTERVAL, DUPLEX_METRICS_DB, DUPLEX_METRICS_RETENTION_DAYS
                             trend history for the admin charts (GET /admin/metrics), sampled in-process into a
                             local SQLite file next to auth.db, 7 days (metrics_history.py); read once at start
  DUPLEX_RECORD_DIR          the model's --record-dir: session.start gets a record_id and the call's gateway.json
                             and trace.jsonl (per-hop delegation trace) land in its recording folder (call_log.py);
                             empty: off, session.start untouched

Codec negotiation (WebSocket subprotocol): a client offering ``livecode.opus.v1`` gets Opus when enabled:
every binary message is one raw 20 ms Opus packet (uplink 16 kHz mono, decoded to PCM16 16 kHz for the
model; the model encodes its downlink as 20 ms 48 kHz mono packets). The gateway never decodes audio. No subprotocol or
``livecode.pcm.v1`` is the original raw PCM path, byte for byte. Text messages always pass through untouched.

Tokens, query strings and request URLs are never logged.
"""
import asyncio
import contextlib
import datetime
import hashlib
import hmac
import http
import itertools
import json
import logging
import os
from pathlib import Path
import re
import secrets
import signal
import ssl
import time
from urllib.parse import parse_qs, urlsplit

from websockets.asyncio.client import connect
from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

from agent_bridge import AGENT_ERRORS, AGENT_PROTOCOL, AgentBridge, scrub_secrets
from auth_http import MODEL_ID, REALTIME_PATH, AuthApi, SniffingConnection, hosted_source_allowed, ws_credentials
from auth_store import LEGACY_ID, AuthError, AuthStore, memory_norm
from call_log import CallLog
from monitor import MODEL_KINDS, Monitor, client_kind
from hosted_client import HostedExecutors
import global_settings
from metrics_history import MetricsHistory
import prompt_defaults
from public_conversation import skip_public_completed_turn_delegate
import sso as sso_mod
from worker_registry import WorkerRegistry
from worker_transport import WorkerPool
from node_affinity import NodeAffinity
from voiceprint import FocusStream, TsAsr
from caption_asr import CaptionAsr, CaptionStream, MODEL as CAPTION_MODEL

OPUS_PROTOCOL, PCM_PROTOCOL = "livecode.opus.v1", "livecode.pcm.v1"
DURATION_BUCKETS = (10, 30, 60, 120, 300, 600, 1200, 1800, 3600)
LAG_BUCKETS = (50, 100, 200, 300, 500, 1000, 2000, 5000)
MESSAGES = {
    "busy": "All model workers are busy; please retry shortly.",
    "queue_timeout": "All model workers are still busy after waiting; please retry shortly.",
    "user_limit": "Concurrent session limit reached for this user; close another session first.",
    "idle_timeout": "Session closed: no audio received from the client for too long.",
    "max_duration": "Session closed: maximum session duration reached.",
    "revoked": "Session closed: the credential was revoked or the account disabled.",
    "daily_limit": "Daily usage limit reached for this account.",
    "admin_disconnect": "Session closed by an administrator.",
    "prompt_test_unavailable": "账号测试规则已更新或未加载，请刷新后重新试用。",
    "account_prompt_unavailable": "你的通话提示词这次没能加载，通话已结束。请重试，或在设置 → 通话提示词里恢复默认。",
    **AGENT_ERRORS,
    "upstream_unavailable": "Model worker unavailable; please retry shortly.",
}
CLOSE_CODES = {"busy": 1013, "queue_timeout": 1013, "upstream_unavailable": 1011,
               "prompt_test_unavailable": 1008, "account_prompt_unavailable": 1008,
               "user_limit": 1008, "revoked": 1008, "daily_limit": 1008, "admin_disconnect": 1008,
               "agent_offline": 1013, "agent_busy": 1013, "agent_forbidden": 1008, "idle_timeout": 1000, "max_duration": 1000}


def env_float(name, default):
    return float(os.environ.get(name, default))


def log_event(event, **fields):
    """One JSON access-log line on stdout (journal). Callers never pass tokens or URLs with queries."""
    record = {"ts": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds"),
              "event": event}
    record.update({k: v for k, v in fields.items() if v is not None})
    print(json.dumps(record, ensure_ascii=False, separators=(",", ":")), flush=True)


def token_digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def read_secret_file(path, label):
    path = Path(path)
    if path.stat().st_mode & 0o077:
        raise RuntimeError(f"{label} must have mode 0600")
    token = path.read_text().strip()
    if len(token) < 32:
        raise RuntimeError(f"{label} must contain at least 32 characters")
    return token


def file_signature(path):
    try:
        st = os.stat(path)
    except FileNotFoundError:
        return None
    return (st.st_ino, st.st_mtime_ns, st.st_size, st.st_mode)


def opus_available():
    """The model, not this CPU gateway, implements the negotiated wire codec."""
    return os.environ.get("DUPLEX_OPUS", "1") != "0"


async def http_get(url, timeout=2.0, limit=65536):
    """Minimal HTTP/1.1 GET for loopback probes; returns (status, body) or (None, b'')."""
    target = urlsplit(url)
    secure = target.scheme in ("https", "wss")
    port = target.port or (443 if secure else 80)
    path = (target.path or "/") + (f"?{target.query}" if target.query else "")
    try:
        reader, writer = await asyncio.wait_for(
            asyncio.open_connection(target.hostname, port, ssl=secure or None), timeout)
        try:
            writer.write(f"GET {path} HTTP/1.1\r\nHost: {target.hostname}\r\nConnection: close\r\n\r\n".encode())
            await writer.drain()
            data = await asyncio.wait_for(reader.read(limit), timeout)
        finally:
            writer.close()
            with contextlib.suppress(Exception):
                await writer.wait_closed()
    except (OSError, asyncio.TimeoutError, ssl.SSLError):
        return None, b""
    head, _, body = data.partition(b"\r\n\r\n")
    parts = head.split(b" ", 2)
    if len(parts) < 2 or not parts[0].startswith(b"HTTP/") or not parts[1].isdigit():
        return None, b""
    return int(parts[1]), body


def parse_worker_status(data):
    """Accept common field names from a worker /status JSON document."""
    def first(*keys):
        for key in keys:
            value = data.get(key)
            if isinstance(value, list):
                return len(value)
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                return int(value)
        return None
    model, line = data.get("checkpoint"), data.get("talker_line")
    return {"active": first("active_sessions", "active", "sessions"),
            "capacity": first("capacity", "max_sessions", "slots"),
            "model": model if isinstance(model, str) else None,
            "line": line if line in TTS_LINES else None,
            "frame_ms_p99": p99(data.get("frame_ms_p99")), "input_lag_ms_p99": p99(data.get("input_lag_ms_p99")),
            **prompt_defaults.parse_status(data)}


def p99(value):
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) and value >= 0 else None


# session.start fields only the gateway sets (from the account's saved rule), never a client
ACCOUNT_PROMPT_FIELDS = ("account_instructions", "account_qa_system", "account_delegation_system")
TTS_LINES = ("standard", "paraling")   # voice chains a user picks in settings (?tts= on the WebSocket URL)


def worker_line(worker):
    return worker.reported_line or "standard"


def requested_line(client):
    """The ?tts= of the client's WebSocket URL; anything unknown is no preference."""
    request = getattr(client, "request", None)
    values = parse_qs(urlsplit(getattr(request, "path", "") or "").query).get("tts", [])
    return values[0] if len(values) == 1 and values[0] in TTS_LINES else None


class Worker:
    def __init__(self, name, url, capacity, status_url=None, kind="workspace"):
        self.kind = kind
        self.name, self.url, self.capacity, self.status_url = name, url, int(capacity), status_url
        target = urlsplit(url)
        scheme = "https" if target.scheme == "wss" else "http"
        self.health_url = f"{scheme}://{target.netloc}/healthz"
        self.active = 0
        self.ready, self.ready_at = None, 0.0
        self.health_status = None
        self.health_checked = False
        self.reported_active = self.reported_capacity = self.reported_model = None
        self.reported_line = None   # the worker's TTS chain from /status talker_line (None: standard)
        # /status prompt fields (prompt_defaults.parse_status): account prompt modes it accepts, its default text
        self.reported_prompt_modes = self.reported_prompt_defaults = None
        self.reported_instructions_sha256 = self.reported_qa_assistant_prompt = None
        self.reported_frame_p99 = self.reported_input_lag_p99 = None   # /status p99 (metrics_history.py)
        self.reported_at = 0.0
        self.sessions_total = 0

    def reported_fresh(self, max_age):
        return time.monotonic() - self.reported_at <= max_age

    def effective_capacity(self, max_age):
        if self.reported_capacity is not None and self.reported_fresh(max_age):
            return min(self.capacity, self.reported_capacity)
        return self.capacity

    def load(self, max_age):
        if self.reported_active is not None and self.reported_fresh(max_age):
            return max(self.active, self.reported_active)
        return self.active


def parse_workers():
    if os.environ.get("DUPLEX_REGISTRY_TOKEN_FILE") and not any(
            os.environ.get(key) for key in ("DUPLEX_WORKERS_FILE", "DUPLEX_UPSTREAMS", "DUPLEX_UPSTREAM")):
        return []
    if os.environ.get("DUPLEX_WORKERS_FILE"):
        items = json.loads(Path(os.environ["DUPLEX_WORKERS_FILE"]).read_text())
        workers = [Worker(i.get("name") or urlsplit(i["url"]).netloc, i["url"], i.get("capacity", 1),
                          i.get("status_url"), i.get("kind", "workspace")) for i in items]
    else:
        spec = os.environ.get("DUPLEX_UPSTREAMS") or "{}={}".format(
            os.environ["DUPLEX_UPSTREAM"], os.environ.get("DUPLEX_UPSTREAM_CAPACITY", "1"))
        workers = []
        for entry in filter(None, (e.strip() for e in spec.split(","))):
            url, _, capacity = entry.rpartition("=") if "=" in entry.split("://", 1)[-1] else (entry, "", "1")
            workers.append(Worker(urlsplit(url).netloc, url, capacity or 1))
    if os.environ.get("DUPLEX_WORKER_STATUS") == "1":
        for worker in workers:
            worker.status_url = worker.status_url or worker.health_url.rsplit("/", 1)[0] + "/status"
    names = [w.name for w in workers]
    if not workers or len(set(names)) != len(names) or any(w.capacity < 1 or w.kind not in ("workspace", "service") for w in workers):
        raise RuntimeError("Invalid worker configuration")
    for worker in workers:
        worker.name = re.sub(r"[^A-Za-z0-9._:-]", "_", worker.name)
    return workers


class AdminToken:
    """Admin token file for /metrics and /status; re-read when the file changes."""

    def __init__(self, path):
        self.path, self.digest, self.signature = (Path(path) if path else None), None, None
        self.reload()

    def reload(self):
        if not self.path:
            return
        signature = file_signature(self.path)
        if signature == self.signature:
            return
        self.digest = token_digest(read_secret_file(self.path, "Admin token file")) if signature else None
        self.signature = signature

    def matches(self, token):
        return self.digest is not None and hmac.compare_digest(self.digest.encode(), token_digest(token).encode())


class Session:
    __slots__ = ("id", "user", "credential", "daily_limit", "used_before", "worker", "remote", "started",
                 "last_client", "bytes_in", "bytes_out", "stats", "stop_reason", "stop_event", "ready_ms",
                 "codec", "held", "queued_at", "link", "mode", "upstream", "start_text", "reconnecting",
                 "lead_in_upstream", "lead_in_s",
                 "client", "monitor", "record_id", "model", "focus", "captions", "prompt_test_sha256", "tts_requested",
                 "account_prompt", "trace", "agent_style", "kind", "fresh_conversation")

    def __init__(self, sid, user, credential, remote):
        self.id, self.user, self.credential, self.remote = sid, user["id"], credential, remote
        self.daily_limit, self.used_before = user["daily_seconds"], 0.0
        self.worker = None
        self.kind = "workspace"
        self.fresh_conversation = False
        self.started = self.last_client = time.monotonic()
        self.bytes_in = self.bytes_out = 0
        self.stats, self.stop_reason, self.ready_ms = {}, None, None
        self.stop_event = asyncio.Event()
        self.codec = "pcm"
        self.held, self.queued_at = [], None
        self.link = None  # agent_bridge.SessionLink when a computer is attached
        self.mode = None  # from session.start
        self.upstream, self.start_text, self.reconnecting = None, None, False
        self.lead_in_upstream, self.lead_in_s = None, 0.0
        self.client, self.monitor = "pi", None  # web | app | pi; monitor.Transcript while admitted
        self.record_id = None  # call_log.py: set on session.start while recording is on
        self.model = None  # the checkpoint named in session.ready
        self.focus = None  # voiceprint.FocusStream: captions of the voiceprint picked in session.start
        self.captions = None
        self.prompt_test_sha256 = None  # the rule hash the model must echo (prompt lab trial or the account's own)
        self.account_prompt = False  # True: that rule is the account's 「用于我的所有通话」 system prompt
        self.tts_requested = None  # the TTS chain picked in the user's settings (?tts=), None: standard
        self.trace = None  # call_log.CallTrace: this call's trace.jsonl while recording is on
        self.agent_style = None  # the account's 「服务端 Agent 提示词」 for a hosted agent (agent_bridge.attach)

    def stop(self, reason):
        if self.stop_reason is None:
            self.stop_reason = reason
        self.stop_event.set()


class Metrics:
    def __init__(self):
        self.counters = {}
        self.duration = [0] * (len(DURATION_BUCKETS) + 1)
        self.duration_sum = 0.0
        self.lag = [0] * (len(LAG_BUCKETS) + 1)
        self.lag_sum = 0.0

    def inc(self, name, labels=(), value=1):
        key = (name, tuple(labels))
        self.counters[key] = self.counters.get(key, 0) + value

    @staticmethod
    def observe(buckets, counts, value):
        for i, bound in enumerate(buckets):
            if value <= bound:
                counts[i] += 1
                return
        counts[-1] += 1

    def observe_duration(self, seconds):
        self.observe(DURATION_BUCKETS, self.duration, seconds)
        self.duration_sum += seconds

    def observe_lag(self, ms):
        self.observe(LAG_BUCKETS, self.lag, ms)
        self.lag_sum += ms


def fmt_labels(labels):
    if not labels:
        return ""
    return "{" + ",".join(f'{k}="{v}"' for k, v in labels) + "}"


def runtime_setting(key, doc):
    """A Gateway attribute read from 全局设置 at use time (global_settings.py; env / default until someone saves)."""
    return property(lambda self: self.settings.get(key), doc=doc)


class Gateway:
    idle_timeout = runtime_setting("idle_timeout", "DUPLEX_IDLE_TIMEOUT; each call keeps the value it started with")
    max_duration = runtime_setting("max_session_seconds", "DUPLEX_MAX_SESSION_SECONDS; per call, as above")
    queue_timeout = runtime_setting("queue_timeout", "DUPLEX_QUEUE_TIMEOUT")
    queue_max = runtime_setting("queue_max", "DUPLEX_QUEUE_MAX")
    lag_limit = runtime_setting("lag_deprioritize_ms", "DUPLEX_LAG_DEPRIORITIZE_MS")
    upstream_retry = runtime_setting("upstream_retry_seconds", "DUPLEX_UPSTREAM_RETRY_SECONDS")
    # After the user's last call with their 服务端 DSH ends, the workspace is reclaimed after this many seconds
    # without a model request (instead of the supervisor's 30 min), so a closed page frees its place. 0: off.
    hosted_idle_after_call = runtime_setting("hosted_idle_after_call", "DUPLEX_HOSTED_IDLE_AFTER_CALL")

    @property
    def lead_in(self):
        """Silence handed to the model at once, before the caller is told the call is ready: a user who speaks
        within the first second and then goes quiet otherwise may never get an answer (RELEASE-20261120.md).
        Sent as one burst, so the caller's own audio is not delayed. 0 turns it off (DUPLEX_LEAD_IN_SECONDS)."""
        size = 640 * int(max(0.0, self.settings.get("lead_in_seconds")) * 50)
        if len(self._lead_in) != size:
            self._lead_in = bytes(size)
        return self._lead_in

    def __init__(self, store, workers, admin=None, sso=None):
        self.store, self.workers, self.admin = store, workers, admin or AdminToken(None)
        self.transport = WorkerPool()
        self.settings = global_settings.Settings(store, log=log_event)  # 管理 → 全局设置
        self._lead_in = b""
        self.store_check = env_float("DUPLEX_STORE_CHECK_SECONDS", "2")
        self.health_ttl = env_float("DUPLEX_HEALTH_CACHE_SECONDS", "1")
        self.status_interval = env_float("DUPLEX_STATUS_INTERVAL", "2")
        self.status_max_age = 3 * self.status_interval
        self.prompt_tests_enabled = os.environ.get("DUPLEX_ACCOUNT_PROMPT_TEST") == "1"
        self.prompt_defaults = prompt_defaults.PromptDefaults()
        self.opus_enabled = opus_available()
        self.sessions, self.user_active = {}, {}
        self.queue = []  # FIFO of waiting Session objects
        self.wakeup = asyncio.Event()
        self.metrics = Metrics()
        self.ids = itertools.count(1)
        self.started = time.time()
        self.api = AuthApi(self, store, sso or sso_mod.Sso(enabled=False), log_event)
        self.agents = AgentBridge(self, log_event)
        self.hosted = HostedExecutors(self)
        self.monitor = Monitor()
        self.calls = CallLog()
        self.tsasr = TsAsr()
        self.caption_asr = CaptionAsr()
        db_path = getattr(store, "db_path", None)   # 管理后台趋势图: metrics.sqlite next to auth.db
        self.history = MetricsHistory(self, Path(db_path).parent / "metrics.sqlite" if db_path else None, log=log_event)
        registry_file = os.environ.get("DUPLEX_REGISTRY_TOKEN_FILE")
        self.registry = WorkerRegistry(self, Worker, read_secret_file(registry_file, "Registry token"),
            os.environ.get("DUPLEX_REGISTRY_NETWORKS", ""),
            float(os.environ.get("DUPLEX_REGISTRY_TTL_SECONDS", "30"))) if registry_file else None
        self.affinity = NodeAffinity(self) if self.registry else None

    # --- workers -------------------------------------------------------------------------
    async def probe(self, worker, force=False):
        if self.registry and not self.registry.eligible(worker):
            worker.ready = False
            return False
        now = time.monotonic()
        if not force and worker.ready is not None and now - worker.ready_at < self.health_ttl:
            return worker.ready
        status, _ = await http_get(worker.health_url)
        worker.health_status = status
        worker.health_checked = True
        was, worker.ready, worker.ready_at = worker.ready, status == 200, time.monotonic()
        if worker.ready and not was:
            await self.notify()
        return worker.ready

    async def any_ready(self):
        return any(await asyncio.gather(*(self.probe(w) for w in self.workers)))

    async def poll_status(self):
        while True:
            for worker in self.workers:
                if worker.status_url:
                    status, body = await http_get(worker.status_url)
                    if status == 200:
                        with contextlib.suppress(ValueError, AttributeError):
                            parsed = parse_worker_status(json.loads(body))
                            worker.reported_active = parsed["active"]
                            worker.reported_capacity = parsed["capacity"]
                            worker.reported_model = parsed["model"]
                            worker.reported_line = parsed["line"]
                            worker.reported_frame_p99 = parsed["frame_ms_p99"]
                            worker.reported_input_lag_p99 = parsed["input_lag_ms_p99"]
                            worker.reported_prompt_modes = parsed["prompt_modes"]
                            worker.reported_prompt_defaults = parsed["prompt_defaults"]
                            worker.reported_instructions_sha256 = parsed["instructions_sha256"]
                            worker.reported_qa_assistant_prompt = parsed["qa_assistant_prompt"]
                            worker.reported_at = time.monotonic()
            await self.notify()
            await asyncio.sleep(self.status_interval)

    def worker_lag(self, worker):
        lags = [s.stats.get("input_lag_ms", 0) for s in self.sessions.values() if s.worker is worker]
        return max(lags, default=0)

    def pick(self, line=None, kind="workspace", user_id=None):
        """A free worker, those on the requested TTS chain first; another chain only when none of them is free."""
        candidates = [w for w in self.workers if w.kind == kind and w.ready
                      and (not self.registry or self.registry.eligible(w))
                      and w.load(self.status_max_age) < w.effective_capacity(self.status_max_age)]
        affinity = getattr(self, 'affinity', None)
        bound = affinity.worker(user_id, kind) if affinity and user_id else None
        if bound is not None:
            candidates = [w for w in candidates if w is bound]
        if not candidates:
            return None
        wanted = line or "standard"
        candidates = [w for w in candidates if worker_line(w) == wanted] or candidates
        best = min(candidates, key=lambda w: (self.worker_lag(w) > self.lag_limit,
                                              w.load(self.status_max_age) / w.effective_capacity(self.status_max_age),
                                              self.workers.index(w)))
        best.active += 1
        return best

    def notify_now(self):
        self.wakeup.set()
        self.wakeup = asyncio.Event()

    async def notify(self):
        self.notify_now()

    async def wait_in_queue(self, session, client):
        """FIFO wait for a slot; pushes {"type":"queue","position":n} whenever the position changes."""
        if self.queue_timeout <= 0 or len(self.queue) >= self.queue_max:
            return None, "busy"
        self.queue.append(session)
        session.queued_at = time.monotonic()
        deadline, shown = session.queued_at + self.queue_timeout, None
        try:
            while True:
                wakeup = self.wakeup  # taken before checking, so no notification is lost
                position = [s for s in self.queue if s.kind == session.kind].index(session) + 1
                if position == 1:
                    if any(w.ready is False for w in self.workers):
                        await self.any_ready()
                    worker = self.pick(session.tts_requested, session.kind, session.user)
                    if worker:
                        return worker, None
                if position != shown:
                    shown = position
                    try:
                        await client.send(json.dumps({"type": "queue", "position": position}))
                    except ConnectionClosed:
                        return None, "client_gone"
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return None, "queue_timeout"
                with contextlib.suppress(asyncio.TimeoutError):
                    await asyncio.wait_for(wakeup.wait(), min(remaining, 1.0))
        finally:
            self.queue.remove(session)
            self.notify_now()  # positions behind us changed

    async def drain_while_queued(self, client, session):
        """Keep text (session.start etc.) for the worker; drop audio that would be stale on admission."""
        async for message in client:
            if isinstance(message, str) and len(session.held) < 32:
                session.held.append(message)
            session.bytes_in += len(message)

    def select_subprotocol(self, connection, offered):
        if getattr(connection, "gateway_kind", None) == "agent":
            return AGENT_PROTOCOL if AGENT_PROTOCOL in offered else None
        if OPUS_PROTOCOL in offered and self.opus_enabled:
            return OPUS_PROTOCOL
        if PCM_PROTOCOL in offered:
            return PCM_PROTOCOL
        return None

    # --- sessions ------------------------------------------------------------------------
    def revoke_stale(self):
        for session in list(self.sessions.values()):
            if not self.store.credential_valid(session.user, session.credential):
                session.stop("revoked")
        if self.agents.online:
            asyncio.get_running_loop().create_task(self.agents.revoke(self.store))

    async def refuse(self, client, session, reason):
        self.metrics.inc("refusals", (("reason", reason),))
        log_event("session_refused", sid=session.id, user=session.user, reason=reason, remote=session.remote,
                  worker=session.worker.name if session.worker else None)
        await self.send_error(client, reason)

    async def send_error(self, client, reason):
        with contextlib.suppress(ConnectionClosed, OSError):
            await client.send(json.dumps({"type": "error", "code": reason, "message": MESSAGES[reason]}))
        with contextlib.suppress(ConnectionClosed, OSError):
            await client.close(code=CLOSE_CODES[reason], reason=reason)

    async def handle(self, client):
        if getattr(client, "gateway_kind", None) == "agent":
            if self.affinity and any(getattr(w, 'harness', False) for w in self.workers):
                return await self.forward_node_agent(client)
            return await self.agents.serve(client)
        user = client.gateway_user
        session = Session(next(self.ids), user, client.gateway_credential, client.gateway_remote)
        session.client = getattr(client, "gateway_client", "pi")
        uid = user["id"]
        if user["max_sessions"] and self.user_active.get(uid, 0) >= user["max_sessions"]:
            await self.refuse(client, session, "user_limit")
            return
        if session.daily_limit:
            session.used_before = self.store.used_seconds(uid)
            if session.used_before >= session.daily_limit:
                await self.refuse(client, session, "daily_limit")
                return
        self.user_active[uid] = self.user_active.get(uid, 0) + 1
        try:
            session.tts_requested = requested_line(client)
            request = getattr(client, "request", None)
            query = parse_qs(urlsplit(getattr(request, "path", "") or "").query)
            if query.get("call") == ["service"]:
                session.kind = "service"
            if self.affinity and any(getattr(w, 'harness', False) for w in self.workers):
                try:
                    await self.affinity.ensure(uid, session.kind)
                except AuthError:
                    await self.refuse(client, session, 'upstream_unavailable')
                    return
            worker, reason = self.pick(session.tts_requested, session.kind, uid), "busy"
            if worker is None:
                waiter = asyncio.create_task(self.wait_in_queue(session, client))
                reader = asyncio.create_task(self.drain_while_queued(client, session))
                await asyncio.wait([waiter, reader], return_when=asyncio.FIRST_COMPLETED)
                reader.cancel()  # cancelling recv() loses no data
                with contextlib.suppress(asyncio.CancelledError, ConnectionClosed):
                    await reader
                if not waiter.done():
                    waiter.cancel()
                    with contextlib.suppress(asyncio.CancelledError):
                        await waiter
                    self.metrics.inc("refusals", (("reason", "client_gone"),))
                    return
                worker, reason = waiter.result()
                if worker is not None and client.state.name != "OPEN":
                    worker.active -= 1
                    self.notify_now()
                    worker, reason = None, "client_gone"
            if worker is None:
                if reason == "client_gone":
                    self.metrics.inc("refusals", (("reason", "client_gone"),))
                    return
                await self.refuse(client, session, reason)
                return
            session.worker = worker
            try:
                await self.run(client, session)
            finally:
                worker.active -= 1
                await self.notify()
        finally:
            self.user_active[uid] -= 1
            if not self.user_active[uid]:
                del self.user_active[uid]

    async def forward_node_agent(self, client):
        user = client.gateway_user
        try:
            grant = await self.affinity.ensure(user['id'], fresh=True)
            upstream = await self.transport.connect(grant['worker'], AGENT_PROTOCOL, token=grant['token'])
        except (AuthError, OSError, ConnectionClosed):
            await client.close(1013, 'harness_unavailable')
            return
        async def relay(source, target):
            async for message in source:
                await target.send(message)
        async def revoke():
            deadline = time.monotonic() + 120
            while time.monotonic() < deadline and self.store.credential_valid(user['id'], client.gateway_credential):
                await asyncio.sleep(self.store_check)
        tasks = [asyncio.create_task(relay(client, upstream)), asyncio.create_task(relay(upstream, client)),
                 asyncio.create_task(revoke())]
        try:
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            await upstream.close()
            await client.close()

    async def run(self, client, session):
        worker = session.worker
        try:
            if client.subprotocol == OPUS_PROTOCOL:
                session.codec = "opus"
            if getattr(worker, 'harness', False):
                grant = await self.affinity.ensure(session.user, session.kind, fresh=True)
                upstream = await self.transport.connect(worker, client.subprotocol, token=grant['token'])
            else:
                upstream = await self.connect_upstream(worker, time.monotonic() + self.upstream_retry, client.subprotocol)
        except (OSError, asyncio.TimeoutError, ConnectionClosed, Exception):
            worker.ready, worker.ready_at = False, time.monotonic()
            await self.refuse(client, session, "upstream_unavailable")
            return
        session.upstream = upstream
        # Time spent queued or connecting does not count towards idle / duration limits.
        session.started = session.last_client = time.monotonic()
        self.sessions[session.id] = session
        session.monitor = self.monitor.open(session, session.client)
        worker.sessions_total += 1
        if session.tts_requested is not None:   # which chain this call really got (another one when it was full)
            with contextlib.suppress(ConnectionClosed):
                await client.send(json.dumps({"type": "tts.line", "requested": session.tts_requested,
                                              "line": worker_line(worker)}))
        held, session.held = session.held, []
        for message in held:  # e.g. session.start sent while queued
            message = await self.route_client_text(session, client, upstream, message)
            if message is None:
                continue
            try:
                await upstream.send(message)
            except ConnectionClosed:  # refused or closed: the relay decides (retry or end)
                if message != session.start_text:
                    session.held.append(message)
        self.metrics.inc("sessions", (("user", session.user), ("worker", worker.name)))
        self.metrics.inc("sessions_by_codec", (("codec", session.codec),))
        log_event("session_start", sid=session.id, call_uid=session.record_id, user=session.user, worker=worker.name,
                  remote=session.remote, codec=session.codec, tts=session.tts_requested, tts_line=worker_line(worker))
        tasks = [asyncio.create_task(self.client_to_upstream(client, session)),
                 asyncio.create_task(self.upstream_to_client(client, session)),
                 asyncio.create_task(session.stop_event.wait()),
                 asyncio.create_task(self.watchdog(session))]
        try:
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            del self.sessions[session.id]
            if session.focus is not None:
                with contextlib.suppress(Exception):
                    await session.focus.close()
            if session.captions is not None:
                await session.captions.close()
            agent = session.link is not None
            hosted = self.hosted_link(session)
            if session.link is not None:
                with contextlib.suppress(Exception):
                    await self.agents.detach(session.link)
                session.link = None
            if hosted and self.hosted_idle_after_call and not any(
                    s.user == session.user for s in self.sessions.values()):
                asyncio.get_running_loop().create_task(self.hosted_idle(session.user, self.hosted_idle_after_call))
            reason = session.stop_reason or "closed"
            transcript = session.monitor
            self.watch(session, self.monitor.close, session.monitor, reason)
            session.monitor = None
            if reason in MESSAGES:
                await self.send_error(client, reason)
            else:
                with contextlib.suppress(Exception):
                    await client.close()
            with contextlib.suppress(Exception):
                await session.upstream.close()
            duration = time.monotonic() - session.started
            if session.record_id is not None:
                await self.write_call_log(session, transcript, reason, duration, agent)
            if transcript is not None:
                self.save_history(session, transcript, duration)
            with contextlib.suppress(Exception):
                self.store.add_usage(session.user, duration)
            self.metrics.observe_duration(duration)
            self.metrics.inc("closes", (("reason", reason),))
            for direction, count in (("in", session.bytes_in), ("out", session.bytes_out)):
                self.metrics.inc("bytes", (("direction", direction), ("user", session.user)), count)
            log_event("session_end", sid=session.id, call_uid=session.record_id, user=session.user, worker=worker.name, remote=session.remote,
                      codec=session.codec, reason=reason, duration_s=round(duration, 3), bytes_in=session.bytes_in,
                      bytes_out=session.bytes_out, ready_ms=session.ready_ms,
                      input_lag_ms=session.stats.get("input_lag_ms"), record_id=session.record_id,
                      model=session.model)

    def hosted_link(self, session):
        """Whether this call is attached to the account's 服务端 DSH workspace (not one of its own computers)."""
        link = getattr(session, "link", None)
        agent = getattr(link, "agent", None)
        if agent is None:
            return False
        return self.agents.seen.get((session.user, agent.agent_id), {}).get("kind") == "server"

    async def hosted_idle(self, user_id, seconds):
        """Tell the supervisor how soon an unused workspace may go; an older supervisor without the hint is fine."""
        hosted = getattr(self, "hosted", None)
        if hosted is None or not hosted.enabled:
            return
        try:
            await hosted.request("idle", user_id, {"seconds": seconds})
            log_event("hosted_idle_hint", user=user_id, seconds=seconds)
        except Exception as error:
            log_event("hosted_idle_hint", user=user_id, seconds=seconds, result="error", error=type(error).__name__)

    def save_history(self, session, transcript, duration):
        """The user's own history (auth_store conversations, HISTORY-20261117.md); never fails the call."""
        try:
            conversation_id = session.record_id or f"h-{secrets.token_hex(8)}"
            saved = self.store.add_conversation(conversation_id, session.user, session.mode, session.client,
                                                time.time() - duration, duration,
                                                [entry for entry, _ in transcript.entries])
            if saved:
                self.metrics.inc("history_saved")
        except Exception as error:
            self.metrics.inc("history_errors")
            log_event("history_error", sid=session.id, record_id=session.record_id, error=type(error).__name__)

    async def write_call_log(self, session, transcript, reason, duration, agent):
        """gateway.json next to the model's recording of this call (call_log.py); never fails the call."""
        try:
            started_at = time.time() - (time.monotonic() - session.started)
            if session.trace is not None:
                session.trace.write("gateway", "model", "session.end", {
                    "reason": reason, "duration_s": round(duration, 3), "agent": agent,
                    "bytes_in": session.bytes_in, "bytes_out": session.bytes_out})
            line = worker_line(session.worker) if session.worker is not None else None
            doc = CallLog.document(session, transcript, reason, duration, started_at, agent, tts_line=line)
            # The trace's writer thread: gateway.json lands after the call's last trace line.
            await asyncio.get_running_loop().run_in_executor(self.calls.executor, self.calls.write,
                                                             session.record_id, doc)
        except Exception as error:
            self.metrics.inc("call_log_errors")
            log_event("call_log_error", sid=session.id, record_id=session.record_id, error=type(error).__name__)

    async def client_to_upstream(self, client, session):
        try:
            async for message in client:
                session.last_client = time.monotonic()
                session.bytes_in += len(message)
                if isinstance(message, str):
                    message = await self.route_client_text(session, client, session.upstream, message)
                    if message is None:
                        continue
                if session.focus is not None and isinstance(message, bytes):
                    session.focus.feed(message)
                if session.captions is not None and isinstance(message, bytes):
                    session.captions.feed(message)
                if session.reconnecting:  # the model has not taken the session yet
                    if isinstance(message, str) and message != session.start_text and len(session.held) < 32:
                        session.held.append(message)
                    continue
                try:
                    await session.upstream.send(message)
                except ConnectionClosed:  # the relay retries a refusal or ends the session
                    if isinstance(message, str) and message != session.start_text and len(session.held) < 32:
                        session.held.append(message)
        except ConnectionClosed:
            pass
        session.stop_reason = session.stop_reason or "client_closed"

    @staticmethod
    def is_busy_refusal(message):
        if not isinstance(message, str) or "another session" not in message:
            return False
        with contextlib.suppress(ValueError):
            frame = json.loads(message)
            return isinstance(frame, dict) and frame.get("type") == "error"
        return False

    async def connect_upstream(self, worker, deadline, protocol=None):
        """Connect, retrying a refused or failed handshake with backoff until the deadline."""
        if getattr(worker, 'transport', None) == 'mux':
            return await self.transport.connect(worker, protocol)
        delay = 0.05
        while True:
            try:
                # Loopback hop: permessage-deflate would only burn CPU on PCM.
                upstream = await connect(worker.url, max_size=2**22, open_timeout=10, compression=None,
                                         subprotocols=[protocol] if protocol else None)
                if protocol == OPUS_PROTOCOL and upstream.subprotocol != OPUS_PROTOCOL:
                    await upstream.close()
                    raise RuntimeError("worker_opus_unavailable")
                return upstream
            except Exception:
                if time.monotonic() + delay > deadline:
                    raise
                self.metrics.inc("upstream_retries", (("reason", "connect"),))
                await asyncio.sleep(delay)
                delay = min(delay * 2, 0.8)

    async def retry_busy_upstream(self, session):
        if getattr(session.worker, 'harness', False):
            return False
        """The model still holds the previous session: reconnect with backoff, resend session.start.

        Returns False when the slot did not free up within DUPLEX_UPSTREAM_RETRY_SECONDS."""
        session.reconnecting = True
        self.metrics.inc("refusals", (("reason", "upstream_busy"),))
        log_event("upstream_busy", sid=session.id, user=session.user, worker=session.worker.name, action="retry")
        with contextlib.suppress(Exception):
            await session.upstream.close()
        deadline, delay = time.monotonic() + self.upstream_retry, 0.05
        while time.monotonic() + delay <= deadline:
            await asyncio.sleep(delay)
            delay = min(delay * 2, 0.8)
            self.metrics.inc("upstream_retries", (("reason", "busy"),))
            try:
                upstream = await self.connect_upstream(session.worker, time.monotonic(), OPUS_PROTOCOL if session.codec == "opus" else PCM_PROTOCOL)
            except Exception:
                continue
            try:  # the model refuses right after the handshake, before reading anything
                first = await asyncio.wait_for(upstream.recv(), 0.2)
            except asyncio.TimeoutError:
                first = None
            except ConnectionClosed:
                continue
            if self.is_busy_refusal(first):
                with contextlib.suppress(Exception):
                    await upstream.close()
                continue
            session.upstream = upstream
            if session.link is not None:
                session.link.upstream = upstream
            try:
                if session.start_text is not None:
                    await upstream.send(session.start_text)
                for message in session.held:
                    await upstream.send(message)
            except ConnectionClosed:
                continue
            session.held = []
            session.reconnecting = False
            log_event("upstream_busy", sid=session.id, user=session.user, worker=session.worker.name,
                      action="recovered")
            return True
        session.reconnecting = False
        return False

    async def upstream_to_client(self, client, session):
        while True:
            busy = await self.relay_upstream(client, session)
            if not busy:
                break
            if not await self.retry_busy_upstream(session):
                session.stop("busy")  # never forward the model's raw refusal
                return
        session.stop_reason = session.stop_reason or "upstream_closed"

    async def relay_upstream(self, client, session):
        """Relay one upstream connection; True when it was the model's single-session refusal."""
        upstream = session.upstream
        try:
            async for message in upstream:
                if getattr(session.worker, 'harness', False):
                    if isinstance(message, str):
                        self.inspect(message, session)
                    session.bytes_out += len(message)
                    await client.send(message)
                    continue
                if getattr(session, "captions", None) is not None and session.captions.live and isinstance(message, str):
                    with contextlib.suppress(ValueError):
                        if json.loads(message).get("type") == "user.text":
                            continue  # one caption source per call; original model audio/control unchanged
                if session.ready_ms is None and self.is_busy_refusal(message):
                    return True
                kind = None
                if isinstance(message, str):
                    if len(message) < 4096 or (getattr(session, "prompt_test_sha256", None) and session.ready_ms is None):
                        kind = self.inspect(message, session)
                    elif session.monitor is not None and ('"reply.done"' in message[:80] or '"user.text"' in message[:80]):
                        kind = self.inspect(message, session)  # a long reply / utterance: only the monitor wants it
                if (kind == "session.ready" and session.codec != "opus" and getattr(self, "lead_in", b"")
                        and session.lead_in_upstream is not upstream):
                    session.lead_in_upstream = upstream  # once per model connection, a retried one included
                    try:
                        await upstream.send(self.lead_in)
                    except ConnectionClosed:
                        pass
                    session.lead_in_s = len(self.lead_in) / 32000
                    if session.trace is not None:
                        session.trace.write("gateway", "model", "lead_in", {"silence_s": session.lead_in_s})
                if kind == "prompt_test_mismatch":
                    session.stop("account_prompt_unavailable" if getattr(session, "account_prompt", False)
                                 else "prompt_test_unavailable")
                    return False
                if isinstance(message, str) and '"tool_call"' in message:
                    with contextlib.suppress(ValueError):
                        frame = json.loads(message)
                        if isinstance(frame, dict) and frame.get("type") == "tool_call":
                            if frame.get("name") == "memory" and session.fresh_conversation:
                                continue
                            if skip_public_completed_turn_delegate(session, frame):
                                self.trace_tool_call(session, dict(frame), forwarded_to_agent=False)
                                log_event("public_completed_turn_delegate_skipped", sid=session.id)
                                continue
                            received = dict(frame) if session.trace is not None else None
                            if session.monitor is not None:
                                self.watch(session, session.monitor.tool_call, frame)
                            if session.link is not None:
                                link = session.link
                                link.trace_received = received  # to_agent traces it first, with its call ids
                                try:
                                    accepted = await self.agents.from_model(link, frame)
                                finally:
                                    received, link.trace_received = link.trace_received, None
                                self.trace_tool_call(session, received, forwarded_to_agent=False)
                                if accepted is False:
                                    continue
                                if isinstance(accepted, dict):
                                    message = json.dumps(accepted, ensure_ascii=False)
                            else:
                                self.trace_tool_call(session, received)
                            if frame.get("name") == "memory" and session.kind != "service":
                                self.apply_memory_call(session, frame)
                if session.link is not None and session.link.voice_gate and (
                        isinstance(message, bytes) or kind in ("reply.started", "reply.text", "reply.done")):
                    continue
                if isinstance(message, bytes) and session.link is not None:
                    session.link.voice_at = time.monotonic()
                session.bytes_out += len(message)
                await client.send(message)
        except ConnectionClosed:
            pass
        return False

    async def route_client_text(self, session, client, upstream, message):
        """Phone text: attach the agent on session.start, keep agent control messages away from the model."""
        if getattr(session.worker, 'harness', False):
            # Account filtering, conversation state and tools belong to the granted node harness.
            if message.lstrip().startswith('{'):
                with contextlib.suppress(ValueError, AttributeError):
                    frame = json.loads(message)
                    if frame.get('type') == 'session.start':
                        session.mode = frame.get('mode', 'qa')
            return message
        if not message.lstrip().startswith("{"):
            return message
        if len(message) > 262144:
            return None
        try:
            frame = json.loads(message)
        except ValueError:
            return message
        if not isinstance(frame, dict):
            return message
        kind = frame.get("type")
        if kind == "session.start":
            session.mode = frame.get("mode", "qa")
            requested = frame.pop("fresh_conversation", None)
            session.fresh_conversation = session.kind == "workspace" and session.client == "web" and (
                requested is True or session.user in os.environ.get("DUPLEX_FRESH_WEB_ACCOUNTS", "").split(","))
            supplied_instructions = any(field in frame for field in ACCOUNT_PROMPT_FIELDS)
            for field in ACCOUNT_PROMPT_FIELDS:
                frame.pop(field, None)
            supplied_instructions = supplied_instructions or "talker_tags" in frame
            frame.pop("talker_tags", None)   # the gateway's alone: paralinguistic tags follow the picked chain
            tags = session.tts_requested == "paraling" and session.worker is not None and \
                worker_line(session.worker) == "paraling"
            if session.kind == "service":
                for field in ("prompt_test_sha256", "agent_id", "demo_workspace", "memories"):
                    frame.pop(field, None)
            if "prompt_test_sha256" in frame:
                expected = frame.pop("prompt_test_sha256")
                profile = self.store.prompt_test(session.user) if (
                    self.prompt_tests_enabled and session.credential[0] == "access") else None
                if not profile or expected != profile["sha256"] or not self.prompt_fits(profile, session):
                    session.stop("prompt_test_unavailable")
                    return None
                session.prompt_test_sha256 = expected
                self.inject_account_prompt(frame, profile)
            elif self.prompt_tests_enabled and session.user != LEGACY_ID and session.kind != "service":
                # 设置 → 通话提示词: this call mode's saved prompt on every normal call (any credential of the
                # account), checked against the model's echo like a prompt-lab trial. A delegation replacement only
                # goes to a worker that takes it; otherwise the call keeps its default prompt.
                profile = self.store.call_prompt(session.user, "delegation" if session.mode == "delegation" else "qa")
                if profile and self.prompt_fits(profile, session):
                    session.prompt_test_sha256 = profile["sha256"]
                    session.account_prompt = True
                    self.inject_account_prompt(frame, profile)
            inject = session.mode == "delegation" and session.user != LEGACY_ID and session.kind != "service"
            if inject and self.prompt_tests_enabled and "agent_id" in frame:
                # 「服务端 Agent 提示词」 for a hosted agent (agent_bridge.attach -> session.attach agent_prompt)
                style = self.store.call_agent_style(session.user)
                session.agent_style = style["text"] if style else None
            record = self.calls.enabled
            sidecars_requested = "voiceprint" in frame or "caption_asr" in frame
            voiceprint = frame.pop("voiceprint", None)  # the gateway's alone: the model never sees it
            caption_choice = frame.pop("caption_asr", None)
            if session.codec == "opus" and (caption_choice is not None or voiceprint is not None):
                await client.send(json.dumps({"type": "error", "code": "feature_unavailable",
                                              "message": "Gateway voiceprint and caption sidecars require PCM transport."}))
                if caption_choice is not None:
                    await client.send(json.dumps({"type": "caption.state", "state": "off", "reason": "feature_unavailable"}))
                if voiceprint is not None:
                    await client.send(json.dumps({"type": "focus.state", "state": "off", "reason": "feature_unavailable"}))
                caption_choice = voiceprint = None
            if caption_choice is not None:
                if caption_choice != CAPTION_MODEL:
                    await client.send(json.dumps({"type": "caption.state", "state": "off", "reason": "invalid_choice"}))
                elif voiceprint is not None or not await self.caption_asr.available():
                    await client.send(json.dumps({"type": "caption.state", "state": "off", "reason": "unavailable"}))
                elif session.captions is None:
                    async def emit_caption(event):
                        # Caption-only observation: never call inspect/observe_user, runtime routing,
                        # model input, yield, stop or cancellation from this transcription.
                        if event.get("type") == "user.text" and session.monitor is not None:
                            self.watch(session, session.monitor.model_frame, "user.text", event)
                        elif event.get("type") == "caption.state" and event.get("state") == "off" \
                                and session.monitor is not None:
                            session.monitor.heard = []
                        await client.send(json.dumps(event, ensure_ascii=False))
                    session.captions = CaptionStream(self.caption_asr, emit_caption,
                        lambda event, **fields: log_event(event, sid=session.id, **fields))
            if voiceprint is not None and session.focus is None:
                self.start_focus(session, client, voiceprint)
            if (session.kind != "service" and "agent_id" not in frame and not inject and not record and "record_id" not in frame
                    and requested is None and not session.fresh_conversation
                    and not sidecars_requested and not supplied_instructions
                    and not getattr(session, "prompt_test_sha256", None) and not tags):
                session.start_text = message
                return message  # untouched, byte for byte
            frame.pop("record_id", None)  # the folder name is the gateway's, never the client's
            if record:
                session.record_id = session.record_id or CallLog.new_id(session.mode)
                frame["record_id"] = session.record_id
                if session.trace is None:
                    session.trace = self.calls.trace(session.record_id, scrub_secrets)
                    # session_start is usually logged before the phone's session.start arrives: this line
                    # joins the (restart-local) sid to the call's globally unique folder name.
                    log_event("call_record", sid=session.id, call_uid=session.record_id, user=session.user,
                              mode=session.mode)
            if "agent_id" in frame:
                if session.link is not None or session.mode != "delegation":
                    frame.pop("agent_id")
                else:
                    frame, error = await self.agents.attach(session, frame, client, upstream)
                    if error:
                        log_event("agent_refused", sid=session.id, user=session.user, reason=error)
                        self.metrics.inc("refusals", (("reason", error),))
                        session.stop(error)
                        return None
                    if self.hosted_link(session):  # in use again: the supervisor's default idle timeout
                        asyncio.get_running_loop().create_task(self.hosted_idle(session.user, 0))
            if inject:
                frame["memories"] = self.merge_memories(session, frame.get("memories"))
            if tags:
                frame["talker_tags"] = True
            session.start_text = json.dumps(frame, ensure_ascii=False)
            if session.trace is not None:
                memories = frame.get("memories") if isinstance(frame.get("memories"), list) else []
                session.trace.write("gateway", "model", "session.start", frame, sid=session.id,
                                    memories_count=len(memories),
                                    agent_id=session.link.agent.agent_id if session.link is not None else None)
            return session.start_text
        if kind in ("confirm.response", "task.cancel"):
            if session.link is not None:
                await self.agents.from_phone(session.link, frame)
            return None  # control messages for the computer never reach the model
        if kind == "input.text":
            if session.monitor is not None:
                self.watch(session, session.monitor.typed, frame)
            if session.link is not None:
                await self.agents.from_phone(session.link, frame)
        return message

    @staticmethod
    def prompt_fits(profile, session):
        """Whether the account's rule can go on this call: append fits both modes; a replacement only its own mode,
        and a delegation replacement only on a worker whose /status lists it (prompt_defaults.py)."""
        mode = profile["prompt_mode"]
        if mode == "replace_qa":
            return session.mode == "qa"
        if mode == prompt_defaults.DELEGATION_REPLACE:
            return session.mode == "delegation" and session.worker is not None and \
                prompt_defaults.worker_supports(session.worker, mode)
        return True

    @staticmethod
    def inject_account_prompt(frame, profile):
        """replace_qa / replace_delegation -> that mode's whole voice-model system prompt; append -> instructions
        after the default prompt."""
        if profile["prompt_mode"] == "replace_qa":
            frame["mode"] = "qa"
            frame["account_qa_system"] = profile["instructions"]
        elif profile["prompt_mode"] == prompt_defaults.DELEGATION_REPLACE:
            frame["account_delegation_system"] = profile["instructions"]
        else:
            frame["account_instructions"] = profile["instructions"]

    def start_focus(self, session, client, voiceprint):
        """Labs: caption only the voice of the account's voiceprint ``voiceprint`` (voiceprint.py)."""
        enrollment = None
        if self.tsasr.enabled and session.user != LEGACY_ID and isinstance(voiceprint, str):
            with contextlib.suppress(Exception):
                enrollment = self.store.voiceprint_enrollment(session.user, voiceprint)
        if enrollment is None:
            reason = "voiceprint_unavailable" if not self.tsasr.enabled else "voiceprint_not_found"
            asyncio.get_running_loop().create_task(self.focus_off(client, reason))
            return

        def log(event, **fields):
            log_event(event, sid=session.id, user=session.user, **fields)

        session.focus = FocusStream(self.tsasr, enrollment, client.send, log)
        self.metrics.inc("focus_sessions")
        log("focus_start")

    @staticmethod
    async def focus_off(client, reason):
        with contextlib.suppress(Exception):
            await client.send(json.dumps({"type": "focus.state", "state": "off", "reason": reason}))

    def merge_memories(self, session, sent):
        """Account memories (newest first, budgeted) plus what the phone / computer sent, deduplicated."""
        try:
            stored = [] if getattr(session, "fresh_conversation", False) else self.store.memories_for_prompt(session.user)
        except Exception as error:
            log_event("memory_error", sid=session.id, user=session.user, error=type(error).__name__)
            stored = []
        merged, seen = [], set()
        policy = self.agents.runtime.policy_memories(session.link) if session.link is not None else []
        for note in policy + stored + [m for m in (sent if isinstance(sent, list) else []) if isinstance(m, str)]:
            key = memory_norm(note)
            if key and key not in seen:
                seen.add(key)
                merged.append(note)
                if len(merged) == 50:
                    break
        self.metrics.inc("memory_events", (("event", "injected"),), len(stored))
        log_event("memories_injected", sid=session.id, user=session.user, stored=len(stored), total=len(merged))
        return merged

    def apply_memory_call(self, session, frame):
        """The model's memory tool (delegation): add / remove in the account store. The frame is still forwarded."""
        if session.user == LEGACY_ID or session.mode != "delegation":
            return
        arguments = frame.get("arguments") if isinstance(frame.get("arguments"), dict) else {}
        op, text = arguments.get("op"), arguments.get("text")
        if op not in ("add", "remove") or not isinstance(text, str) or not text.strip():
            self.metrics.inc("memory_events", (("event", "invalid"),))
            return
        try:
            if op == "add":
                _, created = self.store.add_memory(session.user, text, source="model")
                event = "added" if created else "duplicate"
            else:
                event = "removed" if self.store.remove_memory_text(session.user, text) else "remove_unmatched"
        except Exception as error:
            log_event("memory_error", sid=session.id, user=session.user, error=type(error).__name__)
            return
        self.metrics.inc("memory_events", (("event", event),))
        log_event("memory_tool", sid=session.id, user=session.user, op=op, result=event, length=len(text))

    def inspect(self, message, session):
        try:
            frame = json.loads(message)
        except ValueError:
            return None
        if not isinstance(frame, dict):
            return None
        kind = frame.get("type")
        if kind == "user.text" and session.link is not None:
            session.link.user_speech(frame)
            self.agents.observe_user(session.link, frame)
        if session.link is not None:
            self.agents.observe_voice(session.link, frame)
        if kind == "reply.done" and session.link is not None:
            self.agents.observe_reply(session.link, frame)
        if kind == "stats":
            for key in ("input_lag_ms", "frame_ms_p50", "frame_ms_max", "backlog_frames"):
                if isinstance(frame.get(key), (int, float)):
                    session.stats[key] = frame[key]
            if isinstance(frame.get("input_lag_ms"), (int, float)):
                self.metrics.observe_lag(frame["input_lag_ms"])
        elif kind == "session.ready" and session.ready_ms is None:
            if getattr(session, "prompt_test_sha256", None) and frame.get("account_prompt_sha256") != session.prompt_test_sha256:
                return "prompt_test_mismatch"
            session.ready_ms = round(1000 * (time.monotonic() - session.started))
            # The checkpoint answering this call (model servers that report it).
            session.model = frame.get("model") if isinstance(frame.get("model"), str) else None
            if session.trace is not None:
                session.trace.write("model", "gateway", "session.ready", frame, ready_ms=session.ready_ms)
        elif kind == "error" and "another session" in str(frame.get("message", "")):
            self.metrics.inc("refusals", (("reason", "upstream_busy"),))
            log_event("upstream_busy", sid=session.id, user=session.user, worker=session.worker.name)
        elif kind in MODEL_KINDS and session.monitor is not None:
            self.watch(session, session.monitor.model_frame, kind, frame)
        return kind

    @staticmethod
    def trace_tool_call(session, received, **extra):
        """model->gateway: a tool_call as received that did not go to an agent (memory, no computer, blocked by the
        runtime). One that does is traced by AgentBridge.to_agent, with the call ids, just before it is sent."""
        if received is not None and session.trace is not None:
            session.trace.write("model", "gateway", "tool_call", received, **extra)

    def watch(self, session, method, *args):
        """Monitor bookkeeping: synchronous, no I/O; a bug there must never cost the conversation."""
        try:
            method(*args)
        except Exception as error:
            self.metrics.inc("monitor_errors")
            log_event("monitor_error", sid=session.id, error=type(error).__name__)

    def disconnect(self, sid):
        session = self.sessions.get(sid)
        if session is None:
            return None
        session.stop("admin_disconnect")
        return session

    async def watchdog(self, session):
        # the limits this call started with: a change under 全局设置 applies to the next call, never cuts this one
        idle_timeout, max_duration = self.idle_timeout, self.max_duration
        tick = max(0.05, min(1.0, idle_timeout / 5 if idle_timeout > 0 else 1.0,
                             max_duration / 5 if max_duration > 0 else 1.0))
        while True:
            await asyncio.sleep(tick)
            now = time.monotonic()
            if idle_timeout > 0 and now - session.last_client > idle_timeout:
                return session.stop("idle_timeout")
            if max_duration > 0 and now - session.started > max_duration:
                return session.stop("max_duration")
            if session.daily_limit and session.used_before + now - session.started >= session.daily_limit:
                return session.stop("daily_limit")

    def reload_credentials(self):
        try:
            self.store.reload_legacy()
            self.admin.reload()
            for user_id in self.store.release_expired_disables():
                log_event("user_enabled", user=user_id, reason="temporary_disable_ended")
            self.revoke_stale()
            self.settings.refresh()  # a save by another process (manage_users.py settings reset)
        except Exception as error:  # keep serving with the previous state
            log_event("credential_reload", result="error", error=type(error).__name__)

    async def watch_store(self):
        while True:
            await asyncio.sleep(self.store_check)
            self.reload_credentials()

    # --- HTTP ----------------------------------------------------------------------------
    async def process_request(self, connection, request):
        path = urlsplit(request.path).path
        remote = request.headers.get("X-Forwarded-For") or (connection.remote_address or ("?",))[0]
        voice_path = path in ("/", REALTIME_PATH)
        shown = path if path in ("/", REALTIME_PATH, "/agent", "/healthz", "/metrics", "/status") else "other"

        def deny(status, text, reason, user=None):
            self.metrics.inc("refusals", (("reason", reason),))
            log_event("http", path=shown, status=int(status), user=user, reason=reason, remote=remote)
            response = connection.respond(status, text)
            if status == http.HTTPStatus.UNAUTHORIZED:
                response.headers["WWW-Authenticate"] = "Bearer"
            return response

        origin = request.headers.get("Origin")
        if origin is not None and not self.api.origin_allowed(origin):
            return deny(http.HTTPStatus.FORBIDDEN, "Forbidden\n", "origin")
        credential = ws_credentials(request.headers, request.path)
        user, cred, admin, wrong_purpose = None, None, False, False
        if credential:
            kind, value = credential
            try:
                if kind == "ticket":
                    if not voice_path and path != "/agent":
                        raise AuthError("ticket_only_for_websocket")
                    user_id, cred, purpose = self.api.tickets.consume(value)
                    if purpose != ("agent" if path == "/agent" else "voice"):
                        wrong_purpose = True
                        raise AuthError("ticket_purpose")
                    user = self.store.active_user(user_id)
                    if not self.store.credential_valid(user_id, cred):
                        raise AuthError("token_revoked")
                elif kind == "bearer" and self.admin.matches(value):
                    admin = True
                else:
                    user, cred = self.store.authenticate_bearer(value)
                    if kind == "query" and cred[0] != "legacy":
                        raise AuthError("credential_not_allowed_in_url")
                    admin = user["role"] == "admin"
                if cred and cred[0] == "hosted" and path != "/agent":
                    raise AuthError("agent_only_credential", 403)
                # A bearer hosted credential is checked where it is used; a ticket was checked when it was issued.
                if cred and cred[0] == "hosted" and kind != "ticket" \
                        and not hosted_source_allowed(self.api.hosted_sources, remote):
                    self.metrics.inc("auth_events", (("event", "hosted_credential_wrong_source"),))
                    log_event("auth", action="hosted_credential_wrong_source", user=user["id"], remote=remote)
                    raise AuthError("hosted_wrong_source", 403)
            except AuthError:
                user, cred = None, None
                admin = False
        if wrong_purpose:
            return deny(http.HTTPStatus.FORBIDDEN, "Forbidden\n", "ticket_purpose")
        if user is None and not admin:
            return deny(http.HTTPStatus.UNAUTHORIZED, "Unauthorized\n", "unauthorized")
        who = user["id"] if user else "admin"
        if path == "/agent":
            if user is None or cred[0] == "legacy":
                return deny(http.HTTPStatus.FORBIDDEN, "Forbidden\n", "agent_requires_account", who)
            offered = ",".join(request.headers.get_all("Sec-WebSocket-Protocol"))
            if AGENT_PROTOCOL not in [p.strip() for p in offered.split(",")]:
                return deny(http.HTTPStatus.BAD_REQUEST, "Subprotocol livecode.agent.v1 required\n",
                            "agent_subprotocol", who)
            connection.gateway_kind = "agent"
            connection.gateway_user, connection.gateway_credential = user, cred
            connection.gateway_remote = remote
            return None
        if path in ("/metrics", "/status"):
            if not admin:
                return deny(http.HTTPStatus.FORBIDDEN, "Forbidden\n", "forbidden", who)
            if path == "/metrics":
                response = connection.respond(http.HTTPStatus.OK, self.render_metrics())
                del response.headers["Content-Type"]
                response.headers["Content-Type"] = "text/plain; version=0.0.4; charset=utf-8"
            else:
                response = connection.respond(http.HTTPStatus.OK, json.dumps(self.status(), ensure_ascii=False) + "\n")
                del response.headers["Content-Type"]
                response.headers["Content-Type"] = "application/json"
            return response
        if not voice_path and path != "/healthz":
            return connection.respond(http.HTTPStatus.NOT_FOUND, "Not found\n")
        if voice_path:
            models = parse_qs(urlsplit(request.path).query, keep_blank_values=True).get("model", [MODEL_ID])
            if models != [MODEL_ID]:
                return deny(http.HTTPStatus.BAD_REQUEST, "Unknown model\n", "invalid_model", who)
        ready = await self.any_ready()
        if path == "/healthz" or not ready or user is None:
            if voice_path and ready:  # the admin token cannot open model sessions
                return deny(http.HTTPStatus.FORBIDDEN, "Forbidden\n", "forbidden", who)
            if voice_path:
                return deny(http.HTTPStatus.SERVICE_UNAVAILABLE, "model unavailable\n", "model_unavailable", who)
            return connection.respond(
                http.HTTPStatus.OK if ready else http.HTTPStatus.SERVICE_UNAVAILABLE,
                "ready\n" if ready else "model unavailable\n")
        connection.gateway_user = user
        connection.gateway_credential = cred
        connection.gateway_remote = remote
        connection.gateway_client = client_kind(request.headers.get("User-Agent"))
        return None

    def status(self):
        now = time.monotonic()
        age = self.status_max_age
        return {
            "uptime_s": round(time.time() - self.started, 1),
            "config": {"idle_timeout_s": self.idle_timeout, "max_session_s": self.max_duration,
                       "queue_timeout_s": self.queue_timeout, "queue_max": self.queue_max,
                       "lag_deprioritize_ms": self.lag_limit},
            "queue_waiting": len(self.queue),
            "queue": [{"sid": s.id, "user": s.user, "position": i + 1,
                       "waited_s": round(now - s.queued_at, 1)} for i, s in enumerate(self.queue)],
            "opus_available": self.opus_enabled,
            "workers": [{"name": w.name, "tts_line": worker_line(w), "capacity": w.capacity, "effective_capacity": w.effective_capacity(age),
                         "active": w.active, "load": w.load(age), "ready": w.ready,
                         "reported_active": w.reported_active if w.reported_fresh(age) else None,
                         "reported_capacity": w.reported_capacity if w.reported_fresh(age) else None,
                         "model": w.reported_model if w.reported_fresh(age) else None,
                         "input_lag_ms_max": self.worker_lag(w), "sessions_total": w.sessions_total}
                        for w in self.workers],
            "users": [{"id": u["id"], "source": u["source"], "status": u["status"], "role": u["role"],
                       "max_sessions": u["max_sessions"], "daily_seconds": u["daily_seconds"],
                       "active": self.user_active.get(u["id"], 0)} for u in self.store.list_users()],
            "sso_enabled": self.api.sso.enabled,
            "legacy_enabled": self.store.legacy_enabled and self.store.legacy_digest is not None,
            "agents": [{"user": c.user, "agent_id": c.agent_id, "name": c.name, "workspace": c.workspace,
                        "busy": c.link is not None, "connected_s": round(time.time() - c.connected, 1)}
                       for c in self.agents.online.values()],
            "sessions": [{"sid": s.id, "user": s.user, "worker": s.worker.name, "codec": s.codec,
                          "agent_id": s.link.agent.agent_id if s.link else None, "age_s": round(now - s.started, 1),
                          "idle_s": round(now - s.last_client, 1), "bytes_in": s.bytes_in, "bytes_out": s.bytes_out,
                          "ready_ms": s.ready_ms, "model": s.model, **s.stats} for s in self.sessions.values()],
            "refusals": {dict(k[1])["reason"]: v for k, v in self.metrics.counters.items() if k[0] == "refusals"},
        }

    def render_metrics(self):
        p, out, age = "livecode_gateway_", [], self.status_max_age

        def family(name, kind, help_text, samples):
            out.append(f"# HELP {p}{name} {help_text}")
            out.append(f"# TYPE {p}{name} {kind}")
            for labels, value in samples:
                out.append(f"{p}{name}{fmt_labels(labels)} {value}")

        family("up", "gauge", "Gateway process is running.", [((), 1)])
        family("uptime_seconds", "gauge", "Seconds since gateway start.", [((), round(time.time() - self.started, 1))])
        w = [(("worker", x.name),) for x in self.workers]
        family("worker_capacity", "gauge", "Configured sessions per worker.",
               [(l, x.capacity) for l, x in zip(w, self.workers)])
        family("worker_effective_capacity", "gauge", "Capacity after worker-reported limits.",
               [(l, x.effective_capacity(age)) for l, x in zip(w, self.workers)])
        family("worker_active_sessions", "gauge", "Sessions this gateway holds per worker.",
               [(l, x.active) for l, x in zip(w, self.workers)])
        family("worker_load", "gauge", "max(own sessions, worker-reported active).",
               [(l, x.load(age)) for l, x in zip(w, self.workers)])
        family("worker_ready", "gauge", "Last /healthz result (1 ready).",
               [(l, 1 if x.ready else 0) for l, x in zip(w, self.workers)])
        family("worker_input_lag_ms", "gauge", "Max latest input_lag_ms over the worker's sessions.",
               [(l, self.worker_lag(x)) for l, x in zip(w, self.workers)])
        family("worker_frame_ms_max", "gauge", "Max latest frame_ms_max over the worker's sessions.",
               [(l, max((s.stats.get("frame_ms_max", 0) for s in self.sessions.values() if s.worker is x), default=0))
                for l, x in zip(w, self.workers)])
        family("user_active_sessions", "gauge", "Active or queued sessions per user.",
               [((("user", u),), n) for u, n in sorted(self.user_active.items())])
        family("agents_online", "gauge", "Connected computers (Pi agents).", [((), len(self.agents.online))])
        family("queue_waiting", "gauge", "Sessions waiting for a free worker slot.", [((), len(self.queue))])
        for name, kind, help_text in (("sessions", "sessions_total", "Admitted sessions."),
                                      ("refusals", "refusals_total", "Refused or rejected requests by reason."),
                                      ("closes", "session_closes_total", "Session ends by reason."),
                                      ("sessions_by_codec", "sessions_codec_total", "Admitted sessions by client codec."),
                                      ("codec_seconds", "codec_seconds_total", "CPU seconds spent in Opus encode/decode."),
                                      ("codec_errors", "codec_errors_total", "Undecodable client packets (dropped)."),
                                      ("auth_events", "auth_events_total", "Auth API events (logins, tickets, limits)."),
                                      ("agent_events", "agent_events_total", "Remote delegation events."),
                                      ("memory_events", "memory_events_total", "Memory tool calls and injections."),
                                      ("monitor_errors", "monitor_errors_total",
                                       "Admin monitor bookkeeping errors (the conversation went on)."),
                                      ("upstream_retries", "upstream_retries_total",
                                       "Upstream reconnects while the model releases its previous session."),
                                      ("bytes", "bytes_total",
                                       "Client-side WebSocket payload bytes (in = client to gateway; Opus when negotiated).")):
            family(kind, "counter", help_text,
                   sorted((labels, v) for (n, labels), v in self.metrics.counters.items() if n == name))
        for name, buckets, counts, total, help_text in (
                ("session_duration_seconds", DURATION_BUCKETS, self.metrics.duration, self.metrics.duration_sum,
                 "Session duration."),
                ("input_lag_ms", LAG_BUCKETS, self.metrics.lag, self.metrics.lag_sum,
                 "Worker-reported input_lag_ms from stats messages.")):
            out.append(f"# HELP {p}{name} {help_text}")
            out.append(f"# TYPE {p}{name} histogram")
            running = 0
            for bound, count in zip(list(buckets) + ["+Inf"], counts):
                running += count
                out.append(f'{p}{name}_bucket{{le="{bound}"}} {running}')
            out.append(f"{p}{name}_sum {round(total, 3)}")
            out.append(f"{p}{name}_count {running}")
        return "\n".join(out) + "\n"


async def main():
    root = Path(os.environ.get("DUPLEX_ROOT", "/data2/livecode-duplex"))
    store = AuthStore(os.environ.get("DUPLEX_AUTH_DB", str(root / "config/auth.db")),
                      os.environ.get("DUPLEX_AUTH_SIGNING_KEY", str(root / "config/auth-signing-key")),
                      os.environ.get("DUPLEX_TOKEN_FILE"),
                      legacy_enabled=os.environ.get("DUPLEX_LEGACY_TOKEN_ENABLED", "1") != "0",
                      default_max_sessions=int(os.environ.get("DUPLEX_DEFAULT_MAX_SESSIONS", "2")),
                      legacy_max_sessions=int(os.environ.get("DUPLEX_LEGACY_MAX_SESSIONS", "0")))
    gateway = Gateway(store, parse_workers(), AdminToken(os.environ.get("DUPLEX_ADMIN_TOKEN_FILE")),
                      sso_mod.Sso.from_env(log_event))
    SniffingConnection.api = gateway.api
    loop = asyncio.get_running_loop()
    loop.add_signal_handler(signal.SIGHUP, gateway.reload_credentials)

    tls = None
    if os.environ.get("DUPLEX_TLS_CERT"):
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(os.environ["DUPLEX_TLS_CERT"], os.environ["DUPLEX_TLS_KEY"])
    host = os.environ.get("DUPLEX_GATEWAY_HOST", "127.0.0.1")
    if host not in ("127.0.0.1", "::1", "localhost") and tls is None:
        raise RuntimeError("Public binding requires TLS; use an SSH tunnel for local binding")
    background = [asyncio.create_task(gateway.watch_store())]
    if gateway.registry or any(w.status_url for w in gateway.workers):
        background.append(asyncio.create_task(gateway.poll_status()))
    if gateway.history.enabled:
        background.append(asyncio.create_task(gateway.history.run()))
    async with serve(gateway.handle, host, int(os.environ.get("DUPLEX_GATEWAY_PORT", "8765")),
                     process_request=gateway.process_request, ssl=tls, max_size=2**22,
                     select_subprotocol=gateway.select_subprotocol, create_connection=SniffingConnection,
                     open_timeout=10, close_timeout=5, max_queue=16):
        log_event("gateway_start", users=len(store.list_users()), admin=gateway.admin.digest is not None,
                  legacy=store.legacy_enabled and store.legacy_digest is not None, sso=gateway.api.sso.enabled,
                  opus=gateway.opus_enabled,
                  workers=[{"name": w.name, "capacity": w.capacity, "status": bool(w.status_url)}
                           for w in gateway.workers])
        print("Authenticated gateway listening", flush=True)
        try:
            await asyncio.Future()
        finally:
            for task in background:
                task.cancel()
            await asyncio.gather(*background, return_exceptions=True)
            await gateway.transport.close()


if __name__ == "__main__":
    # Request URLs can contain credentials; never log WebSocket request objects.
    logging.getLogger("websockets").disabled = True
    logging.getLogger("websockets").setLevel(logging.CRITICAL + 1)  # also silences child loggers
    asyncio.run(main())
