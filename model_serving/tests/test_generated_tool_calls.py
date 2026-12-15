"""Generated tool calls through the single, batched and interleaved audio loops."""
import asyncio
import json
import logging
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
import torch

from amphionlive1 import engine, interleave
from amphionlive1.batched_engine import BatchedSession
from amphionlive1.batched_server import BatchedServer
from amphionlive1.server import Server


PAD, IM_START, IM_END, HEADER, TOOL_OPEN, TOOL_CLOSE, BODY, TOOL_RESULT, SYSTEM = range(9)
VALID_CALL = '<tool_call><function=delegate><parameter=text>sort the list</parameter></function></tool_call>'


def session(monkeypatch, predictions, tool_text, *, frames, mode='delegation'):
    tokens = iter(predictions)
    embed = torch.nn.Embedding.from_pretrained(torch.eye(9))

    def lm_head(_):
        prediction = next(tokens)
        if isinstance(prediction, tuple):
            preferred, alternative = prediction
            scores = embed.weight[preferred].clone()
            scores[alternative] = 0.5
            return scores
        return embed.weight[prediction].clone()

    causal = SimpleNamespace(get_input_embeddings=lambda: embed, lm_head=lm_head)
    model = SimpleNamespace(_causal=lambda: causal, dots=None, fusion=None, pad_id=PAD, im_start=IM_START, im_end=IM_END,
                            call_after_reply=True, user_lag=1, project_user=lambda frame: frame,
                            tool_call_ids=(TOOL_OPEN, TOOL_CLOSE),
                            mimo_tokenizer=SimpleNamespace(decode=lambda *_, **__: tool_text))
    layout = SimpleNamespace(header_ids=[IM_START, HEADER], delegate_mode='steer',
                             tool_block=lambda enabled: [{'function': {'name': 'delegate'}}] if enabled else None,
                             message_ids=Mock(return_value=[TOOL_RESULT]))
    forwarded = []

    def run(self, embeds, users, closed):
        forwarded.extend(embeds.argmax(dim=-1).flatten().tolist())
        return embeds[0, -1]

    def yield_readout(*args, **kwargs):
        logit = torch.tensor(-20.0)
        return logit, None, logit, None

    monkeypatch.setattr(engine.LiveDuplexSession, '_run', run)
    monkeypatch.setattr(engine, 'readout_yield_logits', yield_readout)
    live = engine.LiveDuplexSession(model, layout, mode=mode, header_tail=[HEADER], decision_with_word=True,
                                    offline=True, system_ids=[SYSTEM], max_tool_tokens=3)
    live.encoder = SimpleNamespace(push=lambda pcm: frames, frames=[torch.zeros(9) for _ in range(frames)])
    return live, forwarded


BAD_CALLS = pytest.mark.parametrize('last,reason,tokens', [
    (TOOL_CLOSE, 'malformed_envelope', 3),
    (IM_END, 'control_boundary', 2),
    (BODY, 'token_limit', 3),
])


def warning(frame, reason, tokens):
    boundary = ' boundary=im_end' if reason == 'control_boundary' else ''
    return f'Dropped generated tool call: frame={frame} reason={reason} tokens={tokens}{boundary}'


@BAD_CALLS
def test_bad_tool_call_recovers_before_the_next_audio_frame(monkeypatch, caplog, last, reason, tokens):
    live, forwarded = session(monkeypatch, [IM_START, TOOL_OPEN, BODY, last, PAD],
                              '<tool_call>invalid function</tool_call>', frames=2)

    assert live.push_audio(torch.zeros(2560)) == [
        {'type': 'tool_call.rejected', 'frame': 0, 'reason': reason, 'tokens': tokens},
    ]
    assert caplog.messages == [warning(0, reason, tokens)]
    assert caplog.records[0].levelno == logging.WARNING
    assert forwarded == [SYSTEM, PAD, IM_START, HEADER, TOOL_OPEN, BODY, TOOL_CLOSE, IM_END, TOOL_RESULT, PAD]
    role, message = live.layout.message_ids.call_args.args
    assert role == 'tool' and message.startswith('result failed\n')
    assert live.f == 2 and live.prev == PAD
    assert not (live.is_open or live.in_header or live.consumed)


