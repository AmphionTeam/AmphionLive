"""session.update: a call's own tools and its voice change without hanging up (batched server).

New tools wait for a quiet point and switch the session in place like a long call's continuation (the prompt rebuilt
with the new tools block, reason ``tools_changed``); a new voice reopens the session's Talker between replies."""
import base64
import collections
import queue
from types import MethodType, SimpleNamespace

import numpy as np
import pytest

from amphionlive1.batched_engine import Engine
from amphionlive1.batched_server import BatchedServer
from amphionlive1.layout import CONTRACT, SessionTools, session_update
from amphionlive1.long_session import UPDATE_DEADLINE_FRAMES, BatchedLongSessions, LongState, Policy

MOVE = {'name': 'move_robot', 'description': 'Move the robot.', 'parameters': {'type': 'object'}}
LOOK = {'name': 'look', 'description': 'Describe the board.', 'parameters': {'type': 'object'}}
LAYOUT = SimpleNamespace(contract=CONTRACT)


# ---------------------------------------------------------------------------------------------- what an update is

def test_tools_replace_the_calls_own_and_an_empty_list_leaves_the_contracts():
    tools = session_update(LAYOUT, {'session_tools': [MOVE, LOOK], 'without_tools': ['memory']}, 'delegation')
    assert [t['name'] for t in tools] == ['move_robot', 'look'] and tools.without == {'memory'}
    cleared = session_update(LAYOUT, {'session_tools': []}, 'delegation')
    assert isinstance(cleared, SessionTools) and cleared == [] and not cleared.without


def test_delegate_always_stays_beside_the_sessions_tools(caplog):
    tools = session_update(LAYOUT, {'session_tools': [MOVE], 'without_tools': ['delegate', 'memory']}, 'delegation')
    assert tools.without == {'memory'} and tools.ignored == ('delegate',)
    assert 'ignored' in caplog.text
    alone = session_update(LAYOUT, {'session_tools': [MOVE], 'without_tools': ['delegate']}, 'delegation')
    assert alone.without == frozenset() and alone.ignored == ('delegate',)
    plain = session_update(LAYOUT, {'session_tools': [MOVE], 'without_tools': ['memory']}, 'delegation')
    assert plain.ignored == ()


def test_the_tools_block_keeps_delegate_even_for_hand_built_session_tools():
    from amphionlive1.layout import MimoSessionLayout
    layout = MimoSessionLayout.__new__(MimoSessionLayout)
    layout.frontend_tools = [{'type': 'function', 'function': {'name': name}} for name in ('delegate', 'memory')]
    layout.qa_assistant_prompt = False
    names = [t['function']['name'] for t in layout.tool_block(SessionTools([MOVE], without=['delegate', 'memory']))]
    assert names == ['delegate', 'move_robot']


def test_ignored_without_tools_is_on_session_updated():
    long, s, events, _ = long_call()
    s.pending_tools = (SessionTools([MOVE], without=['memory'], ignored=['delegate']), s.f)
    long.maybe_update([s])
    assert events[-1]['ignored_without_tools'] == ['delegate']
    long, s, events, _ = long_call()
    long.maybe_update([s])
    assert 'ignored_without_tools' not in events[-1]


def test_a_voice_alone_keeps_the_tools():
    assert session_update(LAYOUT, {'voice': 'warm'}, 'delegation') is None
    assert session_update(LAYOUT, {'voice_sample': 'AAAA'}, 'qa') is None     # the sample is checked when saved


@pytest.mark.parametrize('frame, mode', [
    ({}, 'delegation'),                                                   # nothing to change
    ({'type': 'session.update'}, 'delegation'),
    ({'without_tools': ['memory']}, 'delegation'),
    ({'voice': 'warm', 'voice_sample': 'AAAA'}, 'delegation'),          # one voice at a time
    ({'voice': 'warm', 'without_tools': ['memory']}, 'delegation'),     # without_tools rides on session_tools
    ({'session_tools': [MOVE]}, 'qa'),                                    # a QA call has no tools block
    ({'session_tools': [{**MOVE, 'name': 'delegate'}]}, 'delegation'),    # a contract tool's name
    ({'session_tools': [MOVE, MOVE]}, 'delegation'),
    ({'session_tools': [{'name': 'move_robot'}]}, 'delegation'),
    ({'session_tools': [MOVE], 'without_tools': ['no_such_tool']}, 'delegation'),
])
def test_an_update_that_cannot_apply_says_why(frame, mode):
    with pytest.raises(ValueError):
        session_update(LAYOUT, frame, mode)


def server(tmp_path, *, talker=True, long=True):
    voices = tmp_path / 'voices'
    voices.mkdir(parents=True)
    (voices / 'warm_en_ref_16k.wav').write_bytes(b'RIFF')
    s = SimpleNamespace(layout=LAYOUT, talker=object() if talker else None,
                        engine=SimpleNamespace(long=object() if long else None),
                        args=SimpleNamespace(voices_dir=str(voices), voice_ref=str(voices / 'amphion-default.wav'),
                                             clones_dir=str(tmp_path / 'clones')))
    for name in ('preset_voice', 'read_update', 'updates'):
        setattr(s, name, MethodType(getattr(BatchedServer, name), s))
    return s


