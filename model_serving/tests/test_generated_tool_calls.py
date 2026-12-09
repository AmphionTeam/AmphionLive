"""Generated tool calls through the single-session audio loop."""
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
import torch

from amphionlive1 import engine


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


@pytest.mark.parametrize('last,reason,tokens', [
    (TOOL_CLOSE, 'malformed_envelope', 3),
    (IM_END, 'control_boundary', 2),
    (BODY, 'token_limit', 3),
])
def test_bad_tool_call_recovers_before_the_next_audio_frame(monkeypatch, last, reason, tokens):
    live, forwarded = session(monkeypatch, [IM_START, TOOL_OPEN, BODY, last, PAD],
                              '<tool_call>invalid function</tool_call>', frames=2)

    assert live.push_audio(torch.zeros(2560)) == [
        {'type': 'tool_call.rejected', 'frame': 0, 'reason': reason, 'tokens': tokens},
    ]
    assert forwarded == [SYSTEM, PAD, IM_START, HEADER, TOOL_OPEN, BODY, TOOL_CLOSE, IM_END, TOOL_RESULT, PAD]
    role, message = live.layout.message_ids.call_args.args
    assert role == 'tool' and message.startswith('result failed\n')
    assert live.f == 2 and live.prev == PAD
    assert not (live.is_open or live.in_header or live.consumed)


def test_well_formed_tool_call_is_dispatched(monkeypatch):
    live, forwarded = session(monkeypatch, [IM_START, TOOL_OPEN, BODY, TOOL_CLOSE, IM_END], VALID_CALL, frames=1)

    assert live.push_audio(torch.zeros(1280)) == [
        {'type': 'tool_call', 'frame': 0, 'text': VALID_CALL, 'name': 'delegate',
         'arguments': {'text': 'sort the list'}, 'delegate_mode': 'steer'},
    ]
    assert forwarded == [SYSTEM, PAD, IM_START, HEADER, TOOL_OPEN, BODY, TOOL_CLOSE]
    assert live.prev == IM_END
    live.layout.message_ids.assert_not_called()


@pytest.mark.parametrize('predictions', [
    (IM_START, (TOOL_OPEN, BODY), IM_END),
    (IM_START, BODY, (TOOL_OPEN, IM_END)),
], ids=['first_reply_token', 'later_audio_frame'])
def test_session_without_tools_continues_the_reply(monkeypatch, predictions):
    live, forwarded = session(monkeypatch, [*predictions, PAD, PAD], VALID_CALL, frames=2, mode='qa')

    assert live.push_audio(torch.zeros(2560)) == [{'type': 'reply.started', 'frame': 0}]
    assert live.reply['ids'] == [BODY]
    assert live.reply['text_finished']
    assert live.prev == IM_END
    assert TOOL_OPEN not in forwarded
    live.layout.message_ids.assert_not_called()


def test_tokenizer_failure_still_reaches_the_caller(monkeypatch):
    live, _ = session(monkeypatch, [IM_START, TOOL_OPEN, BODY, TOOL_CLOSE], VALID_CALL, frames=1)
    live.model.mimo_tokenizer.decode = Mock(side_effect=ValueError('tokenizer failure'))

    with pytest.raises(ValueError, match='tokenizer failure'):
        live.push_audio(torch.zeros(1280))
    live.layout.message_ids.assert_not_called()