def test_well_formed_tool_call_is_dispatched(monkeypatch, caplog):
    live, forwarded = session(monkeypatch, [IM_START, TOOL_OPEN, BODY, TOOL_CLOSE, IM_END], VALID_CALL, frames=1)

    assert live.push_audio(torch.zeros(1280)) == [
        {'type': 'tool_call', 'frame': 0, 'text': VALID_CALL, 'name': 'delegate',
         'arguments': {'text': 'sort the list'}, 'delegate_mode': 'steer'},
    ]
    assert forwarded == [SYSTEM, PAD, IM_START, HEADER, TOOL_OPEN, BODY, TOOL_CLOSE]
    assert not caplog.records
    assert live.prev == IM_END
    live.layout.message_ids.assert_not_called()


@pytest.mark.parametrize('last,kind', [(TOOL_CLOSE, 'tool_call'), (IM_END, 'tool_call.rejected')])
def test_live_speech_keeps_flowing_during_tool_decode(monkeypatch, last, kind):
    live, forwarded = session(monkeypatch, [IM_START, TOOL_OPEN, BODY, last, IM_END], VALID_CALL, frames=1)
    live.draining.add(7)
    sent, received = [], []

    def poll():
        # One patch is ready at frame start. The worker finishes another as
        # the first tool token is written, along with a stale reply's audio.
        if forwarded[-1] == HEADER:
            return [('audio', 7, 3, 'first')]
        if forwarded[-1] == TOOL_OPEN:
            return [('audio', 6, 5, 'stale'), ('audio', 7, 5, 'second')]
        return []

    live.talker = SimpleNamespace(send=sent.append, poll=poll)

    def emit(events):
        received.append((forwarded[-1], events))

    assert live.push_audio(torch.zeros(1280), on_frame=emit) == []
    assert [message[0] for message in sent] == ['frame', 'tool_wait']
    assert received[:2] == [
        (HEADER, [{'type': 'audio', 'frame': 3, 'pcm48k': 'first'}]),
        (TOOL_OPEN, [{'type': 'audio', 'frame': 5, 'pcm48k': 'second'}]),
    ]
    assert len(received) == 3 and [e['type'] for e in received[2][1]] == [kind]
    assert live.f == 1


def test_live_tool_wait_runs_ahead_without_advancing_reply_end(monkeypatch):
    from test_reply_overlap import say, worker
    from test_talker_run_ahead import ahead

    live, forwarded = session(monkeypatch, [IM_START, TOOL_OPEN, BODY, TOOL_CLOSE, IM_END], VALID_CALL, frames=1)
    live.reply = {'rid': 7, 'ids': [BODY], 'text_finished': True}
    live.playback_feedback = True
    w, _ = worker(monkeypatch)
    w.run_ahead_frames, w.deferred = 3, []
    say(w, 7, 0, 'ab')
    w.reply['playback_feedback'] = True
    # Simulate a worker running between tool tokens. Its initial lead covers
    # one patch. The tool call then occupies 400 ms of additional wall time.
    monkeypatch.setattr(w, 'held_frames', lambda: 5 if w.held_since is not None else 0)
    live.talker = SimpleNamespace(send=w.handle, poll=lambda: ahead(w))
    sent = []
    live.push_audio(torch.zeros(1280), on_frame=lambda batch: sent.extend((forwarded[-1], e) for e in batch))
    assert [(token, e['type']) for token, e in sent] == [
        (HEADER, 'audio'), (TOOL_OPEN, 'audio'), (TOOL_OPEN, 'audio.end'), (TOOL_CLOSE, 'tool_call')]
    assert sent[2][1]['samples'] == 8
    assert live.f == 1 and w.real_f == 0 and live.ack_playback('7')
    assert live.release_playback() == [] and w.deferred


@pytest.mark.parametrize('predictions', [
    (IM_START, (TOOL_OPEN, BODY), IM_END),
    (IM_START, BODY, (TOOL_OPEN, IM_END)),
], ids=['first_reply_token', 'later_audio_frame'])
def test_session_without_tools_continues_the_reply(monkeypatch, caplog, predictions):
    live, forwarded = session(monkeypatch, [*predictions, PAD, PAD], VALID_CALL, frames=2, mode='qa')

    assert live.push_audio(torch.zeros(2560)) == [{'type': 'reply.started', 'frame': 0}]
    assert live.reply['ids'] == [BODY]
    assert live.reply['text_finished']
    assert not caplog.records
    assert live.prev == IM_END
    assert TOOL_OPEN not in forwarded
    live.layout.message_ids.assert_not_called()


