"""Remote delegation bridge (REMOTE-DELEGATION.md): phone voice session <-> gateway <-> Pi agent.

The phone's voice session still goes straight to the model. When ``session.start`` names an ``agent_id``,
the gateway attaches that agent (same user, online, idle), mirrors the model's ``tool_call`` and the phone's
typed ``input.text`` to it, injects the agent's ``input.text`` (role=tool) into the model, and relays
task updates / confirmations between agent and phone.

Never log task text, tool arguments or memories; only lengths and ids. The full frames of each hop go only to the
call's private trace.jsonl in its recording folder (call_log.CallTrace), scrubbed of secrets; every journal line
with a ``sid`` also carries ``call_uid`` (the call's record_id) so it joins that folder.
"""
import asyncio
import contextlib
import json
import os
import re
import time

from websockets.exceptions import ConnectionClosed

from conversation_loader import ConversationRuntime, ConversationState
from conversation_context import snapshot as conversation_snapshot
from livecode_conversation.legacy import HOSTED_REALTIME_POLICY, hosted_turn_kind
from livecode_conversation.presentation import hosted_voice_result, waiting_phase, weather_voice_summary

AGENT_PROTOCOL = "livecode.agent.v1"
AGENT_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$")
TASK_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$")
TASK_STATUS = ("running", "done", "failed", "stopped", "needs_confirm")
HELLO_TIMEOUT = 10.0
MEMORIES_TIMEOUT = 2.0
CONFIRM_TIMEOUT = float(os.environ.get("DUPLEX_CONFIRM_TIMEOUT", "120"))
# A computer that drops while a phone session is attached gets this long to reconnect and resume the same
# session (its tasks keep running there); 0 ends the session at once, as before.
RESUME_GRACE = float(os.environ.get("DUPLEX_AGENT_RESUME_GRACE", "45"))
MAX_BACKLOG = 50  # frames for the computer kept while it reconnects
MAX_AGENTS_PER_USER = 10
MAX_TOOL_TEXT = 65536


AGENT_ERRORS = {
    "agent_offline": "The selected computer is offline.",
    "agent_busy": "The selected computer is serving another voice session.",
    "agent_forbidden": "The selected computer belongs to another account.",
}


def clip(value, limit):
    return value[:limit] if isinstance(value, str) else ""


# ---- structured task cards (REMOTE-DELEGATION.md §2, task.update steps/files/output/summary) ----
# The computer already shortens and scrubs these; the gateway checks again, because what reaches the phone must
# never carry a secret or a path outside the workspace, whatever the computer sent.
TASK_EXTRAS_MAX_BYTES = 8192
STEP_KINDS = ("read", "edit", "run", "search", "other")
MAX_STEPS, MAX_STEP_CHARS = 8, 200
MAX_FILES, MAX_PATH_CHARS, MAX_LINES_CHANGED = 50, 300, 10_000_000
MAX_OUTPUT_LINES, MAX_OUTPUT_LINE_CHARS, MAX_OUTPUT_CHARS = 20, 300, 4000
MAX_SUMMARY_CHARS = 2000
SECRET_PATTERNS = (
    (re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)"),
     "[私钥已隐藏]"),
    (re.compile(r"\b(sk|pk|rk)-(?:[A-Za-z0-9]+-)*[A-Za-z0-9_-]{16,}"), r"\1-***"),
    (re.compile(r"\b(lck|lca|lcr)_[A-Za-z0-9_-]{8,}"), r"\1_***"),
    (re.compile(r"\b(gh[pousr]_|github_pat_)[A-Za-z0-9_]{20,}"), r"\1***"),
    (re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}"), "xox-***"),
    (re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"), "AKIA***"),
    (re.compile(r"\bAIza[0-9A-Za-z_-]{30,}"), "AIza***"),
    (re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}"), "eyJ***"),
    (re.compile(r"\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}", re.I), r"\1 ***"),
    (re.compile(r"(://)[^/\s:@]+:[^/\s@]+@"), r"\1***@"),
    (re.compile(r"((?:api[_-]?key|secret|token|passw(?:or)?d|pwd|access[_-]?key|private[_-]?key|credential)"
                r"[A-Za-z0-9_]*[\"']?\s*[:=]\s*)([\"']?)[^\s\"',;]{6,}", re.I), r"\1\2***"),
)
# An absolute path (/x/y…, ~/x/y…, C:\x\y…) shows only its last part; URLs and relative paths stay.
ABSOLUTE_PATH = re.compile(r"(?<![\w.~:/\\])(?:~?/(?:[^\s/\"'`<>|]+/)+|[A-Za-z]:\\(?:[^\s\\\"'`<>|]+\\)+)")


