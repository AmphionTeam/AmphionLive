"""Voice cloning: a session's voice_sample becomes a saved 16 kHz reference the Talker can be given by path."""
import base64

import numpy as np
import pytest
import soundfile as sf

from amphionlive1.voice_clone import save_voice_sample


def sample(seconds, level=0.2):
    t = np.arange(int(seconds * 16000)) / 16000
    pcm = (level * np.sin(2 * np.pi * 220 * t) * 32767).astype('<i2')
    return base64.b64encode(pcm.tobytes()).decode()


def test_saved_once_per_content_as_16k_wav(tmp_path):
    path = save_voice_sample(sample(4), tmp_path)
    wave, sr = sf.read(path)
    assert sr == 16000 and len(wave) == 4 * 16000
    assert save_voice_sample(sample(4), tmp_path) == path       # the same sample: the same file (Talker cache hit)


@pytest.mark.parametrize('bad, why', [(sample(0.5), '0.5 s'), (sample(20), '20.0 s'), (sample(4, 0.0001), 'silent'),
                                      ('not base64!', 'base64'), (12, 'base64 PCM16')])
def test_bad_samples_are_refused(tmp_path, bad, why):
    with pytest.raises(ValueError, match=why):
        save_voice_sample(bad, tmp_path)

def test_concurrent_uploads_of_the_same_sample(tmp_path):
    from concurrent.futures import ThreadPoolExecutor
    pcm = sample(2)
    with ThreadPoolExecutor(4) as pool:
        paths = list(pool.map(lambda _: save_voice_sample(pcm, tmp_path), range(8)))
    assert list(tmp_path.iterdir()) == [paths[0]]
    assert all(path == paths[0] for path in paths)
    assert len(sf.read(paths[0])[0]) == 32000
