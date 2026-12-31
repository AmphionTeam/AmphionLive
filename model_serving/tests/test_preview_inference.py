"""1.1 is opt-in by checkpoint. Exercise both inference recipes on CPU."""
import json
from types import SimpleNamespace

import pytest
import torch
from torch import nn

from amphionlive1.batched_thinker import BatchedThinker
from amphionlive1.checkpoint import (
    PREVIEW_ADAPTER, RELEASE_FRONTEND_CONTRACT_SHA256, resolve_prompt_profile, validate_checkpoint,
)
from amphionlive1.layout import PROMPTS_PATH, MimoSessionLayout, checkpoint_contract, session_context
from amphionlive1.preview_thinker import PreviewThinker, _penalties
from amphionlive1.preview_weights import merge_preview


class Tokenizer:
    def apply_chat_template(self, *args, **kwargs):
        return '<|im_start|>user\nU<|im_end|><|im_start|>assistant\nA<|im_end|>'

    def __call__(self, text, **kwargs):
        return {'input_ids': list(text.encode())}

    def convert_tokens_to_ids(self, _):
        return 1


def metadata(size='0.6b', *, lower=0., middle=0., writer=0.):
    return dict(amphionlive_version='1.1', thinker_size=size, word_sampler='1.1',
                thinker_lora={'rank': 64, 'alpha': 32}, frontend_contract_sha256=RELEASE_FRONTEND_CONTRACT_SHA256,
                merge=dict(lower_asr=lower, middle_base=middle, writer_base=writer))


@pytest.mark.parametrize('size,width,depth,inter', [
    ('0.6b', 1024, 28, 3072), ('1.7b', 2048, 28, 6144), ('4b', 2560, 36, 9728), ('9b', 4096, 32, 12288)])
def test_preview_auto_and_overrides(tmp_path, size, width, depth, inter):
    cfg = SimpleNamespace(model_type='qwen3_5_text' if size == '9b' else 'qwen3', hidden_size=width,
                          num_hidden_layers=depth, intermediate_size=inter, vocab_size=248320 if size == '9b' else 151936)
    path = tmp_path / 'AmphionLive-1.1'
    path.mkdir()
    for name in ['lora.safetensors', 'heads.safetensors', 'audio_proj.safetensors',
                 'tokenizer.json', 'tokenizer_config.json', 'chat_template.jinja']:
        (path / name).touch()
    old, _ = checkpoint_contract(path)
    original = '9b_reproduction' if size == '9b' else 'training'
    assert resolve_prompt_profile(cfg, old) == original  # Directory name cannot switch prompts.
    (path / 'lora.safetensors').rename(path / PREVIEW_ADAPTER)
    with pytest.raises(ValueError):
        validate_checkpoint(path)
    (path / 'duplex_config.json').write_text(json.dumps(metadata(size, lower=.5, writer=.45)))
    with pytest.raises(FileNotFoundError, match='asr_lower'):
        validate_checkpoint(path)
    (path / 'asr_lower.safetensors').touch()
    assert validate_checkpoint(path)[0] == PREVIEW_ADAPTER
    contract, _ = checkpoint_contract(path)
    assert resolve_prompt_profile(cfg, contract) == '1.1'
    assert resolve_prompt_profile(cfg, contract, profile=original) == original
    with pytest.raises(ValueError):
        resolve_prompt_profile(cfg, dict(contract, thinker_size='unknown'))
    before = MimoSessionLayout(Tokenizer(), old, prompt_profile=original)
    after = MimoSessionLayout(Tokenizer(), contract, prompt_profile='1.1')
    assert before.frontend_tools == after.frontend_tools
    defaults = json.loads((PROMPTS_PATH / '1.1.json').read_text(encoding='utf-8'))
    profile = defaults['sizes'][size]
    selected = defaults['profiles'][profile]
    for lang in ['en', 'zh']:
        prompt = after.system_text('delegation', language=lang)
        assert prompt == selected['delegation'][lang]
        assert after.system_text('delegation', language=lang, without_delegate=True) == selected['tool_call'][lang]
        if profile == ('v9' if size == '9b' else 'training'):
            assert prompt == before.system_text('delegation', language=lang)
        assert after.system_text('qa', language=lang) == before.system_text('qa', language=lang)
        assert 'delegate' not in after.system_text('delegation', language=lang, without_delegate=True)
        system, _, _ = session_context(after, {'instructions': 'custom', 'base_prompt': False}, 'delegation', lang, [])
        assert system == 'custom'
        augmented, _, _ = session_context(after, {'instructions': 'custom'}, 'delegation', lang, [])
        assert augmented == prompt + '\n\ncustom'
        combined, _, _ = session_context(after, {'instructions': 'custom'}, 'qa', lang, [])
        assert combined == before.system_text('qa', language=lang) + '\n\ncustom'
        for mode in ('qa', 'delegation'):
            only, _, _ = session_context(after, {'instructions': 'Speak in character.', 'base_prompt': False},
                                         mode, lang, [])
            assert only == 'Speak in character.'
        assert after.system_text('delegation', language=lang, scene_instructions='scene').endswith('scene')
    assert 'amphionlive_version' not in old


