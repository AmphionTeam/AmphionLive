"""Voice cloning: a session's voice_sample becomes a saved 16 kHz reference the Talker can be given by path."""
import base64

import numpy as np
import pytest
import soundfile as sf

from amphionlive1.voice_clone import is_clone, save_voice_sample


def sample(seconds, level=0.2):
    t = np.arange(int(seconds * 16000)) / 16000
    pcm = (level * np.sin(2 * np.pi * 220 * t) * 32767).astype('<i2')
    return base64.b64encode(pcm.tobytes()).decode()


def test_saved_once_per_content_as_16k_wav(tmp_path):
    path = save_voice_sample(sample(4), tmp_path)
    wave, sr = sf.read(path)
    assert sr == 16000 and len(wave) == 4 * 16000
    assert save_voice_sample(sample(4), tmp_path) == path       # the same sample: the same file (Talker cache hit)
    assert is_clone(path, tmp_path) and not is_clone(tmp_path / 'other.wav', tmp_path)


@pytest.mark.parametrize('bad, why', [(sample(0.5), '0.5 s'), (sample(20), '20.0 s'), (sample(4, 0.0001), 'silent'),
                                      ('not base64!', 'base64'), (12, 'base64 PCM16')])
def test_bad_samples_are_refused(tmp_path, bad, why):
    with pytest.raises(ValueError, match=why):
        save_voice_sample(bad, tmp_path)


def test_a_voice_outside_the_clones_folder_is_not_a_clone(tmp_path):
    outside = tmp_path / 'clone-x.wav'
    sf.write(outside, np.zeros(16000), 16000)
    assert not is_clone(outside, tmp_path / 'clones')
