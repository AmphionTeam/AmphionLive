"""Admin 「通话」: recorded calls as a list, and one call rebuilt hop by hop (who sent what to whom, when).

Reads, never writes, the per-call folders under DUPLEX_RECORD_DIR (call_log.py):

  gateway.json   the gateway's record at call end (user, mode, worker, times, end_reason, ready_ms, transcript, ...)
  meta.json      the model's recording header (t0, checkpoint, decode); events/frames ``t`` are relative to t0
  events.jsonl   model events: user.text (ASR deltas / final), reply.started/text/done, yield, tool_call,
                 client.* (frames the model got from the gateway), input.read, stats
  trace.jsonl    the gateway's per-hop trace (call_log.CallTrace): gateway<->model, gateway<->agent
  frames.jsonl   per-frame decode readout; only summarized here (yield score), streamed, never kept

plus, for server-agent calls, the hosted DSH's own trace lines for the call (read by the supervisor on the gateway's
behalf: /internal/trace), and the archive index (archive_recordings.py, sqlite, read-only) for calls whose local
folder was already purged ("只剩归档").

Everything is normalized to one event stream aligned to meta.t0:

  {id, t, from, to, type, summary, payload, source: {file, line}, turn, call_id?}

  from / to: user | gateway | model | agent (DSH or the user's computer) | dsh | llm (DSH's own model) | tool

plus ``turns`` (one per user utterance: what was said, what the model did, the delegation chain, what was spoken)
and ``flags`` (problem markers, see FLAGS). Payloads are scrubbed again with call_log.redact on the way out.

The list is cached per folder (keyed by the files' mtime/size), so paging over many calls re-parses only what
changed; frames.jsonl is read only for an opened call.
"""
import calendar
import difflib
import json
import os
import re
import sqlite3
import threading
import time
from pathlib import Path

from call_log import RECORD_ID_RE, redact

DELEGATE_TIMEOUT_S = float(os.environ.get("DUPLEX_CALLS_DELEGATE_TIMEOUT_S", "60"))
BARGE_YIELD_S = 1.5          # 插话未让话: a reply still open this long after the user's final, with no yield
NO_REPLY_S = 15.0            # 说了话不回复: no reply.started / tool_call this long after the user's final
LONG_RESULT_CHARS = 80       # 长结果原样口播: a result at least this long ...
VERBATIM_RATIO = 0.85        # ... spoken (nearly) word for word
SPOKEN_WITHIN_S = 12.0       # the first reply this soon after a result reached the model is taken as its 口播
ECHO_RATIO = 0.85            # 复读委派: delegate text this close to the assistant's own reply or the last result
UNPROMPTED_AFTER_S = 4.0     # 任务中自发回复: a reply this long after a delegate, with nothing new reaching the model
SUMMARY_CHARS = 160
MAX_EVENTS_LINES = 200000
MAX_FRAMES_LINES = 400000
LIST_CACHE = 4096
IN_PROGRESS = ("user_16k.pcm", "assistant_48k.f32", ".gateway.json.tmp")
TEXT_MARKER = "kept.json"   # archive_recordings.CALL_TEXT_MARKER: a purged call's text copy (audio only in the archive)
NORMAL_END = {"client_closed", "closed", "idle_timeout", "max_duration", "daily_limit", "admin_disconnect"}
CLARIFY_RE = re.compile(r"^\s*(?:请先补充|please\s+specify)", re.I)
RESULT_RE = re.compile(r"^result\s+(\w+)\s*(?:\n|$)", re.S)
# 催问派活: the whole delegate text is a status question (normalized with norm(): no spaces or punctuation)
STATUS_RE = re.compile(
    r"(?:uh|um|so|ok|okay|and|hey|呃|嗯|那|那么|请问)*(?:"
    r"(?:what's|whats|whatis|how's|hows|howis)(?:the|a|your|our|my)?(?:progress|status|update)(?:now|sofar|onit|ofit)?|"
    r"how(?:s|is|'s)(?:it|that|everything)going(?:now)?|any(?:progress|update|updates|news)(?:yet|now|sofar)?|"
    r"howlong(?:will|would|does|do|should|must)?(?:it|this|that|i|we)?(?:take|wait|need|havetowait)(?:now|still)?|"
    r"(?:are|is)(?:you|it|that)(?:still)?(?:done|ready|finished|working)(?:yet|now)?|"
    r"(?:你)?(?:还在查吗|还在处理吗|查到了吗|查得怎么样了?|好了没|好了吗|做好了吗|完成了吗|有结果了吗|"
    r"进度怎么样了?|进展如何|现在进度怎么样|还要多久|还需要多久|要等多久))")
PUNCT_RE = re.compile(r"[\s　，。、！？；：,.!?;:\"'“”‘’（）()《》<>【】\[\]…—\-]+")

# key -> label (the web shows the label; keys are the API's ``flag`` filter values)
FLAGS = {
    "dsh_clarify": "Agent 要求补充",
    "repeat_reply": "重复回复",
    "tool_failed": "工具失败",
    "delegate_timeout": "委派超时",
    "long_verbatim": "长结果原样口播",
    "barge_no_yield": "插话未让话",
    "no_reply": "说了话不回复",
    "abnormal_end": "异常结束",
    "echo_delegate": "复读委派",
    "progress_delegate": "催问派活",
    "unprompted_reply": "任务中自发回复",
}


def _clean(text):
    try:
        from agent_bridge import scrub_secrets
    except Exception:  # pragma: no cover - the gateway always has it
        return text
    return scrub_secrets(text)


def scrubbed(value):
    return redact(value, _clean)


def clip(text, size=SUMMARY_CHARS):
    text = " ".join(str(text or "").split())
    return text if len(text) <= size else text[:size - 1] + "…"


def norm(text):
    return PUNCT_RE.sub("", str(text or "")).lower()


def id_time(record_id):
    """Epoch of the folder name's local yyyymmdd-hhmmss (the gateway names folders with time.strftime)."""
    try:
        return time.mktime(time.strptime(record_id[:15], "%Y%m%d-%H%M%S"))
    except (ValueError, TypeError):
        return None


