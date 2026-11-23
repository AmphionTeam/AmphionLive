import asyncio
import base64
import json
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
import soundfile as sf

from amphionlive1.greeting import GREETING_DIR, choose_greeting, send_greeting
from amphionlive1.recording import CallRecorder


@pytest.mark.parametrize('language,subdir', [('en', ''), ('zh', 'zh')])
def test_every_builtin_voice_has_all_fifteen_pre_rendered_clips(monkeypatch, language, subdir):
    lines = (GREETING_DIR / subdir / 'lines.txt').read_text().splitlines()
    references = sorted((GREETING_DIR.parent / 'voices').glob('*.wav'))
    assert len(lines) == len(set(lines)) == 15
    assert references
    for reference in references:
        for index, line in enumerate(lines):
            monkeypatch.setattr('amphionlive1.greeting.random.randrange', lambda _: index)
            text, pcm = choose_greeting(GREETING_DIR, reference, language)
            assert text == line
            assert 24000 <= len(pcm) <= 192000 and len(pcm) % 480 == 0
            assert np.max(np.abs(pcm.astype(np.int32))) > 1000


@pytest.mark.parametrize('language,subdir', [('en', ''), ('zh', 'zh')])
def test_recording_preserves_mic_and_greeting(tmp_path, monkeypatch, language, subdir):
    reference = GREETING_DIR.parent / 'voices' / 'serena_en_ref_16k.wav'
    args = SimpleNamespace(no_greeting=False, greetings_dir=GREETING_DIR)
    monkeypatch.setattr('amphionlive1.greeting.random.randrange', lambda _: 0)
    sent = []

    async def send(message):
        sent.append(json.loads(message))

    ws = SimpleNamespace(send=send)
    recorder = CallRecorder(tmp_path, 'call', {}, stereo=True)
    mic = np.arange(16000, dtype='<i2')
    asyncio.run(send_greeting(ws, args, {}, reference, recorder, language=language))
    asyncio.run(send_greeting(ws, args, {'greeting': True}, reference, recorder, language=language))
    recorder.audio_in(mic.tobytes())
    directory = recorder.close()

    assert len(sent) == 1
    assert sent[0]['text'] == (GREETING_DIR / subdir / 'lines.txt').read_text().splitlines()[0]
    assert sent[0]['type'] == 'session.greeting'
    assert sent[0]['sample_rate'] == 48000
    pcm = np.frombuffer(base64.b64decode(sent[0]['audio']), dtype='<i2')
    assistant, _ = sf.read(directory / 'assistant_48k.wav', dtype='int16')
    user, _ = sf.read(directory / 'user_16k.wav', dtype='int16')
    np.testing.assert_array_equal(assistant[:len(pcm)], pcm)
    np.testing.assert_array_equal(user, mic)
    event = json.loads((directory / 'events.jsonl').read_text())
    assert event['type'] == 'session.greeting'
    assert 'audio' not in event

    # A different file with the same name must never receive Serena's greeting.
    different = Path(tmp_path / reference.name)
    different.write_bytes(b'different speaker')
    assert choose_greeting(GREETING_DIR, different, language) is None
    args.no_greeting = True
    asyncio.run(send_greeting(ws, args, {'greeting': True}, reference, None, language=language))
    assert len(sent) == 1