def test_merge_products_and_residual():
    lm = nn.Module()
    lm.config = SimpleNamespace(model_type='qwen3', vocab_size=151936, hidden_size=1024,
                                num_hidden_layers=28, intermediate_size=3072)
    lm.model = nn.Module()
    lm.model.layers = nn.ModuleList(nn.Module() for _ in range(28))
    live, asr = {}, {}
    for i, layer in enumerate(lm.model.layers):
        layer.mlp = nn.ModuleList(nn.Linear(2, 2, bias=False) for _ in range(7))
        for j, linear in enumerate(layer.mlp):
            nn.init.zeros_(linear.weight)
            for side, shape in [('A', (64, 2)), ('B', (2, 64))]:
                key = f'base_model.model.model.layers.{i}.mlp.{j}.lora_{side}.weight'
                live[key] = torch.ones(shape)
                if i < 14:
                    asr[key] = torch.full(shape, 2.)
    residual = merge_preview(lm, live, asr, metadata(lower=.5, writer=.45))
    for i, layer in enumerate(lm.model.layers):
        w = layer.mlp[0].weight
        torch.testing.assert_close(w, torch.full_like(w, 80 if i < 14 else 32))
        a, b = residual[f'model.layers.{i}.mlp.0']
        torch.testing.assert_close(w + b @ a, torch.full_like(w, 32 * .55))
        for linear in layer.mlp:
            nn.init.zeros_(linear.weight)
    assert not merge_preview(lm, live, {}, metadata(middle=.25))
    for i, layer in enumerate(lm.model.layers):
        assert torch.all(layer.mlp[0].weight == (24 if 7 <= i < 21 else 32))
    with pytest.raises(ValueError):
        merge_preview(lm, live, {}, metadata(middle=-.1))
    with pytest.raises(ValueError):
        merge_preview(lm, live, {}, metadata(lower=.5, writer=.45))


class _Fusion(nn.Module):
    window_frames, dim = 2, 4

    def forward(self, e, u, closed, history):
        return e + u, e