def iso_epoch(value):
    if isinstance(value, (int, float)):
        return float(value)
    if not isinstance(value, str) or not value:
        return None
    text = value.strip().replace("Z", "+00:00")
    match = re.match(r"^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?([+-]\d{2}):?(\d{2})$", text)
    if not match:
        return None
    y, mo, d, h, mi, s, frac, oh, om = match.groups()
    epoch = calendar.timegm((int(y), int(mo), int(d), int(h), int(mi), int(s), 0, 0, 0))
    offset = (abs(int(oh)) * 3600 + int(om) * 60) * (1 if not oh.startswith("-") else -1)
    return epoch - offset + (float(frac) if frac else 0.0)


def read_json(path):
    try:
        with open(path, encoding="utf-8") as handle:
            value = json.load(handle)
        return value if isinstance(value, dict) else None
    except (OSError, ValueError):
        return None


def read_lines(path, limit=MAX_EVENTS_LINES):
    """[(line number, object)] of a JSONL file; unreadable lines are skipped, a missing file is None."""
    try:
        handle = open(path, encoding="utf-8", errors="replace")
    except OSError:
        return None
    out = []
    with handle:
        for number, line in enumerate(handle, 1):
            if number > limit:
                break
            line = line.strip()
            if not line:
                continue
            try:
                value = json.loads(line)
            except ValueError:
                continue
            if isinstance(value, dict):
                out.append((number, value))
    return out


def result_parts(text):
    """'result done\\nbody' -> ('done', 'body'); other text -> (None, text)."""
    text = str(text or "")
    match = RESULT_RE.match(text)
    if not match:
        return None, text.strip()
    return match.group(1), text[match.end():].strip()


def frames_summary(path, threshold=None):
    """frames.jsonl in one pass: frame count and the yield score's peak (never the frames themselves)."""
    count, peak, peak_t, above, first_t = 0, None, None, 0, None
    try:
        handle = open(path, encoding="utf-8", errors="replace")
    except OSError:
        return None
    with handle:
        for number, line in enumerate(handle, 1):
            if number > MAX_FRAMES_LINES:
                break
            try:
                frame = json.loads(line)
            except ValueError:
                continue
            count += 1
            t, score = frame.get("t"), frame.get("p_yield")
            if first_t is None and isinstance(t, (int, float)):
                first_t = t
            if isinstance(score, (int, float)):
                if peak is None or score > peak:
                    peak, peak_t = score, t
                if threshold is not None and score >= threshold:
                    above += 1
    return {"frames": count, "yield_peak": None if peak is None else round(peak, 4), "yield_peak_at": peak_t,
            "yield_threshold": threshold, "frames_over_threshold": above if threshold is not None else None}


