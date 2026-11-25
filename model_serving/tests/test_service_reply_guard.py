from types import SimpleNamespace

import pytest
import torch

from amphionlive1 import batched_engine
from amphionlive1.service_reply_guard import ServiceReplyGuard


def make_session(monkeypatch, *, enabled=True, word_step=False, tools=None):
    monkeypatch.setattr(batched_engine, 'mimo_decode', lambda _, tokens: ''.join(map(chr, tokens)))
    layout = SimpleNamespace(header_ids=[1, 2], ids=lambda text: list(map(ord, text)),
                             message_ids=lambda role, text: list(map(ord, f'{role}: {text}')),
                             system_ids=lambda *args, **kwargs: [], system_text=lambda *args, **kwargs: '')
    model = SimpleNamespace(pad_id=0, im_start=1, im_end=3, tool_call_ids=(4, 5), user_lag=0)
    engine = SimpleNamespace(layout=layout, model=model, header_tail=[2] if word_step else None,
                             decision_with_word=word_step, speech_delay=0, prefill_chunk=64,
                             log=lambda _: None)
    s = batched_engine.BatchedSession(engine, 1, mode='delegation', service_reply_guard=enabled, session_tools=tools)
    sent = []
    s.talker = SimpleNamespace(send=sent.append, poll=lambda: [])
    return s, sent


def start(s, first, *, word_step):
    hidden = torch.zeros(3)
    if word_step:
        s.tool = {'word_step': True, 'f': s.f, 'hidden': hidden}
        return s.tool_output(ord(first))
    s.in_header = True
    events = s.frame_output(s.header_last, 0, 0, 0, hidden, 0)
    return events + s.frame_output(ord(first), 0, 0, 0, hidden, 0)


def say(s, text, *, word_step=False):
    hidden = torch.zeros(3)
    events = start(s, text[0], word_step=word_step)
    for c in text[1:]:
        events += s.frame_output(ord(c), 0, 0, 0, hidden, 0)
    events += s.frame_output(s.im_end, 0, 0, 0, hidden, 0)
    if s.reply is not None:
        events += s._finish_reply('eos')
    return events


def spoken(messages):
    return ''.join(chr(message[2]) for message in messages if message[0] == 'token')


@pytest.mark.parametrize('word_step', [False, True])
@pytest.mark.parametrize('first,repeat,reason', [
    ('好的，王大夫，请问您怎么称呼？', '您好，请问您贵姓？', 'ask_name'),
    ('好的，谢谢您的来电，再见。', '再见！', 'farewell'),
    ('Okay, goodbye.', 'Have a good one!', 'farewell'),
])
def test_both_paths_stop_duplicate_before_talker(monkeypatch, word_step, first, repeat, reason):
    s, sent = make_session(monkeypatch, word_step=word_step)
    say(s, first, word_step=word_step)
    assert spoken(sent) == first
    sent.clear()
    s.answered = False
    events = say(s, repeat, word_step=word_step)
    assert not any(message[0] in ('start', 'token', 'finished') for message in sent)
    assert [event['type'] for event in events] == ['reply.suppressed']
    assert events[0]['reason'] == reason
    assert s.reply is None and not s.answered and not s.forced_speech


@pytest.mark.parametrize('text', [
    '好的。', '谢谢。', '好的，问一下，您要自取还是外送？', '葱油拌面十五元。',
    '好的，再见之前还有一件事，您可以九点前来取。',
    '我们晚上九点关门。', '我们晚上九点关门。',
])
def test_normal_speech_and_mixed_answers_keep_every_token(monkeypatch, text):
    s, sent = make_session(monkeypatch, word_step=True)
    say(s, '好的，再见。', word_step=True)
    say(s, '请问怎么称呼？', word_step=True)
    sent.clear()
    events = say(s, text, word_step=True)
    assert spoken(sent) == text
    assert not any(event['type'] == 'reply.suppressed' for event in events)


def test_normal_first_word_starts_without_waiting_for_eos(monkeypatch):
    s, sent = make_session(monkeypatch, word_step=True)
    say(s, '好的，再见。', word_step=True)
    sent.clear()
    assert [event['type'] for event in start(s, '葱', word_step=True)] == ['reply.started', 'reply.text']
    assert spoken(sent) == '葱'