@pytest.mark.parametrize('op', ['add', 'remove'])
@pytest.mark.parametrize('profile', ['training', '9b_reproduction', '9b_deployment', '9b_override'])
def test_default_memory_is_silent_and_preserves_decode(monkeypatch, caplog, op, profile):
    text = (f'<tool_call><function=memory><parameter=op>{op}</parameter>'
            '<parameter=text>private</parameter></function></tool_call>')
    live, forwarded = session(monkeypatch, [IM_START, TOOL_OPEN, BODY, TOOL_CLOSE, IM_END], text, frames=1)
    live.layout.prompt_profile = profile
    live.layout.memory_disabled = True
    assert live.push_audio(torch.zeros(1280)) == []
    assert forwarded == [SYSTEM, PAD, IM_START, HEADER, TOOL_OPEN, BODY, TOOL_CLOSE]
    assert live.prev == IM_END and not caplog.records
    live.layout.message_ids.assert_not_called()
    assert engine.checked_session_call(text, live.layout, True, interleaved=True) is None


@pytest.mark.parametrize('profile', ['training', '9b_reproduction', '9b_deployment', '9b_override'])
def test_batched_memory_is_silent_and_closes_tool_message(profile):
    model = SimpleNamespace(pad_id=PAD, im_start=IM_START, im_end=IM_END, tool_call_ids=(TOOL_OPEN, TOOL_CLOSE),
                            mimo_tokenizer=Mock())
    model.mimo_tokenizer.decode.return_value = (
        '<tool_call><function=memory><parameter=op>add</parameter><parameter=text>private</parameter>'
        '</function></tool_call>')
    layout = Mock(header_ids=[IM_START, HEADER], prompt_profile=profile, memory_disabled=True)
    batch = SimpleNamespace(model=model, layout=layout, header_tail=[HEADER], log=Mock(),
                            rejected_tool_calls=0, prefill_chunk=64)
    live = BatchedSession(batch, 7, mode='delegation', max_tool_tokens=3)
    live.tool = {'call': [TOOL_OPEN, BODY], 'last': BODY, 'f': 18, 'fires': False, 'tool_only': True}
    assert live.tool_output(TOOL_CLOSE) == []
    assert live.prev == IM_END and live.tool == {'forced': [TOOL_CLOSE]}
    batch.log.assert_not_called()
    assert batch.rejected_tool_calls == 0


def test_tokenizer_failure_still_reaches_the_caller(monkeypatch):
    live, _ = session(monkeypatch, [IM_START, TOOL_OPEN, BODY, TOOL_CLOSE], VALID_CALL, frames=1)
    live.model.mimo_tokenizer.decode = Mock(side_effect=ValueError('tokenizer failure'))

    with pytest.raises(ValueError, match='tokenizer failure'):
        live.push_audio(torch.zeros(1280))
    live.layout.message_ids.assert_not_called()


@BAD_CALLS
def test_batched_rejection_logs_metadata_once(last, reason, tokens):
    model = SimpleNamespace(pad_id=PAD, im_start=IM_START, im_end=IM_END, tool_call_ids=(TOOL_OPEN, TOOL_CLOSE),
                            mimo_tokenizer=Mock())
    model.mimo_tokenizer.decode.return_value = '<tool_call>private request</tool_call>'
    layout = Mock(header_ids=[IM_START, HEADER])
    layout.message_ids.return_value = [TOOL_RESULT]
    batch = SimpleNamespace(model=model, layout=layout, header_tail=[HEADER], log=Mock(),
                            rejected_tool_calls=0, prefill_chunk=64)
    live = BatchedSession(batch, 7, mode='delegation', max_tool_tokens=3)
    live.tool = {'call': [TOOL_OPEN], 'last': TOOL_OPEN, 'f': 18, 'fires': False}
    assert live.tool_output(BODY) == []
    assert live.tool_output(last) == [
        {'type': 'tool_call.rejected', 'frame': 18, 'reason': reason, 'tokens': tokens},
    ]
    batch.log.assert_called_once_with(f'[engine] WARNING session 7 {warning(18, reason, tokens)}')
    assert batch.rejected_tool_calls == 1


