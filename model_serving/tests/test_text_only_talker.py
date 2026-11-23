"""``talker_bridge: false``: the talker reads the reply text only, with no Thinker states and no bridge weights."""
from types import SimpleNamespace

import torch

from amphionlive1 import hot_swap, talker
from amphionlive1 import model as dx


def test_bridge_is_on_unless_the_config_turns_it_off():
    assert dx.talker_bridge_enabled({})
    assert dx.talker_bridge_enabled({'talker_bridge': True})
    assert not dx.talker_bridge_enabled({'talker_bridge': False})


def test_swap_skips_bridge_weights_for_a_text_only_talker(tmp_path):
    torch.save({'w': torch.ones(1)}, tmp_path / 'dots_core.pt')
    torch.save({'never': torch.ones(1)}, tmp_path / 'bridge.pt')
    loaded = []
    dots = SimpleNamespace(core=SimpleNamespace(load_state_dict=lambda state: loaded.append(sorted(state))))
    hot_swap.swap_talker(dots, None, str(tmp_path), ('bridge.pt', 'dots_core.pt'))
    assert loaded == [['w']]


def test_warm_up_without_a_bridge_feeds_text_and_no_states(monkeypatch):
    seen = []

    class Turn:
        def __init__(self, model, g_cond, eos_threshold):
            self.done, self.patches = False, 0
            self.dots = SimpleNamespace(tokenizer=lambda text, add_special_tokens: SimpleNamespace(input_ids=[1, 2, 3]))

        def step(self, token, hidden, text_finished):
            seen.append((token, hidden, text_finished))
            self.patches += 1

    monkeypatch.setattr(talker, 'DotsTurn', Turn)
    talker.warm_up_bridge(SimpleNamespace(bridge=None), None, patches=5)
    assert [s[0] for s in seen] == [1, 2, 3, None, None]
    assert all(hidden is None for _, hidden, _ in seen)
    assert [s[2] for s in seen] == [False, False, False, True, True]


def test_explicit_zero_speech_delay_overrides_the_checkpoint(tmp_path):
    from amphionlive1.run_settings import run_settings

    (tmp_path / 'train_config.yaml').write_text('speech_delay_frames: 1\n')
    args = SimpleNamespace(checkpoint=str(tmp_path), config='', speech_delay_frames='0')
    settings, _ = run_settings(args, {})
    assert settings['speech_delay_frames'] == 0
    args.speech_delay_frames = 'auto'
    assert run_settings(args, {})[0]['speech_delay_frames'] == 1
