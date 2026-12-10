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
    reference = GREETING_DIR.parent / 'voices' / 'ts004-reference.wav'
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

    # A different file with the same name must never receive the bundled voice's greeting.
    different = Path(tmp_path / reference.name)
    different.write_bytes(b'different speaker')
    assert choose_greeting(GREETING_DIR, different, language) is None
    args.no_greeting = True
    asyncio.run(send_greeting(ws, args, {'greeting': True}, reference, None, language=language))
    assert len(sent) == 1


@pytest.mark.parametrize('language', ['en', 'zh'])
def test_clone_synthesizes_each_call_without_a_prerecorded_clip(tmp_path, language):
    args = SimpleNamespace(no_greeting=False, greetings_dir=tmp_path)
    sent, rendered = [], []

    async def synthesize(text):
        rendered.append(text)
        return np.full(480, len(rendered), dtype='<i2')

    async def send(message):
        sent.append(json.loads(message))

    async def call(requested):
        await send_greeting(SimpleNamespace(send=send), args, {'greeting': requested, 'voice_sample': 'sample'},
                            tmp_path / 'clone.wav', None, language=language, synthesize=synthesize)

    asyncio.run(call(False))
    asyncio.run(call(True))
    asyncio.run(call(True))
    assert rendered == [event['text'] for event in sent]
    assert len(rendered) == 2
    assert all(('你好' in text) == (language == 'zh') for text in rendered)
    assert [np.frombuffer(base64.b64decode(event['audio']), '<i2')[0] for event in sent] == [1, 2]


@pytest.mark.parametrize('language,text', [
    ('en', 'Ask me anything about AmphionLive.'),
    ('zh', '关于 AmphionLive，有什么想知道的都可以问我。'),
])
def test_about_greeting_synthesizes_only_the_fixed_line(tmp_path, language, text):
    args = SimpleNamespace(no_greeting=False, greetings_dir=tmp_path)
    sent, rendered = [], []

    async def synthesize(line):
        rendered.append(line)
        return np.full(480, 4096, dtype='<i2')

    async def send(message):
        sent.append(json.loads(message))

    ws = SimpleNamespace(send=send)
    reference = tmp_path / 'custom-voice.wav'
    asyncio.run(send_greeting(ws, args, {'greeting': False, 'about_greeting': language},
                              reference, None, language='en', synthesize=synthesize))
    asyncio.run(send_greeting(ws, args, {'greeting': True, 'about_greeting': language},
                              reference, None, language='en', synthesize=synthesize))
    assert rendered == [text]
    assert [(event['type'], event['text']) for event in sent] == [('session.greeting', text)]


def test_about_greeting_falls_back_to_recording_in_the_requested_language(monkeypatch):
    reference = GREETING_DIR.parent / 'voices' / 'ts004-reference.wav'
    args = SimpleNamespace(no_greeting=False, greetings_dir=GREETING_DIR)
    monkeypatch.setattr('amphionlive1.greeting.random.randrange', lambda _: 0)
    sent = []

    async def synthesize(_):
        raise RuntimeError('Talker not available')

    async def send(message):
        sent.append(json.loads(message))

    asyncio.run(send_greeting(SimpleNamespace(send=send), args, {'greeting': True, 'about_greeting': 'zh'},
                              reference, None, language='en', synthesize=synthesize))
    assert [event['text'] for event in sent] == [(GREETING_DIR / 'zh' / 'lines.txt').read_text().splitlines()[0]]
