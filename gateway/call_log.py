"""Per-call gateway record next to the model's recording, so audio, model events and gateway log of a call line up.

With DUPLEX_RECORD_DIR set (the model's --record-dir, same host), every session.start the gateway forwards gets a
``record_id`` (``<yyyymmdd-hhmmss>_<mode>-<8 hex>``, chosen here, never by the client). The batched model server
records the call into ``<DUPLEX_RECORD_DIR>/<record_id>/`` (flexislm-serve recording.py) and, when the call ends, the
gateway writes ``gateway.json`` into the same folder:

  record_id, sid, gateway pid, user_id (auth.db id; no name, no IP), client (web | app | pi), codec, mode,
  agent (a computer was attached), worker, started_at / ended_at (epoch, wall clock: the model's meta.t0 is on
  the same clock), end_reason, duration_s, bytes_in / bytes_out, ready_ms, stats (last input lag etc.),
  transcript (monitor.py entries: the user's words, typed text, replies with ``interrupted``, tool calls, task
  card status; ``ts`` epoch) and transcript_dropped.

  Also tts_requested / tts_line (the TTS chain picked and the one the call got) and ready_at (epoch of the
  model's session.ready).

During the call the gateway appends ``trace.jsonl`` (CallTrace) to the same folder: one JSON line per hop of a
delegation, so what each component received and sent can be followed end to end:

  {ts, record_id, call_uid, hop, from, to, type, call_id, turn_id, task_id, payload}

  hop: model->gateway (tool_call as received, session.ready), gateway->agent (the exact frame sent, with
  conversation_context), agent->gateway (task.update, input.text, confirm.request), gateway->model (session.start
  as forwarded, every injected input.text, session.end). call_uid is the record_id (globally unique; the sid
  restarts at 1 with every gateway restart). Payloads are scrubbed (credential-named keys and secret patterns),
  account instructions only as sha256 + length, each payload capped at TRACE_MAX_PAYLOAD bytes (``truncated``).

archive_recordings.py packs the folder as one unit and takes user_id from gateway.json. All writes run on one
background thread, in order (the session.end trace line lands before gateway.json); a failure is logged
(call_log_error) or counted (trace dropped) and never touches the conversation.
"""
import concurrent.futures
import hashlib
import json
import os
import re
import secrets
import time
from pathlib import Path

RECORD_ID_RE = re.compile(r"^\d{8}-\d{6}_[a-z]{1,16}-[0-9a-f]{8}$")
TRACE_NAME = "trace.jsonl"
TRACE_MAX_PAYLOAD = 16 * 1024          # bytes of one line's payload (UTF-8 JSON)
TRACE_MAX_LINES = 5000                 # per call; later lines are counted as dropped
TRACE_MAX_BYTES = 16 * 1024 * 1024     # per call
# Values of these keys never reach the trace (gateway_token, model_token, api_key, authorization, ticket, ...).
SECRET_KEY_RE = re.compile(r"(?:^|[_-])(?:token|secret|password|passwd|pwd|api[_-]?key|authorization|"
                           r"credential|ticket|cookie|signing[_-]?key)$", re.I)
HASHED_KEYS = ("account_instructions", "account_qa_system")  # the account's prompt: sha256 and length only


