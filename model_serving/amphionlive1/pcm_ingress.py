"""Pace delayed microphone packets at the realtime worker's WebSocket boundary."""
from asyncio import sleep
from time import monotonic

from amphionlive1.encoder import FRAME_SAMPLES


class PcmIngress:
    """Allow four frames of jitter and recover delayed audio at up to twice realtime.

    Each connection owns its clock. A long silence cannot accumulate extra burst
    credit, and ordinary realtime packets incur no delay.
    """

    def __init__(self, sample_rate: int, *, paced: bool):
        self.bytes_per_second = 2 * sample_rate * 2  # PCM16, up to twice realtime
        self.paced = paced
        self.next_at = 0.0

    async def packets(self, data: bytes):
        if not self.paced:
            yield data
            return
        frame_bytes = 2 * FRAME_SAMPLES
        burst_seconds = 4 * frame_bytes / self.bytes_per_second
        view = memoryview(data)
        for start in range(0, len(view), frame_bytes):
            packet = view[start:start + frame_bytes]
            duration = len(packet) / self.bytes_per_second
            now = monotonic()
            self.next_at = max(now, self.next_at) + duration
            delay = self.next_at - burst_seconds - now
            if delay > 0:
                await sleep(delay)
            yield packet