def scrub_secrets(text):
    """Secrets out of text (paths kept): the call trace."""
    for pattern, replacement in SECRET_PATTERNS:
        text = pattern.sub(replacement, text)
    return text


def scrub(text):
    """Secrets and absolute paths out of text the phone will show."""
    return ABSOLUTE_PATH.sub("…/", scrub_secrets(text))


def trace_ids(frame):
    """call_id / turn_id / task_id of a frame, from its conversation context where it has one."""
    ids = frame.get("conversation") if isinstance(frame.get("conversation"), dict) else {}
    task_id = frame.get("task_id")
    return {"call_id": ids.get("call_id") if isinstance(ids.get("call_id"), str) else frame.get("call_id"),
            "turn_id": ids.get("turn_id") if isinstance(ids.get("turn_id"), int) else frame.get("turn_id"),
            "task_id": task_id if isinstance(task_id, str) else None}


class TracedUpstream:
    """The model connection as the conversation runtime and the bridge see it: every frame injected into the model
    (agent results, progress, waiting notices, failures) is traced before it is sent."""

    __slots__ = ("_ws", "_link")

    def __init__(self, ws, link):
        self._ws, self._link = ws, link

    async def send(self, message):
        self._link.trace_model(message)
        return await self._ws.send(message)

    def __getattr__(self, name):
        return getattr(self._ws, name)


def workspace_path(path):
    """A path relative to the workspace, or None for anything absolute or climbing out of it."""
    if not isinstance(path, str) or not path or len(path) > MAX_PATH_CHARS:
        return None
    if path.startswith(("/", "\\", "~")) or re.match(r"^[A-Za-z]:", path) or "\x00" in path:
        return None
    if ".." in re.split(r"[\\/]", path):
        return None
    return path


def task_extras(frame):
    """The optional structured fields of a computer's task.update, checked, scrubbed and within 8 KB."""
    extras = {}
    steps = frame.get("steps")
    if isinstance(steps, list):
        kept = []
        for step in steps[-MAX_STEPS:]:
            if isinstance(step, dict) and isinstance(step.get("text"), str) and step["text"].strip():
                kind = step.get("kind") if step.get("kind") in STEP_KINDS else "other"
                kept.append({"kind": kind, "text": scrub(step["text"])[:MAX_STEP_CHARS]})
        if kept:
            extras["steps"] = kept
    files = frame.get("files")
    if isinstance(files, list):
        kept = []
        for entry in files[:MAX_FILES]:
            path = workspace_path(entry.get("path")) if isinstance(entry, dict) else None
            if path is None:
                continue
            counts = [entry.get(k) for k in ("added", "removed")]
            counts = [n if isinstance(n, int) and not isinstance(n, bool) and 0 <= n <= MAX_LINES_CHANGED else 0
                      for n in counts]
            kept.append({"path": scrub(path), "added": counts[0], "removed": counts[1]})
        if kept:
            extras["files"] = kept
    output = frame.get("output")
    if isinstance(output, str) and output.strip():
        lines = [line[:MAX_OUTPUT_LINE_CHARS] for line in scrub(output).splitlines()[-MAX_OUTPUT_LINES:]]
        extras["output"] = "\n".join(lines)[-MAX_OUTPUT_CHARS:]
    summary = frame.get("summary")
    if isinstance(summary, str) and summary.strip():
        extras["summary"] = scrub(summary)[:MAX_SUMMARY_CHARS]
    return fit_extras(extras)


