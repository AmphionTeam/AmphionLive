"""The standalone Talker consumes text tokens only."""
from pathlib import Path
from types import SimpleNamespace

import yaml

from amphionlive1 import talker
from amphionlive1 import model as dx


def test_default_talker_matches_quick_start():
    root = Path(__file__).resolve().parents[1]
    cfg = yaml.safe_load((root / 'config/model.yaml').read_text())
    assert cfg['dots_path'] == 'weights/amphionlive-1.0-talker'
    command = f"hf download AmphionLive/AmphionLive-1.0-Talker --local-dir {cfg['dots_path']}"
    assert command in (root / 'README.md').read_text()
    assert 'talker_from' not in cfg
    assert not hasattr(dx, 'ThinkerTalkerBridge')


def test_process_talker_accepts_tokens_without_hidden_states():
    sent = []
    process = talker.ProcessTalker.__new__(talker.ProcessTalker)
    process.inbox = SimpleNamespace(put=sent.append)
    process.send(('token', 1, 42))
    assert sent == [('token', 1, 42)]


def test_warm_up_text_end_feeds_only_tokens(monkeypatch):
    seen = []

    class Turn:
        def __init__(self, model, g_cond, eos_threshold):
            self.done, self.patches = False, 0
            self.dots = SimpleNamespace(tokenizer=lambda text, add_special_tokens: SimpleNamespace(input_ids=[1, 2, 3]))

        def step(self, token, text_finished):
            seen.append((token, text_finished))
            self.patches += 1

    monkeypatch.setattr(talker, 'DotsTurn', Turn)
    talker.warm_up_text_end(SimpleNamespace(), None, patches=5)
    assert seen == [(1, False), (2, False), (3, False), (None, True), (None, True)]


def test_explicit_zero_speech_delay_overrides_the_checkpoint(tmp_path):
    from amphionlive1.run_settings import run_settings

    (tmp_path / 'train_config.yaml').write_text('speech_delay_frames: 1\n')
    args = SimpleNamespace(checkpoint=str(tmp_path), config='', speech_delay_frames='0')
    settings, _ = run_settings(args, {})
    assert settings['speech_delay_frames'] == 0
    args.speech_delay_frames = 'auto'
    assert run_settings(args, {})[0]['speech_delay_frames'] == 1


def test_batched_talker_transports_only_token_and_reply_id():
    pool = talker.TalkerPool.__new__(talker.TalkerPool)
    sent = []
    pool.assigned = {3: 0}
    pool.inboxes = [SimpleNamespace(put=sent.append)]
    pool.send(3, ('token', 4, 42))
    assert sent == [('msg', 3, ('token', 4, 42))]


def test_number_format_change_keeps_standalone_talker_loaded():
    pool = talker.TalkerPool.__new__(talker.TalkerPool)
    sent = []
    pool.pongs = set()
    pool.inboxes = [SimpleNamespace(put=sent.append)]
    pool.collect = lambda: pool.pongs.add(sent[0][1])
    pool.set_number_words(True, timeout=1)
    assert len(sent) == 1
    kind, _, enabled = sent[0]
    assert kind == 'number_words' and enabled is True
    assert not pool.pongs