def _tiny(dual):
    lm = nn.Module()
    lm.model = nn.Module()
    lm.model.layers = nn.ModuleList([nn.Module()])
    layer = lm.model.layers[0]
    layer.input_layernorm = layer.post_attention_layernorm = lm.model.norm = nn.Identity()
    layer.mlp = nn.Linear(4, 4)
    layer.self_attn = nn.Module()
    for name in ('q_proj', 'k_proj', 'v_proj', 'o_proj'):
        setattr(layer.self_attn, name, nn.Linear(4, 4))
    layer.self_attn.q_norm = layer.self_attn.k_norm = nn.Identity()
    layer.self_attn.scaling = .5
    lm.config = SimpleNamespace(num_hidden_layers=1, num_attention_heads=1, num_key_value_heads=1, head_dim=4, hidden_size=4)
    lm.model.rotary_emb = lambda x, _: (torch.ones_like(x), torch.zeros_like(x))
    lm.lm_head = nn.Linear(4, 64)
    lm.lm_head.weight.data.zero_()
    lm.lm_head.bias.data.fill_(-100.)
    lm.lm_head.bias.data[9:11] = torch.tensor([1., .9])
    emb = nn.Embedding(64, 4)
    lm.get_input_embeddings = lambda: emb
    factors = {'model.layers.0.self_attn.k_proj': (torch.eye(4), torch.eye(4))} if dual else {}
    thinker = SimpleNamespace(audio_proj=SimpleNamespace(norm=nn.LayerNorm(4)), preview_writer=factors)
    return SimpleNamespace(_causal=lambda: lm, fusion=_Fusion(), thinker=thinker, project_user=nn.Identity(),
                           control_embedding=nn.Embedding(8, 4), control_head=nn.Linear(4, 8), pad_id=0,
                           im_start=1, im_end=2, tool_call_ids=(3, 4))


@pytest.mark.parametrize('dual', [False, True])
def test_control_rows_and_cache_isolation(dual):
    torch.manual_seed(62)
    model = _tiny(dual)
    t = PreviewThinker(model, max_rows=2, max_len=32)
    ref = BatchedThinker(model, max_rows=2, max_len=32)
    prompt = torch.randn(1, 4, 4)
    torch.testing.assert_close(t.prefill(0, prompt, first=True), ref.prefill(0, prompt, first=True))
    snap = t.snapshot(0)
    if dual:
        assert not torch.equal(snap['writer']['K'][0], snap['K'][0])
    t.restore(1, snap)
    ref.restore(1, ref.snapshot(0))
    rows = [dict(row=i, token=8, user=None, closed=False, yield_in=False, bias=0., tool_payload=i == 1) for i in range(2)]
    t.history[0] = [[7, 8, 9]]
    t.current[0] = [7]
    t.history[1] = [[7, 8, 9]]
    t.current[1] = [7]
    observed, expected = t.step(rows, 2), ref.step(rows, 2)
    assert observed[0] == [10, 9] and expected[0] == [9, 9]
    for a, b in zip(observed[1:], expected[1:]):
        torch.testing.assert_close(a, b)
    assert t.current[1] == [7]
    for token in (model.im_start, model.tool_call_ids[0], model.pad_id):
        model._causal().lm_head.bias.data[token] = 100.
        assert t.step(rows, 2)[0] == [token, token]
        model._causal().lm_head.bias.data[token] = -100.
    saved = t.snapshot(0)
    t.move_row(0, 1)
    assert t.current[1] and not t.current[0]
    torch.testing.assert_close(t.snapshot(1), saved)
    assert t.evict(1, 1, 3) > 0
    if dual:
        assert t.pos == t.writer.pos
    t.reset_row(1)
    t.restore(1, snap)
    assert not t.current[1] and not t.history[1] and not t.bias[1].count_nonzero()
    torch.testing.assert_close(t.snapshot(1), snap)
    assert _penalties([[7, 8, 9]], [7, 8])[9] == -10.


