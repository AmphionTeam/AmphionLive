"""Conversation state/strategy regressions, with no GPU or model imports."""
import asyncio
import json
import os
import tempfile
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from conversation.config import RoutingConfig
from conversation.runtime import ConversationRuntime, ConversationState


class ConfigTests(unittest.TestCase):
    def test_server_configuration_validates_and_selects_users(self):
        config = RoutingConfig("legacy", 2.5, {"pilot": "model_native", "observe": "shadow"})
        self.assertEqual(config.for_user("pilot"), "model_native")
        self.assertEqual(config.for_user("other"), "legacy")
        for mode, timeout, users in (("client", 4, {}), ("legacy", float("nan"), {}),
                                     ("legacy", 0, {}), ("legacy", 4, {"u": "bad"}),
                                     ("legacy", 4, {"u": []}), ([], 4, {})):
            with self.assertRaises(ValueError):
                RoutingConfig(mode, timeout, users)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/"users.json"
            path.write_text('{"pilot":"model_native"}')
            with patch.dict(os.environ, {"DUPLEX_CONVERSATION_USERS_FILE": str(path),
                                         "DUPLEX_CONVERSATION_MODE": "legacy", "DUPLEX_DIRECT_REPLY_TIMEOUT": "2.5"}):
                self.assertEqual(RoutingConfig.from_env().for_user("pilot"), "model_native")


