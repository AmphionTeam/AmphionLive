"""Per-session conversation orchestration, independent of gateway authentication and transport."""
import asyncio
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
        self.native_input_turn = 0
        self.native_speech_open = False
        self.native_completed_tasks: set[str] = set()

    def native_input_started(self):
        self.native_input_turn += 1
        self.native_completed_tasks.clear()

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
        if self.policy_mode == "model_native":
            final = frame.get("final") is True
            text = frame.get("text") if final or frame.get("snapshot") is True else None
            fragment = text or frame.get("delta")
            if isinstance(fragment, str) and fragment.strip():
                if not self.native_speech_open:
                    self.native_input_started()
                self.native_speech_open = True
            if final:
                self.native_speech_open = False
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
            link.stop_direct_reply()
            link.cancelled = link.cancelled_utterance = False
            link.voice_gate = link.voice_gate_read = False
            link.user_text = text[-8000:]
            link.user_turn += 1
            if link.policy_mode == "model_native":
                link.native_input_started()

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
        if (record.get("terminal_task") and frame.get("type") == "input.text"
                and isinstance(text, str) and text.startswith("progress\n")):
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
            request = record.get("input_request")
            if request and request[0] == link.native_input_turn and text.partition("\n")[0] == "result done":
                link.native_completed_tasks.add(request[1])
        if frame.get("type") == "task.update":
            status = frame.get("status")
            if record.get("terminal_task") and status in ("running", "needs_confirm"):
                return False
            if status in ("done", "failed", "stopped"):
                record["terminal_task"] = True
        return True

    @staticmethod
    def tool_input_origin(link, frame):
        """Called by the gateway after accept_agent_frame validates the agent envelope."""
        if link.policy_mode != "model_native" or link.cancelled:
            return None
        record = link.call_records[frame["conversation"]["call_id"]]
        return record.get("model_frame")

    @staticmethod
    def agent_voice_input(link, frame, text):
        """Forward progress and results with their validated delegation identity."""
        payload = {"type": "input.text", "role": "tool", "text": text}
        context = frame.get("conversation")
        if link.policy_mode != "model_native" or not isinstance(context, dict):
            return payload
        call_id = context.get("call_id")
        record = link.call_records.get(call_id) if isinstance(call_id, str) else None
        if not record or not record["delegate"] or context != record["context"]:
            return payload
        status = text.partition("\n")[0]
        if status == "progress":
            payload["agent_event"] = {"call_id": call_id, "kind": "progress"}
        elif status.startswith("result "):
            payload["agent_event"] = {"call_id": call_id, "kind": "result"}
        return payload

    def agent_input(self, link, text):
        if link.agent.credential and link.agent.credential[0] == "hosted":
            if not text.startswith("result "):
                link.waiting_phase = waiting_phase(text)
                # The backend sets the cadence. Forward every report from a running task, including activity updates.
                if text.startswith("progress\n") and text[9:].strip() and not (link.cancelled or link.detached):
                    return text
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
        if link.cancelled and text.startswith("result stopped"):
            text += "\n已停止，没有继续查。"
        return text

    def task_update(self, link, frame):
        task_id, status = frame["task_id"], frame["status"]
        title = clip(frame.get("title"), 200)
        if link.agent.credential and link.agent.credential[0] == "hosted":
            if link.policy_mode == "model_native" and frame.get("conversation"):
                title = link.call_records[frame["conversation"]["call_id"]]["task_title"]
            else:
                title = self.transport.clean_text(link.delegated_text)[:120]
            title = link.task_titles.setdefault(task_id, title or "正在处理")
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
            if frame.get("delegate_mode") == "steer" and set(arguments) == {"text"}:
                return True
            return set(arguments) == {"kind", "text"} and arguments.get("kind") in ("task", "interrupt", "cancel")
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
        if link.voice_gate:
            if kind == "input.read" and frame.get("role") == "tool":
                link.voice_gate_read = True
            elif kind == "reply.started" and link.voice_gate_read:
                link.voice_gate = link.voice_gate_read = False
        if kind in ("reply.started", "reply.text"):
            link.voice_busy = True
            link.voice_at = time.monotonic()
        elif kind in ("reply.done", "yield"):
            link.voice_busy = False
            link.voice_at = time.monotonic()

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
        # The hosted backend sends its own progress. Avoid a second stream of gateway reminders.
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
            steer = frame.get("name") == "delegate" and frame.get("delegate_mode") == "steer"
            if (native or steer) and not self.valid_call(frame):
                self.log("conversation_invalid_call", sid=link.session.id)
                return False
            if steer:
                # Keep the raw model frame for diagnostics. A steer can never cancel or replace a task.
                frame = dict(frame, arguments={**frame["arguments"], "kind": "task"})
            input_request = None
            if native:
                model_frame = frame.get("frame")
                if recovered or link.detached or type(model_frame) is not int or model_frame < 0:
                    self.log("conversation_invalid_call", sid=link.session.id)
                    return False
                # Old/replayed model frames cannot dispatch again, even when ASR is unavailable.
                if model_frame <= link.model_call_frame:
                    self.log("conversation_duplicate_call", sid=link.session.id, turn=link.user_turn)
                    return False
                link.model_call_frame = model_frame
                if frame.get("name") == "delegate" and frame["arguments"]["kind"] == "task":
                    if link.native_input_turn:
                        task_text = frame["arguments"]["text"].strip()
                        input_request = (link.native_input_turn, task_text)
                        if task_text in link.native_completed_tasks and not link.cancelled:
                            self.log("conversation_duplicate_call", sid=link.session.id, turn=link.user_turn,
                                     reason="completed_in_same_utterance")
                            return False
                    if link.cancelled:
                        for record in link.call_records.values():
                            if record["delegate"] and not record["result_seen"]:
                                link.outstanding = max(0, link.outstanding - 1)
                            record["superseded"] = record["result_seen"] = True
                    link.cancelled = False
                link.user_turn += 1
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
                    "input_request": input_request,
                    "model_frame": model_frame if frame.get("name") == "delegate" else None,
                    "task_title": self.transport.clean_text(frame["arguments"]["text"])[:120],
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