def sample(seconds, level=0.3):
    t = np.arange(int(16000 * seconds)) / 16000
    pcm = (level * np.sin(2 * np.pi * 220 * t) * 32767).astype('<i2')
    return base64.b64encode(pcm.tobytes()).decode()


def test_a_preset_voice_must_exist_and_a_sample_becomes_a_clone(tmp_path):
    s = server(tmp_path)
    tools, (path, label) = s.read_update({'voice': ' Warm '}, 'delegation')
    assert tools is None and path.endswith('warm_en_ref_16k.wav') and label == 'warm_en_ref_16k'
    for frame in ({'voice': 'nobody'}, {'voice': 3}, {'voice_sample': sample(0.5)}):
        with pytest.raises(ValueError):
            s.read_update(frame, 'delegation')
    # default: the server's own voice (--voice-ref), whatever the voices directory holds: back from a clone.
    assert s.read_update({'voice': 'Default'}, 'qa') == (None, (str(tmp_path / 'voices' / 'amphion-default.wav'), 'default'))
    tools, (path, label) = s.read_update({'voice_sample': sample(2.0), 'session_tools': [MOVE]}, 'delegation')
    assert [t['name'] for t in tools] == ['move_robot'] and label == 'clone'
    assert path.startswith(str(tmp_path / 'clones')) and path.endswith('.wav')


def test_session_ready_lists_what_the_call_can_change(tmp_path):
    assert server(tmp_path).updates('delegation') == ['session_tools', 'voice']
    assert server(tmp_path / 'qa').updates('qa') == ['voice']
    assert server(tmp_path / 'text', talker=False).updates('delegation') == ['session_tools']
    assert server(tmp_path / 'short', long=False).updates('delegation') == ['voice']


# ---------------------------------------------------------------------------------------------- the engine's side

def engine_with(s, *, long=True, talker=None):
    emitted = []
    engine = SimpleNamespace(inbox=queue.SimpleQueue(), sessions={s.sid: s}, long=object() if long else None,
                             talker=talker, _emit=lambda session, events: emitted.extend(events))
    for name in ('update', '_drain', '_apply_voices'):
        setattr(engine, name, MethodType(getattr(Engine, name), engine))
    return engine, emitted


def session(**overrides):
    fields = dict(sid=7, f=40, ready=True, closed=False, reply=None, draining=set(), pending_tools=None,
                  pending_voice=None, talker='old talker', voice='/voices/amphion-default.wav', talker_tags=False)
    return SimpleNamespace(**dict(fields, **overrides))


def test_the_engine_keeps_an_update_on_the_session_until_it_can_apply():
    s = session()
    engine, emitted = engine_with(s)
    tools = SessionTools([MOVE])
    engine.update(s.sid, tools=tools, voice=('/clones/clone-1.wav', 'clone'))
    engine._drain(0.0)
    assert s.pending_tools == (tools, 40) and s.pending_voice == ('/clones/clone-1.wav', 'clone') and emitted == []


def test_without_long_state_new_tools_are_refused_and_the_call_goes_on():
    s = session()
    engine, emitted = engine_with(s, long=False)
    engine.update(s.sid, tools=SessionTools([MOVE]), voice=('/voices/warm.wav', 'warm'))
    engine._drain(0.0)
    assert s.pending_tools is None and s.pending_voice == ('/voices/warm.wav', 'warm') and not s.closed
    assert [(e['type'], e['code']) for e in emitted] == [('error', 'session_update_invalid')]


class Talkers:
    def __init__(self):
        self.calls = []

    def close(self, sid):
        self.calls.append(('close', sid))

    def open(self, sid, voice, tags=False):
        self.calls.append(('open', sid, voice, tags))
        return f'talker for {voice}'


def test_a_new_voice_waits_for_the_reply_and_its_queue_then_reopens_the_talker():
    talkers = Talkers()
    s = session(reply={'rid': 3}, pending_voice=('/clones/clone-1.wav', 'clone'))
    engine, emitted = engine_with(s, talker=talkers)
    engine._apply_voices([s])                       # a reply is being said
    s.reply, s.draining = None, {3}
    engine._apply_voices([s])                       # its speech is still finishing
    assert talkers.calls == [] and emitted == [] and s.pending_voice is not None
    s.draining = set()
    engine._apply_voices([s])
    assert talkers.calls == [('close', 7), ('open', 7, '/clones/clone-1.wav', False)]
    assert s.talker == 'talker for /clones/clone-1.wav' and s.voice == '/clones/clone-1.wav' and s.pending_voice is None
    assert emitted == [{'type': 'session.updated', 'voice': 'clone', 'frame': 40}]


# ---------------------------------------------------------------------------------------------- new tools, in place

class Layout:
    def system_ids(self, text, tools=True):
        return [f'system {text} {[t["name"] for t in tools] if isinstance(tools, list) else tools}']

    def message_ids(self, role, text):
        return [f'{role}: {text}']

    def ids(self, text):
        return [text]


