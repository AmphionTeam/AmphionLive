import asyncio

import pytest

from amphionlive1 import pcm_ingress
from amphionlive1.pcm_ingress import PcmIngress


@pytest.mark.parametrize('packet_frames', [1, 151])
def test_delayed_microphone_audio_is_paced_without_loss(monkeypatch, packet_frames):
    now = 0.0

    async def sleep(delay):
        nonlocal now
        now += delay

    monkeypatch.setattr(pcm_ingress, 'monotonic', lambda: now)
    monkeypatch.setattr(pcm_ingress, 'sleep', sleep)

    async def run():
        nonlocal now
        ingress = PcmIngress(16000, paced=True)
        frame = bytes(2560)
        for i in range(20):
            now = i * .08
            assert [bytes(b) async for b in ingress.packets(frame)] == [frame]
            assert now == i * .08
        now += 20
        wake = now
        frames = [bytes([i]) * len(frame) for i in range(151)]
        received = []
        for start in range(0, len(frames), packet_frames):
            async for block in ingress.packets(b''.join(frames[start:start + packet_frames])):
                received.append(bytes(block))
                assert len(received) <= 4 + (now - wake) / .04 + 1e-6
        assert received == frames
        assert now - wake == pytest.approx((151 - 4) * .04)

    asyncio.run(run())


def test_unlimited_worker_keeps_original_packet():
    data = bytes(16000 * 4)

    async def run():
        ingress = PcmIngress(16000, paced=False)
        assert [packet async for packet in ingress.packets(data)] == [data]

    asyncio.run(run())
