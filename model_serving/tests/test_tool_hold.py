"""ToolHold: a backend event said over the user's words waits until they stop."""
import numpy as np

from amphionlive1.tool_hold import (EARLIER_REQUEST_MARKER, ToolHold, add_tool_hold_argument,
                                     agent_event, hold_for_session, mark_earlier)

VOICE = np.full(1280, 0.1, dtype=np.float32)
QUIET = np.zeros(1280, dtype=np.float32)


def test_event_passes_when_the_user_is_quiet():
    hold = ToolHold(600)
    hold.audio(QUIET, 0.0)
    assert hold.offer('result', 0.1) is False
    assert hold.release(0.1) == []


def test_event_waits_for_the_user_to_stop_then_comes_back():
    hold = ToolHold(600)
    hold.audio(VOICE, 1.0)
    assert hold.offer('result', 1.1) is True
    assert hold.release(1.3) == []  # still within 0.6 s of speech
    hold.audio(VOICE, 1.5)          # the user goes on
    assert hold.release(1.9) == []
    assert hold.release(2.2) == ['result']
    assert hold.release(2.3) == []


def test_later_events_queue_behind_a_held_one_in_order():
    hold = ToolHold(600)
    hold.audio(VOICE, 1.0)
    assert hold.offer('progress', 1.1) is True
    hold.audio(QUIET, 1.7)
    assert hold.offer('result', 1.7) is True  # behind the held one, even though the user is quiet now
    assert hold.release(1.7) == ['progress', 'result']


def test_terminal_result_supersedes_only_its_held_progress():
    hold = ToolHold(600)
    hold.audio(VOICE, 1.0)
    for call in ('first', 'second'):
        accepted, cancelled = hold.accept_agent_event((call, 'progress'))
        assert accepted
        assert hold.offer((call, 'Checking the files'), 1.1, cancelled)

    accepted, cancelled = hold.accept_agent_event(('first', 'result'))
    assert accepted and cancelled is None
    assert hold.offer(('first', 'The files are ready'), 1.2)
    assert hold.accept_agent_event(('first', 'progress')) == (False, None)
    assert hold.accept_agent_event(('first', 'result')) == (False, None)
    assert hold.release(1.7) == [('second', 'Checking the files'), ('first', 'The files are ready')]


def test_agent_event_identity_is_optional():
    assert agent_event({'role': 'tool'}) is None
    assert agent_event({'role': 'tool', 'agent_event': {'call_id': 'test:c1', 'kind': 'result'}}) == ('test:c1', 'result')


def test_a_long_talk_does_not_hold_an_event_forever():
    hold = ToolHold(600, max_hold_ms=6000)
    hold.audio(VOICE, 0.0)
    assert hold.offer('result', 0.1) is True
    for t in np.arange(0.2, 6.2, 0.08):
        hold.audio(VOICE, float(t))
    assert hold.release(6.2) == ['result']


def test_zero_turns_the_hold_off():
    hold = ToolHold(0)
    hold.audio(VOICE, 1.0)
    assert hold.offer('result', 1.1) is False


# The turn rule (until_answered): a result waits until the user's new turn after a dispatch is answered.

def call(hold, t):
    hold.observe({'type': 'tool_call', 'name': 'delegate'}, t)


def talk(hold, start, end):
    for t in np.arange(start, end, 0.08):
        hold.audio(VOICE, float(t))


def test_result_waits_for_the_reply_to_the_new_turn():
    hold = ToolHold(600, until_answered=True)
    hold.observe({'type': 'reply.started'}, 0.5)      # the acknowledgement
    call(hold, 1.0)
    talk(hold, 1.2, 2.4)                              # the user asks something new over it
    hold.observe({'type': 'reply.done', 'reason': 'eos'}, 1.5)   # the acknowledgement ends: not an answer
    assert hold.offer('result', 2.6) is True
    assert hold.release(3.2) == []                    # quiet, but the new turn is not answered yet
    hold.observe({'type': 'reply.started'}, 3.3)
    assert hold.release(4.0) == []                    # answering
    hold.observe({'type': 'reply.done', 'reason': 'eos'}, 5.0)
    assert hold.release(5.0) == ['result']
    assert [e['type'] for e in hold.events()] == ['tool.held', 'tool.released']