def test_writer_prefills_tool_payload_before_speech_without_crossing_sessions():
    torch.manual_seed(381)
    model = _tiny(True)
    live = PreviewThinker(model, max_rows=2, max_len=32)
    ref = BatchedThinker(model, max_rows=2, max_len=32)
    embeds = torch.randn(1, 3, 4)
    for r in (0, 1):
        live.prefill(r, embeds, first=True)
    with live.projections.use(slice(None)):
        ref.prefill(0, embeds, first=True)

    def payload(r, token, is_tool=True):
        return dict(row=r, token=token, tool_payload=is_tool, user=None,
                    closed=False, yield_in=False, bias=0.)

    empty = live.snapshot(1)
    for n in range(3, 8):
        rows = [payload(0, n)]
        if n == 4:
            rows.append(payload(1, 5, False))
        live.step(rows, 2)
        with live.projections.use(slice(None)):
            ref.step(rows[:1], 2)
    assert live.pending == [list(range(3, 8)), []]
    assert live.writer.pos == [3, 4] and live.pos == [8, 4]
    live.move_row(0, 1)
    live.reset_row(0)
    assert not live.pending[0] and len(live.pending[1]) == 5
    live.step([payload(1, 8, False)], 2)
    with live.projections.use(slice(None)):
        ref.step([payload(0, 8, False)], 2)
    assert live.pos == live.writer.pos == [0, 9]
    torch.testing.assert_close(live.snapshot(1)['writer'], ref.snapshot(0))
    live.step([payload(1, 9)], 2)
    live.restore(1, empty)
    assert live.pending == [[], []]
    torch.testing.assert_close(live.snapshot(1), empty)
    with pytest.raises(ValueError):
        live.step([dict(payload(1, 9), closed=True)], 2)


def test_listening_state_promotion_keeps_the_writer():
    from amphionlive1.native_listening import NativeListening

    model = _tiny(True)
    live = PreviewThinker(model, max_rows=1, max_len=32)
    aux = PreviewThinker(model, max_rows=1, max_len=32)
    listener = NativeListening(aux, threshold=1e-6, window=1, settling_frames=0)
    live.prefill(0, torch.randn(1, 3, 4), first=True)
    session = SimpleNamespace(reply={'rid': 1, 'text_finished': False}, row=0, sid=42,
                              consumed=False, yielded_rids=set(), talker=None)
    rows = [dict(row=0, token=8, user=torch.ones(4), closed=False, yield_in=False, bias=0.)]
    listening = listener.prepare(live, rows, [(session, 'frame')])
    live.step(rows, 1)
    assert listener.step(live, listening, 1)[0]['fires']
    torch.testing.assert_close(live.snapshot(0), aux.snapshot(0))
    assert live.writer.pos == live.pos == [4]


def test_prepare_preview_verifies_base_and_prompt_before_start(tmp_path, monkeypatch):
    import hashlib

    from amphionlive1 import prepare_preview as helper

    ckpt, base, config = tmp_path / 'ckpt', tmp_path / 'base', tmp_path / 'config'
    for path in (ckpt, base, config, config / 'prompts'):
        path.mkdir()
    monkeypatch.setattr(helper, 'CONFIG', config)
    (config / 'model.yaml').write_text('mimo_path: old\nencoder_path: shared\n')
    (config / 'prompts' / '1.1.json').write_text(json.dumps(
        {'profiles': {'new': {}}, 'sizes': {'0.6b': 'new'}}))
    for name in (PREVIEW_ADAPTER, 'heads.safetensors', 'audio_proj.safetensors', 'tokenizer.json',
                 'tokenizer_config.json', 'chat_template.jinja', 'prompts.json'):
        (ckpt / name).write_text('{}')
    cfg = dict(metadata(), base_model='test/repo', base_revision='frozen')
    (ckpt / 'duplex_config.json').write_text(json.dumps(cfg))
    hashes = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in ckpt.iterdir()}
    (ckpt / 'weights.json').write_text(json.dumps({'sha256': hashes}))
    weight = base / 'model.safetensors'
    weight.write_bytes(b'base')
    pins = {'0.6b': {'repo': 'test/repo', 'revision': 'frozen',
                     'sha256': {weight.name: hashlib.sha256(weight.read_bytes()).hexdigest()}}}
    (config / 'preview_bases.json').write_text(json.dumps(pins))
    assert helper.prepare(ckpt, base) == {'mimo_path': str(base.resolve()), 'encoder_path': 'shared'}
    weight.write_bytes(b'wrong')
    with pytest.raises(ValueError, match='SHA-256'):
        helper.prepare(ckpt, base)
    (base / 'model.safetensors.index.json').touch()
    with pytest.raises(ValueError, match='model files'):
        helper.prepare(ckpt, base)
    (ckpt / 'heads.safetensors').write_bytes(b'stale')
    with pytest.raises(ValueError, match='heads.safetensors'):
        helper.prepare(ckpt, base)