class RuntimeTests(unittest.IsolatedAsyncioTestCase):
    async def test_hosted_progress_reaches_voice_without_duplicate_gateway_reminders(self):
        runtime, link, _, _, model, _ = self.make(mode='legacy')
        runtime.start_waiting(link)
        self.assertTrue(link.waiting_active)
        self.assertIsNone(link.waiting_task)
        for report in ('progress\nReading the game code', 'progress\n还在查，稍等。'):
            self.assertEqual(runtime.agent_input(link, report), report)
        self.assertIsNone(runtime.agent_input(link, 'progress\n  '))
        await runtime.waiting_notice(link, initial=True)
        await runtime.waiting_notice(link)
        self.assertFalse(model)
        runtime.task_update(link, {'task_id': 't1', 'status': 'running', 'title': '路线', 'detail': '正在阅读来源'})
        self.assertIn('t1', link.running)
        link.outstanding = 1
        result = runtime.agent_input(link, 'result done\n已核实：23 + 45 = 68')
        self.assertEqual(result, 'result done\n已核实：23 + 45 = 68')
        self.assertEqual(link.outstanding, 0)
        self.assertFalse(link.waiting_active)

    async def test_explicit_status_question_can_still_be_answered_without_redelegation(self):
        runtime, link, agent, _, model, _ = self.make(mode='legacy')
        link.user_text, link.user_turn = '还在查吗？', 2
        link.outstanding = 1
        self.assertFalse(await runtime.from_model(link, self.call('还在查吗？')))
        self.assertFalse(agent)
        self.assertEqual(len(model), 1)
        self.assertTrue(model[0]['text'].startswith('progress\n'))

    async def test_legacy_direct_call_is_completed_with_the_current_question(self):
        runtime, link, agent, _, model, _ = self.make(mode='legacy')
        link.user_text, link.user_turn, link.mode = '你是谁能做什么？', 2, 'delegation'
        frame = self.call('你是谁能做什么？')
        self.assertFalse(await runtime.from_model(link, frame))
        self.assertFalse(agent)
        self.assertEqual(len(model), 1)
        self.assertTrue(model[0]['text'].startswith('result done\n'))
        self.assertIn(link.user_text, model[0]['text'])
        self.assertTrue(link.voice_gate)
        runtime.observe_voice(link, {'type': 'input.read', 'role': 'tool'})
        self.assertTrue(link.voice_gate)
        runtime.observe_voice(link, {'type': 'reply.started'})
        self.assertFalse(link.voice_gate)
        self.assertFalse(await runtime.from_model(link, frame))
        self.assertEqual(len(model), 1)

    def test_unverified_canonical_result_is_a_failure(self):
        from conversation.presentation import hosted_voice_result
        body = '本次结果未能完成可靠性核对，暂时无法给出已核实的结论，请稍后重试。'
        result = hosted_voice_result('result done\n' + body)
        self.assertTrue(result.startswith('result failed\n' + body))
        self.assertEqual(hosted_voice_result('result done\n已核实：23 + 45 = 68'),
                         'result done\n已核实：23 + 45 = 68')

    def test_unverified_dated_retrieval_is_not_a_success(self):
        from conversation.presentation import hosted_voice_result
        body = '未能从来源中核实你指定日期的信息，暂时不能确认具体时间、班次或可用情况。'
        self.assertTrue(hosted_voice_result('result done\n' + body).startswith('result failed\n' + body))

    def test_weather_result_has_a_complete_spoken_answer(self):
        from conversation.presentation import hosted_voice_result
        body = ('深圳（广东）2026-11-06：当前模型估算 29.1℃，大部晴朗；当日最高 29.5℃、最低 23.2℃，最高降水概率 100%。'
                '\n来源：Open-Meteo（模型估算，非台站实测） https://api.open-meteo.com/v1/forecast?latitude=22.5')
        result = hosted_voice_result('result done\n' + body)
        self.assertIn('最低约23度，最高约30度', result)
        self.assertTrue(result.startswith('result done\n深圳今天大部晴朗'))
        self.assertNotIn('逐字', result)
        self.assertNotIn('屏幕', result)
        self.assertNotIn('https://', result)

    def test_retrieval_speech_keeps_partial_evidence_limitations(self):
        from conversation.presentation import hosted_voice_result
        conclusion = '目前只能提供部分参考信息，未能完全核实你的问题。高铁约30分钟至1小时，票价以实时信息为准。'
        result = hosted_voice_result('result done\n' + conclusion + '\n来源：\nhttps://example.com/')
        self.assertTrue(result.endswith(conclusion))
        self.assertNotIn('https://', result)
        self.assertNotIn('屏幕', result)

    def test_spoken_result_excludes_audit_time_and_does_not_read_instructions(self):
        from conversation.presentation import hosted_voice_result
        result = hosted_voice_result('result done\n任务已经完成。\n复核时间：2026-11-08T10:00:00Z')
        self.assertEqual(result, 'result done\n任务已经完成。')
        result = hosted_voice_result('result done\n请先补充城市。')
        self.assertEqual(result, 'result failed\n请先补充城市。')
        for status in ('done', 'failed', 'stopped'):
            result = hosted_voice_result('result ' + status + '\nCould not verify this.\nChecked at: 2026-11-08T10:00:00Z')
            self.assertNotIn('2026', result)
            self.assertNotIn('Checked at', result)
        self.assertEqual(hosted_voice_result('result done\n请先补充城市。\n复核时间：2026-11-08'),
                         'result failed\n请先补充城市。')

    def test_retrieval_speech_does_not_quote_long_or_unsplit_outputs(self):
        from conversation.presentation import hosted_voice_result
        for body in ('README verification code: 7351', 'x' * 601 + '\n来源：\nhttps://example.com/',
                     'https://example.com/\n来源：\nhttps://example.com/'):
            self.assertEqual(hosted_voice_result('result done\n' + body), 'result done\n' + body)

    def make(self, mode="model_native", credential=("hosted",)):
        agent, phone, model, logs = [], [], [], []
        async def to_agent(link, frame):
            agent.append(frame)
        async def to_phone(link, frame):
            phone.append(frame)
        async def upstream(raw):
            model.append(json.loads(raw))
        transport = SimpleNamespace(gateway=SimpleNamespace(metrics=SimpleNamespace(inc=lambda *args: None)),
                                    log=lambda event, **fields: logs.append((event, fields)),
                                    to_agent=to_agent, to_phone=to_phone, clean_text=lambda text: text)
        runtime = ConversationRuntime(transport, RoutingConfig(mode))
        link = ConversationState()
        link.session = SimpleNamespace(id=17)
        link.session_id = "s_17"
        link.agent = SimpleNamespace(user="pilot", credential=credential, agent_id="srv-test")
        link.upstream = SimpleNamespace(send=upstream)
        runtime.configure(link)
        self.addAsyncCleanup(self.close, runtime, link)
        return runtime, link, agent, phone, model, logs

    async def close(self, runtime, link):
        runtime.close(link)
        await asyncio.sleep(0)

    @staticmethod
    def call(text="深圳今天的天气", kind="task", **extra):
        return {"type": "tool_call", "name": "delegate", "frame": 12,
                "arguments": {"kind": kind, "text": text}, **extra}

    def final(self, runtime, link, text):
        frame = {"text": text, "final": True}
        link.user_speech(frame)
        runtime.observe_user(link, frame)

    async def test_native_preserves_task_text_without_legacy_routing(self):
        runtime, link, agent, _, model, _ = self.make()
        with patch("conversation.runtime.hosted_turn_kind", side_effect=AssertionError("legacy decision")), \
                patch("conversation.runtime.legacy_tool_payload", side_effect=AssertionError("legacy rewrite")):
            self.final(runtime, link, "你会查天气吗")
            self.assertFalse(agent)
            call = self.call("查询天气能力示例")
            await runtime.from_model(link, call)
            self.assertEqual(agent[0]["arguments"], {"kind": "task", "text": "查询天气能力示例"})
            self.assertNotIn("original_user_text", agent[0])
            self.assertFalse(model)

    async def test_steer_ignores_generated_kind_without_superseding_running_work(self):
        runtime, link, agent, _, _, _ = self.make()
        first = await runtime.from_model(link, self.call(frame=1))
        calls = [self.call("Follow up", kind, **extra)
                 for extra in ({}, {"delegate_mode": "steer"})
                 for kind in ("task", "interrupt", "cancel")]
        calls.append(self.call(arguments={"text": "Follow up"}, delegate_mode="steer"))
        for number, call in enumerate(calls, start=2):
            call["frame"] = number
            raw = dict(call["arguments"])
            forwarded = await runtime.from_model(link, call)
            self.assertEqual(call["arguments"], raw)
            self.assertEqual(forwarded["arguments"], {"kind": "task", "text": "Follow up"})
            self.assertEqual(agent[-1]["arguments"], forwarded["arguments"])
            self.assertEqual(agent[-1]["delegate_mode"], "steer")
            self.assertFalse(link.cancelled)
        self.assertEqual(link.outstanding, 1 + len(calls))
        self.assertTrue(runtime.accept_agent_frame(link, {"type": "input.text", "text": "result done",
                                                        "conversation": first["conversation"]}))

    async def test_older_unmarked_delegates_still_reach_non_native_agents(self):
        for mode, credential in (("legacy", ("hosted",)), ("shadow", ("hosted",)), ("model_native", None)):
            runtime, link, agent, _, _, _ = self.make(mode, credential)
            link.user_text = "Check the weather online."
            for key in ("text", "task"):
                call = self.call(arguments={key: "Check the weather"})
                await runtime.from_model(link, call)
                self.assertEqual(agent[-1]["delegate_mode"], "steer")
                self.assertEqual(agent[-1]["arguments"]["kind"], "task")
                self.assertIn("Check the weather", agent[-1]["arguments"][key])

    async def test_legacy_only_honors_cancellation_from_its_own_policy(self):
        runtime, link, agent, _, _, _ = self.make(mode="legacy")
        link.user_text = "Check the weather online."
        forwarded = await runtime.from_model(link, self.call(kind="cancel"))
        self.assertFalse(link.cancelled)
        self.assertEqual(forwarded["arguments"]["kind"], "task")
        self.assertEqual(agent[-1]["arguments"]["kind"], "task")
        self.final(runtime, link, "Stop")
        await link.recovery_task
        self.assertTrue(link.cancelled)
        self.assertEqual(agent[-1]["arguments"]["kind"], "cancel")
        self.assertEqual(agent[-1]["conversation"]["origin"], "legacy_policy")

    async def test_native_dispatches_model_call_without_waiting_for_optional_asr(self):
        runtime, link, agent, phone, _, _ = self.make()
        link.user_speech({"delta": "请读取", "final": False})
        call = self.call("读取 README.md")
        self.assertIsNot(await runtime.from_model(link, call), False)
        self.assertEqual(len(agent), 1)
        self.final(runtime, link, "请读取 README.md")
        self.assertEqual(len(agent), 1)
        self.assertFalse(phone)
        self.assertIs(await runtime.from_model(link, self.call("读取 README.md")), False)
        self.assertFalse(link.asr_open)
        self.assertFalse(link.voice_gate)
        self.assertFalse(link.waiting_active)
        self.assertEqual(agent[0]["conversation"]["origin"], "model")

    async def test_native_dedupes_only_completed_repeats_in_the_same_known_utterance(self):
        runtime, link, agent, _, _, _ = self.make()
        task = "读取 README.md"

        async def emit(frame, text=task):
            return await runtime.from_model(link, self.call(text, frame=frame))

        def complete(call, status="done"):
            result = {"type": "input.text", "role": "tool", "text": f"result {status}\nFile result",
                      "conversation": call["conversation"]}
            self.assertTrue(runtime.accept_agent_frame(link, result))
            runtime.agent_input(link, result["text"])

        link.user_speech({"delta": "请读取", "final": False})
        first = await emit(1)
        # Pending work can still be joined by the Agent.
        self.assertTrue(await emit(2))
        complete(first)
        link.user_speech({"delta": "README.md", "final": False})
        self.assertFalse(await emit(3))
        self.assertTrue(await emit(4, "列出目录"))
        self.final(runtime, link, "请读取 README.md")
        self.assertFalse(await emit(5))

        link.user_speech({"delta": "再读一次", "final": False})
        retried = await emit(6)
        complete(retried, "failed")
        succeeded = await emit(7)
        complete(succeeded)
        self.assertFalse(await emit(8))

        runtime.typed(link, "请再读一次 README.md")
        self.assertTrue(await emit(9))
        self.assertEqual(len(agent), 6)

    async def test_native_cannot_infer_same_utterance_without_any_user_input_signal(self):
        runtime, link, agent, _, _, _ = self.make()
        first = await runtime.from_model(link, self.call(frame=1))
        self.assertTrue(runtime.accept_agent_frame(link, {"type": "input.text", "text": "result done",
                                                        "conversation": first["conversation"]}))
        self.assertTrue(await runtime.from_model(link, self.call(frame=2)))
        self.assertEqual(len(agent), 2)

    async def test_native_asr_never_injects_text_or_starts_a_silence_retry(self):
        runtime, link, agent, _, model, _ = self.make()
        link.reply_timeout = 0
        self.final(runtime, link, "深圳今天天气怎么样")
        await asyncio.sleep(0)
        self.assertIsNone(link.recovery_task)
        self.assertIsNone(link.direct_reply_task)
        self.assertFalse(model)
        self.assertFalse(agent)

    async def test_identical_new_turn_is_a_new_call_with_trusted_metadata(self):
        runtime, link, agent, _, _, _ = self.make()
        for frame in (12, 35):
            self.final(runtime, link, "再读一次 README.md")
            await runtime.from_model(link, self.call("读取 README.md", frame=frame, conversation={"origin": "client", "call_id": "spoof"}))
        self.assertEqual(len(agent), 2)
        contexts = [f["conversation"] for f in agent]
        self.assertNotEqual(contexts[0]["call_id"], contexts[1]["call_id"])
        self.assertEqual([c["turn_id"] for c in contexts], [1, 2])
        self.assertTrue(all(c["origin"] == "model" for c in contexts))

    async def test_invalid_schema_and_synthesized_native_call_never_execute(self):
        runtime, link, agent, _, _, _ = self.make()
        invalid = [self.call(""), self.call(kind="run"), {**self.call(), "name": "bash"},
                   self.call(arguments={"text": "test"}), self.call(kind="run", delegate_mode="steer"),
                   self.call(kind=None, delegate_mode="steer"), self.call("", delegate_mode="steer"),
                   self.call(arguments={"text": "test", "extra": True}, delegate_mode="steer"),
                   {**self.call(), "arguments": {"kind": "task", "text": "test", "extra": True}},
                   *[self.call(frame=frame) for frame in (None, -1, True, 1.5, "12")]]
        for call in invalid:
            self.assertIs(await runtime.from_model(link, call), False)
        self.assertIs(await runtime.from_model(link, self.call(), recovered=True), False)
        runtime.schedule_hosted(link)
        self.assertFalse(agent)

    async def test_concurrent_results_keep_their_voice_origin_and_task_card(self):
        runtime, link, agent, _, _, _ = self.make()
        await runtime.from_model(link, self.call("voice settings", frame=86))
        await runtime.from_model(link, self.call("language settings", frame=149))
        for request, task_id in zip(reversed(agent), ("language", "voice")):
            context = request["conversation"]
            card = {"type": "task.update", "task_id": task_id, "status": "done", "conversation": context}
            self.assertTrue(runtime.accept_agent_frame(link, card))
            self.assertEqual(runtime.task_update(link, card), request["arguments"]["text"])
            late = {"type": "input.text", "text": "progress\nEditing", "conversation": context}
            self.assertFalse(runtime.accept_agent_frame(link, late))
            self.assertEqual(runtime.agent_voice_input(link, late, late["text"])["agent_event"],
                             {"call_id": context["call_id"], "kind": "progress"})
            result = {"type": "input.text", "text": "result done\n" + task_id,
                      "conversation": context, "tool_call_frame": 999}
            self.assertTrue(runtime.accept_agent_frame(link, result))
            self.assertEqual(runtime.tool_input_origin(link, result), request["frame"])
            self.assertEqual(runtime.agent_input(link, result["text"]), result["text"])
            self.assertEqual(runtime.agent_voice_input(link, result, result["text"])["agent_event"],
                             {"call_id": context["call_id"], "kind": "result"})
            self.assertNotIn("agent_event", runtime.agent_voice_input(
                link, {**result, "conversation": {**context, "turn_id": -1}}, result["text"]))
            self.assertFalse(runtime.accept_agent_frame(link, result))
        self.assertEqual(link.outstanding, 0)

    async def test_generated_interrupt_keeps_both_results_correlated_once(self):
        runtime, link, agent, _, _, _ = self.make()
        self.final(runtime, link, "查深圳天气")
        await runtime.from_model(link, self.call())
        old = agent[-1]["conversation"]
        self.final(runtime, link, "改成广州")
        await runtime.from_model(link, self.call("改查广州天气", "interrupt", frame=36))
        current = agent[-1]["conversation"]
        self.assertEqual(link.outstanding, 2)
        def result(context):
            return {"type": "input.text", "text": "result done\n天气结果", "conversation": context}
        self.assertTrue(runtime.accept_agent_frame(link, result(old)))
        self.assertFalse(runtime.accept_agent_frame(link, result(old)))
        self.assertFalse(runtime.accept_agent_frame(link, result({"call_id": []})))
        self.assertFalse(runtime.accept_agent_frame(link, result({})))
        self.assertTrue(runtime.accept_agent_frame(link, result(current)))
        self.assertFalse(runtime.accept_agent_frame(link, result(current)))

    async def test_ui_cancel_allows_one_stopped_result_and_rejects_late_completion(self):
        runtime, link, agent, _, _, _ = self.make()
        self.final(runtime, link, "查天气")
        await runtime.from_model(link, self.call())
        context = agent[-1]["conversation"]
        runtime.cancel(link)
        self.assertFalse(runtime.accept_agent_frame(link, {"type": "input.text", "text": "result done", "conversation": context}))
        task = {"type": "task.update", "status": "stopped", "task_id": "t-1", "conversation": context}
        self.assertTrue(runtime.accept_agent_frame(link, task))
        stopped = {"type": "input.text", "text": "result stopped", "conversation": context}
        self.assertTrue(runtime.accept_agent_frame(link, stopped))
        self.assertFalse(runtime.accept_agent_frame(link, stopped))
        self.assertIn("已停止", runtime.agent_input(link, stopped["text"]))
        self.assertEqual(link.outstanding, 0)
        self.assertFalse(runtime.accept_agent_frame(link, {**task, "status": "done"}))
        self.assertFalse(runtime.accept_agent_frame(link, {**task, "status": "running"}))

    async def test_cancel_ack_cannot_revive_a_previously_superseded_task(self):
        runtime, link, agent, _, _, _ = self.make()
        await runtime.from_model(link, self.call())
        old = agent[-1]["conversation"]
        runtime.cancel(link)
        await runtime.from_model(link, self.call("改查广州天气", frame=36))
        current = agent[-1]["conversation"]
        runtime.cancel(link)
        for frame in ({"type": "task.update", "status": "stopped", "task_id": "t-1"},
                      {"type": "input.text", "text": "result stopped"}):
            self.assertFalse(runtime.accept_agent_frame(link, {**frame, "conversation": old}))
            self.assertTrue(runtime.accept_agent_frame(link, {**frame, "conversation": current}))

    async def test_memory_call_is_validated_and_deduplicated_without_creating_a_task(self):
        runtime, link, agent, _, _, _ = self.make()
        call = {"type": "tool_call", "frame": 12, "name": "memory", "arguments": {"op": "add", "text": "喜欢中文"}}
        self.assertIsNot(await runtime.from_model(link, call), False)
        self.assertIs(await runtime.from_model(link, dict(call)), False)
        self.assertEqual(len(agent), 1)
        self.assertEqual(link.outstanding, 0)

    async def test_terminal_card_cannot_be_reopened_by_late_progress(self):
        runtime, link, agent, _, _, _ = self.make()
        await runtime.from_model(link, self.call())
        context = agent[-1]["conversation"]
        self.assertTrue(runtime.accept_agent_frame(link, {"type": "task.update", "status": "done", "conversation": context}))
        self.assertFalse(runtime.accept_agent_frame(link, {"type": "task.update", "status": "running", "conversation": context}))

    async def test_shadow_observes_native_call_without_double_execution(self):
        runtime, link, agent, _, _, logs = self.make("shadow")
        link.user_speech({"delta": "深圳天气", "final": False})
        self.assertIs(await runtime.from_model(link, self.call()), False)
        self.final(runtime, link, "深圳天气")
        await link.recovery_task
        self.assertEqual(len(agent), 1)
        self.assertEqual(agent[0]["conversation"]["origin"], "legacy_policy")
        runtime.close(link)
        observed = [fields for event, fields in logs if event == "conversation_shadow_turn"]
        self.assertEqual(observed[-1]["legacy_kind"], "delegate")
        self.assertTrue(observed[-1]["model_delegate"])

    async def test_computer_path_and_client_mode_do_not_override_server_selection(self):
        runtime, link, _, _, _, _ = self.make("model_native", credential=None)
        self.assertEqual(link.policy_mode, "passthrough")
        start = runtime.prepare_start(link, {"memories": [], "conversation_mode": "model_native"})
        self.assertNotIn("conversation_mode", start)
        self.assertEqual(start["memories"], [])

    async def test_native_cancel_can_be_followed_by_a_new_model_task_without_asr(self):
        runtime, link, agent, _, _, _ = self.make()
        await runtime.from_model(link, self.call())
        old = agent[-1]["conversation"]
        runtime.cancel(link)
        self.assertIs(await runtime.from_model(link, self.call()), False)
        self.assertIsNot(await runtime.from_model(link, self.call("读 README.md", frame=50)), False)
        self.assertFalse(link.cancelled)
        self.assertEqual(len(agent), 2)
        self.assertEqual(link.outstanding, 1)
        self.assertFalse(runtime.accept_agent_frame(link, {"type": "input.text", "text": "result stopped", "conversation": old}))

    async def test_native_model_call_counter_has_no_session_lifetime_64_call_limit(self):
        runtime, link, agent, _, _, _ = self.make()
        for frame in range(70):
            self.assertIsNot(await runtime.from_model(link, self.call(frame=frame)), False)
        self.assertEqual(len(agent), 70)
        self.assertEqual(link.user_turn, 70)
        self.assertIs(await runtime.from_model(link, self.call("older", frame=5)), False)

    def test_native_start_does_not_inject_legacy_routing_memory(self):
        from conversation.capabilities import HOSTED_CAPABILITIES
        runtime, link, _, _, _, _ = self.make()
        self.assertEqual(runtime.prepare_start(link, {"memories": ["请简短回答"]})["memories"],
                         [HOSTED_CAPABILITIES, "请简短回答"])


if __name__ == "__main__":
    unittest.main()
