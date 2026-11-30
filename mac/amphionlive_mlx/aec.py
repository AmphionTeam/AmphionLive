"""Local acoustic echo cancellation (WebRTC AEC3 via livekit AudioProcessingModule).

Matches the sophon-realtime/mac AEC design: processes 10 ms subframes at 16 kHz so
the user can speak over AmphionLive's speaker output without triggering self-barge-in.
Falls back cleanly to passthrough when livekit is not installed.
"""

from __future__ import annotations

import collections
import logging

import numpy as np

logger = logging.getLogger(__name__)

SR = 16000
SUBFRAME = 160  # 10 ms at 16 kHz (WebRTC APM native frame)
APM_MAX_DELAY_MS = 500


def _to_pcm16_bytes(x: np.ndarray) -> bytes:
    return (np.clip(x, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()


class EchoCanceller:
    """WebRTC AEC3 + optional noise suppression & high-pass filter on 16 kHz mono float32."""

    def __init__(self, delay_ms: int = 40, noise_suppression: bool = True) -> None:
        self.enabled = False
        self.apm = None
        self.rtc = None
        delay_ms = max(0, int(delay_ms))
        self.extra_ms = max(0, delay_ms - APM_MAX_DELAY_MS)
        self.delay_ms = min(delay_ms, APM_MAX_DELAY_MS)
        extra_samples = self.extra_ms * SR // 1000
        self._ref_delay: collections.deque[float] | None = (
            collections.deque([0.0] * extra_samples) if extra_samples > 0 else None
        )
        try:
            from livekit import rtc

            self.rtc = rtc
            self.apm = rtc.AudioProcessingModule(
                echo_cancellation=True,
                noise_suppression=noise_suppression,
                high_pass_filter=True,
                auto_gain_control=False,
            )
            self.enabled = True
        except Exception as exc:  # noqa: BLE001
            logger.warning("WebRTC AEC3 unavailable (%s); running without AEC.", exc)

    def process(self, mic: np.ndarray, far: np.ndarray) -> np.ndarray:
        """Clean `mic` using speaker reference `far` (equal length, multiple of 160 samples)."""
        mic_f32 = np.asarray(mic, dtype=np.float32).reshape(-1)
        if not self.enabled or self.apm is None or self.rtc is None:
            return mic_f32

        far_f32 = np.asarray(far, dtype=np.float32).reshape(-1)
        if len(far_f32) < len(mic_f32):
            far_f32 = np.pad(far_f32, (0, len(mic_f32) - len(far_f32)))
        elif len(far_f32) > len(mic_f32):
            far_f32 = far_f32[: len(mic_f32)]

        if self._ref_delay is not None:
            self._ref_delay.extend(far_f32.tolist())
            far_f32 = np.fromiter(
                (self._ref_delay.popleft() for _ in range(len(mic_f32))),
                dtype=np.float32,
                count=len(mic_f32),
            )

        n_full = (len(mic_f32) // SUBFRAME) * SUBFRAME
        out = mic_f32.copy()
        for start in range(0, n_full, SUBFRAME):
            far_frame = self.rtc.AudioFrame(
                _to_pcm16_bytes(far_f32[start : start + SUBFRAME]), SR, 1, SUBFRAME
            )
            self.apm.process_reverse_stream(far_frame)
            try:
                self.apm.set_stream_delay_ms(self.delay_ms)
            except RuntimeError:
                pass
            near_frame = self.rtc.AudioFrame(
                _to_pcm16_bytes(mic_f32[start : start + SUBFRAME]), SR, 1, SUBFRAME
            )
            self.apm.process_stream(near_frame)
            out[start : start + SUBFRAME] = (
                np.frombuffer(near_frame.data, dtype="<i2").astype(np.float32) / 32767.0
            )
        return out
