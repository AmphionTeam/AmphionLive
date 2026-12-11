import unittest
from types import SimpleNamespace
from public_conversation import skip_public_completed_turn_delegate as skip

def session(spoken, user="public-test", entries=None, *, reply_open=False):
    entries = list(entries or [])
    if spoken and not reply_open:
        entries.append(({"role": "assistant", "text": spoken}, 0))
    return SimpleNamespace(user=user, monitor=SimpleNamespace(reply_open=reply_open, entries=entries))

def frame(text, **extra):
    return {"name": "delegate", "arguments": {"text": text, **extra}}

class PublicConversationTests(unittest.TestCase):
    def test_completed_switches_are_general_across_targets_and_phrasing(self):
        cases = [
            ("Can this be in Chinese?", "可以，我会说中文。"),
            ("Can this be in English?", "可以，我会用英文回答。"),
            ("Can you speak Japanese?", "Yes, I can speak Japanese."),
            ("Please use Spanish", "Sure, I'll speak Spanish."),
            ("Switch to Maya", "Switched to Maya."),
            ("Open the game", "The game is now open."),
            ("I would prefer Maya", "Switched to Maya."),
            ("A quieter voice, please", "Changed to a quieter voice."),
            ("Enable delegation", "Delegation is now enabled."),
            ("换一个声音", "已经切换好了。"),
            ("打开游戏场景", "已打开游戏场景。"),
            ("Can you speak Chinese?", "可以，我会用中文回答。"),
        ]
        for request, spoken in cases:
            with self.subTest(request=request): self.assertTrue(skip(session(spoken), frame(request)))

    def test_work_and_compound_requests_still_run(self):
        for request, spoken in [
            ("Build a Chinese language button", "Sure, I'll build it."),
            ("Switch to English and fix the game", "Yes, I'll speak English."),
            ("Translate this document to Chinese", "Sure."),
            ("Read the README", "I'll read it now."),
            ("请用中文回答并修改游戏", "可以，我会用中文。"),
            ("Open the file and fix the bug", "Done."),
            ("What is today's weather?", "Let me check."),
            ("Switch to the game", "Sure."),
            ("Open the game", "Sure, I will open the game."),
            ("切换场景", "好的，我来帮你切换。"),
        ]:
            with self.subTest(request=request): self.assertFalse(skip(session(spoken), frame(request)))

    def test_no_confirmation_nonpublic_cancel_and_stale_turn_are_not_suppressed(self):
        request=frame("Can this be in Chinese?")
        self.assertFalse(skip(session(""), request))
        self.assertFalse(skip(session("Yes, I can speak Chinese.",user="regular-user"),request))
        self.assertFalse(skip(session("可以。"),frame("Can you speak Chinese?",kind="cancel")))
        previous=[({"role":"assistant","text":"可以，我会用中文。"},0),({"role":"user","text":"new request"},0)]
        self.assertFalse(skip(session("",entries=previous),request))

    def test_saved_completed_reply_is_seen_after_reply_done(self):
        entries=[({"role":"user","text":"switch"},0),({"role":"assistant","text":"Switched to Maya."},0)]
        self.assertTrue(skip(session("",entries=entries),frame("Change the voice to Maya")))

    def test_open_or_interrupted_reply_does_not_complete_a_turn(self):
        request = frame("切换到网页浏览场景。")
        self.assertFalse(skip(session("好的，我查一下。", reply_open=True), request))
        interrupted = [({"role": "assistant", "text": "好的，已经", "interrupted": True}, 0)]
        self.assertFalse(skip(session("", entries=interrupted), request))


if __name__ == '__main__': unittest.main()
