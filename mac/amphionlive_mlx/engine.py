"""End-to-end 3-stage AmphionLive-1.0 MLX full-duplex engine (Perception -> Thinker -> Talker)."""

from __future__ import annotations

import logging
import time
import wave
from collections import deque
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

import mlx.core as mx
import numpy as np
import soundfile as sf

from .native_prompts import finish_samples, repeat_forms, spoken_units
from .perception import MLXPerceptionStage, PerceptionFrameResult, PerceptionSession
from .spec import (
    DEFAULT_MLX_AUDIO_MODEL,
    DEFAULT_VOICE,
    FRAME_DURATION_MS,
    FRAME_SAMPLES,
    INPUT_SAMPLE_RATE_HZ,
    OUTPUT_SAMPLE_RATE_HZ,
    PCM16_AMPLITUDE_SCALE,
    PCM16_BYTES_PER_SAMPLE,
    AmphionLiveSpec,
    PromptLanguage,
    SessionMode,
    discover_packaged_voices,
)
from .talker import (
    DEFAULT_LEAD_TRIM_MS,
    DEFAULT_ODE_STEPS,
    PATCH_DURATION_MS,
    DotsTalkerMLX,
    MlxAudioTalkerBackend,
    TalkerFrameInput,
    TalkerStepOutput,
    resample_audio_np,
)
from .thinker import MLXThinkerStage, ParsedToolCall, RejectedToolCall, ThinkerFrameResult, ThinkerSessionState
from amphionlive1.tool_turn import SpokenTurns

logger = logging.getLogger(__name__)

TalkerBackendKind = Literal["dots", "mlx-audio", "none"]

# Cover one synthesis patch and the next microphone step. This is a deadline
# for producing PCM, not a requirement for the player to buffer before starting.
AUDIO_LEAD_S = (PATCH_DURATION_MS + FRAME_DURATION_MS) / 1000
MAX_INPUT_FRAMES = 8


@dataclass(kw_only=True)
class DuplexFrameOutput:
    """Combined Perception + Thinker + Talker output for one 80 ms audio frame."""

    frame_index: int
    eos: bool = False
    reply_id: int | None = None
    reply_started: bool = False
    reply_forced: bool = False
    text_delta: str = ""
    reply_text: str = ""
    reply_finished: bool = False
    reply_done_reason: str | None = None
    previous_reply_finished: bool = False
    previous_reply_id: int | None = None
    previous_reply_text: str = ""
    previous_reply_done_reason: str | None = None
    yield_fired: bool = False
    yield_prob: float = 0.0
    tool_calls: list[ParsedToolCall] = field(default_factory=list)
    tool_rejection: RejectedToolCall | None = None
    pcm_patches: list[bytes] = field(default_factory=list)
    audio_reply_id: int | None = None
    retract_audio_id: int | None = None
    audio_suppressed: bool = False
    # Diagnostics only. These chunks have already reached the live player.
    streamed_bytes: int = 0
    streamed_patches: int = 0
    output_sample_rate_hz: int = OUTPUT_SAMPLE_RATE_HZ
    perception_ms: float = 0.0
    thinker_ms: float = 0.0
    talker_ms: float = 0.0
    dots_llm_ms: float = 0.0
    dit_ode_ms: float = 0.0
    patch_encoder_ms: float = 0.0
    vocoder_ms: float = 0.0
    total_ms: float = 0.0
    tokens_generated: int = 0

    def warn_undispatched_tools(self, consumer: str) -> None:
        """Audio-only clients have no downstream tool runner."""
        for _ in self.tool_calls:
            logger.warning(
                "Dropped generated tool call: frame=%d reason=no_tool_handler consumer=%s",
                self.frame_index, consumer,
            )


@dataclass
class _SpokenReply:
    turn: int
    text: str = ""
    complete: bool = False
    muted: bool | None = None  # Decided at the first patch. Never cut a streaming prefix.
    candidates: tuple[str, ...] = ()


