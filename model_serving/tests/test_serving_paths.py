"""Current and legacy paths for the Talker and ASR head."""
import io
import tarfile

import torch

from amphionlive1 import model, user_asr


def test_dots_source_precedence(monkeypatch, tmp_path):
    monkeypatch.delenv('AMPHIONLIVE_DOTS_SRC', raising=False)
    monkeypatch.delenv('FLEXISLM_DOTS_SRC', raising=False)
    assert model._dots_source() == model.REPO_ROOT / 'third_party/dots.tts/src'
    monkeypatch.setenv('FLEXISLM_DOTS_SRC', str(tmp_path / 'legacy'))
    assert model._dots_source() == tmp_path / 'legacy'
    monkeypatch.setenv('AMPHIONLIVE_DOTS_SRC', str(tmp_path / 'new'))
    assert model._dots_source() == tmp_path / 'new'


def test_asr_writes_current_cache_and_can_reuse_legacy_head(monkeypatch, tmp_path):
    monkeypatch.setenv('XDG_CACHE_HOME', str(tmp_path))
    nemo = tmp_path / 'encoder.nemo'
    weights = io.BytesIO()
    torch.save({}, weights)
    with tarfile.open(nemo, 'w') as tar:
        for name, data in [('model_config.yaml', b'model_defaults: {}\ndecoder: {}\njoint: {}'),
                           ('model_weights.ckpt', weights.getvalue()), ('tokenizer.model', b'tokenizer')]:
            item = tarfile.TarInfo(name)
            item.size = len(data)
            tar.addfile(item, io.BytesIO(data))
    assert user_asr._head_state(str(nemo))['sp'] == b'tokenizer'
    current, = (tmp_path / 'amphionlive-serve').glob('rnnt_head_*.pt')
    legacy = tmp_path / 'flexislm-serve' / current.name
    legacy.parent.mkdir()
    torch.save({'sp': b'legacy'}, legacy)
    assert user_asr._head_state(str(nemo))['sp'] == b'tokenizer'
    current.unlink()
    assert user_asr._head_state(str(nemo))['sp'] == b'legacy'
    assert not current.exists()