class CallLog:
    def __init__(self, root=None):
        root = os.environ.get("DUPLEX_RECORD_DIR", "") if root is None else root
        self.root = Path(root) if root else None
        self._executor = None

    @property
    def executor(self):
        """One writer thread: trace lines and gateway.json land in the order they were queued."""
        if self._executor is None:
            self._executor = concurrent.futures.ThreadPoolExecutor(max_workers=1, thread_name_prefix="call-log")
        return self._executor

    def flush(self):
        """Waits until everything queued so far is on disk (tests, shutdown)."""
        if self._executor is not None:
            self._executor.submit(lambda: None).result()

    def folder(self, record_id):
        if not self.enabled or not RECORD_ID_RE.match(record_id or ""):
            return None
        return self.root / record_id

    def trace(self, record_id, clean=lambda text: text):
        """The call's trace.jsonl writer; None while recording is off or the id is not one of ours."""
        folder = self.folder(record_id)
        return CallTrace(self, folder, record_id, clean) if folder is not None else None

    @property
    def enabled(self):
        return self.root is not None

    @staticmethod
    def new_id(mode):
        mode = re.sub(r"[^a-z]", "", str(mode or "").lower())[:16] or "call"
        return f"{time.strftime('%Y%m%d-%H%M%S')}_{mode}-{secrets.token_hex(4)}"

    @staticmethod
    def document(session, transcript, reason, duration, started_at, agent, tts_line=None):
        entries = [entry for entry, _ in transcript.entries] if transcript is not None else []
        ready_ms = session.ready_ms
        trace = getattr(session, "trace", None)
        return {"record_id": session.record_id, "sid": session.id, "gateway_pid": os.getpid(),
                "user_id": session.user, "client": session.client, "codec": session.codec,
                "mode": session.mode or "qa", "agent": agent,
                "worker": session.worker.name if session.worker is not None else None,
                "started_at": round(started_at, 3), "ended_at": round(started_at + duration, 3),
                "end_reason": reason, "duration_s": round(duration, 3), "bytes_in": session.bytes_in,
                "bytes_out": session.bytes_out, "ready_ms": ready_ms,
                "ready_at": round(started_at + ready_ms / 1000, 3) if isinstance(ready_ms, (int, float)) else None,
                "tts_requested": getattr(session, "tts_requested", None), "tts_line": tts_line,
                # the recognizer that wrote the user's words for this call (None: the voice model's own)
                "asr": session.captions.model if getattr(session, "captions", None) is not None else None,
                # silence sent to the model before the caller's audio: the recording's tracks start this much later
                "lead_in_s": getattr(session, "lead_in_s", 0.0),
                "stats": dict(session.stats),
                "transcript": entries, "transcript_dropped": transcript.dropped if transcript is not None else 0,
                **({"trace_lines": trace.lines, "trace_dropped": trace.dropped} if trace is not None else {})}

    def write(self, record_id, doc):
        folder = self.folder(record_id)
        if folder is None:
            return None
        folder.mkdir(parents=True, exist_ok=True)  # the model may not record (disk low): the log still lands
        tmp = folder / ".gateway.json.tmp"
        tmp.write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(folder / "gateway.json")
        return folder


def redact(value, clean, depth=0):
    """A JSON-able copy with credential-named keys blanked, account prompts hashed and strings scrubbed."""
    if depth > 12:
        return "[nested]"
    if isinstance(value, str):
        return clean(value)
    if isinstance(value, dict):
        out = {}
        for key, item in value.items():
            key = str(key)
            if SECRET_KEY_RE.search(key) and item not in (None, "", False):
                out[key] = "[redacted]"
            elif key in HASHED_KEYS and isinstance(item, str):
                out[key] = {"sha256": hashlib.sha256(item.encode()).hexdigest(), "chars": len(item)}
            else:
                out[key] = redact(item, clean, depth + 1)
        return out
    if isinstance(value, (list, tuple)):
        return [redact(item, clean, depth + 1) for item in value]
    if value is None or isinstance(value, (bool, int, float)):
        return value
    return clean(str(value))


def capped(payload):
    """The payload, or its JSON head marked truncated when it is larger than TRACE_MAX_PAYLOAD."""
    body = json.dumps(payload, ensure_ascii=False)
    size = len(body.encode())
    if size <= TRACE_MAX_PAYLOAD:
        return payload
    head = body.encode()[:TRACE_MAX_PAYLOAD - 256].decode("utf-8", "ignore")
    return {"truncated": True, "bytes": size, "head": head}


class CallTrace:
    """Appends the call's trace.jsonl (see the module doc). Building a line is synchronous and cheap; the
    append runs on CallLog's writer thread. Never raises into the conversation."""

    def __init__(self, calls, folder, record_id, clean):
        self.calls, self.path, self.record_id, self.clean = calls, folder / TRACE_NAME, record_id, clean
        self.lines = self.dropped = self.bytes = 0

    def write(self, src, dst, kind, payload, *, call_id=None, turn_id=None, task_id=None, **extra):
        try:
            if self.lines >= TRACE_MAX_LINES or self.bytes >= TRACE_MAX_BYTES:
                self.dropped += 1
                return
            line = {"ts": round(time.time(), 3), "record_id": self.record_id, "call_uid": self.record_id,
                    "hop": f"{src}->{dst}", "from": src, "to": dst, "type": kind,
                    "call_id": call_id, "turn_id": turn_id, "task_id": task_id,
                    **{k: v for k, v in extra.items() if v is not None},
                    "payload": capped(redact(payload, self.clean))}
            text = json.dumps(line, ensure_ascii=False, separators=(",", ":")) + "\n"
            self.lines += 1
            self.bytes += len(text.encode())
            self.calls.executor.submit(self._append, text)
        except Exception:
            self.dropped += 1

    def _append(self, text):
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)  # the model may not have created it yet
            fd = os.open(self.path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
            with os.fdopen(fd, "a", encoding="utf-8") as handle:
                handle.write(text)
        except Exception:
            self.dropped += 1
