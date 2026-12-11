"""Per-session conversation orchestration, independent of gateway authentication and transport."""
import asyncio
import difflib
import json
import re
import time

from .config import POLICY_VERSION, RoutingConfig
from .legacy import HOSTED_REALTIME_POLICY, PROGRESS_REQUEST, hosted_turn_kind, legacy_tool_payload
from .capabilities import HOSTED_CAPABILITIES
from .presentation import WAITING_LINES, hosted_voice_result, waiting_phase

WAITING_QUIET_SECONDS = 2.5
WAITING_NOTICE_SECONDS = 4.0
DIRECT_REPLY_TIMEOUT = 4.0
ANSWERED_WITHIN = 5.0         # a reply this recent (or still playing) already answered a status question
# A status question about the running task, as the model words it in delegate text (normalized: no spaces or
# punctuation, casefolded). Whole-text match only, so a real request that mentions progress is never caught.
STATUS_QUESTION = re.compile(
    r"(?:uh|um|so|ok|okay|and|hey|呃|嗯|那|那么|请问)*(?:"
    r"(?:whats|whatis|hows|howis)(?:the|a|your|our|my)?(?:progress|status|update)(?:now|sofar|onit|ofit|ofthetask)?|"
    r"how(?:s|is)(?:it|that|everything)going(?:now)?|any(?:progress|update|updates|news)(?:yet|now|sofar)?|"
    r"howlong(?:will|would|does|do|should|must)?(?:it|this|that|i|we)?(?:take|wait|need|havetowait)(?:now|still)?|"
    r"how(?:much)?longleft|(?:are|is)(?:you|it|that)(?:still)?(?:done|ready|finished|working)(?:yet|now)?|"
    r"(?:are|is)(?:you|it)(?:done|finished)yet|(?:" + PROGRESS_REQUEST.pattern + r"))")
HEARTBEAT = re.compile(r"^(?:Thinking|思考中)\s*[（(]\d+\s*s", re.I)


def clip(value, limit):
    return value[:limit] if isinstance(value, str) else ""


