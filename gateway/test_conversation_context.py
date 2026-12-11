import asyncio
import json
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock
from agent_bridge import AgentBridge, scrub
from conversation_context import snapshot, filler, MAX_CONTEXT_CHARS, MAX_CONTEXT_TURNS
from monitor import Transcript

class ContextTests(unittest.IsolatedAsyncioTestCase):
    def session(self, uid="alice"):
        s = SimpleNamespace(id=12, user=uid, codec="pcm", mode="delegation")
        s.monitor = Transcript(s, "web", (500, 204800))
        return s

    async def test_current_call_only_forwarded_without_changing_task_or_card(self):
        s = self.session()
        s.monitor.add("user", "speech", "我们计划周五去广州，两个人")
        s.monitor.add("assistant", "reply", "可以考虑高铁", interrupted=True)
        s.monitor.add("task", "task", "not a voice turn")
        s.monitor.typed({"text": "uuuuuuuuuu"})
        s.monitor.model_frame("user.text", {"text": "把刚才的安排整理一下", "snapshot": True})
        link = SimpleNamespace(session=s, suspended=None, agent=SimpleNamespace(send=AsyncMock()))
        frame = {"type": "tool_call", "name": "delegate", "arguments": {"kind": "task", "text": "整理安排"}}
        await AgentBridge.to_agent(None, link, frame)
        sent = link.agent.send.call_args.args[0]
        self.assertEqual(frame["arguments"], sent["arguments"])
        self.assertNotIn("conversation_context", frame)
        turns = sent["conversation_context"]["turns"]
        self.assertEqual([t["role"] for t in turns], ["user", "assistant", "user", "user"])
        self.assertNotIn("kind", turns[0])
        self.assertTrue(turns[1]["interrupted"])
        self.assertEqual(turns[2], {"role": "user", "text": "uuuuuuuuuu", "kind": "typed"})
        self.assertTrue(turns[3]["partial"])
        s.user = "bob"
        self.assertIsNone(snapshot(s))

    async def test_budget_secret_scrubbing_and_no_other_history(self):
        s = self.session()
        for _ in range(100): s.monitor.add("user", "speech", "长文本" * 1000)
        s.monitor.add("user", "typed", "key sk-abcdefghijklmnopqrstuvxyz")
        context = snapshot(s, scrub)
        self.assertLessEqual(len(context["turns"]), MAX_CONTEXT_TURNS)
        self.assertEqual(context["turns"][-1]["text"], "key sk-***")
        self.assertLessEqual(len(json.dumps(context["turns"], ensure_ascii=False)), MAX_CONTEXT_CHARS)
        self.assertNotIn("abcdefghijklmnop", str(context))
        self.assertIsNone(snapshot(self.session("other")))

    def test_earlier_questions_survive_filler_and_a_long_call(self):
        """20261120-172444: the weather question fell out of a 12-line window filled with 「我看看。」."""
        s = self.session()
        s.monitor.add("assistant", "reply", "在，说吧。")
        s.monitor.add("assistant", "reply", "在，说吧。")
        s.monitor.add("user", "speech", "查下新任今天的天气")
        s.monitor.add("assistant", "reply", "好，我查一下。")
        s.monitor.add("assistant", "reply", "深圳今天预计有小毛毛雨，现在约12℃。" + "出门记得带伞。" * 40)
        s.monitor.add("user", "speech", "东馆的天气呢")
        for i in range(12):
            s.monitor.add("user", "speech", f"去北京的规划呢{i}")
            s.monitor.add("assistant", "reply", "好，我看看去北京的规划。")
            s.monitor.add("assistant", "reply", "我看看。")
            s.monitor.add("assistant", "reply", "深圳到北京坐高铁要8到10小时。" * 3)
        s.monitor.add("user", "speech", "我刚刚问的你是哪里的天气")
        turns = snapshot(s)["turns"]
        texts = [t["text"] for t in turns]
        self.assertIn("查下新任今天的天气", texts)
        self.assertIn("东馆的天气呢", texts)
        self.assertEqual(texts[-1], "我刚刚问的你是哪里的天气")
        self.assertNotIn("我看看。", texts)
        self.assertNotIn("好，我查一下。", texts)
        self.assertEqual(texts.count("在，说吧。"), 0)
        older = next(t for t in turns if t["text"].startswith("深圳今天"))
        self.assertLessEqual(len(older["text"]), 161)
        self.assertLessEqual(len(json.dumps(turns, ensure_ascii=False)), MAX_CONTEXT_CHARS)

    def test_filler_is_only_short_content_free_acknowledgements(self):
        def f(text, role="assistant", **kw):
            return filler({"role": role, "text": text, **kw})
        for text in ("好，我查一下。", "我看看。", "好，我看看今天。", "在，说吧。", "好，我帮你规划一下。", "好，我重新查一下。"):
            self.assertTrue(f(text), text)
        for text in ("南京晴。", "嗯，好。", "深圳今天下雨，我再查查", "我看看。" * 5, "可以考虑高铁"):
            self.assertFalse(f(text), text)
        self.assertFalse(f("我看看。", role="user"))
        self.assertFalse(f("我看看。", partial=True))

    def test_user_words_outlast_assistant_lines_when_over_budget(self):
        s = self.session()
        for i in range(40):
            s.monitor.add("user", "speech", f"问题{i}：" + "字" * 60)
            s.monitor.add("assistant", "reply", "回答" + "答" * 300)
        turns = snapshot(s)["turns"]
        users = [t for t in turns if t["role"] == "user"]
        self.assertLessEqual(len(json.dumps(turns, ensure_ascii=False)), MAX_CONTEXT_CHARS)
        self.assertGreater(len(users), len(turns) - len(users))
        self.assertTrue(turns[-1]["text"].startswith("回答"))