def test_a_cut_off_reply_does_not_answer_the_turn():
    hold = ToolHold(600, until_answered=True)
    call(hold, 0.0)
    talk(hold, 0.5, 1.5)
    hold.observe({'type': 'reply.started'}, 1.2)      # started while the user was still talking
    hold.observe({'type': 'reply.done', 'reason': 'yield'}, 1.4)
    assert hold.offer('result', 2.0) is True
    assert hold.release(2.5) == []
    hold.observe({'type': 'reply.started'}, 2.6)
    hold.observe({'type': 'reply.done', 'reason': 'eos'}, 4.0)
    assert hold.release(4.0) == ['result']


def test_without_a_new_turn_the_result_goes_in_at_once():
    hold = ToolHold(600, until_answered=True)
    talk(hold, 0.0, 1.0)                              # the request itself, before the call
    call(hold, 1.8)
    assert hold.offer('result', 3.0) is False


def test_a_backchannel_is_not_a_turn():
    hold = ToolHold(600, until_answered=True, min_turn_ms=320)
    call(hold, 0.0)
    talk(hold, 1.0, 1.16)                             # two blocks: "mm"
    assert hold.offer('result', 2.0) is False


def test_an_answered_turn_releases_nothing_later():
    hold = ToolHold(600, until_answered=True)
    call(hold, 0.0)
    talk(hold, 0.5, 1.5)
    hold.observe({'type': 'reply.started'}, 2.0)
    hold.observe({'type': 'reply.done', 'reason': 'eos'}, 3.0)
    assert hold.offer('result', 3.5) is False         # the turn was answered before the result came


def test_no_reply_releases_after_the_forced_delays():
    hold = ToolHold(600, until_answered=True, answer_wait_s=3.1)
    call(hold, 0.0)
    talk(hold, 0.5, 1.5)                              # last voice ~1.46
    assert hold.offer('result', 1.6) is True
    assert hold.release(4.0) == []
    assert hold.release(4.6) == ['result']
    assert hold.events()[-1]['reason'] == 'no_reply'


def test_a_typed_turn_counts():
    hold = ToolHold(600, until_answered=True, answer_wait_s=3.1)
    call(hold, 0.0)
    hold.user_turn(1.0)
    assert hold.offer('result', 1.2) is True
    assert hold.release(2.0) == []                    # no audio, but the typed turn is unanswered
    hold.observe({'type': 'reply.started'}, 2.2)
    hold.observe({'type': 'reply.done', 'reason': 'eos'}, 3.0)
    assert hold.release(3.0) == ['result']


def test_the_turn_rule_is_capped():
    hold = ToolHold(600, until_answered=True, max_answer_wait_s=20)
    call(hold, 0.0)
    talk(hold, 0.5, 1.5)
    hold.observe({'type': 'reply.started'}, 2.0)      # a reply that never ends
    assert hold.offer('result', 2.1) is True
    assert hold.release(21.0) == []
    assert hold.release(22.2) == ['result']


def test_the_turn_rule_off_keeps_the_quiet_hold_only():
    hold = ToolHold(600, until_answered=False)
    call(hold, 0.0)
    talk(hold, 0.5, 1.5)
    assert hold.offer('result', 2.5) is False


def test_marker_after_the_status_line():
    hold = ToolHold(600, until_answered=True, marker=True)
    call(hold, 0.0)
    talk(hold, 0.5, 1.5)
    assert hold.offer(('tool', 'result done\nIt is 21 C.', None, None, False), 2.0) is True
    hold.observe({'type': 'reply.started'}, 2.1)
    hold.observe({'type': 'reply.done', 'reason': 'eos'}, 3.0)
    [item] = hold.release(3.0)
    assert item[1] == f'result done\n{EARLIER_REQUEST_MARKER}\nIt is 21 C.'
    assert mark_earlier(('tool', '{"temp": 21}'))[1] == f'{EARLIER_REQUEST_MARKER}\n{{"temp": 21}}'


def test_flags_default_on_and_off():
    import argparse
    ap = argparse.ArgumentParser()
    add_tool_hold_argument(ap)
    assert ap.parse_args([]).hold_result_until_turn_answered is True
    assert ap.parse_args(['--no-hold-result-until-turn-answered']).hold_result_until_turn_answered is False
    args = ap.parse_args(['--held-result-marker'])
    hold = hold_for_session(args, {'force_reply_after': 1.6, 'force_result_after': 1.5})
    assert hold.until_answered and hold.marker and abs(hold.answer_wait - 3.1) < 1e-9