class Call:
    """One call folder, parsed. ``dsh`` is the hosted DSH's trace lines for it (or None) and ``dsh_state`` why."""

    def __init__(self, folder, dsh=None, dsh_state=None, frames=False):
        self.folder = Path(folder)
        self.record_id = self.folder.name
        self.gateway = read_json(self.folder / "gateway.json")
        self.meta = read_json(self.folder / "meta.json")
        self.recording = read_json(self.folder / "recording.json")
        self.model_events = read_lines(self.folder / "events.jsonl")
        self.trace = read_lines(self.folder / "trace.jsonl")
        self.dsh, self.dsh_state = dsh, dsh_state
        self.kept = read_json(self.folder / TEXT_MARKER)   # set: a text copy, the folder itself was purged
        self.live = self.kept is None and self.gateway is None and \
            any((self.folder / name).exists() for name in IN_PROGRESS)
        g, m = self.gateway or {}, self.meta or {}
        self.started_at = g.get("started_at") or m.get("t0") or id_time(self.record_id)
        self.t0 = m.get("t0") or g.get("started_at") or self.started_at or 0.0
        self.ended_at = g.get("ended_at") or m.get("ended")
        self.events, self.turns, self.delegations, self.flags, self.notes = [], [], [], {}, []
        self._build()
        self.frames = None
        if frames:
            threshold = (m.get("decode") or {}).get("yield_threshold")
            self.frames = frames_summary(self.folder / "frames.jsonl", threshold)
            if self.frames and isinstance(self.frames.get("yield_peak_at"), (int, float)) \
                    and self.frames["yield_peak_at"] > 1e9:  # frames carry epoch times
                self.frames["yield_peak_at"] = self.rel(self.frames["yield_peak_at"])

    # --------------------------------------------------------------- stream
    def rel(self, epoch):
        return None if epoch is None else round(float(epoch) - self.t0, 3)

    def add(self, t, src, dst, kind, summary, payload, file, line, **extra):
        event = {"id": 0, "t": t, "from": src, "to": dst, "type": kind, "summary": clip(summary),
                 "payload": payload, "source": {"file": file, "line": line}, "turn": None}
        event.update({k: v for k, v in extra.items() if v is not None})
        self.events.append(event)
        return event

    def flag(self, key, note, turn=None, event=None):
        self.flags[key] = self.flags.get(key, 0) + 1
        item = {"flag": key, "label": FLAGS[key], "text": note, "turn": turn, "event": event}
        self.notes.append(item)
        return item

    def _build(self):
        traced = bool(self.trace)
        self.asr_picked = bool((self.gateway or {}).get("asr"))
        self.utterances, self.replies, self.yields, self.model_calls, self.tool_inputs = [], [], [], [], []
        self._model(traced)
        self._gateway_transcript(traced)
        if traced:
            self._trace()
        if self.dsh:
            self._dsh()
        self.events.sort(key=lambda e: (e["t"] if e["t"] is not None else 1e12, e["source"]["file"], e["source"]["line"]))
        for index, event in enumerate(self.events):
            event["id"] = index
        self._turns(traced)
        self._flags()

    def _model(self, traced):
        """events.jsonl: collapse ASR deltas into one utterance and reply deltas into one reply."""
        file = "events.jsonl"
        pending, reply = None, None
        for line, e in self.model_events or []:
            kind, t = e.get("type"), e.get("t")
            if not isinstance(t, (int, float)):
                continue
            if kind == "user.text":
                if self.asr_picked:
                    continue  # the user's words come from the recognizer they picked (gateway.json transcript)
                if not e.get("final"):
                    if e.get("delta") and pending is None:
                        pending = (t, line)
                    continue
                text = e.get("text") or ""
                first_t, first_line = pending or (t, line)
                pending = None
                if not text.strip():
                    continue
                event = self.add(t, "user", "model", "user.text", text,
                                 scrubbed({"text": text, "first_delta_t": first_t, "first_delta_line": first_line}),
                                 file, line)
                self.utterances.append({"t_first": first_t, "t_final": t, "text": text, "event": event, "kind": "speech"})
            elif kind == "reply.started":
                reply = {"t_started": t, "frame": e.get("frame"), "text": "", "line": line, "done": None}
                reply["event"] = self.add(t, "model", "user", "reply.started", "", {"frame": e.get("frame")}, file, line)
                self.replies.append(reply)
            elif kind == "reply.text":
                if reply is not None and reply["done"] is None:
                    reply["text"] += e.get("delta") or ""
            elif kind == "reply.done":
                if reply is None or reply["done"] is not None:  # done without a start: keep it anyway
                    reply = {"t_started": t, "frame": e.get("frame"), "text": "", "line": line, "done": None,
                             "event": None}
                    self.replies.append(reply)
                text = e.get("text") if isinstance(e.get("text"), str) else reply["text"]
                reply.update(text=text, done=t, reason=e.get("reason"))
                reply["done_event"] = self.add(t, "model", "user", "reply.done", text,
                                               scrubbed({"text": text, "reason": e.get("reason"), "frame": e.get("frame"),
                                                         "started_line": reply["line"]}), file, line)
                if reply.get("event") is not None:
                    reply["event"]["summary"] = clip(text)
                    reply["event"]["payload"] = {"frame": reply["frame"], "text": text}
            elif kind == "yield":
                event = self.add(t, "model", "user", "yield", f"让话（yield {e.get('prob', '')}）",
                                 scrubbed({k: v for k, v in e.items() if k != "t"}), file, line)
                self.yields.append({"t": t, "event": event})
            elif kind == "tool_call":
                arguments = e.get("arguments") if isinstance(e.get("arguments"), dict) else {}
                text = arguments.get("text") or arguments.get("task") or e.get("text") or ""
                call = {"t": t, "name": e.get("name"), "arguments": arguments, "text": text}
                if not traced:  # with a trace the gateway's model->gateway line is the same hop
                    call["event"] = self.add(t, "model", "gateway", "tool_call", f"{e.get('name') or ''} {text}".strip(),
                                             scrubbed({k: v for k, v in e.items() if k != "t"}), file, line)
                self.model_calls.append(call)
            elif kind == "input.read":
                self.add(t, "model", "model", "input.read", "模型读入工具结果", scrubbed({k: v for k, v in e.items() if k != "t"}),
                         file, line)
            elif kind.startswith("client."):
                if traced and kind in ("client.session.start", "client.input.text", "client.session.end"):
                    # the same frames are in trace.jsonl as gateway->model; keep the model's receipt time for results
                    if kind == "client.input.text" and e.get("role") == "tool":
                        self.tool_inputs.append({"t": t, "text": e.get("text") or "", "spoken": e.get("spoken")})
                    continue
                payload = scrubbed({k: v for k, v in e.items() if k != "t"})
                if kind == "client.input.text":
                    role = e.get("role")
                    if role == "tool":
                        event = self.add(t, "gateway", "model", "input.text", e.get("text"), payload, file, line)
                        self.tool_inputs.append({"t": t, "text": e.get("text") or "", "spoken": e.get("spoken"),
                                                 "event": event})
                        continue
                    if role == "user" and (e.get("text") or "").strip():
                        event = self.add(t, "gateway", "model", "input.text", e.get("text"), payload, file, line)
                        self.utterances.append({"t_first": t, "t_final": t, "text": e.get("text"), "event": event,
                                                "kind": "typed"})
                        continue
                    self.add(t, "gateway", "model", "input.text", e.get("text"), payload, file, line)
                else:
                    self.add(t, "gateway", "model", kind[len("client."):], "", payload, file, line)

    def _gateway_transcript(self, traced):
        """gateway.json transcript: the captions (gateway ASR) the user saw; tool/task rows only without a trace.
        A call whose user picked another recognizer (gateway.json asr, e.g. Qwen3-ASR) takes the user's words from
        here, not from the voice model's own ASR in events.jsonl."""
        transcript = (self.gateway or {}).get("transcript") or []
        have_model = bool(self.model_events)
        words_here = not have_model or self.asr_picked
        for index, entry in enumerate(transcript):
            if not isinstance(entry, dict):
                continue
            t = self.rel(entry.get("ts"))
            kind, text = entry.get("kind"), entry.get("text") or ""
            source = ("gateway.json", f"transcript[{index}]")
            if kind in ("speech", "typed"):
                event = self.add(t, "user", "gateway", "caption" if kind == "speech" else "typed", text,
                                 scrubbed(entry), *source)
                if words_here:
                    self.utterances.append({"t_first": t, "t_final": t, "text": text, "event": event, "kind": kind})
            elif kind == "reply" and not have_model:
                event = self.add(t, "model", "user", "reply.done", text, scrubbed(entry), *source)
                self.replies.append({"t_started": t, "done": t, "text": text, "reason": "interrupted"
                                     if entry.get("interrupted") else None, "event": event, "done_event": event})
            elif kind in ("tool_call", "task", "agent_result") and not traced:
                src, dst = {"tool_call": ("model", "gateway"), "task": ("agent", "gateway"),
                            "agent_result": ("agent", "gateway")}[kind]
                label = {"tool_call": "tool_call", "task": "task.update", "agent_result": "input.text"}[kind]
                summary = text if kind != "task" else f"{entry.get('status') or ''} {entry.get('detail') or text}"
                self.add(t, src, dst, label, summary, scrubbed(entry), *source, task_id=entry.get("task_id"))

    def _trace(self):
        for line, e in self.trace:
            t = self.rel(e.get("ts") if isinstance(e.get("ts"), (int, float)) else iso_epoch(e.get("ts")))
            payload = e.get("payload")
            kind = e.get("type") or "?"
            src, dst = e.get("from") or "?", e.get("to") or "?"
            summary = ""
            if isinstance(payload, dict):
                if kind == "tool_call":
                    arguments = payload.get("arguments") if isinstance(payload.get("arguments"), dict) else {}
                    summary = f"{payload.get('name') or ''} {arguments.get('text') or arguments.get('task') or payload.get('text') or ''}"
                elif kind == "task.update":
                    summary = f"{payload.get('status') or ''} {payload.get('detail') or payload.get('title') or ''}"
                elif kind in ("session.end",):
                    summary = payload.get("reason") or ""
                else:
                    summary = payload.get("text") or payload.get("mode") or ""
            extra = {k: e.get(k) for k in ("call_id", "turn_id", "task_id", "agent_id") if e.get(k) is not None}
            self.add(t, src, dst, kind, summary, scrubbed({**{k: v for k, v in e.items() if k not in ("payload",)},
                                                           "payload": payload}), "trace.jsonl", line, **extra)

    def _dsh(self):
        for index, e in enumerate(self.dsh):
            if not isinstance(e, dict):
                continue
            t = self.rel(iso_epoch(e.get("ts")))
            payload = e.get("payload") if isinstance(e.get("payload"), dict) else {}
            kind = e.get("type") or "?"
            src, dst = e.get("from") or "dsh", e.get("to") or "dsh"
            if kind == "task.received":
                summary = payload.get("task_text") or ""
            elif kind in ("tool.call", "tool.result"):
                summary = f"{payload.get('tool') or ''}{' 失败' if payload.get('failed') else ''}"
            elif kind == "llm.draft":
                summary = payload.get("text") or f"{payload.get('tool_calls') or 0} 个工具调用"
            else:
                summary = payload.get("text") or ""
            extra = {k: e.get(k) for k in ("call_id", "turn_id", "task_id", "llm_call_id") if e.get(k) is not None}
            source = f"dsh:.livecode/{e.get('_file') or 'trace.jsonl'}"
            self.add(t, src, dst, kind, summary, scrubbed({k: v for k, v in e.items() if not k.startswith("_")}),
                     source, e.get("_line") or index + 1,
                     **extra)

    # --------------------------------------------------------------- delegations
    def _delegations(self, traced):
        """One entry per delegate tool call: what was sent, the DSH process, the result and what was spoken."""
        out = []
        if traced:
            by_call = {}
            for event in self.events:
                call_id = event.get("call_id")
                if call_id is None:
                    continue
                by_call.setdefault(call_id, []).append(event)
            for call_id, events in by_call.items():
                model = next((e for e in events if e["from"] == "model" and e["type"] == "tool_call"), None)
                sent = next((e for e in events if e["from"] == "gateway" and e["to"] == "agent"
                             and e["type"] == "tool_call"), None)
                head = model or sent
                if head is None:
                    continue
                payload = (head["payload"] or {}).get("payload") or {}
                arguments = payload.get("arguments") if isinstance(payload.get("arguments"), dict) else {}
                if payload.get("name") not in (None, "delegate") or arguments.get("kind") == "cancel":
                    continue
                sent_payload = ((sent or {}).get("payload") or {}).get("payload") or {}
                results = [e for e in events if e["from"] == "agent" and e["type"] == "input.text"
                           and str(((e["payload"] or {}).get("payload") or {}).get("text", "")).startswith("result ")]
                injected = [e for e in events if e["from"] == "gateway" and e["to"] == "model" and e["type"] == "input.text"
                            and str(((e["payload"] or {}).get("payload") or {}).get("text", "")).startswith("result ")]
                updates = [e for e in events if e["from"] == "agent" and e["type"] == "task.update"]
                result_event = results[-1] if results else (injected[-1] if injected else None)
                text = ((result_event or {}).get("payload") or {}).get("payload", {}).get("text") if result_event else None
                d = {"call_id": call_id, "t": head["t"], "text": arguments.get("text") or arguments.get("task")
                     or payload.get("text") or "", "events": [e["id"] for e in events],
                     "model_event": model and model["id"], "sent_event": sent and sent["id"],
                     "agent_id": (sent or {}).get("agent_id"),
                     "context": sent_payload.get("conversation_context"),
                     "updates": [{"t": e["t"], "event": e["id"], "status": ((e["payload"] or {}).get("payload") or {}).get("status"),
                                  "detail": ((e["payload"] or {}).get("payload") or {}).get("detail")} for e in updates],
                     "result_event": result_event and result_event["id"],
                     "injected_event": injected[-1]["id"] if injected else None,
                     "result_t": result_event and result_event["t"], "result_text": text,
                     "injected_t": injected[-1]["t"] if injected else None}
                out.append(d)
        else:
            # No ids without a trace: a result goes to the newest delegation still waiting before it (a newer task
            # supersedes an older one in the agent, so the older one usually never gets its own result).
            calls = [c for c in self.model_calls
                     if c.get("name") in (None, "delegate") and c["arguments"].get("kind") != "cancel"]
            results = {}
            for result in self.tool_inputs:
                waiting = [i for i, c in enumerate(calls) if c["t"] <= result["t"] and i not in results]
                if waiting:
                    results[waiting[-1]] = result
            for i, call in enumerate(calls):
                result = results.get(i)
                event = (result or {}).get("event")
                out.append({"call_id": None, "t": call["t"], "text": call["text"], "paired": "inferred",
                            "events": [call["event"]["id"]] if call.get("event") else [],
                            "model_event": call.get("event", {}).get("id"), "sent_event": None, "agent_id": None,
                            "context": None, "updates": [], "result_event": event and event["id"],
                            "injected_event": event and event["id"],
                            "result_t": result and result["t"], "result_text": result and result["text"],
                            "injected_t": result and result["t"]})
        # the model's own receipt time of a result (events.jsonl client.input.text), when the gateway's is missing
        for d in out:
            status, body = result_parts(d["result_text"]) if d["result_text"] is not None else (None, None)
            d["status"], d["result"] = status, body
            # DSH lines for this delegation
            dsh = [e for e in self.events if e["source"]["file"].startswith("dsh:") and d["call_id"] is not None
                   and e.get("call_id") == d["call_id"]]
            d["dsh"] = self._dsh_process(dsh) if dsh else None
            # what was spoken after the result reached the model
            at = d["injected_t"] if d["injected_t"] is not None else d["result_t"]
            spoken = None
            if at is not None:
                spoken = next((r for r in self.replies if r["t_started"] is not None
                               and at - 0.05 <= r["t_started"] <= at + SPOKEN_WITHIN_S), None)
            d["spoken"] = spoken and {"t": spoken["t_started"], "text": spoken.get("text"), "done": spoken.get("done"),
                                      "event": (spoken.get("event") or spoken.get("done_event") or {}).get("id")}
            if spoken is not None:
                spoken["for_result"] = True
        out.sort(key=lambda d: d["t"] if d["t"] is not None else 0)
        return out

    @staticmethod
    def _dsh_process(events):
        received = next((e for e in events if e["type"] == "task.received"), None)
        prompt = next((e for e in events if e["type"] == "task.prompt"), None)
        answer = next((e for e in reversed(events) if e["type"] == "answer.sent"), None)
        tools, open_calls = [], {}
        for e in events:
            payload = (e["payload"] or {}).get("payload") or {}
            if e["type"] == "tool.call":
                item = {"tool": payload.get("tool"), "t": e["t"], "event": e["id"], "failed": False, "duration_s": None}
                tools.append(item)
                open_calls[e.get("llm_call_id") or id(item)] = item
            elif e["type"] == "tool.result":
                item = open_calls.pop(e.get("llm_call_id"), None)
                if item is None:
                    item = {"tool": payload.get("tool"), "t": e["t"], "event": e["id"], "duration_s": None}
                    tools.append(item)
                item["failed"] = bool(payload.get("failed"))
                item["result_event"] = e["id"]
                if item["t"] is not None and e["t"] is not None:
                    item["duration_s"] = round(e["t"] - item["t"], 3)
        drafts = [e for e in events if e["type"] == "llm.draft"]
        start = received["t"] if received else events[0]["t"]
        end = answer["t"] if answer else events[-1]["t"]
        task_text = ((received or {}).get("payload") or {}).get("payload", {}).get("task_text") if received else None
        return {"received_t": received and received["t"], "received_event": received and received["id"],
                "task_text": task_text, "prompt_event": prompt and prompt["id"],
                "prompt": (((prompt or {}).get("payload") or {}).get("payload") or {}).get("text") if prompt else None,
                "tools": tools, "drafts": len(drafts), "answer_event": answer and answer["id"],
                "answer_t": answer and answer["t"],
                "duration_s": round(end - start, 3) if start is not None and end is not None else None,
                "events": [e["id"] for e in events]}

    # --------------------------------------------------------------- turns
    def _turns(self, traced):
        utterances = sorted(self.utterances, key=lambda u: u["t_first"] if u["t_first"] is not None else 0)
        self.delegations = self._delegations(traced)
        starts = [u["t_first"] for u in utterances]
        captions = [e for e in self.events if e["type"] in ("caption", "typed")]

        def turn_of(t):
            if t is None:
                return None
            index = 0
            for i, start in enumerate(starts):
                if start is not None and t >= start:
                    index = i + 1
            return index

        turns = []
        if any(turn_of(r["t_started"]) == 0 for r in self.replies) or any(turn_of(d["t"]) == 0 for d in self.delegations):
            turns.append({"index": 0, "opening": True, "t_start": 0.0, "user": None})
        for i, u in enumerate(utterances, 1):
            end = starts[i] if i < len(starts) else None
            caption = next((c for c in captions if c["t"] is not None and u["t_first"] - 1.0 <= c["t"] <= u["t_final"] + 3.0
                            and not c.get("_used")), None)
            if caption is not None:
                caption["_used"] = True
            turns.append({"index": i, "opening": False, "t_start": u["t_first"], "t_end": end,
                          "user": {"text": u["text"], "kind": u["kind"], "t_first": u["t_first"], "t_final": u["t_final"],
                                   "event": u["event"]["id"], "caption": caption and caption["summary"],
                                   "caption_event": caption and caption["id"]}})
        for c in captions:
            c.pop("_used", None)
        by_index = {turn["index"]: turn for turn in turns}
        for turn in turns:
            turn.update(replies=[], delegations=[], notes=[])
        for reply in self.replies:
            turn = by_index.get(turn_of(reply["t_started"]))
            if turn is None:
                continue
            turn["replies"].append({"t": reply["t_started"], "done": reply.get("done"), "text": reply.get("text"),
                                    "reason": reply.get("reason"), "for_result": bool(reply.get("for_result")),
                                    "event": (reply.get("event") or reply.get("done_event") or {}).get("id"),
                                    "done_event": (reply.get("done_event") or {}).get("id")})
        for index, d in enumerate(self.delegations):
            turn = by_index.get(turn_of(d["t"]))
            d["index"] = index
            if turn is not None:
                turn["delegations"].append(index)
                d["turn"] = turn["index"]
        for turn in turns:
            own = [r for r in turn["replies"] if not r["for_result"]]
            turn["action"] = "delegate" if turn["delegations"] else "reply" if own else "none"
            user = turn["user"]
            first = min([r["t"] for r in own] + [self.delegations[i]["t"] for i in turn["delegations"]], default=None)
            turn["response_t"] = first
            turn["latency_s"] = round(first - user["t_final"], 3) if user and first is not None else None
        for event in self.events:
            turn = turn_of(event["t"])
            event["turn"] = turn if turn in by_index else None
        self.turns = turns

    # --------------------------------------------------------------- flags
    def _flags(self):
        end_t = self.rel(self.ended_at) if self.ended_at else (self.events[-1]["t"] if self.events else 0)
        replies = [r for r in self.replies if r.get("done") is not None]
        # 重复回复: the same reply text twice or more in a row
        previous = None
        for reply in replies:
            key = norm(reply.get("text"))
            if key and previous is not None and key == norm(previous.get("text")):
                event = (reply.get("done_event") or {}).get("id")
                self.flag("repeat_reply", f"连续两次说了同样的话：「{clip(reply.get('text'), 40)}」", self.event_turn(event), event)
            previous = reply
        for d in self.delegations:
            turn = d.get("turn")
            if d["result"] is not None and CLARIFY_RE.match(d["result"] or ""):
                self.flag("dsh_clarify", f"服务端 Agent 没有执行，反问：「{clip(d['result'], 60)}」", turn, d["result_event"])
            if d["status"] in ("failed", "error"):
                self.flag("tool_failed", f"委派结果是失败：{clip(d['result'] or d['status'], 60)}", turn, d["result_event"])
            for update in d["updates"]:
                if update["status"] == "failed" and d["status"] not in ("failed", "error"):
                    self.flag("tool_failed", f"任务状态失败：{clip(update['detail'], 60)}", turn, update["event"])
                    break
            for tool in (d["dsh"] or {}).get("tools", []):
                if tool.get("failed"):
                    self.flag("tool_failed", f"工具 {tool.get('tool') or ''} 调用失败", turn, tool.get("result_event"))
            if d["t"] is not None:
                waited = (d["result_t"] - d["t"]) if d["result_t"] is not None else ((end_t or 0) - d["t"])
                if waited > DELEGATE_TIMEOUT_S:
                    note = (f"{round(waited)} 秒后才有结果" if d["result_t"] is not None
                            else f"委派后 {round(waited)} 秒到通话结束都没有结果")
                    self.flag("delegate_timeout", note, turn, d["sent_event"] or d["model_event"])
            spoken = d.get("spoken")
            if d["result"] and len(norm(d["result"])) >= LONG_RESULT_CHARS and spoken and spoken.get("text"):
                ratio = difflib.SequenceMatcher(None, norm(d["result"]), norm(spoken["text"])).ratio()
                if ratio >= VERBATIM_RATIO:
                    self.flag("long_verbatim", f"{len(d['result'])} 字的结果几乎原样读出（相似度 {ratio:.0%}）",
                              turn, spoken.get("event"))
        for turn in self.turns:
            user = turn.get("user")
            if not user or user["kind"] != "speech":
                continue
            final, first = user["t_final"], user["t_first"]
            # 插话未让话: a reply that started before the user spoke is still going 1.5 s after their final
            for reply in self.replies:
                if reply["t_started"] is None or reply["t_started"] >= first:
                    continue
                done = reply.get("done")
                if done is not None and done <= final:
                    continue
                if done is not None and done <= final + BARGE_YIELD_S:
                    continue
                if any(first <= y["t"] <= final + BARGE_YIELD_S for y in self.yields):
                    continue
                self.flag("barge_no_yield", f"用户插话说完 {BARGE_YIELD_S} 秒后，助手还在说", turn["index"], user["event"])
                break
            # 说了话不回复
            responded = any(first <= r["t_started"] <= final + NO_REPLY_S for r in self.replies if r["t_started"] is not None)
            responded = responded or any(first <= c["t"] <= final + NO_REPLY_S for c in self.model_calls)
            if not responded and end_t is not None and end_t - final >= NO_REPLY_S and not self.live:
                self.flag("no_reply", f"用户说完 {round(NO_REPLY_S)} 秒内助手没有回应", turn["index"], user["event"])
        self._delegate_flags()
        reason = (self.gateway or {}).get("end_reason")
        if self.gateway is not None:
            closed = any(e.get("type") == "client.session.end" for _, e in self.model_events or [])
            if reason not in NORMAL_END and not (reason == "upstream_closed" and closed):
                self.flag("abnormal_end", f"结束原因：{reason or '未知'}", None, None)
        if self.recording and self.recording.get("status") not in (None, "complete"):
            self.notes.append({"flag": None, "label": "录音不完整", "text": f"录音状态：{self.recording.get('status')}",
                               "turn": None, "event": None})
        for note in self.notes:
            turn = next((t for t in self.turns if t["index"] == note["turn"]), None)
            if turn is not None:
                turn["notes"].append(note)

    def _delegate_flags(self):
        """复读委派 / 催问派活 / 任务中自发回复 (2026-11-24 fe69267c): the voice model's delegate calls and replies
        around a running task. Waiting = a delegate with no result after it yet."""
        def similar(a, b):
            a, b = norm(a), norm(b)
            if len(a) < 6 or len(b) < 6:
                return False
            if a == b or (min(len(a), len(b)) >= 12 and (a in b or b in a)):
                return True
            return difflib.SequenceMatcher(None, a, b, autojunk=False).ratio() >= ECHO_RATIO

        def event_near(kind, t):
            near = [e for e in self.events if e["type"] == kind and e["t"] is not None and abs(e["t"] - t) <= 1.5]
            return min(near, key=lambda e: abs(e["t"] - t))["id"] if near else None

        calls = sorted((c for c in self.model_calls if c.get("name") == "delegate" and c.get("t") is not None),
                       key=lambda c: c["t"])
        inputs = sorted((x for x in self.tool_inputs if x.get("t") is not None), key=lambda x: x["t"])
        results = [x for x in inputs if RESULT_RE.match(x["text"] or "")]
        heard = sorted(u["t_first"] for u in self.utterances if u.get("t_first") is not None)
        started = [r for r in self.replies if r.get("t_started") is not None]

        def waiting_since(t):
            """The delegate call a task is still waiting on at t, if any."""
            before = [c for c in calls if c["t"] < t]
            if not before:
                return None
            last_result = max((x["t"] for x in results if x["t"] <= t), default=None)
            pending = [c for c in before if last_result is None or c["t"] > last_result]
            return pending[-1] if pending else None

        for call in calls:
            text, t = call.get("text") or "", call["t"]
            arguments = call.get("arguments") or {}
            if arguments.get("kind") == "cancel":
                continue
            event = (call.get("event") or {}).get("id") if call.get("event") else event_near("tool_call", t)
            turn = self.event_turn(event)
            reply = next((r for r in reversed(started) if r["t_started"] <= t), None)
            result = next((x for x in reversed(results) if x["t"] <= t), None)
            body = (result.get("spoken") or result_parts(result["text"])[1]) if result else ""
            if reply is not None and similar(text, reply.get("text")):
                self.flag("echo_delegate", f"把自己说的话当任务派出：「{clip(text, 40)}」", turn, event)
            elif body and similar(text, body):
                self.flag("echo_delegate", f"把 Agent 的结果又当任务派出：「{clip(text, 40)}」", turn, event)
            elif waiting_since(t) is not None and STATUS_RE.fullmatch(norm(text)):
                self.flag("progress_delegate", f"任务还在执行，催问进度又派了一次：「{clip(text, 40)}」", turn, event)
        for reply in started:
            t = reply["t_started"]
            call = waiting_since(t)
            if call is None or t - call["t"] < UNPROMPTED_AFTER_S:
                continue
            if any(call["t"] < x["t"] <= t for x in inputs) or any(call["t"] - 1.0 < h <= t for h in heard):
                continue
            event = (reply.get("event") or {}).get("id")
            self.flag("unprompted_reply", f"任务未返回、用户也没说话，委派 {round(t - call['t'])} 秒后自己说："
                                          f"「{clip(reply.get('text'), 40)}」", self.event_turn(event), event)

    def event_turn(self, event_id):
        if event_id is None or event_id >= len(self.events):
            return None
        return self.events[event_id]["turn"]

    # --------------------------------------------------------------- views
    def coverage(self):
        g = self.gateway is not None
        mode = (self.gateway or {}).get("mode") or (self.meta or {}).get("mode")
        out = {"gateway": {"state": "ok" if g else ("live" if self.live else "missing")},
               "model": {"state": "ok" if self.model_events is not None else "missing"},
               "trace": {"state": "ok" if self.trace else "missing"},
               "dsh": self.dsh_state or ({"state": "n/a"} if mode != "delegation" else
                                         {"state": "missing", "reason": "no_gateway_trace" if not self.trace
                                          else "not_requested"})}
        if not self.trace:
            out["trace"]["reason"] = "no_trace_file"
        if not g:
            out["gateway"]["reason"] = "in_progress" if self.live else "no_gateway_json"
        return out

    def agent_ids(self):
        return sorted({e.get("agent_id") for e in self.events if e.get("agent_id")})

    def summary(self):
        g, m = self.gateway or {}, self.meta or {}
        agents = self.agent_ids()
        duration = g.get("duration_s")
        if duration is None and self.ended_at and self.started_at:
            duration = round(self.ended_at - self.started_at, 3)
        checkpoint = m.get("checkpoint") or (self.trace_ready() or {}).get("model")
        return {"record_id": self.record_id, "user_id": g.get("user_id"), "mode": g.get("mode") or m.get("mode"),
                "client": g.get("client"), "agent": g.get("agent"),
                "agent_kind": "server" if any(a.startswith("srv-") for a in agents) else "computer" if agents else None,
                "worker": g.get("worker"), "asr": g.get("asr"), "tts_line": g.get("tts_line"), "tts_requested": g.get("tts_requested"),
                "model": os.path.basename(str(checkpoint)) if checkpoint else None,
                "started_at": self.started_at, "ended_at": self.ended_at, "duration_s": duration,
                "ready_ms": g.get("ready_ms"), "end_reason": g.get("end_reason"),
                "turns": sum(1 for t in self.turns if not t["opening"]), "delegations": len(self.delegations),
                "flags": dict(self.flags), "status": "live" if self.live else "ended" if self.gateway else "incomplete",
                "archived_only": False, "traced": bool(self.trace),
                # local: the folder with audio is still here; archived: only text kept, audio in the archive package
                "audio": "archived" if self.kept is not None else "local",
                "purged_at": (self.kept or {}).get("kept_at")}

    def trace_ready(self):
        for event in self.events:
            if event["type"] == "session.ready" and event["source"]["file"] == "trace.jsonl":
                return ((event["payload"] or {}).get("payload")) or {}
        return None

    def detail(self):
        g = self.gateway or {}
        return {**self.summary(), "t0": self.t0, "stats": g.get("stats"), "bytes_in": g.get("bytes_in"),
                "bytes_out": g.get("bytes_out"), "transcript_dropped": g.get("transcript_dropped"),
                "trace_lines": g.get("trace_lines"), "trace_dropped": g.get("trace_dropped"),
                "decode": (self.meta or {}).get("decode"), "recording": self.recording, "frames": self.frames,
                "coverage": self.coverage(), "events": self.events, "turns": self.turns,
                "delegations": self.delegations, "notes": self.notes,
                "flag_labels": FLAGS, "thresholds": {"delegate_timeout_s": DELEGATE_TIMEOUT_S, "barge_yield_s": BARGE_YIELD_S,
                                                     "no_reply_s": NO_REPLY_S, "long_result_chars": LONG_RESULT_CHARS}}