class Thinker:
    def __init__(self):
        self.pos, self.resets = {0: 900}, []

    def reset_row(self, r):
        self.resets.append(r)


def long_call(**overrides):
    events, logs = [], []
    engine = SimpleNamespace(layout=Layout(), thinker=Thinker(), _best_prefix=lambda ids: None, prefill_chunk=4)
    # Continuation at the cache limit is off: the client's tools do not depend on it.
    long = BatchedLongSessions(engine, continuation=False, policy=Policy(1000), log=logs.append)

    def finish(reason):
        s.reply = None
        return [{'type': 'reply.done', 'reason': reason, 'text': 'cut short', 'frame': s.f}]
    fields = dict(sid=7, ready=True, closed=False, row=0, f=100, tool=None, prefill_queue=collections.deque(),
                  inserts=collections.deque(), reply=None, draining=set(), forced_speech=collections.deque(), idle=None,
                  block_rms=[0.0] * 100, voice_rms=0.02, model=SimpleNamespace(user_lag=2), answered=True,
                  mode='delegation', system_text='PROMPT', system_ids=['system PROMPT True'], system_tools=True,
                  tok_pad=0, prev=5, consumed=True, is_open=True, in_header=True, recent=[1.0],
                  emit=events.extend, _finish_reply=finish, long=LongState())
    s = SimpleNamespace(**dict(fields, **overrides))
    s.pending_tools = (SessionTools([MOVE, LOOK]), s.f)
    return long, s, events, logs


def kinds(events):
    return [(e['type'], e.get('reason', e.get('session_tools'))) for e in events]


def test_new_tools_switch_the_session_at_a_quiet_point_with_its_prompt_rebuilt():
    long, s, events, logs = long_call()
    long.maybe_update([s])
    assert kinds(events) == [('session.continued', 'tools_changed'), ('session.updated', ['move_robot', 'look'])]
    assert s.pending_tools is None and s.system_tools == [MOVE, LOOK]
    assert s.system_ids_base == s.system_ids == ["system PROMPT ['move_robot', 'look']"]
    assert list(s.prefill_queue) == [(["system PROMPT ['move_robot', 'look']"], 'continue', True)]
    assert (s.prev, s.consumed, s.is_open, s.in_header, s.recent) == (0, False, False, False, [])
    assert 'tools_changed' in logs[0]
    # A later switch at the cache limit keeps the new tools.
    long._continue(s, s.long, 'quiet')
    assert s.system_ids == ["system PROMPT ['move_robot', 'look']"] and events[-1]['reason'] == 'context_limit'


def test_no_tools_of_its_own_is_the_contracts_block_again():
    long, s, events, _ = long_call(system_tools=SessionTools([MOVE]))
    s.pending_tools = (SessionTools([]), s.f)
    long.maybe_update([s])
    assert s.system_tools is True and s.system_ids == ['system PROMPT True'] and events[-1]['session_tools'] == []


def test_it_never_cuts_a_tool_call_an_insert_or_a_prefill_even_past_the_deadline():
    for busy in ({'tool': {'call': [1]}}, {'inserts': collections.deque([(100, [1])])},
                 {'prefill_queue': collections.deque([([1], 'insert', False)])}):
        long, s, events, _ = long_call(**busy)
        s.f += UPDATE_DEADLINE_FRAMES
        long.maybe_update([s])
        assert events == [] and s.pending_tools is not None


def test_it_waits_for_the_reply_then_forces_one_after_the_deadline():
    long, s, events, _ = long_call(reply={'rid': 1})
    long.maybe_update([s])
    s.reply, s.forced_speech = None, collections.deque([1, 2])     # a spoken result is about to be said
    long.maybe_update([s])
    assert events == []
    s.reply, s.forced_speech, s.f = {'rid': 2}, collections.deque(), s.f + UPDATE_DEADLINE_FRAMES
    long.maybe_update([s])
    assert kinds(events)[:2] == [('reply.done', 'tools_changed'), ('session.continued', 'tools_changed')]


def test_unanswered_words_get_the_longer_silence():
    long, s, events, _ = long_call(answered=False)
    s.block_rms[95] = 0.2                     # the user spoke: heard on frame 97
    long.maybe_update([s])
    assert events == []                       # 3 frames of silence, unanswered
    s.f, s.block_rms = 140, s.block_rms + [0.0] * 40
    long.maybe_update([s])
    assert kinds(events)[0] == ('session.continued', 'tools_changed')


def test_an_idle_paused_session_is_quiet():
    long, s, events, _ = long_call(idle=SimpleNamespace(paused=True), answered=False)
    s.block_rms[99] = 0.2
    long.maybe_update([s])
    assert kinds(events)[0] == ('session.continued', 'tools_changed')


def test_a_reply_cut_by_the_switch_is_left_out_of_the_transcript():
    st = LongState()
    st.observe([{'type': 'reply.started', 'frame': 3}, {'type': 'reply.done', 'reason': 'tools_changed',
                                                          'text': 'cut short', 'frame': 9}], 9)
    assert st.log.entries[-1]['cut'] is True
