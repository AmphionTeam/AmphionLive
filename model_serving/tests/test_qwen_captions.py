import asyncio
from amphionlive1 import qwen_captions as captions


def test_segmented_qwen_captions_are_ordered_and_failures_leave_voice_running(monkeypatch):
    clips, events = [], []
    def recognize(url, pcm):
        clips.append(pcm)
        if len(clips) == 1:
            raise OSError('sidecar unavailable')
        return 'Friday afternoon'
    monkeypatch.setattr(captions, 'speech_detector', lambda: any)
    monkeypatch.setattr(captions, 'transcribe', recognize)
    async def run():
        stream = captions.QwenCaptions('local', events.append, 40)
        silence = bytes(640)
        voice = b'\x01\x00' * 320
        pcm = 12 * silence + voice + 2 * silence + voice + 20 * silence
        for i in range(0, len(pcm), 78):
            stream.push(pcm[i:i + 78])
        await stream.queue.join()
        await stream.close()
        assert stream.worker.done()
        assert clips == [8 * silence + voice + 2 * silence, voice + 2 * silence]
    asyncio.run(run())
    assert [(e['text'], e['final']) for e in events] == [('Friday afternoon', True)]
