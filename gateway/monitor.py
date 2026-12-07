"""Admin conversation monitor: the text of live and recently ended voice sessions, in memory only.

The gateway already parses the small JSON text frames it relays (stats, session.ready, tool_call, ...). This module
only receives frames that were parsed anyway, appends a few short entries per turn and never touches audio, never
blocks the relay (no I/O, no awaits) and never writes to disk or logs: a gateway restart clears everything.

What is kept per session (each entry: seq, ts, role, kind, text, plus a few fields):
  user / speech      the user's own words: ``user.text`` lines when ``final`` (deltas are joined until then)
  user / typed       ``input.text`` with role=user sent by the client
  assistant / reply  ``reply.done`` text (or the ``reply.text`` deltas joined); ``interrupted`` when the reply
                     ended by ``yield`` / ``reason: "yield"``
  tool / tool_call   delegation: the tool name and its task description (``arguments.task|text|...``)
  task / task        delegation: task card title and status (each status change once)
Session start / end (mode, client, reason) are in the summary, not in the entries.

Limits (environment, see service.env.example):
  DUPLEX_MONITOR=0                       record nothing (the admin pages then say so)
  DUPLEX_MONITOR_KEEP_SECONDS=86400      ended sessions are kept this long ...
  DUPLEX_MONITOR_MAX_SESSIONS=200        ... and at most this many (oldest ended first out)
  DUPLEX_MONITOR_MAX_ENTRIES=500         per session; beyond it the oldest entries are dropped
  DUPLEX_MONITOR_MAX_BYTES=204800        per session (UTF-8 text); beyond it the oldest entries are dropped
"""
import collections
import os
import time

REPLY_BUFFER_CHARS = 20000      # reply.text deltas joined while a reply is open
ENTRY_TEXT_CHARS = 8000         # one entry's text is clipped to this
USER_SPEAKING_SECONDS = 2.0     # a non-final user.text delta this recent means "the user is talking"
TASK_FIELDS = ("task", "text", "description", "prompt", "instruction", "query", "goal")
MODEL_KINDS = frozenset(("reply.started", "reply.text", "reply.done", "yield", "user.text"))


def clip(value, limit=ENTRY_TEXT_CHARS):
    return value if len(value) <= limit else value[:limit] + "…"


def client_kind(user_agent):
    """web | app | pi from the WebSocket handshake: the Android shell appends ``LiveCodeAndroid`` to its WebView
    user agent; any other browser says ``Mozilla``; Pi (Node/undici) and scripts do not."""
    agent = user_agent or ""
    if "LiveCodeAndroid" in agent:
        return "app"
    if "Mozilla/" in agent:
        return "web"
    return "pi"


