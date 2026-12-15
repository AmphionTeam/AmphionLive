"""Opt-in frame diagnostics for the live microphone loop. Never store PCM or transcript data."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from .perception import LISTENING_RMS_THRESHOLD, TALKING_OVER_RMS_THRESHOLD

if TYPE_CHECKING:
    from .engine import DuplexFrameOutput
    from .thinker import ThinkerSessionState


@dataclass(frozen=True)
class YieldSnapshot:
    """The engine may close or replace the reply during the same step as the decision."""

    reply_id: int | None
    speech_pending: bool
    text_finished: bool
    consumed: bool
    holds: int
    recent: tuple[float, ...]
    pending: bool
    queued_ms: float
    playback_drained: bool
    finishing_tail: bool

    @classmethod
    def before_step(
        cls, state: ThinkerSessionState, queued_ms: float, *, draining_reply_id: int | None = None,
        finishing_tail: bool = False,
    ) -> YieldSnapshot:
        reply = state.active_reply
        return cls(
            reply.reply_id if reply else None,
            bool(reply and reply.speech_pending),
            bool(reply and reply.text_finished),
            state.yield_consumed,
            state.yields_held,
            tuple(state.recent_yield_probs),
            state.yield_pending,
            queued_ms,
            reply is not None and reply.reply_id == draining_reply_id and queued_ms == 0,
            finishing_tail,
        )

    def record(
        self, state: ThinkerSessionState, out: DuplexFrameOutput, *,
        user_frame_lag: int, queued_ms: float, zero_fill_ms: float, mic_backlog_ms: float,
    ) -> dict[str, Any]:
        preset = state.decode_preset
        frame = out.frame_index
        block = frame - user_frame_lag
        advanced = state.frame_index > frame
        # The Thinker clears this window on ineligible frames. On fired frames
        # out.yield_prob is the *score*, so use the window for the raw probability.
        window = state.recent_yield_probs if advanced else []
        # A new reply resets the window after evaluating the old reply.
        if (
            out.previous_reply_done_reason == "next_reply"
            and not self.speech_pending and not self.consumed and self.reply_id is not None
        ):
            window = (*self.recent, out.yield_prob)[-max(1, preset.yield_window):]
        if not advanced:
            decision = "no_encoder_frame"
        elif out.yield_fired:
            decision = "fired"
        elif self.finishing_tail:
            decision = "finishing_tail"
        elif self.playback_drained:
            # The engine closed this reply before evaluating the current frame.
            decision = "playback_drained"
        elif self.consumed:
            decision = "consumed"
        elif self.reply_id is None:
            decision = "no_active_reply"
        elif self.speech_pending:
            decision = "speech_pending"
        elif state.yields_held > self.holds:
            decision = "speech_gate"
        elif state.yield_pending:
            decision = "pending_speech"
        elif not window:
            decision = "not_speaking"
        else:
            decision = "below_threshold"

        return {
            "frame": frame,
            "decision": decision,
            "yield_prob": (window[-1] if window else out.yield_prob) if advanced else None,
            "window_score": 1 - math.prod(1 - p for p in window) if window else None,
            "yield_readout": preset.yield_readout,
            "threshold": preset.yield_threshold,
            "yield_fired": out.yield_fired,
            "pending_before": self.pending,
            "yield_pending": state.yield_pending,
            "yields_held": state.yields_held,
            "consumed": self.consumed,
            "min_user_speech_frames": preset.min_user_speech_frames,
            "talk_over_rms_threshold": state.talk_over_rms_threshold or TALKING_OVER_RMS_THRESHOLD,
            "user_run": state.user_speech_run(frame, user_frame_lag, preset.min_user_speech_frames),
            # Same lag, gap tolerance and cap as the real gate, using the quieter listening mask.
            "listening_run": state.user_speech_run(
                frame, user_frame_lag, preset.min_user_speech_frames, over_reply=False,
            ),
            "listening_rms_threshold": LISTENING_RMS_THRESHOLD,
            "talking_over": state.is_speech_at(block, over_reply=True),
            "speech_probability": (state.block_speech_probability[block]
                                   if 0 <= block < len(state.block_speech_probability) else None),
            "block_rms": round(state.block_rms[block], 6) if 0 <= block < len(state.block_rms) else None,
            "reply_before": self.reply_id,
            "speech_pending_before": self.speech_pending,
            "text_finished_before": self.text_finished,
            "reply_after": state.active_reply.reply_id if state.active_reply else None,
            "reply_started": out.reply_started,
            "reply_done": out.reply_done_reason,
            "previous_reply_done": out.previous_reply_done_reason,
            "queued_before_ms": self.queued_ms,
            "queued_after_ms": queued_ms,
            "zero_fill_ms": zero_fill_ms,
            "patch_ms": round(500 * (out.streamed_bytes + sum(map(len, out.pcm_patches))) / out.output_sample_rate_hz, 2),
            "mic_backlog_ms": mic_backlog_ms,
            "compute_ms": round(out.total_ms, 2),
            "talker_ms": round(out.talker_ms, 2),
        }