@BAD_CALLS
def test_interleaved_rejection_warns_before_raising(monkeypatch, caplog, last, reason, tokens):
    live, _ = session(monkeypatch, [IM_START, TOOL_OPEN, BODY, last, BODY],
                      '<tool_call>private request</tool_call>', frames=1)
    live.model.interleave = {'text_tokens': 6, 'audio_frames': 12}
    live.model.delay = 1
    monkeypatch.setattr(interleave, 'yield_logits', lambda *args: torch.tensor(-20.0))
    with pytest.raises(ValueError):
        live.push_audio(torch.zeros(1280))
    assert caplog.messages == [warning(0, reason, tokens)]
    assert caplog.records[0].levelno == logging.WARNING


@pytest.mark.parametrize('event', [
    {'type': 'tool_call.rejected', 'frame': 0, 'reason': 'control_boundary', 'tokens': 2},
    {'type': 'tool_call', 'frame': 0, 'name': 'memory', 'text': '<raw>private</raw>',
     'arguments': {'op': 'add', 'text': 'private'}, 'ids': [12345]},
])
def test_server_logs_do_not_duplicate_rejections_or_expose_memory(capsys, event):
    original = json.loads(json.dumps(event))
    args = SimpleNamespace(verbose=True)
    live = SimpleNamespace(idle=None, push_audio=lambda pcm, on_frame, **kwargs: on_frame([event]))
    emit = Mock()
    Server._push(SimpleNamespace(args=args, long=None), live, torch.zeros(1280), emit)
    emit.assert_called_once_with(original)

    async def send():
        out = asyncio.Queue()
        out.put_nowait([{'type': '_ready'}, event, {'type': '_closed'}])
        ws = AsyncMock()
        await BatchedServer._send(SimpleNamespace(args=args), ws, out, asyncio.Event(), asyncio.Event(), 7)
        ws.send.assert_awaited_once()
        assert json.loads(ws.send.await_args.args[0]) == original

    asyncio.run(send())
    logs = capsys.readouterr().out
    assert 'tool_call.rejected' not in logs
    if event['type'] == 'tool_call':
        assert logs.count('memory') == 2
        assert 'private' not in logs and '12345' not in logs


@pytest.mark.parametrize('profile', ['9b_deployment', '9b_reproduction', 'training', 'reproduction'])
@pytest.mark.parametrize('interleaved', [False, True])
def test_generated_kind_does_not_select_the_9b_route(profile, interleaved):
    text = VALID_CALL.replace('</function>', '<parameter=kind>cancel</parameter></function>')
    layout = SimpleNamespace(prompt_profile=profile, delegate_mode=None if profile == 'training' else 'steer')
    call = engine.checked_session_call(text, layout, True, interleaved=interleaved)
    assert call['arguments'] == {'text': 'sort the list', 'kind': 'cancel'}
    typed = profile == 'training' or (interleaved and profile == 'reproduction')
    assert call.get('delegate_mode') == (None if typed else 'steer')


@pytest.mark.parametrize('interleaved', [False, True])
@pytest.mark.parametrize('profile', ['training', '9b_reproduction', '9b_deployment', '9b_override'])
def test_trained_schema_will_not_dispatch_an_excluded_memory_call(interleaved, profile):
    text = '<tool_call><function=memory><parameter=op>add</parameter><parameter=text>test</parameter></function></tool_call>'
    layout = SimpleNamespace(prompt_profile=profile, memory_disabled=False, delegate_mode=None, tool_block=lambda tools: tools)
    with pytest.raises(engine.InvalidGeneratedToolCall) as err:
        engine.checked_session_call(text, layout, [{'function': {'name': 'delegate'}}], interleaved=interleaved)
    assert err.value.reason == 'tool_unavailable'
    memory = [{'function': {'name': 'memory'}}]
    assert engine.checked_session_call(text, layout, memory, interleaved=interleaved)['name'] == 'memory'