class ConversationState:
    def __init__(self):
        self.outstanding = 0          # delegate tool_calls without a "result ..." yet
        self.running = {}             # task id -> title, while reported running / needs_confirm
        self.confirms = {}            # confirm_id -> (timeout handle, task id)
        self.memories = None          # Future while waiting for session.memories
        self.detached = False
        self.mode = "delegation"
        self.suspended = None         # timer handle while the computer reconnects within RESUME_GRACE
        self.backlog = []             # frames for the computer while suspended
        self.cancelled = False
        self.asr_open = False
        self.cancelled_utterance = False
        self.user_text = ""
        self.user_turn = 0
        self.delegated_turn = -1
        self.recovered_turn = -1
        self.recovery_task = None
        self.waiting_task = None
        self.waiting_active = False
        self.waiting_phase = "working"
        self.waiting_index = 0
        self.waiting_notice_at = self.voice_at = self.user_at = 0.0
        self.user_turn_at = 0.0       # start of the current native speech or typed turn
        self.voice_busy = False
        self.result_speech = False
        self.delegated_text = ""
        self.task_titles = {}
        self.dialogue_task = False
        self.task_dialogue = {}
        self.awaiting_clarification = False
        self.direct_notice_turn = -1
        self.voice_gate = False
        self.voice_gate_read = False
        self.direct_reply_task = None
        self.reply_turn = -1
        self.retried_turn = -1
        self.policy_mode = "passthrough"
        self.policy_version = POLICY_VERSION
        self.reply_timeout = DIRECT_REPLY_TIMEOUT
        self.call_sequence = 0
        self.shadow_turns = {}
        self.call_records = {}
        self.model_call_frame = -1
        # model_native guards (ConversationRuntime.native_guard / observe_voice); times are time.monotonic()
        self.user_frames = 0          # user.text frames seen: the model's ASR reaches this runtime
        self.reply_text = ""          # the reply being spoken now
        self.last_reply_text = ""
        self.reply_started_at = 0.0
        self.last_result_text = ""    # body of the last result given to the model
        self.last_progress_text = ""  # the agent's last substantive progress line (hosted progress stays off-voice)
        self.delegate_at = 0.0        # last accepted native delegate call
        self.tool_read_at = 0.0       # the model last read a tool input
        self.unprompted_gate_at = 0.0
        self.result_at = 0.0          # the last "result ..." given to the model
        self.issued = []              # [text, time, answered]: native delegate texts, for the stale-repeat guard

    def close_conversation(self):
        self.stop_waiting()
        self.stop_direct_reply()
        if self.recovery_task is not None:
            self.recovery_task.cancel()
            self.recovery_task = None

    def stop_direct_reply(self):
        if self.direct_reply_task is not None:
            self.direct_reply_task.cancel()
            self.direct_reply_task = None

    def stop_waiting(self):
        self.waiting_active = False
        if self.waiting_task is not None:
            self.waiting_task.cancel()
            self.waiting_task = None

    def waiting_due(self, now):
        return (self.waiting_active and not self.detached and not self.cancelled and not self.suspended
                and not self.confirms and not self.asr_open and not self.voice_busy
                and now - self.user_at >= 1.0 and now - self.voice_at >= WAITING_QUIET_SECONDS
                and now - self.waiting_notice_at >= WAITING_NOTICE_SECONDS)

    def user_speech(self, frame):
        self.user_at = time.monotonic()
        self.user_frames += 1
        if self.policy_mode == "model_native":
            final = frame.get("final") is True
            text = frame.get("text") if final or frame.get("snapshot") is True else None
            fragment = text or frame.get("delta")
            if isinstance(fragment, str) and fragment.strip():
                if not self.asr_open:
                    self.user_turn_at = self.user_at
                self.asr_open = True
            if final:
                self.asr_open = False
            return
        # Finish the utterance already in flight at cancellation before accepting a new turn.
        if isinstance(frame.get("delta"), str) and frame["delta"].strip():
            self.stop_direct_reply()
            if not self.asr_open:
                self.user_text = ""
                self.user_turn += 1
                self.voice_gate = self.voice_gate_read = False
            self.user_text = (self.user_text + frame["delta"])[-8000:]
            if not self.cancelled_utterance:
                self.cancelled = False
            self.asr_open = True
        if frame.get("final"):
            if isinstance(frame.get("text"), str) and frame["text"].strip():
                if not self.asr_open:
                    self.stop_direct_reply()
                    self.user_turn += 1
                    self.voice_gate = self.voice_gate_read = False
                    if not self.cancelled_utterance:
                        self.cancelled = False
                self.user_text = frame["text"][-8000:]
            self.asr_open = False
            self.cancelled_utterance = False