def test_deferred_microphone_frames_and_header_match_writer_with_separate_cache():
    torch.manual_seed(433)
    model = _tiny(True)
    t = PreviewThinker(model, max_rows=2, max_len=40)
    ref = BatchedThinker(model, max_rows=2, max_len=40)
    prompt = torch.randn(1, 4, 4)
    for r in (0, 1):
        t.prefill(r, prompt, first=True)
        with t.projections.use(slice(None)):
            ref.prefill(r, prompt, first=True)

    def feed(tokens, **extras):
        rows = [dict(row=r, token=x, user=None, closed=False, yield_in=False, bias=0.) for r, x in enumerate(tokens)]
        for row in rows:
            row.update(extras)
        got = t.step(rows, 2)
        with t.projections.use(slice(None)):
            ref.step(rows, 2)
        return got[0]

    mic = torch.randn(4)
    for k in range(6):
        feed([0, 0], closed=True, user=mic)
        mic.normal_()
    assert t.pos == [10, 10] and t.writer.pos == [4, 4]
    feed([1, 1], header_step='forced')
    # Make a tool token the only choice for both controller rows after the first spoken word.
    assert all(token in (9, 10) for token in feed([5, 5], header_step='word'))
    assert t.pos == t.writer.pos
    for r in (0, 1):
        torch.testing.assert_close(t.snapshot(r)['writer'], ref.snapshot(r))
    model._causal().lm_head.bias.data[3] = 100.
    assert feed([6, 6], header_step='word') == [3, 3]
    for k in range(4):
        feed([k + 4, k + 6], tool_payload=True)
    assert len(t.pending[0]) == len(t.pending[1]) == 5
    for r in (0, 1):
        torch.testing.assert_close(t.snapshot(r)['writer'], ref.snapshot(r))
    assert t.pos == t.writer.pos


def test_mixed_batch_and_listener_share_only_the_current_sessions_yield_history(monkeypatch):
    """Audio history follows a session across controller-only steps, mixed batches and row reuse."""
    model = _tiny(True)
    model.audio_yield_head = nn.Identity()
    t = PreviewThinker(model, max_rows=2, max_len=40)
    t.yield_readout = 'either'
    t.yield_null_logit_penalty = 1.25
    seen = []

    def readout(model, hidden, audio, *, audio_history, text, readout, null_penalty):
        assert (readout, null_penalty) == ('either', 1.25)
        prev = audio[:, :0] if audio_history is None else audio_history
        seen.append((len(audio), prev.shape[1]))
        return hidden.new_zeros(len(hidden), 1), torch.cat([prev, audio], dim=1), None, None

    monkeypatch.setattr('amphionlive1.batched_thinker.readout_yield_logits', readout)

    def frame(r, closed=True):
        return dict(row=r, token=0 if closed else 9, user=torch.full((4,), float(r + 1)), closed=closed,
                    yield_in=False, bias=0.)

    t.step([frame(0), frame(1)], 2)
    t.step([frame(0, False), frame(1)], 2)
    assert seen == [(2, 0), (2, 1)]
    t.reset_row(0)
    t.move_row(1, 0)
    t.reset_row(1)
    t.step([frame(0), frame(1)], 2)
    assert sorted(seen[2:]) == [(1, 0), (1, 2)]
    torch.testing.assert_close(t.audio_yield_history[0][0, :, 0], torch.tensor([2., 2., 1.]))
    assert t.audio_yield_history[1].shape[1] == 1