@dataclass
class _PlaybackHistory:
    """Only a fully spoken reply can suppress its immediate successor in the same user turn."""

    turn: int = 0
    typed_turn: int = 0
    last_start: int | None = None
    voiced: int = 0
    last_turn: int | None = None
    forms: tuple[str, ...] = ()
    # Dots can still be finishing a reply whose successor has already started.
    replies: dict[int, _SpokenReply] = field(default_factory=dict)

    def observe(self, frame: ThinkerFrameResult, typed_turn: int, voiced: bool) -> int | None:
        if frame.yield_fired or frame.eos:
            self.replies.clear()
            self.forms = ()
            return None
        self.voiced += int(voiced)
        if frame.previous_reply_finished:
            old = self.replies.get(frame.previous_reply_id)
            if old is not None:
                old.text = frame.previous_reply_text or old.text
                old.complete = True
        rid = frame.reply_id
        if rid is None:
            return None
        if frame.reply_started:
            # Same 30 s horizon and three speech blocks as the native batched player.
            if (self.last_start is None or frame.frame_index - self.last_start > 375
                    or self.voiced >= 3 or self.typed_turn != typed_turn):
                self.turn = rid
            self.typed_turn = typed_turn
            self.last_start = frame.frame_index
            self.voiced = 0
            self.replies[rid] = _SpokenReply(self.turn)
        reply = self.replies.get(rid)
        if reply is not None:
            reply.text = frame.reply_text or (reply.text + frame.reply_text_delta)
            if frame.reply_finished:
                if frame.reply_done_reason != "eos" or not reply.text.strip():
                    self.replies.pop(rid)
                    return None
                reply.complete = True
                if reply.text.strip() in reply.candidates:
                    # The player alone knows whether the first sound has played.
                    reply.candidates = ()
                    return rid
        return None

    def filter_audio(self, output: TalkerStepOutput) -> bool:
        """Keep the synthesis clock and transcript, suppressing only a known duplicate's PCM."""
        rid = output.audio_reply_id
        if rid is None or rid not in self.replies:
            return False
        reply = self.replies[rid]
        if output.pcm_patches and reply.muted is None:
            # Audio is ordered. Discard metadata for replaced or empty answers.
            self.replies = {k: r for k, r in self.replies.items() if k >= rid}
            candidates = self.forms if reply.turn == self.last_turn else ()
            reply.muted = reply.complete and reply.text.strip() in candidates
            if not reply.muted:
                if not reply.complete:
                    reply.candidates = candidates
                self.forms = ()
        if reply.muted:
            output.pcm_patches.clear()
        if output.reply_done_reason:
            self.replies.pop(rid)
            if (output.reply_done_reason == "eos" and output.spoken_text and reply.complete
                    and reply.text.strip() and reply.muted is False):
                self.last_turn = reply.turn
                self.forms = repeat_forms(reply.text)
        return bool(reply.muted)


@dataclass
class DuplexSession:
    """Per-conversation state spanning Perception, Thinker, and Talker."""

    session_id: str
    mode: SessionMode
    language: PromptLanguage
    voice: str
    perception: PerceptionSession
    thinker: ThinkerSessionState
    talker: dict[str, Any] | None
    frame_counter: int = 0
    spoken_turns: SpokenTurns = field(default_factory=SpokenTurns)
    typed_turn: int = 0
    on_input: Callable[[DuplexSession, PerceptionFrameResult], None] | None = None
    draining_reply_id: int | None = None
    audio_reply_id: int | None = None
    audio_samples: int = 0
    finish_samples: int = 0
    # Set only for a live player. Offline rendering follows the input clock.
    on_audio: Callable[[bytes], None] | None = None
    drops_superseded_audio: bool = False
    audio_until: float = 0.0
    audio_lead_s: float = AUDIO_LEAD_S
    playback_history: _PlaybackHistory = field(default_factory=_PlaybackHistory)
    prefetched: deque[tuple[np.ndarray, PerceptionFrameResult]] = field(default_factory=deque)

    def catch_up_reply(self) -> int | None:
        """Only advance an existing reply when its estimated playback lead is low."""
        if self.on_audio is None or not self.audio_until or self.draining_reply_id is not None:
            return None
        if self.audio_until - time.perf_counter() < self.audio_lead_s:
            return self.audio_reply_id
        return None

    def count_playback(self, output: TalkerStepOutput, sample_rate: int) -> None:
        # A queued Dots turn can still emit PCM after a newer text turn starts.
        if output.audio_reply_id != self.audio_reply_id:
            self.audio_reply_id = output.audio_reply_id
            self.audio_samples = 0
            self.audio_until = 0.0
        for patch in output.pcm_patches:
            size = len(patch) // PCM16_BYTES_PER_SAMPLE
            self.audio_until = max(time.perf_counter(), self.audio_until) + size / sample_rate
            if self.audio_samples:
                self.audio_samples += size
            else:
                # Keep the gap before a queued reply interruptible until its first sound.
                audible = np.flatnonzero(np.frombuffer(patch, dtype="<i2", count=size))
                if audible.size:
                    self.audio_samples = size - int(audible[0])