class ConversationRuntime:
    def __init__(self, transport, config=None):
        self.transport = transport
        self.gateway, self.log = transport.gateway, transport.log
        self.config = config or RoutingConfig.from_env()

    async def to_agent(self, link, payload):
        return await self.transport.to_agent(link, payload)

    async def to_phone(self, link, payload):
        return await self.transport.to_phone(link, payload)

    def configure(self, link):
        if link.agent.credential and link.agent.credential[0] == "hosted":
            link.policy_mode = self.config.for_user(getattr(link.agent, "user", ""))
        link.reply_timeout = self.config.reply_timeout
        self.log("conversation_policy", sid=link.session.id, mode=link.policy_mode, version=POLICY_VERSION)

    @staticmethod
    def policy_memories(link):
        if not link.agent.credential or link.agent.credential[0] != "hosted":
            return []
        return [HOSTED_CAPABILITIES if link.policy_mode == "model_native" else HOSTED_REALTIME_POLICY]

    def prepare_start(self, link, start):
        start["memories"] = self.policy_memories(link) + start["memories"]
        for name in ("conversation_mode", "routing_mode", "conversation"):
            start.pop(name, None)
        return start

    def typed(self, link, text):
        if text.strip():
            link.user_at = link.user_turn_at = time.monotonic()
            link.stop_direct_reply()
            link.cancelled = link.cancelled_utterance = False
            link.voice_gate = link.voice_gate_read = False
            link.user_text = text[-8000:]
            link.user_turn += 1

    @staticmethod
    def cancel(link):
        link.cancelled = True
        link.stop_waiting()
        link.stop_direct_reply()
        link.cancelled_utterance = link.asr_open
        for record in link.call_records.values():
            if not record["superseded"]:
                record["cancelled"] = True
            record["superseded"] = True

    def accept_agent_frame(self, link, frame):
        if link.policy_mode != "model_native" or frame.get("type") == "session.memories":
            return True
        context = frame.get("conversation")
        call_id = context.get("call_id") if isinstance(context, dict) else None
        record = link.call_records.get(call_id) if isinstance(call_id, str) else None
        if record is None or context != record["context"]:
            self.log("conversation_uncorrelated_result", sid=link.session.id)
            return False
        text = frame.get("text")
        if record["result_seen"] and (frame.get("type") == "confirm.request"
                or frame.get("type") == "task.update" and frame.get("status") in ("running", "needs_confirm")
                or frame.get("type") == "input.text"):
            return False
        stopped = (frame.get("type") == "input.text" and isinstance(text, str) and text.startswith("result stopped")
                   or frame.get("type") == "task.update" and frame.get("status") == "stopped")
        if record["superseded"] and not (link.cancelled and record.get("cancelled") and stopped):
            self.log("conversation_stale_result", sid=link.session.id, call_id=context["call_id"])
            return False
        if frame.get("type") == "input.text" and isinstance(text, str) and text.startswith("result "):
            if record["result_seen"]:
                return False
            record["result_seen"] = True
        if frame.get("type") == "task.update":
            status = frame.get("status")
            if record.get("terminal_task") and status in ("running", "needs_confirm"):
                return False
            if status in ("done", "failed", "stopped"):
                record["terminal_task"] = True
        return True

    def agent_input(self, link, text):
        if link.agent.credential and link.agent.credential[0] == "hosted":
            if not text.startswith("result "):
                link.waiting_phase = waiting_phase(text)
                body = text.split("\n", 1)[1].strip() if "\n" in text else ""
                if body and not HEARTBEAT.match(body):
                    link.last_progress_text = body[-600:]
                return None
            link.stop_waiting()
            checked = hosted_voice_result(text)
            link.awaiting_clarification = bool(re.search(r"请.*(?:补充|确认|告诉|提供)|需要先确认", text))
            if checked != text:
                self.log("agent_weather_voice_summary" if checked.startswith("result done\n")
                         else "agent_unavailable_voice_result", sid=link.session.id, agent_id=link.agent.agent_id)
            text = checked
        if text.startswith("result "):
            link.outstanding = max(0, link.outstanding - 1)
            link.last_result_text = (text.split("\n", 1)[1] if "\n" in text else "")[:4000]
            link.result_at = time.monotonic()
        if link.cancelled and text.startswith("result stopped"):
            text += "\n已停止，没有继续查。"
        return text

    def task_update(self, link, frame):
        task_id, status = frame["task_id"], frame["status"]
        title = clip(frame.get("title"), 200)
        if link.agent.credential and link.agent.credential[0] == "hosted":
            title = link.task_titles.setdefault(task_id, self.transport.clean_text(link.delegated_text)[:120] or "正在处理")
            link.task_dialogue.setdefault(task_id, link.dialogue_task)
            if status == "needs_confirm":
                link.task_dialogue[task_id] = False
            if len(link.task_titles) > 50:
                oldest = next(iter(link.task_titles))
                del link.task_titles[oldest]
                link.task_dialogue.pop(oldest, None)
        if status in ("running", "needs_confirm"):
            link.running[task_id] = clip(frame.get("title"), 200)
            if link.agent.credential and link.agent.credential[0] == "hosted" and status == "running":
                link.waiting_phase = waiting_phase(clip(frame.get("detail"), 2000))
        else:
            link.running.pop(task_id, None)
            if not link.running:
                link.stop_waiting()
        return title

    def shadow(self, link, *, model_call=None, final=False):
        if link.policy_mode != "shadow":
            return
        for turn in list(link.shadow_turns):
            if turn != link.user_turn or final:
                observed = link.shadow_turns.pop(turn)
                self.log("conversation_shadow_turn", sid=link.session.id, turn=turn, **observed)
        if final:
            return
        observed = link.shadow_turns.setdefault(link.user_turn, {"legacy_kind": "pending", "model_delegate": False})
        if not link.asr_open:
            observed["legacy_kind"] = hosted_turn_kind(link.user_text)
        if model_call is not None and model_call.get("name") == "delegate":
            observed["model_delegate"] = True

    def close(self, link):
        self.shadow(link, final=True)
        link.close_conversation()

    @staticmethod
    def valid_call(frame):
        arguments = frame.get("arguments")
        if not isinstance(arguments, dict):
            return False
        text = arguments.get("text")
        if not isinstance(text, str) or not text.strip() or len(text) > 8000:
            return False
        if frame.get("name") == "delegate":
            kinds = ("task", "interrupt", "cancel")
            if frame.get("delegate_mode") == "steer":
                return set(arguments) <= {"kind", "text"} and arguments.get("kind", "task") in kinds
            return set(arguments) == {"kind", "text"} and arguments.get("kind") in kinds
        if frame.get("name") == "memory":
            return set(arguments) == {"op", "text"} and arguments.get("op") in ("add", "remove")
        return False

    def observe_user(self, link, frame):
        if link.policy_mode == "model_native":
            return
        if not frame.get("final") or not link.user_text or link.detached or link.cancelled \
                or link.mode != "delegation" or not link.agent.credential or link.agent.credential[0] != "hosted":
            return
        self.shadow(link)
        kind = hosted_turn_kind(link.user_text)
        if kind == "direct" and link.awaiting_clarification and re.fullmatch(r"[\w\s\u3400-\u9fff]{1,24}[?？。]?[呢吗]?", link.user_text) \
                and not re.search(r"你|我|谢谢|你好|再见|解释|翻译|心情|记住|忘记|不用|算了|好的", link.user_text):
            kind = "delegate"
        if kind == "delegate":
            link.awaiting_clarification = False
        if kind == "direct":
            self.schedule_direct_reply(link)
        if kind in ("direct", "progress") or link.delegated_turn == link.user_turn:
            return
        if kind == "cancel":
            link.cancelled = True
            link.stop_waiting()
            if not (link.outstanding or link.running):
                return
        self.schedule_hosted(link, cancelling=kind == "cancel", event="agent_gateway_routed")

    def schedule_direct_reply(self, link):
        """Recover one unanswered spoken turn through the same model, without starting an Agent task."""
        turn, text = link.user_turn, link.user_text
        normalized = re.sub(r"[\W_]+", "", text).casefold()
        if link.reply_turn == turn or link.retried_turn == turn or re.fullmatch(
                r"嗯+|哦+|好(?:的|吧)?|知道了|明白了|收到|谢谢(?:你)?|多谢|ok|okay|thanks|thankyou", normalized):
            return
        link.stop_direct_reply()

        async def recover():
            try:
                await asyncio.sleep(link.reply_timeout)
                if (link.detached or link.cancelled or link.suspended or link.asr_open or link.voice_busy
                        or link.running or link.outstanding or link.confirms or link.waiting_active
                        or link.user_turn != turn or link.reply_turn == turn or link.retried_turn == turn):
                    return
                link.retried_turn = turn
                await link.upstream.send(json.dumps({"type": "input.text", "role": "user", "text": text},
                                                    ensure_ascii=False))
                self.log("voice_direct_reply_retry", sid=link.session.id, turn=turn, length=len(text))
            except asyncio.CancelledError:
                raise
            except Exception as error:
                self.log("voice_direct_reply_retry_failed", sid=link.session.id, error=type(error).__name__)
            finally:
                if link.direct_reply_task is asyncio.current_task():
                    link.direct_reply_task = None

        link.direct_reply_task = asyncio.create_task(recover())

    def observe_voice(self, link, frame):
        kind = frame.get("type")
        if kind == "session.ready":
            link.result_speech = frame.get("result_speech") is True
        if kind == "reply.started":
            link.reply_turn = link.user_turn
            link.stop_direct_reply()
        if link.policy_mode == "model_native":
            self.track_native_voice(link, kind, frame)
        if link.voice_gate:
            if kind == "input.read" and frame.get("role") == "tool":
                link.voice_gate_read = True
            elif kind == "reply.started" and link.voice_gate_read:
                link.voice_gate = link.voice_gate_read = False
                link.unprompted_gate_at = 0.0
        if kind in ("reply.started", "reply.text"):
            link.voice_busy = True
            link.voice_at = time.monotonic()
        elif kind in ("reply.done", "yield"):
            link.voice_busy = False
            link.voice_at = time.monotonic()

    def track_native_voice(self, link, kind, frame):
        """What the model says and reads, for native_guard; and the optional unprompted-reply gate."""
        now = time.monotonic()
        if kind == "input.read" and frame.get("role") == "tool":
            link.tool_read_at = now
        elif kind == "reply.text":
            delta = frame.get("delta") if isinstance(frame.get("delta"), str) else frame.get("text")
            if isinstance(delta, str):
                link.reply_text = (link.reply_text + delta)[-4000:]
        elif kind == "reply.done":
            text = frame.get("text")
            link.last_reply_text = (text if isinstance(text, str) else link.reply_text)[-4000:]
        elif kind == "reply.started":
            link.reply_text = ""
            link.reply_started_at = now
            gate = self.config.unprompted_gate
            if link.unprompted_gate_at:
                if link.user_at > link.unprompted_gate_at or link.tool_read_at > link.unprompted_gate_at:
                    link.voice_gate = link.voice_gate_read = False
                    link.unprompted_gate_at = 0.0
            elif gate and link.user_frames and not link.voice_gate and link.running \
                    and link.delegate_at and now - link.delegate_at >= gate and link.user_at <= link.delegate_at \
                    and link.tool_read_at <= link.delegate_at:
                # Nothing new reached the model since it delegated: what it starts saying now is its own guess
                # about a task that has not reported back (2026-11-24 fe69267c: "couldn't find anything").
                link.voice_gate, link.voice_gate_read = True, False
                link.unprompted_gate_at = now
                self.log("conversation_unprompted_reply_gated", sid=link.session.id,
                         after_s=round(now - link.delegate_at, 1))

    @staticmethod
    def similar(text, other):
        a, b = (re.sub(r"[\W_]+", "", value or "").casefold() for value in (text, other))
        if len(a) < 6 or len(b) < 6:
            return False
        if a == b or (min(len(a), len(b)) >= 12 and (a in b or b in a)):
            return True
        return difflib.SequenceMatcher(None, a, b, autojunk=False).ratio() >= 0.85

    async def native_guard(self, link, frame):
        """None to execute a native delegate call, else why it is dropped. Model text only, never ASR text.

        - echo_result: the call repeats the result the agent just returned (an agent talking to itself).
        - echo_reply: the call repeats the assistant's own reply while the user said nothing since the last call
          (needs the model's ASR to know that; without user.text frames it never applies).
        - status: a status question while a task runs is answered from the agent's own progress instead of being
          steered into (or interrupting) the running task.
        - stale: with no user speech or typing since, a status question, or a near-copy of a request that was
          already issued and answered (2026-11-24 fe69267c: the old "what's the progress?" again after the result).
          Needs the model's ASR, like echo_reply.
        """
        arguments = frame["arguments"]
        if not self.config.native_guards or frame.get("name") != "delegate" or arguments["kind"] not in ("task", "interrupt"):
            return None
        text = arguments["text"]
        if link.last_result_text and self.similar(text, link.last_result_text):
            return "echo_result"
        if link.user_frames and link.delegate_at and link.user_at <= link.delegate_at \
                and (self.similar(text, link.reply_text) or self.similar(text, link.last_reply_text)):
            return "echo_reply"
        # The task cards, not ``outstanding``: calls that joined a running card share one result, so the count drifts.
        if link.running and STATUS_QUESTION.fullmatch(re.sub(r"[\W_]+", "", text).casefold()):
            now = time.monotonic()
            if not (link.voice_busy or now - link.reply_started_at <= ANSWERED_WITHIN):
                chinese = re.search(r"[\u3400-\u9fff]", text)
                body = link.last_progress_text or ("原任务仍在执行，还没有最终结果。" if chinese
                                                   else "The task is still running; there is no final result yet.")
                await link.upstream.send(json.dumps({"type": "input.text", "role": "tool", "text": "progress\n" + body},
                                                    ensure_ascii=False))
            self.remember_issued(link, text, answered=True)
            return "status"
        if link.user_frames and self.stale(link, text):
            return "stale"
        return None

    @staticmethod
    def remember_issued(link, text, *, answered=False):
        link.issued.append([text, time.monotonic(), answered])
        del link.issued[:-32]

    def stale(self, link, text):
        """A transcript update within an open utterance does not ask to rerun a task."""
        issued = [entry for entry in link.issued if link.user_turn_at <= entry[1]]
        if not issued:
            return False
        if STATUS_QUESTION.fullmatch(re.sub(r"[\W_]+", "", text).casefold()):
            return True
        return any((answered or link.result_at > at) and self.similar(text, earlier) for earlier, at, answered in issued)

    async def waiting_notice(self, link, *, initial=False):
        if not link.waiting_active or link.detached or link.cancelled:
            return
        if link.agent.credential and link.agent.credential[0] == "hosted":
            self.log("agent_progress_voice_blocked", sid=link.session.id, initial=initial)
            return
        line = "好，我来看看。" if initial else WAITING_LINES[link.waiting_phase][link.waiting_index % 2]
        link.waiting_index += 1
        link.waiting_notice_at = time.monotonic()
        text = ("progress\n还没有最终结果。现在只说这一句：\u300c" + line
                + "\u300d。不要补充其他内容，不要说查到了或马上完成，不要提供任何事实结论。")
        await link.upstream.send(json.dumps({"type": "input.text", "role": "tool", "text": text}, ensure_ascii=False))
        self.log("agent_waiting_notice", sid=link.session.id, agent_id=link.agent.agent_id,
                 phase=link.waiting_phase, initial=initial)
        if getattr(link.session, "monitor", None) is not None:
            self.gateway.watch(link.session, link.session.monitor.add, "tool", "agent_progress", text)

    def start_waiting(self, link):
        link.stop_waiting()
        link.voice_gate = True
        link.voice_gate_read = False
        link.waiting_active = True
        link.waiting_phase = "working"
        link.waiting_index = 0
        link.waiting_notice_at = link.voice_at = time.monotonic()
        # Hosted task cards carry progress. Only terminal results or an explicit user status question
        # may enter the speech model; periodic notices make it repeat its own acknowledgement.
        if link.agent.credential and link.agent.credential[0] == "hosted":
            return

        async def keep_company():
            try:
                while link.waiting_active and not link.detached and not link.cancelled:
                    await asyncio.sleep(0.25)
                    if link.waiting_due(time.monotonic()):
                        await self.waiting_notice(link)
            except (ConnectionError, AttributeError):
                link.waiting_active = False
            except Exception as error:
                link.waiting_active = False
                self.log("agent_waiting_error", sid=link.session.id, error=type(error).__name__)
        link.waiting_task = asyncio.create_task(keep_company())

    def schedule_hosted(self, link, *, cancelling=False, event="agent_echo_recovered"):
        if link.policy_mode == "model_native":
            return
        link.stop_direct_reply()
        turn, text = link.user_turn, link.user_text
        link.delegated_turn = turn
        link.recovered_turn = turn
        if not cancelling:
            # A model reply already in flight has not seen the query's waiting notice or evidence.
            link.voice_gate = True
            link.voice_gate_read = False

        async def dispatch():
            if link.detached or (link.cancelled and not cancelling) or turn != link.user_turn:
                return
            try:
                call = {"type": "tool_call", "name": "delegate", "frame": -1, "text": text,
                        "arguments": {"kind": "cancel" if cancelling else "task", "text": text}}
                await self.from_model(link, call, recovered=True)
                if getattr(link.session, "monitor", None) is not None:
                    self.gateway.watch(link.session, link.session.monitor.tool_call, call)
                await self.to_phone(link, call)
                if not cancelling:
                    await self.waiting_notice(link, initial=True)
                self.log(event, sid=link.session.id, agent_id=link.agent.agent_id,
                         action="cancel" if cancelling else "delegate", turn=turn)
            except Exception as error:
                self.log("agent_gateway_dispatch_failed", sid=link.session.id, error=type(error).__name__)
        link.recovery_task = asyncio.create_task(dispatch())

    def observe_reply(self, link, frame):
        """Recover a verbatim question echo: it is neither an answer nor a delegation."""
        text = frame.get("text")
        if link.policy_mode == "model_native" or not isinstance(text, str) or not link.user_text or link.detached or link.cancelled \
                or link.mode != "delegation" or not link.agent.credential or link.agent.credential[0] != "hosted" \
                or link.outstanding or link.running or link.delegated_turn == link.user_turn:
            return
        if hosted_turn_kind(link.user_text) != "delegate":
            return
        normalize = lambda value: re.sub(r"[\W_]+", "", value).casefold()
        if len(normalize(text)) < 3 or normalize(text) != normalize(link.user_text):
            return
        self.schedule_hosted(link)

    async def from_model(self, link, frame, *, recovered=False):
        if frame.get("type") == "tool_call":
            if not recovered:
                self.shadow(link, model_call=frame)
            native = link.policy_mode == "model_native"
            if native:
                model_frame = frame.get("frame")
                if recovered or link.detached or not self.valid_call(frame) or type(model_frame) is not int or model_frame < 0:
                    self.log("conversation_invalid_call", sid=link.session.id)
                    return False
                if frame.get("name") == "delegate" and frame.get("delegate_mode") == "steer":
                    # Older attached agents use task for an ordinary instruction or follow-up.
                    # Keep the steer marker for agents that support literal submission.
                    # The steer contract's delegate takes text only (delegate_tool_override): a kind the model still
                    # writes is outside it. 11-22..27 such interrupts were mostly acknowledgements ("可以可以。",
                    # "Good, thanks. Bye.") while a task ran; honoring them would stop that task and drop its result.
                    frame = {**frame, "arguments": {**frame["arguments"], "kind": "task"}}
                # Model frames, rather than optional ASR captions, identify new actions. Old/replayed
                # frames cannot dispatch again; a later identical request is a new model decision.
                if model_frame <= link.model_call_frame:
                    self.log("conversation_duplicate_call", sid=link.session.id, turn=link.user_turn)
                    return False
                link.model_call_frame = model_frame
                reason = await self.native_guard(link, frame)
                if reason is not None:
                    self.log("conversation_native_call_dropped", sid=link.session.id, reason=reason,
                             kind=frame["arguments"]["kind"], outstanding=link.outstanding)
                    self.gateway.metrics.inc("agent_events", (("event", "native_call_dropped_" + reason),))
                    return False
                if frame.get("name") == "delegate" and frame["arguments"]["kind"] != "cancel":
                    link.delegate_at = time.monotonic()
                    self.remember_issued(link, frame["arguments"]["text"])
                link.user_turn += 1
                if frame.get("name") == "delegate" and frame["arguments"]["kind"] == "task":
                    if link.cancelled:
                        for record in link.call_records.values():
                            if record["delegate"] and not record["result_seen"]:
                                link.outstanding = max(0, link.outstanding - 1)
                            record["superseded"] = record["result_seen"] = True
                    link.cancelled = False
            if frame.get("name") == "delegate":
                arguments = frame.get("arguments") if isinstance(frame.get("arguments"), dict) else {}
                cancelling = isinstance(arguments, dict) and arguments.get("kind") == "cancel"
                if cancelling:
                    link.cancelled = True
                    link.stop_waiting()
                    link.cancelled_utterance = link.asr_open
                elif link.cancelled:
                    self.log("agent_cancelled_redelegate_blocked", sid=link.session.id, agent_id=link.agent.agent_id)
                    self.gateway.metrics.inc("agent_events", (("event", "cancelled_redelegate_blocked"),))
                    return False
                elif not native and not recovered and link.mode == "delegation" and link.asr_open \
                        and link.agent.credential and link.agent.credential[0] == "hosted":
                    # The final ASR owns routing. A premature model paraphrase can invent entities.
                    self.log("agent_waiting_final_asr", sid=link.session.id, agent_id=link.agent.agent_id)
                    return False
                elif not native and not recovered and link.mode == "delegation" and link.agent.credential \
                        and link.agent.credential[0] == "hosted" and hosted_turn_kind(link.user_text) == "direct":
                    if link.direct_notice_turn != link.user_turn:
                        link.direct_notice_turn = link.user_turn
                        link.voice_gate, link.voice_gate_read = True, False
                        await link.upstream.send(json.dumps({"type": "input.text", "role": "tool",
                            "text": "result done\nNo task was needed. The user asked: " + link.user_text
                                    + "\nAnswer their question directly in the user's language in one or two sentences."}, ensure_ascii=False))
                    self.log("agent_conversation_delegate_blocked", sid=link.session.id, agent_id=link.agent.agent_id)
                    return False
                elif not native and link.recovered_turn == link.user_turn and not recovered:
                    self.log("agent_echo_duplicate_blocked", sid=link.session.id, agent_id=link.agent.agent_id)
                    return False
                if not native and not cancelling and (link.outstanding or link.running) and link.agent.credential \
                        and link.agent.credential[0] == "hosted":
                    texts = [link.user_text, str(arguments.get("text") or arguments.get("task") or "")]
                    if any(PROGRESS_REQUEST.fullmatch(re.sub(r"[\W_]+", "", text).casefold()) for text in texts):
                        self.log("agent_progress_redelegate_blocked", sid=link.session.id, agent_id=link.agent.agent_id)
                        await link.upstream.send(json.dumps({"type": "input.text", "role": "tool",
                            "text": "progress\n原任务仍在执行，尚无最终结论。请回应当前进度，不要重新派活或提前宣布完成。"}, ensure_ascii=False))
                        return False
                if not cancelling:
                    link.delegated_turn = link.user_turn
                    link.delegated_text = arguments["text"] if native else link.user_text
                    link.dialogue_task = not native and bool(re.search(r"翻译|translate", link.user_text, re.I)) \
                        and not re.search(r"文件|目录|仓库|readme|\.[a-z]{1,5}\b", link.user_text, re.I)
                    if not native and link.mode == "delegation" and link.agent.credential and link.agent.credential[0] == "hosted":
                        self.start_waiting(link)
                link.outstanding += 1
            payload = dict(frame)
            payload["type"], payload["session_id"] = "tool_call", link.session_id
            if not native:
                payload = dict(legacy_tool_payload(link, frame), type="tool_call", session_id=link.session_id)
            link.call_sequence += 1
            frame["conversation"] = {
                "session_id": link.session_id, "turn_id": link.user_turn,
                "call_id": f"{link.session_id}:c{link.call_sequence}",
                "origin": "legacy_policy" if recovered else "model", "policy_version": link.policy_version,
            }
            if native:
                if frame.get("name") == "delegate" and frame["arguments"]["kind"] in ("interrupt", "cancel"):
                    for record in link.call_records.values():
                        if record["delegate"] and not record["result_seen"] and not record["superseded"]:
                            link.outstanding = max(0, link.outstanding - 1)
                        record["superseded"] = True
                link.call_records[frame["conversation"]["call_id"]] = {
                    "context": dict(frame["conversation"]), "superseded": False, "result_seen": False,
                    "delegate": frame.get("name") == "delegate",
                }
                if len(link.call_records) > 512:
                    del link.call_records[next(iter(link.call_records))]
            payload["conversation"] = dict(frame["conversation"])
            await self.to_agent(link, payload)
            link.reply_turn = link.user_turn
            link.stop_direct_reply()
            self.log("agent_tool_call", sid=link.session.id, agent_id=link.agent.agent_id,
                     name=clip(frame.get("name"), 64), outstanding=link.outstanding)
            self.gateway.metrics.inc("agent_events", (("event", "tool_call"),))
            return frame