def fit_extras(extras):
    """Drops the oldest output lines, then the oldest steps, then trailing files, until the whole fits."""
    size = lambda: len(json.dumps(extras, ensure_ascii=False).encode())  # noqa: E731
    while size() > TASK_EXTRAS_MAX_BYTES:
        if extras.get("output"):
            lines = extras["output"].split("\n")
            extras["output"] = "\n".join(lines[1:]) if len(lines) > 1 else ""
            if not extras["output"]:
                del extras["output"]
        elif len(extras.get("steps", [])) > 1:
            extras["steps"] = extras["steps"][1:]
        elif len(extras.get("files", [])) > 1:
            extras["files"] = extras["files"][:-1]
        elif extras.get("summary") and len(extras["summary"]) > 200:
            extras["summary"] = extras["summary"][: len(extras["summary"]) // 2]
        else:
            for key in ("steps", "files", "summary"):
                extras.pop(key, None)
            break
    return extras


class AgentConn:
    def __init__(self, ws, user_id, agent_id, name, workspace, version, remote, credential=None):
        self.ws, self.user, self.agent_id, self.credential = ws, user_id, agent_id, credential
        self.name, self.workspace, self.version, self.remote = name, workspace, version, remote
        self.link = None  # SessionLink while attached
        self.connected = self.last_seen = time.time()
        self.closed = False

    async def send(self, payload):
        if self.closed:
            return False
        try:
            await self.ws.send(json.dumps(payload, ensure_ascii=False))
            return True
        except ConnectionClosed:
            return False


PUBLIC_DEMOS = frozenset(('todo-list', 'drwuz', 'fourhz', 'amphionteam', 'robot-yard', 'solar-system', 'blank', 'sorting', 'star-catcher'))


class SessionLink(ConversationState):
    """Transport attachment plus independently managed conversation state."""

    _upstream = None
    trace_context = None  # ids of the agent frame being handled: they join the input.text it injects
    trace_received = None  # the model's tool_call as received, traced by to_agent with the runtime's call ids

    def __init__(self, bridge, session, agent):
        super().__init__()
        self.bridge, self.session, self.agent = bridge, session, agent
        self.session_id = f"s_{session.id}"
        self.client = self.upstream = None
        if bridge is not None:
            bridge.runtime.configure(self)

    @property
    def upstream(self):
        ws = self._upstream
        return TracedUpstream(ws, self) if ws is not None and self.trace is not None else ws

    @upstream.setter
    def upstream(self, ws):
        self._upstream = ws._ws if isinstance(ws, TracedUpstream) else ws

    @property
    def trace(self):
        return getattr(self.session, "trace", None)

    def trace_model(self, message):
        """gateway->model: the exact frame injected into the model."""
        trace = self.trace
        if trace is None or not isinstance(message, str):
            return
        try:
            frame = json.loads(message)
        except ValueError:
            frame = message
        ids = self.trace_context or {}
        turn = ids.get("turn_id") if ids.get("turn_id") is not None else getattr(self, "user_turn", None)
        trace.write("gateway", "model", frame.get("type") if isinstance(frame, dict) else "text", frame,
                    call_id=ids.get("call_id"), turn_id=turn, task_id=ids.get("task_id"))


class AgentBridge:
    clean_text = staticmethod(scrub)

    def __init__(self, gateway, log_event):
        self.gateway = gateway

        def log(event, **fields):
            # Journal lines join the call's recording folder: sid restarts at 1 with every gateway restart.
            if "call_uid" not in fields and fields.get("sid") is not None:
                sessions = getattr(gateway, "sessions", None)
                session = sessions.get(fields["sid"]) if isinstance(sessions, dict) else None
                if getattr(session, "record_id", None):
                    fields["call_uid"] = session.record_id
            log_event(event, **fields)

        self.log = log
        self.runtime = ConversationRuntime(self)
        self.online = {}   # (user_id, agent_id) -> AgentConn
        self.seen = {}     # (user_id, agent_id) -> public info of last connection (survives disconnects)
        self.waiting = {}  # (user_id, agent_id) -> SessionLink kept for the computer to reconnect

    # --- registry -----------------------------------------------------------------------------
    def list_for(self, user_id):
        agents = []
        for (uid, agent_id), info in sorted(self.seen.items(), key=lambda kv: -kv[1]["last_seen"]):
            if uid != user_id:
                continue
            conn = self.online.get((uid, agent_id))
            agents.append({"agent_id": agent_id, "name": info["name"], "workspace": info["workspace"],
                           "kind": info.get("kind", "computer"),
                           "online": conn is not None, "busy": bool(conn and conn.link),
                           "last_seen": round(conn.last_seen if conn else info["last_seen"], 3)})
        return agents

    def owner_of(self, agent_id):
        return {uid for (uid, aid) in self.seen if aid == agent_id}

    def audit(self, action, user_id, **detail):
        with contextlib.suppress(Exception):
            self.gateway.store.audit(user_id, action, user_id, None, **detail)
        self.gateway.metrics.inc("agent_events", (("event", action),))

    # --- agent connection ---------------------------------------------------------------------
    async def serve(self, ws):
        user_id, remote = ws.gateway_user["id"], ws.gateway_remote
        try:
            hello = json.loads(await asyncio.wait_for(ws.recv(), HELLO_TIMEOUT))
        except (asyncio.TimeoutError, ValueError, TypeError, ConnectionClosed):
            with contextlib.suppress(Exception):
                await ws.close(1008, "agent.hello required")
            return
        agent_id = hello.get("agent_id") if isinstance(hello, dict) else None
        if not isinstance(hello, dict) or hello.get("type") != "agent.hello" or not isinstance(agent_id, str) \
                or not AGENT_ID.match(agent_id):
            await self.reject(ws, "invalid_hello")
            return
        if any(uid != user_id for (uid, aid) in self.online if aid == agent_id):
            # One agent id cannot be online for two accounts at once.
            self.audit("agent.forbidden", user_id, agent_id=agent_id)
            await self.reject(ws, "agent_forbidden")
            return
        credential = ws.gateway_credential
        hosted = credential[0] == "hosted"
        if (agent_id.startswith("srv-") != hosted) or (hosted and agent_id != credential[1][0]):
            await self.reject(ws, "agent_forbidden")
            return
        mine = [k for k in self.online if k[0] == user_id and k[1] != agent_id]
        if len(mine) >= MAX_AGENTS_PER_USER:
            await self.reject(ws, "agent_limit")
            return
        workspace = clip(hello.get("workspace"), 128).replace("\\", "/").rstrip("/").rsplit("/", 1)[-1]
        name = "服务端 Agent" if hosted else clip(hello.get("name"), 64) or agent_id
        workspace = "我的工作区" if hosted else workspace
        conn = AgentConn(ws, user_id, agent_id, name, workspace,
                         clip(hello.get("version"), 32), remote, ws.gateway_credential)
        for key in [k for k in self.seen if k[1] == agent_id and k[0] != user_id]:
            del self.seen[key]  # the machine now belongs to this account
        old = self.online.get((user_id, agent_id))
        if old is not None:
            await old.send({"type": "agent.replaced"})
            await self.agent_gone(old, reason="replaced")
            with contextlib.suppress(Exception):
                await old.ws.close(1000, "replaced")
        self.online[(user_id, agent_id)] = conn
        self.seen[(user_id, agent_id)] = {"name": conn.name, "workspace": conn.workspace, "last_seen": time.time(),
                                        "kind": "server" if hosted else "computer"}
        self.log("agent_connect", user=user_id, agent_id=agent_id, remote=remote, version=conn.version or None)
        await conn.send({"type": "agent.ready"})
        await self.resume(conn)
        try:
            async for message in ws:
                conn.last_seen = time.time()
                if isinstance(message, str) and len(message) <= MAX_TOOL_TEXT + 4096:
                    await self.from_agent(conn, message)
        except ConnectionClosed:
            pass
        finally:
            if self.online.get((user_id, agent_id)) is conn:
                del self.online[(user_id, agent_id)]
                self.seen[(user_id, agent_id)]["last_seen"] = time.time()
            if not await self.suspend(conn):
                await self.agent_gone(conn, reason="disconnected")
            self.log("agent_disconnect", user=user_id, agent_id=agent_id)

    async def reject(self, ws, code):
        with contextlib.suppress(Exception):
            await ws.send(json.dumps({"type": "error", "code": code}))
            await ws.close(1008, code)

    async def suspend(self, conn):
        """The computer dropped with a phone session attached: keep the session for RESUME_GRACE. Approvals
        already asked are denied (fail closed); the phone hears the computer is reconnecting."""
        link = conn.link
        if RESUME_GRACE <= 0 or link is None or link.detached or link.suspended is not None:
            return False
        conn.closed = True
        for confirm_id, (handle, task_id) in list(link.confirms.items()):
            handle.cancel()
            self.audit("agent.confirm_auto_denied", conn.user, agent_id=conn.agent_id, session=link.session_id,
                       confirm_id=confirm_id, reason="reconnecting")
        link.confirms.clear()
        key = (conn.user, conn.agent_id)
        loop = asyncio.get_running_loop()
        link.suspended = loop.call_later(RESUME_GRACE, lambda: loop.create_task(self.give_up(key, link)))
        self.waiting[key] = link
        with contextlib.suppress(ConnectionClosed, AttributeError):
            await link.client.send(json.dumps({"type": "agent.reconnecting"}))
        self.audit("agent.suspend", conn.user, agent_id=conn.agent_id, session=link.session_id)
        return True

    async def give_up(self, key, link):
        """The computer did not come back in time: the session ends as for any drop."""
        if self.waiting.get(key) is not link:
            return
        del self.waiting[key]
        link.suspended = None
        link.backlog.clear()
        await self.agent_gone(link.agent, reason="disconnected")

    async def resume(self, conn):
        """The same computer reconnected within the grace: re-attach its phone session and send what waited."""
        key = (conn.user, conn.agent_id)
        link = self.waiting.pop(key, None)
        if link is None:
            return
        if link.suspended is not None:
            link.suspended.cancel()
            link.suspended = None
        if link.detached:  # the phone ended meanwhile
            return
        old, link.agent = link.agent, conn
        old.link, conn.link = None, link
        style = getattr(link, "agent_prompt", None)
        await conn.send({"type": "session.attach", "session_id": link.session_id, "mode": link.mode,
                         "resume": True, **({"fresh_conversation": True} if getattr(link.session, "fresh_conversation", False) else {}),
                         **({"agent_prompt": style} if style else {})})
        backlog, link.backlog = link.backlog, []
        for payload in backlog:
            await conn.send(payload)
        with contextlib.suppress(ConnectionClosed, AttributeError):
            await link.client.send(json.dumps({"type": "agent.online"}))
        self.audit("agent.resume", conn.user, agent_id=conn.agent_id, session=link.session_id, backlog=len(backlog))

    async def to_agent(self, link, payload):
        """Frames for the computer; kept while it reconnects."""
        if payload.get("type") == "tool_call" and payload.get("name") == "delegate" \
                and payload.get("arguments", {}).get("kind") != "cancel":
            project = getattr(link, "demo_workspace", None)
            args = payload.get("arguments", {})
            if project and isinstance(args.get("text"), str):
                hint = (f"Active project: /workspace/amphion-demo-workspaces/{project}. "
                        "Read or edit files in this project. To navigate the preview, write .navigate.json "
                        "there with page (a relative page URL) and seq (the current timestamp).")
                payload = {**payload, "arguments": {**args, "text": hint + "\n\n" + args["text"]}}
            context = conversation_snapshot(link.session, scrub)
            if context:
                payload = {**payload, "conversation_context": context}
        if payload.get("type") == "tool_call":
            # Ids for the computer's own trace; older bridges ignore unknown fields.
            ids = trace_ids(payload)
            record_id = getattr(link.session, "record_id", None)
            payload = {**payload, **({"record_id": record_id} if record_id else {}),
                       **{k: ids[k] for k in ("call_id", "turn_id") if ids[k] is not None}}
        queued = link.suspended is not None
        trace = getattr(link, "trace", None)  # SessionLink; tests pass bare namespaces
        received = getattr(link, "trace_received", None)
        if trace is not None and received is not None and payload.get("type") == "tool_call":
            link.trace_received = None
            ids = trace_ids(payload)
            trace.write("model", "gateway", "tool_call", received, call_id=ids["call_id"], turn_id=ids["turn_id"],
                        forwarded_to_agent=True)
        if trace is not None:
            trace.write("gateway", "agent", payload.get("type"), payload, **trace_ids(payload),
                        agent_id=link.agent.agent_id, queued=queued or None)
        if queued:
            if len(link.backlog) < MAX_BACKLOG:
                link.backlog.append(payload)
            return
        await link.agent.send(payload)

    async def agent_gone(self, conn, reason):
        """Agent dropped or was replaced while attached: tell the phone, fail running work in the model."""
        conn.closed = True
        link, conn.link = conn.link, None
        if link is None or link.detached:
            return
        link.detached = True
        link.session.link = None
        self.runtime.close(link)
        failures = max(link.outstanding, len(link.running))
        with contextlib.suppress(ConnectionClosed, AttributeError):
            await link.client.send(json.dumps({"type": "agent.offline"}))
        # Pending confirmations are denied; their tasks end with the others below.
        for confirm_id, (handle, task_id) in list(link.confirms.items()):
            handle.cancel()
            link.running.setdefault(task_id, "")
            if reason == "replaced":  # the old connection is still open for a moment
                await conn.send({"type": "confirm.response", "confirm_id": confirm_id, "approve": False})
            self.audit("agent.confirm_auto_denied", conn.user, agent_id=conn.agent_id, session=link.session_id,
                       confirm_id=confirm_id, reason=reason)
        link.confirms.clear()
        for task_id, title in list(link.running.items()):  # cards on the phone must not stay "running"
            await self.to_phone(link, {"type": "task.update", "session_id": link.session_id, "task_id": task_id,
                                       "status": "failed", "title": title, "detail": "电脑已离线"})
        link.running.clear()
        for _ in range(failures):
            with contextlib.suppress(ConnectionClosed, AttributeError):
                await link.upstream.send(json.dumps({"type": "input.text", "role": "tool", "text": "result failed"}))
        self.audit("agent.offline", conn.user, agent_id=conn.agent_id, session=link.session_id, reason=reason,
                   failed_tasks=failures)

    async def from_agent(self, conn, message):
        try:
            frame = json.loads(message)
        except ValueError:
            return
        if not isinstance(frame, dict):
            return
        kind, link = frame.get("type"), conn.link
        if link is None or frame.get("session_id") != link.session_id:
            return  # stale or foreign session: ignore
        trace = getattr(link, "trace", None)
        if trace is None or kind == "session.memories":  # memories: in session.start's trace line
            return await self.handle_agent_frame(conn, link, kind, frame)
        ids = trace_ids(frame)
        trace.write("agent", "gateway", kind, frame, **ids, agent_id=conn.agent_id)
        link.trace_context = ids
        try:
            return await self.handle_agent_frame(conn, link, kind, frame)
        finally:
            link.trace_context = None

    async def handle_agent_frame(self, conn, link, kind, frame):
        if kind == "session.memories":
            memories = frame.get("memories")
            if link.memories is not None and not link.memories.done():
                link.memories.set_result([clip(m, 2000) for m in memories[:50] if isinstance(m, str)]
                                         if isinstance(memories, list) else [])
        elif kind == "input.text":
            text = frame.get("text")
            if frame.get("role") != "tool" or not isinstance(text, str) or len(text) > MAX_TOOL_TEXT:
                return
            if not self.runtime.accept_agent_frame(link, frame):
                return
            text = self.runtime.agent_input(link, text)
            if text is None:
                return
            if text.startswith("result ") and getattr(link.session, "monitor", None) is not None:
                self.gateway.watch(link.session, link.session.monitor.add, "tool", "agent_result", scrub(text))
            self.log("agent_tool_input", sid=link.session.id, agent_id=conn.agent_id,
                     terminal=text.startswith("result "), length=len(text))
            with contextlib.suppress(ConnectionClosed, AttributeError):
                payload = {"type": "input.text", "role": "tool", "text": text}
                if (getattr(link, "result_speech", False) and link.policy_mode == "model_native"
                        and conn.credential and conn.credential[0] == "hosted"
                        and text.partition("\n")[0] in ("result done", "result failed", "result stopped")):
                    spoken = text.partition("\n")[2].strip()
                    if 0 < len(spoken) <= 600 and "http://" not in spoken and "https://" not in spoken:
                        payload["spoken"] = spoken
                await link.upstream.send(json.dumps(payload, ensure_ascii=False))
            self.gateway.metrics.inc("agent_events", (("event", "tool_input"),))
        elif kind == "task.update":
            task_id, status = frame.get("task_id"), frame.get("status")
            if not isinstance(task_id, str) or not TASK_ID.match(task_id) or status not in TASK_STATUS:
                return
            if not self.runtime.accept_agent_frame(link, frame):
                return
            title = self.runtime.task_update(link, frame)
            self.log("agent_task", sid=link.session.id, agent_id=conn.agent_id, task_id=task_id,
                     status=status, steps=len(frame.get("steps", [])) if isinstance(frame.get("steps"), list) else 0)
            await self.to_phone(link, {"type": "task.update", "session_id": link.session_id, "task_id": task_id,
                                       "status": status, "title": title,
                                       **({"presentation": "dialogue"} if link.task_dialogue.get(task_id) else {}),
                                       "detail": scrub(clip(frame.get("detail"), 2000)), **task_extras(frame)})
        elif kind == "confirm.request":
            task_id, confirm_id = frame.get("task_id"), frame.get("confirm_id")
            if not all(isinstance(v, str) and TASK_ID.match(v) for v in (task_id, confirm_id)) \
                    or confirm_id in link.confirms:
                return
            if not self.runtime.accept_agent_frame(link, frame):
                return
            loop = asyncio.get_running_loop()
            link.confirms[confirm_id] = (loop.call_later(
                CONFIRM_TIMEOUT, lambda: loop.create_task(self.confirm_timeout(link, confirm_id))), task_id)
            self.audit("agent.confirm_request", conn.user, agent_id=conn.agent_id, session=link.session_id,
                       task_id=task_id, confirm_id=confirm_id, summary_len=len(clip(frame.get("summary"), 2000)))
            await self.to_phone(link, {"type": "confirm.request", "session_id": link.session_id, "task_id": task_id,
                                       "confirm_id": confirm_id, "summary": clip(frame.get("summary"), 2000)})

    async def to_phone(self, link, payload):
        session = link.session
        if payload.get("type") == "task.update" and getattr(session, "monitor", None) is not None:
            self.gateway.watch(session, session.monitor.task, payload)
        with contextlib.suppress(ConnectionClosed, AttributeError):
            await link.client.send(json.dumps(payload, ensure_ascii=False))

    async def confirm_timeout(self, link, confirm_id):
        if link.confirms.pop(confirm_id, None) is None or link.detached:
            return
        await link.agent.send({"type": "confirm.response", "confirm_id": confirm_id, "approve": False})
        self.audit("agent.confirm_timeout", link.agent.user, agent_id=link.agent.agent_id, session=link.session_id,
                   confirm_id=confirm_id)

    # --- phone session -------------------------------------------------------------------------
    async def attach(self, session, start, client, upstream):
        """Handle session.start with agent_id. Returns (rewritten start, None) or (None, error code)."""
        agent_id = start.pop("agent_id", None)
        if not isinstance(agent_id, str) or not AGENT_ID.match(agent_id):
            return None, "agent_offline"
        conn = self.online.get((session.user, agent_id))
        if conn is None:
            if self.owner_of(agent_id) - {session.user}:
                self.audit("agent.forbidden", session.user, agent_id=agent_id, session=f"s_{session.id}")
                return None, "agent_forbidden"
            return None, "agent_offline"
        if conn.link is not None:
            return None, "agent_busy"
        link = SessionLink(self, session, conn)
        link.client, link.upstream = client, upstream
        link.mode = start.get("mode", "delegation")
        project = start.pop("demo_workspace", None)
        # Only the signed-in account's hosted agent mounts these nine project directories.
        if isinstance(project, str) and project in PUBLIC_DEMOS and conn.credential and conn.credential[0] == "hosted":
            link.demo_workspace = project
        conn.link, session.link = link, link
        link.memories = asyncio.get_running_loop().create_future()
        record_id = getattr(session, "record_id", None)  # the call's trace id for the computer; old ones ignore it
        # 「服务端 Agent 提示词」: the account's own prompt, replacing the hosted DSH agent's persona (hosted/policy.mjs)
        style = getattr(session, "agent_style", None)
        link.agent_prompt = style if isinstance(style, str) and style and conn.credential \
            and conn.credential[0] == "hosted" else None
        await self.to_agent(link, {"type": "session.attach", "session_id": link.session_id,
                                   "mode": start.get("mode", "delegation"),
                                   **({"fresh_conversation": True} if getattr(session, "fresh_conversation", False) else {}),
                                   **({"record_id": record_id} if record_id else {}),
                                   **({"agent_prompt": link.agent_prompt} if link.agent_prompt else {})})
        try:
            memories = await asyncio.wait_for(asyncio.shield(link.memories), MEMORIES_TIMEOUT)
        except asyncio.TimeoutError:
            memories = []
        link.memories = None
        if link.detached:  # the agent dropped while we waited
            return None, "agent_offline"
        own = start.get("memories") if isinstance(start.get("memories"), list) else []
        start["memories"] = [m for m in own if isinstance(m, str)][:50] + (
            [] if getattr(session, "fresh_conversation", False) else memories)
        start = self.runtime.prepare_start(link, start)
        self.audit("agent.attach", session.user, agent_id=agent_id, session=link.session_id,
                   memories=len(memories))
        self.log("agent_attach", user=session.user, agent_id=agent_id, sid=session.id, memories=len(memories))
        return start, None

    async def from_phone(self, link, frame):
        """Phone control messages for the agent. Returns True when consumed (not for the model)."""
        kind = frame.get("type")
        if kind == "confirm.response":
            confirm_id = frame.get("confirm_id")
            pending = link.confirms.pop(confirm_id, None) if isinstance(confirm_id, str) else None
            if pending is None:
                return True
            pending[0].cancel()
            approve = frame.get("approve") is True
            await self.to_agent(link, {"type": "confirm.response", "confirm_id": confirm_id, "approve": approve})
            self.audit("agent.confirm", link.agent.user, agent_id=link.agent.agent_id, session=link.session_id,
                       confirm_id=confirm_id, approve=approve)
            return True
        if kind == "task.cancel":
            task_id = frame.get("task_id")
            if isinstance(task_id, str) and TASK_ID.match(task_id):
                self.runtime.cancel(link)
                await self.to_agent(link, {"type": "task.cancel", "session_id": link.session_id, "task_id": task_id})
                self.audit("agent.cancel", link.agent.user, agent_id=link.agent.agent_id, session=link.session_id,
                           task_id=task_id)
            return True
        if kind == "input.text" and frame.get("role", "user") == "user" and isinstance(frame.get("text"), str):
            self.runtime.typed(link, frame["text"])
            await self.to_agent(link, {"type": "user.text", "session_id": link.session_id, "text": frame["text"]})
        return False

    def observe_user(self, link, frame):
        return self.runtime.observe_user(link, frame)

    def observe_voice(self, link, frame):
        return self.runtime.observe_voice(link, frame)

    def observe_reply(self, link, frame):
        return self.runtime.observe_reply(link, frame)

    def start_waiting(self, link):
        return self.runtime.start_waiting(link)

    def schedule_hosted(self, link, **kwargs):
        return self.runtime.schedule_hosted(link, **kwargs)

    async def waiting_notice(self, link, **kwargs):
        return await self.runtime.waiting_notice(link, **kwargs)

    async def from_model(self, link, frame, **kwargs):
        return await self.runtime.from_model(link, frame, **kwargs)

    async def revoke(self, store):
        """Disconnect agents whose account or credential is no longer valid."""
        for conn in list(self.online.values()):
            if conn.credential and not store.credential_valid(conn.user, conn.credential):
                await conn.send({"type": "error", "code": "revoked"})
                with contextlib.suppress(Exception):
                    await conn.ws.close(1008, "revoked")

    async def detach(self, link):
        if link.detached:
            return
        link.detached = True
        self.runtime.close(link)
        if link.suspended is not None:  # the phone ended while the computer was reconnecting
            link.suspended.cancel()
            link.suspended = None
            link.backlog.clear()
            key = (link.agent.user, link.agent.agent_id)
            if self.waiting.get(key) is link:
                del self.waiting[key]
        for handle, _ in link.confirms.values():
            handle.cancel()
        link.confirms.clear()
        agent = link.agent
        if agent.link is link:
            agent.link = None
        await agent.send({"type": "session.detach", "session_id": link.session_id})
        self.audit("agent.detach", agent.user, agent_id=agent.agent_id, session=link.session_id,
                   open_tasks=len(link.running))
