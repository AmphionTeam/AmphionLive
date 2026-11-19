"""Session-local microphone endpointing for the optional Qwen caption sidecar."""
import asyncio
from collections import deque
import json
import logging
import time
from urllib.request import Request, urlopen

from amphionlive1.idle import speech_detector
from amphionlive1.caption_server import MAX_BYTES

FRAME_BYTES = 640  # 20 ms at 16 kHz, PCM16


def transcribe(url, audio):
    request = Request(url, data=audio, headers={'Content-Type': 'application/octet-stream'})
    with urlopen(request, timeout=15) as response:
        text = json.load(response)['text']
    if not isinstance(text, str):
        raise ValueError('invalid Qwen ASR text')
    return text.strip()


class QwenCaptions:
    """One FIFO worker per call. Recognition never blocks the duplex model or routes a tool."""
    def __init__(self, url, emit, final_ms):
        self.url, self.emit = url, emit
        self.speech = speech_detector()
        self.end_frames = max(1, (final_ms + 19) // 20)
        self.tail = b''
        self.preroll = deque(maxlen=8)
        self.audio = bytearray()
        self.quiet = 0
        self.started = 0.
        self.queue = asyncio.Queue(maxsize=4)
        self.worker = asyncio.create_task(self._run())

    def push(self, pcm):
        pcm = self.tail + pcm
        end = len(pcm) // FRAME_BYTES * FRAME_BYTES
        self.tail = pcm[end:]
        for i in range(0, end, FRAME_BYTES):
            frame = pcm[i:i + FRAME_BYTES]
            voiced = self.speech(frame)
            if not self.audio:
                if not voiced:
                    self.preroll.append(frame)
                    continue
                self.started = time.monotonic() - (end - i) / 32000
                self.audio.extend(b''.join(self.preroll))
                self.preroll.clear()
            self.audio.extend(frame)
            self.quiet = 0 if voiced else self.quiet + 1
            if self.quiet >= self.end_frames or len(self.audio) >= MAX_BYTES:
                self._finish()

    def _finish(self):
        try:
            self.queue.put_nowait((self.started, bytes(self.audio)))
        except asyncio.QueueFull:
            logging.warning('Qwen caption queue full; dropping utterance')
        self.audio.clear()
        self.quiet = 0

    async def _run(self):
        while True:
            started, audio = await self.queue.get()
            try:
                text = await asyncio.to_thread(transcribe, self.url, audio)
                if text:
                    self.emit({'type': 'user.text', 'delta': '', 'final': True, 'text': text,
                               'asr_age_ms': round(1000 * (time.monotonic() - started))})
            except Exception as error:
                logging.warning('Qwen caption failed: %s', type(error).__name__)
            finally:
                self.queue.task_done()

    async def close(self):
        self.worker.cancel()
        await asyncio.gather(self.worker, return_exceptions=True)