class CallIndex:
    """The admin list over DUPLEX_RECORD_DIR (+ the archive index), cached per folder signature."""

    def __init__(self, root, archive_index=None):
        self.root = Path(root) if root else None
        if archive_index is None:
            archive_index = os.environ.get("DUPLEX_ARCHIVE_INDEX")
            if archive_index is None and self.root is not None:
                archive_index = str(self.root.parent / "archive" / "index.sqlite")
        self.archive_index = Path(archive_index) if archive_index else None
        # archive_recordings.py keeps a call's text files here before it deletes the local folder (audio only in COS)
        text_root = os.environ.get("DUPLEX_CALL_TEXT_DIR")
        if text_root is None and self.archive_index is not None:
            text_root = str(self.archive_index.parent / "call-text")
        self.text_root = Path(text_root) if text_root else None
        self.lock = threading.Lock()
        self.cache = {}  # record_id -> (signature, summary)

    @property
    def enabled(self):
        return self.root is not None

    @staticmethod
    def signature(folder):
        sig = []
        for name in ("gateway.json", "events.jsonl", "trace.jsonl", "meta.json", "recording.json", TEXT_MARKER) \
                + IN_PROGRESS:
            try:
                st = os.stat(folder / name)
                sig.append((name, st.st_mtime_ns, st.st_size))
            except OSError:
                sig.append((name, None, None))
        return tuple(sig)

    def folder(self, record_id):
        if self.root is None or not RECORD_ID_RE.match(record_id or ""):
            return None
        path = self.root / record_id
        if path.is_dir() and not path.is_symlink():
            return path
        if self.text_root is not None:
            kept = self.text_root / record_id
            if kept.is_dir() and not kept.is_symlink() and (kept / TEXT_MARKER).is_file():
                return kept
        return None

    def summary(self, folder):
        sig = self.signature(folder)
        with self.lock:
            hit = self.cache.get(folder.name)
            if hit and hit[0] == sig:
                return hit[1]
        summary = Call(folder).summary()
        with self.lock:
            if len(self.cache) >= LIST_CACHE:
                self.cache.clear()
            self.cache[folder.name] = (sig, summary)
        return summary

    def local_ids(self):
        """Record ids with a readable folder: the recordings dir, plus the text copies of purged calls."""
        if self.root is None:
            return []
        names = set()
        for base in (self.root, self.text_root):
            if base is None:
                continue
            try:
                names.update(n for n in os.listdir(base) if RECORD_ID_RE.match(n))
            except OSError:
                pass
        return sorted(names, reverse=True)

    def archived(self, since, until, skip):
        """Calls whose folder is gone and that the archive index still knows (status purged)."""
        if self.archive_index is None or not self.archive_index.is_file():
            return [], None
        try:
            db = sqlite3.connect(f"file:{self.archive_index}?mode=ro", uri=True, timeout=1)
        except sqlite3.Error:
            return [], "archive_unreadable"
        try:
            rows = db.execute("SELECT session_id, mode, started, ended, duration_s, user_id, status, local_deleted_at "
                              "FROM sessions WHERE status = 'purged' ORDER BY session_id DESC LIMIT 20000").fetchall()
        except sqlite3.Error:
            return [], "archive_unreadable"
        finally:
            db.close()
        out = []
        for record_id, mode, started, ended, duration, user_id, status, deleted in rows:
            if not RECORD_ID_RE.match(record_id or "") or record_id in skip:
                continue
            start = iso_epoch(started) or id_time(record_id)
            if start is None or (since is not None and start < since) or (until is not None and start > until):
                continue
            try:
                duration = round(float(duration), 3) if duration not in (None, "") else None
            except ValueError:
                duration = None
            out.append({"record_id": record_id, "user_id": user_id or None, "mode": mode or None, "client": None,
                        "agent": None, "agent_kind": None, "worker": None, "tts_line": None, "tts_requested": None,
                        "model": None, "started_at": start, "ended_at": iso_epoch(ended), "duration_s": duration,
                        "ready_ms": None, "end_reason": None, "turns": None, "delegations": None, "flags": {},
                        "status": "archived", "archived_only": True, "traced": False, "purged_at": deleted,
                        "audio": "archived"})
        return out, None

    def list(self, since=None, until=None, users=None, mode=None, worker=None, flag=None, reason=None,
             limit=50, cursor=None):
        """Newest first. ``users``: a set of user ids (None: anyone). ``cursor``: the last record_id of the
        previous page. Returns {items, next_cursor, facets, archive_error}."""
        items, facets = [], {"workers": {}, "end_reasons": {}, "modes": {}}
        local = set()   # ids with a readable folder (a text copy without kept.json does not count)
        for record_id in self.local_ids():
            start = id_time(record_id)
            # folder names are local start times: skip folders outside the window without opening them (±1 day
            # of slack for a clock change between naming and the recorded epoch)
            if start is not None and since is not None and start < since - 86400:
                continue
            if start is not None and until is not None and start > until + 86400:
                continue
            folder = self.folder(record_id)
            if folder is None:
                continue
            local.add(record_id)
            items.append(self.summary(folder))
        archived, archive_error = self.archived(since, until, local)
        items += archived
        out = []
        for item in items:
            start = item["started_at"]
            if since is not None and (start is None or start < since):
                continue
            if until is not None and (start is None or start > until):
                continue
            for key, value in (("workers", item["worker"]), ("end_reasons", item["end_reason"]), ("modes", item["mode"])):
                if value:
                    entry = facets[key].setdefault(value, {"value": value, "count": 0})
                    entry["count"] += 1
                    if key == "workers" and item.get("tts_line"):
                        entry["tts_line"] = item["tts_line"]
            if users is not None and item["user_id"] not in users:
                continue
            if mode and item["mode"] != mode:
                continue
            if worker and item["worker"] != worker:
                continue
            if reason and item["end_reason"] != reason:
                continue
            if flag == "any" and not item["flags"]:
                continue
            if flag and flag != "any" and not item["flags"].get(flag):
                continue
            out.append(item)
        out.sort(key=lambda item: item["record_id"], reverse=True)
        if cursor:
            out = [item for item in out if item["record_id"] < cursor]
        page = out[:limit]
        return {"items": page, "next_cursor": page[-1]["record_id"] if len(out) > limit and page else None,
                "total": len(out) if not cursor else None,
                "facets": {k: sorted(v.values(), key=lambda x: -x["count"]) for k, v in facets.items()},
                "archive_error": archive_error}

    def archived_one(self, record_id):
        rows, _ = self.archived(None, None, set())
        return next((row for row in rows if row["record_id"] == record_id), None)

    def detail(self, record_id, dsh=None, dsh_state=None):
        folder = self.folder(record_id)
        if folder is None:
            return None
        return Call(folder, dsh=dsh, dsh_state=dsh_state, frames=True).detail()

    def peek(self, record_id):
        """The folder's user, mode and the agents of its trace (to decide whether the DSH trace is worth asking for)."""
        folder = self.folder(record_id)
        if folder is None:
            return None
        g = read_json(folder / "gateway.json") or {}
        agents = set()
        for _, line in read_lines(folder / "trace.jsonl") or []:
            if line.get("agent_id"):
                agents.add(line["agent_id"])
        return {"user_id": g.get("user_id"), "mode": g.get("mode") or (read_json(folder / "meta.json") or {}).get("mode"),
                "agent": g.get("agent"), "agents": sorted(agents), "traced": (folder / "trace.jsonl").is_file()}