class AmphionLiveMLXEngine:
    """Single-process Apple Silicon MLX full-duplex engine for AmphionLive-1.0."""

    def __init__(
        self,
        model_dir: str | Path,
        *,
        talker_backend: TalkerBackendKind = "mlx-audio",
        ode_steps: int = DEFAULT_ODE_STEPS,
        lead_trim_ms: int = DEFAULT_LEAD_TRIM_MS,
        default_voice: str = DEFAULT_VOICE,
        output_sample_rate_hz: int = OUTPUT_SAMPLE_RATE_HZ,
        mlx_audio_model: str = DEFAULT_MLX_AUDIO_MODEL,
        talker_dtype: mx.Dtype = mx.float16,
        talker_llm_bits: int | None = None,
        perception_bits: int | None = 8,
        memory_tool: bool | None = None,
        pair_listening: bool = False,
    ) -> None:
        self.model_dir = Path(model_dir).expanduser().resolve()
        self.spec = AmphionLiveSpec.from_model_dir(self.model_dir)
        self.pair_listening = pair_listening and self.spec.model_type in ("qwen3_5", "qwen3_5_text")
        self.talker_backend_kind: TalkerBackendKind = talker_backend
        self.ode_steps = int(ode_steps)
        self.default_voice = default_voice
        self.output_sample_rate_hz = int(output_sample_rate_hz)
        self.voices = discover_packaged_voices(self.model_dir)

        t0 = time.perf_counter()
        logger.info("Loading MLX Perception from %s (bits=%s)...", self.spec.encoder_dir, perception_bits)
        self.perception = MLXPerceptionStage.from_model_dir(
            self.spec.encoder_dir,
            encoder_prime_frames=self.spec.encoder_prime_frames,
            user_frame_lag=self.spec.user_frame_lag,
            num_lookahead_tokens=self.spec.num_lookahead_tokens,
            quantize_bits=perception_bits,
        )
        t1 = time.perf_counter()
        logger.info("Loading MLX Thinker from %s...", self.spec.thinker_dir)
        self.thinker = MLXThinkerStage.from_model_dir(self.model_dir, memory_tool=memory_tool)
        t2 = time.perf_counter()

        self.talker: DotsTalkerMLX | MlxAudioTalkerBackend | None
        if talker_backend == "dots":
            logger.info("Loading pure-MLX dots.tts Talker (ode_steps=%d)...", self.ode_steps)
            self.talker = DotsTalkerMLX(
                self.model_dir,
                ode_steps=self.ode_steps,
                output_sample_rate_hz=self.output_sample_rate_hz,
                default_voice=default_voice,
                lead_trim_ms=lead_trim_ms,
                dtype=talker_dtype,
                quantize_llm_bits=talker_llm_bits,
            )
        elif talker_backend == "mlx-audio":
            logger.info("Loading mlx-audio Flash Talker (%s)...", mlx_audio_model)
            self.talker = MlxAudioTalkerBackend(
                model_id=mlx_audio_model,
                output_sample_rate_hz=self.output_sample_rate_hz,
                default_voice=default_voice,
                use_number_words=self.spec.talker_number_words,
            )
        elif talker_backend == "none":
            self.talker = None
        else:
            raise ValueError(f"Unsupported talker_backend: {talker_backend!r}")
        t3 = time.perf_counter()
        self.load_timings_s = {
            "perception_s": round(t1 - t0, 2),
            "thinker_s": round(t2 - t1, 2),
            "talker_s": round(t3 - t2, 2),
            "total_s": round(t3 - t0, 2),
        }
        logger.info("AmphionLive MLX engine ready: %s", self.load_timings_s)

    def open_session(
        self,
        session_id: str = "default",
        *,
        mode: SessionMode = "qa",
        language: PromptLanguage = "en",
        voice: str | None = None,
        instructions: str = "",
        base_prompt: bool = True,
        memories: Sequence[str] = (),
        scene_instructions: str = "",
        session_tools: list[dict[str, Any]] | None = None,
        without_tools: list[str] | None = None,
        decode_overrides: Mapping[str, Any] | None = None,
        on_audio: Callable[[bytes], None] | None = None,
        on_input: Callable[[DuplexSession, PerceptionFrameResult], None] | None = None,
    ) -> DuplexSession:
        resolved_voice = voice or self.default_voice
        session = DuplexSession(
            session_id=session_id,
            on_audio=on_audio,
            on_input=on_input,
            mode=mode,
            language=language,
            voice=resolved_voice,
            perception=self.perception.new_session(),
            thinker=self.thinker.new_session(
                mode=mode,
                language=language,
                instructions=instructions,
                base_prompt=base_prompt,
                memories=memories,
                scene_instructions=scene_instructions,
                session_tools=session_tools,
                without_tools=without_tools,
                decode_overrides=decode_overrides,
            ),
            talker=self.talker.new_session(resolved_voice) if self.talker is not None else None,
        )
        if self.pair_listening:
            self.thinker.prepare_live(session.thinker)
        if isinstance(self.talker, MlxAudioTalkerBackend):
            # Kokoro loads a language pipeline on first use, on every bundle size.
            self.talker.prepare_language(language)
            if self.pair_listening:
                # Several slow passes can run back to back. Aim for a
                # second of headroom, without delaying the first patch.
                session.audio_lead_s = (6 * PATCH_DURATION_MS + FRAME_DURATION_MS) / 1000
        return session

    def queue_text_insert(self, session: DuplexSession, role: str, text: str, *, respond: bool = False) -> None:
        self.thinker.queue_insert(session.thinker, role, text)
        if role == "user" and respond:
            session.typed_turn += 1
            session.thinker.typed_reply_pending = True

    def step_pcm16_frame(
        self,
        session: DuplexSession,
        pcm16_bytes: bytes,
        *,
        eos: bool = False,
        playback_pending: bool | None = None,
        queued_pcm: bytes = b"",
    ) -> DuplexFrameOutput:
        if len(pcm16_bytes) == 0:
            pcm_f32: np.ndarray | None = None
        else:
            pcm_f32 = (
                np.frombuffer(pcm16_bytes, dtype="<i2").astype(np.float32) / PCM16_AMPLITUDE_SCALE
            )
        queued = None
        if queued_pcm and not session.prefetched:
            queued = np.frombuffer(queued_pcm, dtype="<i2").astype(np.float32) / PCM16_AMPLITUDE_SCALE
        return self.step_float32_frame(session, pcm_f32, eos=eos, playback_pending=playback_pending, queued_pcm=queued)

    def finish_playback(self, session: DuplexSession, reply_id: int) -> tuple[int, str] | None:
        """An acknowledgement can arrive between microphone frames, or after a replacement."""
        if session.draining_reply_id != reply_id:
            return None
        session.draining_reply_id = None
        active = session.thinker.active_reply
        if active is None or active.reply_id != reply_id:
            return None
        return self.thinker.finish_spoken_reply(session.thinker)

    def step_float32_frame(
        self,
        session: DuplexSession,
        pcm_f32: np.ndarray | None,
        *,
        eos: bool = False,
        playback_pending: bool | None = None,
        queued_pcm: np.ndarray | None = None,
    ) -> DuplexFrameOutput:
        """Advance one 80 ms frame. Players with queue feedback can extend the interruption window."""
        t0 = time.perf_counter()

        speech_probability = None
        if pcm_f32 is not None and pcm_f32.size > 0:
            if pcm_f32.size < FRAME_SAMPLES:
                pcm_f32 = np.pad(pcm_f32, (0, FRAME_SAMPLES - pcm_f32.size))
            if session.prefetched:
                expected, p_res = session.prefetched[0]
                if not np.array_equal(pcm_f32[:FRAME_SAMPLES], expected, equal_nan=True):
                    raise ValueError("Queued microphone frames must be consumed in order")
                session.prefetched.popleft()
                p_ms = 0.0
            else:
                p_res = self.perception.step_block(session.perception, pcm_f32[:FRAME_SAMPLES])
                p_ms = p_res.total_ms
            enc_frame = p_res.encoder_frame
            block_rms = p_res.block_rms
            speech_probability = p_res.speech_probability
            is_listening = p_res.is_listening_speech
            is_talking_over = p_res.is_talking_over_speech
            # Account for the current microphone block before deciding whether
            # a pending result still belongs to the spoken turn.
            session.spoken_turns.observe(
                [(p_res.speech_probability, block_rms)],
                session.frame_counter + self.thinker.spec.user_frame_lag,
                session.thinker.active_reply is not None,
            )
            if session.on_input is not None:
                session.on_input(session, p_res)
        else:
            enc_frame = None
            block_rms = 0.0
            is_listening = False
            is_talking_over = False
            p_ms = 0.0

        has_talker = self.talker is not None and session.talker is not None
        drained = None
        if playback_pending is not None and session.draining_reply_id is not None:
            active = session.thinker.active_reply
            if active is None or active.reply_id != session.draining_reply_id:
                session.draining_reply_id = None
            elif not playback_pending or eos:
                # Disarm before evaluating this frame, as no interruptible samples remain.
                drained = self.thinker.finish_spoken_reply(session.thinker)
                session.draining_reply_id = None
        # MLX runs all three stages on one Metal worker. Give speech a
        # deadline between tool tokens without consuming microphone frames.
        early: TalkerStepOutput | None = None
        wait_for_text = False
        streamed_bytes = streamed_patches = 0
        # The socket can detach its callback while this worker finishes a frame.
        on_audio = session.on_audio
        history = session.playback_history if has_talker and on_audio is not None else None
        was_speaking = session.thinker.active_reply is not None
        muted = False
        retract_audio_id = None

        def stream(patch: TalkerStepOutput) -> None:
            nonlocal streamed_bytes, streamed_patches
            assert on_audio is not None
            for chunk in patch.pcm_patches:
                on_audio(chunk)
                streamed_bytes += len(chunk)
                streamed_patches += 1
            patch.pcm_patches = []

        def refill_audio(frame: ThinkerFrameResult, limit: int = 6) -> None:
            nonlocal early, wait_for_text, muted
            if wait_for_text or (early is not None and early.reply_done_reason):
                return
            assert self.talker is not None and session.talker is not None and on_audio is not None
            # Recheck the lead after every patch. Bound work even when
            # synthesis takes longer than the audio it produces.
            for _ in range(limit):
                rid = session.catch_up_reply()
                active = session.thinker.active_reply
                if rid is None or active is None or active.reply_id != rid:
                    return
                patch = self.talker.step_frame(
                    session.talker, TalkerFrameInput(
                        frame_index=frame.frame_index, catch_up_reply=rid,
                        language=session.language,
                        ready_patches=1 if "pending_pcm" in session.talker else None,
                    )
                )
                if history is not None:
                    muted = history.filter_audio(patch)
                if early is None:
                    early = TalkerStepOutput()
                early.total_ms += patch.total_ms
                early.dots_llm_ms += patch.dots_llm_ms
                early.vocoder_ms += patch.vocoder_ms
                early.patch_encoder_ms += patch.patch_encoder_ms
                early.dit_ode_ms += patch.dit_ode_ms
                early.audio_reply_id = patch.audio_reply_id
                early.spoken_text = patch.spoken_text
                early.reply_done_reason = patch.reply_done_reason
                if patch.pcm_patches or patch.reply_done_reason == "eos":
                    session.count_playback(patch, self.output_sample_rate_hz)
                has_audio = bool(patch.pcm_patches)
                stream(patch)
                if not has_audio or patch.reply_done_reason:
                    wait_for_text = True
                    return

        # Preview only PCM already captured by the client. The client still
        # submits each frame in order for speech, interruption and timer checks.
        following = []
        if getattr(self, "pair_listening", False) and enc_frame is not None and not eos:
            state = session.thinker
            if (queued_pcm is not None and not session.prefetched and state.preview is None
                    and not (state.is_open or state.in_header or state.pending_inserts)
                    and (state.active_reply is None or state.active_reply.text_finished)
                    and not (is_listening or is_talking_over)):
                count = min(MAX_INPUT_FRAMES - 1, len(queued_pcm) // FRAME_SAMPLES)
                for i in range(count):
                    samples = queued_pcm[i * FRAME_SAMPLES:(i + 1) * FRAME_SAMPLES].copy()
                    result = self.perception.step_block(session.perception, samples)
                    p_ms += result.total_ms
                    session.prefetched.append((samples, result))
                    if result.is_listening_speech or result.is_talking_over_speech:
                        break
            for _, result in session.prefetched:
                if result.encoder_frame is None:
                    break
                following.append(result.encoder_frame)
            if (len(following) == len(session.prefetched) and len(following) < MAX_INPUT_FRAMES - 1
                    and session.perception.ready_frames):
                following.append(session.perception.ready_frames[0])
        th_res: ThinkerFrameResult = self.thinker.step_frame(
            session.thinker,
            enc_frame,
            following_frames=following,
            block_rms=block_rms,
            speech_probability=speech_probability,
            is_listening_speech=is_listening,
            is_talking_over_speech=is_talking_over,
            has_talker=has_talker,
            eos=eos,
            on_tool_wait=refill_audio if has_talker and on_audio is not None and not eos else None,
        )

        thinker_ms = th_res.total_ms - (early.total_ms if early else 0.0)
        voiced = False
        if history is not None:
            if (session.drops_superseded_audio and session.draining_reply_id is not None
                    and th_res.previous_reply_done_reason == "next_reply"):
                # The local player may discard an unacknowledged ending at replacement.
                history.forms = ()
            block = th_res.frame_index - self.thinker.spec.user_frame_lag
            voiced = session.thinker.frame_index > th_res.frame_index and session.thinker.is_speech_at(
                block, over_reply=was_speaking,
            )
            retract_audio_id = history.observe(th_res, session.typed_turn, voiced)
        if has_talker and th_res.reply_done_reason == "tool_rejected":
            # Dots may still be speaking an earlier, valid turn. Only discard
            # synthesis belonging to the rejected message.
            assert self.talker is not None and session.talker is not None
            if "waiting_replies" in session.talker:
                waiting = session.talker["waiting_replies"]
                waiting[:] = [q for q in waiting if q.reply_id != th_res.reply_id]
                turn = session.talker["active_turn"]
                if turn is not None and turn.reply_id == th_res.reply_id:
                    session.talker["active_turn"] = None
            elif session.talker.get("active_reply_id") == th_res.reply_id:
                session.talker = self.talker.new_session(session.voice)
            tk_res = early or TalkerStepOutput()
        elif early is not None:
            # The player already received these samples. Process EOS below,
            # exactly once, after the tool has finished.
            tk_res = early
        elif has_talker:
            assert self.talker is not None and session.talker is not None
            # Clause backends already have this PCM. At startup and when
            # running low, send enough to cover the next model pass.
            catch_up = session.catch_up_reply()
            ready_patches = None
            if on_audio is not None and "pending_pcm" in session.talker:
                # Cover a full clause synthesis (~1 s under load), without
                # waiting to fill that buffer or synthesizing any extra PCM.
                remaining = max(0.0, session.audio_until - time.perf_counter())
                if th_res.reply_started or (th_res.reply_id is not None and th_res.reply_id != session.audio_reply_id):
                    remaining = 0.0
                ready_patches = max(0, 8 - int(remaining * 1000 / PATCH_DURATION_MS))
            tk_in = TalkerFrameInput(
                frame_index=th_res.frame_index,
                language=session.language,
                catch_up_reply=catch_up,
                ready_patches=ready_patches,
                eos=eos,
                reply_id=th_res.reply_id,
                reply_started=th_res.reply_started,
                reply_forced=th_res.reply_forced,
                speech_delay_frames=th_res.speech_delay_frames,
                reply_token_id=th_res.reply_token_id,
                reply_text_delta=th_res.reply_text_delta,
                reply_text=th_res.reply_text,
                reply_finished=th_res.reply_finished,
                reply_done_reason=th_res.reply_done_reason,
                previous_reply_finished=th_res.previous_reply_finished,
                previous_reply_id=th_res.previous_reply_id,
                previous_reply_text=th_res.previous_reply_text,
                previous_reply_done_reason=th_res.previous_reply_done_reason,
                yield_fired=th_res.yield_fired,
                yield_prob=th_res.yield_prob,
            )
            tk_res: TalkerStepOutput = self.talker.step_frame(session.talker, tk_in)
            if history is not None:
                muted = history.filter_audio(tk_res)
        else:
            tk_res = TalkerStepOutput()

        out_reply_id = th_res.reply_id
        out_reply_text = th_res.reply_text
        out_reply_finished = th_res.reply_finished
        out_reply_done_reason = th_res.reply_done_reason or tk_res.reply_done_reason

        if has_talker:
            if (
                th_res.reply_finished
                and th_res.reply_done_reason == "eos"
                and not th_res.yield_fired
                and not eos
                and session.thinker.active_reply is not None
            ):
                # Keep reply open (and Thinker yield armed) until Talker finishes speaking its audio.
                out_reply_finished = False
                out_reply_done_reason = None
            if playback_pending is not None and (th_res.reply_started or th_res.yield_fired):
                session.draining_reply_id = None
            if early is None and (playback_pending is not None or on_audio is not None):
                first_audio = (session.audio_reply_id != tk_res.audio_reply_id
                               and session.audio_until <= time.perf_counter())
                if tk_res.pcm_patches or tk_res.reply_done_reason == "eos":
                    session.count_playback(tk_res, self.output_sample_rate_hz)
                if (tk_res.pcm_patches and not tk_res.reply_done_reason and tk_res.audio_reply_id is not None
                        and session.catch_up_reply() == tk_res.audio_reply_id):
                    continuing = tk_in.catch_up_reply == tk_res.audio_reply_id
                    before_tool = continuing and session.mode == "delegation" and th_res.reply_done_reason == "eos"
                    # One extra Qwen3 patch can cover the next 9B pass. Only
                    # advance speech already in flight on a quiet mic frame.
                    behind = (
                        (first_audio or continuing) and getattr(self, "pair_listening", False)
                        and getattr(self.talker, "_is_qwen3_tts", False)
                        and not (is_talking_over or is_listening or voiced or th_res.yield_fired or eos
                                 or th_res.reply_started or th_res.previous_reply_finished)
                        and not any(p.is_listening_speech or p.is_talking_over_speech for _, p in session.prefetched)
                    )
                    if before_tool or behind:
                        stream(tk_res)
                        early = tk_res
                        refill_audio(th_res, limit=2 if before_tool else 1)
            active = session.thinker.active_reply
            if (tk_res.reply_done_reason == "eos" and active is not None
                    and tk_res.audio_reply_id is not None and tk_res.audio_reply_id != active.reply_id):
                # An older turn finishing cannot complete the current one.
                out_reply_done_reason = th_res.reply_done_reason if out_reply_finished else None
            elif tk_res.reply_done_reason == "eos":
                # The last patch is queued *after* this step. Keep a text-finished reply
                # interruptible until the live player reports that its PCM has drained.
                if (
                    playback_pending is not None and not eos and not muted
                    and (playback_pending or streamed_bytes or any(tk_res.pcm_patches))
                    and active is not None and active.text_finished
                ):
                    session.draining_reply_id = active.reply_id
                    session.finish_samples = finish_samples(session.audio_samples, spoken_units(tk_res.spoken_text))
                    out_reply_finished = False
                    out_reply_done_reason = None
                else:
                    cleared = self.thinker.finish_spoken_reply(session.thinker)
                    if cleared is not None:
                        out_reply_id, out_reply_text = cleared
                        out_reply_finished = True
                        out_reply_done_reason = "eos"
            elif tk_res.reply_done_reason in ("yield", "session_end"):
                self.thinker.finish_spoken_reply(session.thinker)

        if drained is not None:
            if th_res.reply_started:
                # Preserve the first text and audio of a reply starting on the drain frame.
                th_res.previous_reply_finished = True
                th_res.previous_reply_id, th_res.previous_reply_text = drained
                th_res.previous_reply_done_reason = "eos"
            else:
                out_reply_id, out_reply_text = drained
                out_reply_finished = True
                out_reply_done_reason = "eos"

        session.frame_counter += 1
        total_ms = (time.perf_counter() - t0) * 1000.0
        return DuplexFrameOutput(
            frame_index=th_res.frame_index,
            eos=eos,
            reply_id=out_reply_id,
            reply_started=th_res.reply_started,
            reply_forced=th_res.reply_forced,
            text_delta=th_res.reply_text_delta,
            reply_text=out_reply_text,
            reply_finished=out_reply_finished,
            reply_done_reason=out_reply_done_reason,
            previous_reply_finished=th_res.previous_reply_finished,
            previous_reply_id=th_res.previous_reply_id,
            previous_reply_text=th_res.previous_reply_text,
            previous_reply_done_reason=th_res.previous_reply_done_reason,
            yield_fired=th_res.yield_fired,
            yield_prob=th_res.yield_prob,
            tool_calls=th_res.tool_calls,
            tool_rejection=th_res.tool_rejection,
            pcm_patches=tk_res.pcm_patches,
            audio_reply_id=tk_res.audio_reply_id,
            retract_audio_id=retract_audio_id,
            audio_suppressed=muted and out_reply_finished and tk_res.audio_reply_id == out_reply_id,
            streamed_bytes=streamed_bytes,
            streamed_patches=streamed_patches,
            output_sample_rate_hz=self.output_sample_rate_hz,
            perception_ms=p_ms,
            thinker_ms=thinker_ms,
            talker_ms=tk_res.total_ms,
            dots_llm_ms=tk_res.dots_llm_ms,
            dit_ode_ms=tk_res.dit_ode_ms,
            patch_encoder_ms=tk_res.patch_encoder_ms,
            vocoder_ms=tk_res.vocoder_ms,
            total_ms=total_ms,
            tokens_generated=th_res.tokens_generated,
        )

    def run_wav_file(
        self,
        input_wav: str | Path,
        *,
        output_wav: str | Path | None = None,
        stereo_duplex_wav: str | Path | None = None,
        mode: SessionMode = "qa",
        language: PromptLanguage = "en",
        voice: str | None = None,
        tail_silence_s: float = 3.0,
        max_seconds: float | None = None,
        decode_overrides: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Run full offline 80 ms full-duplex inference on a WAV file and collect metrics."""
        wav_data, sr = sf.read(str(input_wav), dtype="float32", always_2d=True)
        mono = wav_data.mean(axis=1)
        if sr != INPUT_SAMPLE_RATE_HZ:
            mono = resample_audio_np(mono, sr, INPUT_SAMPLE_RATE_HZ)
        if max_seconds is not None:
            mono = mono[: int(max_seconds * INPUT_SAMPLE_RATE_HZ)]
        if tail_silence_s > 0:
            mono = np.concatenate(
                [mono, np.zeros(int(tail_silence_s * INPUT_SAMPLE_RATE_HZ), dtype=np.float32)]
            )

        n_frames = (len(mono) + FRAME_SAMPLES - 1) // FRAME_SAMPLES
        padded = np.pad(mono, (0, n_frames * FRAME_SAMPLES - len(mono)))

        mx.reset_peak_memory()
        session_start = time.perf_counter()
        sess = self.open_session(
            session_id="offline-wav",
            mode=mode,
            language=language,
            voice=voice,
            decode_overrides=decode_overrides,
        )
        session_start_ms = (time.perf_counter() - session_start) * 1000.0

        # Track frame-aligned output audio timeline at output_sample_rate_hz
        out_samples_per_frame = self.output_sample_rate_hz * FRAME_DURATION_MS // 1000
        assistant_timeline = np.zeros(
            (n_frames + 40) * out_samples_per_frame, dtype=np.float32
        )
        write_cursor = 0
        raw_out_chunks: list[np.ndarray] = []

        events: list[dict[str, Any]] = []
        replies: list[dict[str, Any]] = []
        active_reply_start_frame: int | None = None
        first_audio_frame: int | None = None
        ttfa_ms_list: list[float] = []
        reply_start_time_s: float | None = None

        p_times: list[float] = []
        th_times: list[float] = []
        tk_times: list[float] = []
        tk_active_times: list[float] = []
        total_tokens = 0
        total_backbone_s = 0.0
        total_audio_samples = 0
        total_talker_compute_s = 0.0
        backlog_ms = peak_backlog_ms = 0.0

        t_run_start = time.perf_counter()
        for fi in range(n_frames):
            block = padded[fi * FRAME_SAMPLES : (fi + 1) * FRAME_SAMPLES]
            out = self.step_float32_frame(sess, block, eos=(fi == n_frames - 1))
            # Simulate a paced input. Unused time before a slow frame cannot
            # pay for its overrun, but later fast frames can clear the queue.
            backlog_ms = max(0.0, backlog_ms + out.total_ms - FRAME_DURATION_MS)
            peak_backlog_ms = max(peak_backlog_ms, backlog_ms)
            if fi >= 2:  # exclude initial system-prompt prefill + Metal warmup from steady-state avg
                p_times.append(out.perception_ms)
                th_times.append(out.thinker_ms)
                tk_times.append(out.talker_ms)
                total_tokens += out.tokens_generated
                total_backbone_s += out.thinker_ms / 1000.0

            if out.reply_started:
                active_reply_start_frame = out.frame_index
                first_audio_frame = None
                reply_start_time_s = time.perf_counter()
                events.append({"frame": out.frame_index, "type": "reply.started", "reply_id": out.reply_id})
            for call in out.tool_calls:
                events.append({"frame": out.frame_index, "type": "tool_call", **call.to_payload_dict()})
            if out.yield_fired:
                events.append(
                    {"frame": out.frame_index, "type": "yield", "prob": round(out.yield_prob, 4)}
                )
            if out.reply_finished:
                replies.append(
                    {
                        "reply_id": out.reply_id,
                        "start_frame": active_reply_start_frame,
                        "end_frame": out.frame_index,
                        "reason": out.reply_done_reason,
                        "text": out.reply_text,
                    }
                )
                events.append(
                    {
                        "frame": out.frame_index,
                        "type": "reply.done",
                        "reason": out.reply_done_reason,
                        "text": out.reply_text,
                    }
                )
                active_reply_start_frame = None
            if out.tool_rejection is not None:
                events.append(out.tool_rejection.event(out.frame_index))
            if out.dots_llm_ms > 0.0 or out.dit_ode_ms > 0.0 or out.vocoder_ms > 0.0 or out.pcm_patches:
                total_talker_compute_s += out.talker_ms / 1000.0
            if out.pcm_patches:
                tk_active_times.append(out.talker_ms)
                if first_audio_frame is None and reply_start_time_s is not None:
                    first_audio_frame = out.frame_index
                    ttfa_ms_list.append((time.perf_counter() - reply_start_time_s) * 1000.0)
                frame_sample_start = fi * out_samples_per_frame
                if write_cursor < frame_sample_start:
                    write_cursor = frame_sample_start
                for patch_bytes in out.pcm_patches:
                    arr = np.frombuffer(patch_bytes, dtype="<i2").astype(np.float32) / PCM16_AMPLITUDE_SCALE
                    raw_out_chunks.append(arr)
                    total_audio_samples += arr.size
                    end = write_cursor + arr.size
                    if end > assistant_timeline.size:
                        assistant_timeline = np.pad(
                            assistant_timeline, (0, end - assistant_timeline.size + out_samples_per_frame * 10)
                        )
                    assistant_timeline[write_cursor:end] = arr
                    write_cursor = end

        wall_s = time.perf_counter() - t_run_start
        peak_gb = mx.get_peak_memory() / (1024**3)
        audio_out_s = total_audio_samples / float(self.output_sample_rate_hz)
        talker_rtf = (total_talker_compute_s / audio_out_s) if audio_out_s > 0 else 0.0

        # Save assistant-only WAV
        if output_wav is not None:
            out_path = Path(output_wav)
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_audio = (
                np.concatenate(raw_out_chunks)
                if raw_out_chunks
                else np.zeros(self.output_sample_rate_hz // 2, dtype=np.float32)
            )
            sf.write(str(out_path), out_audio, self.output_sample_rate_hz, subtype="PCM_16")

        # Save stereo duplex WAV (L = user 48k, R = assistant 48k aligned in time)
        if stereo_duplex_wav is not None:
            st_path = Path(stereo_duplex_wav)
            st_path.parent.mkdir(parents=True, exist_ok=True)
            user_48k = resample_audio_np(padded, INPUT_SAMPLE_RATE_HZ, self.output_sample_rate_hz)
            total_len = max(user_48k.size, write_cursor)
            left = np.pad(user_48k, (0, total_len - user_48k.size))
            right = assistant_timeline[:total_len]
            if right.size < total_len:
                right = np.pad(right, (0, total_len - right.size))
            stereo = np.stack([left, right], axis=-1)
            sf.write(str(st_path), stereo, self.output_sample_rate_hz, subtype="PCM_16")

        return {
            "input_wav": str(input_wav),
            "output_wav": str(output_wav) if output_wav else None,
            "stereo_duplex_wav": str(stereo_duplex_wav) if stereo_duplex_wav else None,
            "n_frames": n_frames,
            "input_duration_s": round(n_frames * FRAME_DURATION_MS / 1000.0, 2),
            "output_audio_s": round(audio_out_s, 2),
            "wall_s": round(wall_s, 2),
            "session_start_ms": round(session_start_ms, 2),
            "estimated_peak_backlog_ms": round(peak_backlog_ms, 2),
            "estimated_final_backlog_ms": round(backlog_ms, 2),
            "perception_ms_per_frame": round(float(np.mean(p_times)) if p_times else 0.0, 2),
            "thinker_ms_per_frame": round(float(np.mean(th_times)) if th_times else 0.0, 2),
            "thinker_p95_ms": round(float(np.percentile(th_times, 95)) if th_times else 0.0, 2),
            "thinker_tok_s": round(total_tokens / max(total_backbone_s, 1e-6), 1),
            "talker_ms_per_patch": round(float(np.mean(tk_active_times)) if tk_active_times else 0.0, 2),
            "talker_rtf": round(talker_rtf, 3),
            "talker_ttfa_ms": round(float(np.mean(ttfa_ms_list)) if ttfa_ms_list else 0.0, 1),
            "peak_memory_gb": round(peak_gb, 2),
            "replies": replies,
            "events": events,
            "yield_count": sum(1 for e in events if e["type"] == "yield"),
        }