def test_explicit_repeat_is_allowed_and_background_is_not(monkeypatch):
    s, sent = make_session(monkeypatch)
    say(s, '好的，再见。')
    sent.clear()
    s.guard_caption('我跟他说刚才没听清楚')
    assert say(s, '好的，再见。')[0]['type'] == 'reply.suppressed'
    assert not spoken(sent)
    s.guard_caption('不好意思，你能再说一遍吗？')
    assert say(s, '好的，再见。')[0]['type'] == 'reply.started'
    assert spoken(sent) == '好的，再见。'
    sent.clear()
    assert say(s, '好的，再见。')[0]['type'] == 'reply.suppressed'


def test_a_valid_new_question_gets_one_grounded_retry(monkeypatch):
    s, sent = make_session(monkeypatch, word_step=True)
    say(s, '好的，再见。', word_step=True)
    s.guard_caption('请问，你们几点关门？')
    sent.clear()
    assert say(s, '好的，再见。', word_step=True)[0]['type'] == 'reply.suppressed'
    assert not spoken(sent)
    assert s.prefill_queue[0][0][0] == s.im_end
    assert '你们几点关门' in spoken([('token', 0, t) for t in s.prefill_queue[0][0][1:]])
    assert list(s.forced_speech) == [s.im_start]
    s.prefill_queue.clear()
    s.forced_speech.clear()
    s.guard_caption('请问，你们几点关门？')
    assert say(s, '好的，再见。', word_step=True)[0]['type'] == 'reply.suppressed'
    assert not s.prefill_queue and not s.forced_speech


def test_late_final_caption_recovers_only_an_utterance_already_underway(monkeypatch):
    s, _ = make_session(monkeypatch)
    say(s, '好的，再见。')
    s.long = SimpleNamespace(line_frame=s.f)
    assert say(s, '好的，再见。')[0]['type'] == 'reply.suppressed'
    s.guard_caption('你们几点关门？')
    assert s.prefill_queue and s.prev == s.tok_pad
    assert s.guard_waiting_until is None


def test_one_clarification_for_an_incomplete_addressed_request(monkeypatch):
    s, _ = make_session(monkeypatch)
    say(s, '好的，再见。')
    s.guard_caption('客服我想问一下')
    assert say(s, '好的，再见。')[0]['type'] == 'reply.suppressed'
    assert ''.join(map(chr, list(s.forced_speech)[2:-1])) == '刚才那句我没听清，您能再说一遍吗？'
    s.forced_speech.clear()
    assert say(s, '好的，再见。')[0]['type'] == 'reply.suppressed'
    assert not s.forced_speech


def test_other_modes_and_new_calls_keep_their_first_farewell(monkeypatch):
    s, sent = make_session(monkeypatch, enabled=False)
    say(s, '好的，再见。')
    say(s, '好的，再见。')
    assert spoken(sent) == '好的，再见。好的，再见。'
    guard = ServiceReplyGuard()
    assert not guard.should_hold(1)
    assert guard.duplicate('好的，再见。', 1) is None


def test_repeated_order_claim_with_no_store_tools_requires_a_fresh_result(monkeypatch):
    s, sent = make_session(monkeypatch, word_step=True)
    claim = '好的，已为您下单，预计30到40分钟送达。'
    say(s, claim, word_step=True)
    sent.clear()
    assert say(s, claim, word_step=True)[0]['reason'] == 'order_claim'
    assert not spoken(sent)
    s.reply_guard.tool_succeeded()
    say(s, claim, word_step=True)
    assert spoken(sent) == claim


def test_store_tools_and_different_order_messages_are_preserved(monkeypatch):
    claim = '已为您下单，预计30分钟送达。'
    s, sent = make_session(monkeypatch, tools=[{'name': 'place_order'}])
    say(s, claim)
    say(s, claim)
    assert spoken(sent) == claim + claim
    s, sent = make_session(monkeypatch)
    say(s, claim)
    different = '已为您下单，预计40分钟送达。'
    say(s, different)
    assert spoken(sent) == claim + different