class Transcript:
    __slots__ = ("sid", "user", "client", "codec", "mode", "started", "ended", "end_reason", "entries", "seq",
                 "bytes", "dropped", "reply", "reply_len", "reply_open", "interrupted", "heard", "heard_at", "cut",
                 "session", "limits", "tasks")

    def __init__(self, session, client, limits):
        self.sid, self.user, self.client = session.id, session.user, client
        self.codec, self.mode, self.session = session.codec, session.mode, session
        self.started, self.ended, self.end_reason = time.time(), None, None
        self.entries = collections.deque()
        self.seq = self.bytes = self.dropped = 0
        self.reply, self.reply_len, self.reply_open, self.interrupted = [], 0, False, False
        self.heard, self.heard_at = [], 0.0
        self.cut = None  # the reply entry a yield just closed: its reply.done may still follow
        self.limits = limits  # (max_entries, max_bytes)
        self.tasks = {}  # task_id -> last status recorded

    # --- recording ------------------------------------------------------------------------
    def add(self, role, kind, text, **extra):
        text = clip(text)
        self.seq += 1
        entry = {"seq": self.seq, "ts": round(time.time(), 3), "role": role, "kind": kind, "text": text}
        entry.update(extra)
        entry_size = len(text.encode("utf-8", "replace")) + 64  # + rough per-entry overhead
        self.entries.append((entry, entry_size))
        self.bytes += entry_size
        max_entries, max_bytes = self.limits
        while self.entries and (len(self.entries) > max_entries or self.bytes > max_bytes):
            _, dropped_size = self.entries.popleft()
            self.bytes -= dropped_size
            self.dropped += 1
        return entry

    def model_frame(self, kind, frame):
        if kind == "reply.text":
            delta = frame.get("delta")
            if isinstance(delta, str) and self.reply_len < REPLY_BUFFER_CHARS:
                if not self.reply_open:
                    self.open_reply()
                self.reply.append(delta)
                self.reply_len += len(delta)
        elif kind == "reply.started":
            self.finish_reply(None)  # a reply that never got reply.done
            self.open_reply()
        elif kind == "yield":
            if self.reply_open:
                self.interrupted = True
                self.cut = self.finish_reply(None)
        elif kind == "reply.done":
            text = frame.get("text")
            if not self.reply_open and self.cut is not None:  # the done of a reply a yield already closed
                if isinstance(text, str) and text.strip():
                    self.cut["text"] = clip(text.strip())
                self.cut = None
                return
            if frame.get("reason") == "yield":
                self.interrupted = True
            if not self.reply_open and isinstance(text, str) and text.strip():
                self.open_reply()
            self.finish_reply(text if isinstance(text, str) else None)
        elif kind == "user.text":
            delta, final, text = frame.get("delta"), frame.get("final") is True, frame.get("text")
            if frame.get("snapshot") is True and isinstance(text, str):
                self.heard = [text[:4000]]
            if isinstance(delta, str) and delta and len(self.heard) < 2000:
                self.heard.append(delta)
            self.heard_at = time.monotonic()
            if final:
                line = text if isinstance(text, str) and text.strip() else "".join(self.heard)
                self.heard, self.heard_at = [], 0.0
                if line.strip():
                    self.add("user", "speech", line.strip())

    def open_reply(self):
        self.reply, self.reply_len, self.reply_open, self.interrupted, self.cut = [], 0, True, False, None

    def finish_reply(self, text):
        if not self.reply_open:
            return None
        joined = "".join(self.reply)
        line = text if text is not None and text.strip() else joined
        entry = None
        if line.strip() or self.interrupted:
            entry = self.add("assistant", "reply", line.strip(), interrupted=self.interrupted)
        self.reply, self.reply_len, self.reply_open, self.interrupted = [], 0, False, False
        return entry

    def typed(self, frame):
        text = frame.get("text")
        if frame.get("role", "user") == "user" and isinstance(text, str) and text.strip():
            self.add("user", "typed", text.strip())

    def tool_call(self, frame):
        name = frame.get("name") if isinstance(frame.get("name"), str) else "tool"
        arguments = frame.get("arguments") if isinstance(frame.get("arguments"), dict) else {}
        summary = next((arguments[k] for k in TASK_FIELDS if isinstance(arguments.get(k), str) and arguments[k].strip()),
                       "")
        if name == "memory" and isinstance(arguments.get("op"), str):
            summary = f"{arguments['op']} {summary}".strip()
        if not summary and isinstance(frame.get("text"), str):
            summary = frame["text"]
        self.add("tool", "tool_call", summary.strip(), name=name[:64])

    def task(self, payload):
        task_id, status = str(payload.get("task_id") or "")[:64], str(payload.get("status") or "")[:32]
        if self.tasks.get(task_id) == status:
            return
        self.tasks[task_id] = status
        title = payload.get("title") if isinstance(payload.get("title"), str) else ""
        self.add("task", "task", title.strip()[:200], task_id=task_id, status=status,
                 detail=payload.get("detail", "")[:2000], steps=payload.get("steps", [])[-8:])

    # --- views ------------------------------------------------------------------------------
    def speaking(self):
        if self.ended is not None:
            return None
        if self.reply_open:
            return "assistant"
        if self.heard_at and time.monotonic() - self.heard_at < USER_SPEAKING_SECONDS:
            return "user"
        return None

    def summary(self):
        session = self.session
        mode = (session.mode if session is not None else self.mode) or "qa"
        return {"sid": self.sid, "user": self.user, "client": self.client, "mode": mode, "codec": self.codec,
                "started_at": round(self.started, 3), "ended_at": round(self.ended, 3) if self.ended else None,
                "duration_s": round((self.ended or time.time()) - self.started, 1), "end_reason": self.end_reason,
                "live": self.ended is None, "speaking": self.speaking(), "entries": len(self.entries),
                "last_seq": self.seq, "dropped": self.dropped}

    def since(self, after):
        return [entry for entry, _ in self.entries if entry["seq"] > after]


class Monitor:
    def __init__(self, enabled=None, keep_seconds=None, max_sessions=None, max_entries=None, max_bytes=None):
        env = os.environ.get
        self.enabled = (env("DUPLEX_MONITOR", "1") != "0") if enabled is None else enabled
        self.keep_seconds = float(env("DUPLEX_MONITOR_KEEP_SECONDS", "86400") if keep_seconds is None else keep_seconds)
        self.max_sessions = int(env("DUPLEX_MONITOR_MAX_SESSIONS", "200") if max_sessions is None else max_sessions)
        self.limits = (int(env("DUPLEX_MONITOR_MAX_ENTRIES", "500") if max_entries is None else max_entries),
                       int(env("DUPLEX_MONITOR_MAX_BYTES", "204800") if max_bytes is None else max_bytes))
        self.live = {}
        self.recent = collections.OrderedDict()  # sid -> Transcript, oldest ended first

    def config(self):
        return {"enabled": self.enabled, "keep_seconds": self.keep_seconds, "max_sessions": self.max_sessions,
                "max_entries": self.limits[0], "max_bytes": self.limits[1]}

    def open(self, session, client):
        if not self.enabled:
            return None
        transcript = Transcript(session, client, self.limits)
        self.live[session.id] = transcript
        return transcript

    def close(self, transcript, reason):
        if transcript is None:
            return
        transcript.finish_reply(None)
        session = transcript.session
        if session is not None:
            transcript.mode, transcript.codec = session.mode or "qa", session.codec
        transcript.session, transcript.ended, transcript.end_reason = None, time.time(), reason
        transcript.heard, transcript.reply = [], []
        self.live.pop(transcript.sid, None)
        self.recent[transcript.sid] = transcript
        self.prune()

    def prune(self, now=None):
        cutoff = (now or time.time()) - self.keep_seconds
        while self.recent:
            sid, oldest = next(iter(self.recent.items()))
            if len(self.recent) > self.max_sessions or oldest.ended < cutoff:
                self.recent.pop(sid)
            else:
                break

    def get(self, sid):
        self.prune()
        return self.live.get(sid) or self.recent.get(sid)

    def ended(self):
        self.prune()
        return list(reversed(self.recent.values()))  # newest first
