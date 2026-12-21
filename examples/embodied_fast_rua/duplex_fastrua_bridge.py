"""Embodied Full-Duplex Bridge: AmphionLive-1.0 (80 ms) x Fast-RUA 3D Robot-Use Agent.

Connects an ``amphionlive1.server`` WebSocket session (``mode="delegation"``, ``--user-asr``)
to a live Fast-RUA ``ArmHost`` / ``Episode`` for interruptible open-mic 3D robot manipulation:
  - Conversational backchannels ("uh-huh", "mm-hmm", "嗯嗯") are ignored natively by AmphionLive-1.0's
    trained full-duplex Thinker; streaming ``user.text`` is never used for hardcoded backchannel matching.
  - Streaming ``user.text`` BPE subword deltas serve strictly as an optional low-latency kinematic
    safety reflex: emergency stops ("Stop!", "Freeze!", "停下！") fire a <60 ms C2 minimum-jerk brake
    with the gripper locked, and opening interruption cues ("Wait...", "Hold on...") hold a mid-air
    hover (``SPEECH_HOLD``) while the user finishes speaking the new target.
  - AmphionLive-1.0's ``delegate(kind="task" | "interrupt" | "cancel", ...)`` tool calls drive task
    starts, mid-air target hot-patches (``HOT_PATCH``), sequential queueing (``QUEUE_NEXT``), and
    cancellations, with an optional motion-continuation guard for in-flight physical affirmations
    ("keep going", "don't stop") that steer-mode delegation may forward as ``kind="task"``.
"""

from __future__ import annotations

import argparse
import asyncio
import collections
import json
import re
import time
import wave
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

INPUT_SAMPLE_RATE = 16000
OUTPUT_SAMPLE_RATE = 48000
FRAME_MS = 80
SAMPLES_PER_FRAME = (INPUT_SAMPLE_RATE * FRAME_MS) // 1000
BYTES_PER_FRAME = SAMPLES_PER_FRAME * 2  # 2560 bytes PCM16 LE

_PUNCT_RE = re.compile(r"[\s,!?.，。！？、；;：:\"'“”‘’~…\-]+")
_NEGATED_STOP_RE = re.compile(
    r"(别停|不要停|不用停|不停|don'?t\s+stop|do\s+not\s+stop|never\s+stop)",
    re.IGNORECASE,
)
_HARD_ABORT_CLAUSE = (
    r"(?:停(?:下|一下|住|止)?|快停(?:下)?|急停|别动|不要动|别碰[^,，。!！]*|"
    r"stop(?:\s+now|\s+it|\s+moving|\s+right\s+there)?|freeze(?:\s+right\s+there|\s+now)?|"
    r"halt|abort(?:\s+now|\s+task)?|don'?t\s+(?:move|touch\b[^,，。!！]*)|hold\s+still)"
)
_HARD_ABORT_RE = re.compile(
    rf"^{_HARD_ABORT_CLAUSE}(?:[\s,，.!！。~]*{_HARD_ABORT_CLAUSE})*$",
    re.IGNORECASE,
)
_HESITATION_ONLY_RE = re.compile(
    r"^(?:wait(?:[\s,]+no|\s+a\s+(?:second|sec|moment))?|no(?:[\s,]+wait)?|"
    r"hold\s+on|hang\s+on|等一下|等等|不对)(?:[\s,，.!！。~]*)$",
    re.IGNORECASE,
)
_PRE_CORRECTION_HOLD_RE = re.compile(
    r"^(?:wait\b|hold\s+on\b|hang\s+on\b|"
    r"no[\s,]+(?:not|don'?t|wait|switch|grab|pick|put|move|the|other)\b|"
    r"actually[\s,]+(?:grab|pick|put|move|switch|no)\b|"
    r"switch\s+to\b|change\s+to\b|等一下|等等|不对|不是这个|换(?:成|一个|左边|右边|旁边|那个))",
    re.IGNORECASE,
)
_HOT_PATCH_CUE_RE = re.compile(
    r"(不对|不是这个|换(?:成|一个|左边|右边|旁边|那个)|改(?:抓|拿|放)|"
    r"\b(?:instead|wait[\s,]+no|switch\s+to|change\s+to|actually[\s,]+(?:grab|pick|put|move))\b)",
    re.IGNORECASE,
)
_QUEUE_NEXT_RE = re.compile(
    r"(做完[^,，。!！]*(?:之后|以后|再)|放(?:好|完)\S*(?:之后|再)|"
    r"^(?:after\s+(?:that|this|you\s+finish\b[^,]*)|once\s+that'?s\s+done|when\s+you'?re\s+done\b[^,]*))",
    re.IGNORECASE,
)

# Embodied motion-continuation phrases that contain action verbs ("keep going", "carry on", "don't stop")
# and can occasionally be forwarded by coding-oriented steer delegation as delegate(kind="task") while
# the arm is already moving toward its target. Conversational backchannels ("uh-huh", "mm-hmm") are
# already suppressed natively by AmphionLive-1.0 and intentionally excluded here.
_CONTINUATION_FILLER = r"(?:ah+|oh+|ok(?:ay)?|sure|right|good(?:\s+job)?|nice(?:\s+and\s+(?:smooth|steady))?|steady(?:\s+now)?|(?:looks|looking)\s+(?:good|steady|fine)(?:\s+so\s+far)?|doing\s+(?:good|great|well)|挺稳|走得很稳)"
_CONTINUATION_VERB = r"(?:keep\s+(?:going|moving)(?:\s+steadily)?|carry\s+on|don'?t\s+stop|do\s+not\s+stop|continue(?:\s+(?:going|moving))?|继续(?:吧|做|往前走)?|别停|不要停)"
_MOTION_CONTINUATION_RE = re.compile(
    rf"^(?:{_CONTINUATION_FILLER}[\s,，.!！。~]+)*{_CONTINUATION_VERB}(?:[\s,，.!！。~]+(?:{_CONTINUATION_FILLER}|{_CONTINUATION_VERB}))*$",
    re.IGNORECASE,
)


def chunk_pcm16_frames(pcm_bytes: bytes, frame_bytes: int = BYTES_PER_FRAME) -> list[bytes]:
    """Slice 16 kHz mono PCM16 bytes into 80 ms frames (2560 bytes), zero-padding any tail."""
    if not pcm_bytes:
        return []
    out: list[bytes] = []
    for offset in range(0, len(pcm_bytes), frame_bytes):
        piece = pcm_bytes[offset : offset + frame_bytes]
        if len(piece) < frame_bytes:
            piece = piece + (b"\x00" * (frame_bytes - len(piece)))
        out.append(piece)
    return out


@dataclass
class RobotStateDigest:
    """Compact (<64-token) robot execution digest pushed to AmphionLive as ``role='tool'`` progress."""

    phase: str = "idle"
    active_goal: str = ""
    ee_xyz: tuple[float, float, float] = (0.0, 0.0, 0.0)
    holding: bool = False
    step: int = 0
    step_limit: int = 220

    def semantic_key(self) -> tuple[str, bool, str]:
        """Coalesce active 3D reasoning/motion phases so progress notices fire only on semantic changes."""
        p = self.phase.lower()
        bucket = p if p in {"idle", "holding_aborted", "finished"} else "active"
        return (bucket, bool(self.holding), self.active_goal)

    def to_progress_notice(self) -> str:
        x, y, z = self.ee_xyz
        hold_str = "holding=yes" if self.holding else "holding=no"
        return (
            f"progress\nphase={self.phase} step={self.step}/{self.step_limit} "
            f"ee=({x:.2f},{y:.2f},{z:.2f})m {hold_str} goal={self.active_goal[:64]}"
        )


@dataclass
class BargeInCommand:
    kind: str  # "MOTION_CONTINUE" | "SPEECH_HOLD" | "HARD_ABORT" | "HOT_PATCH" | "QUEUE_NEXT" | "START_TASK"
    text: str
    source: str = "amphion_delegate"
    t_mono: float = field(default_factory=time.monotonic)


def is_motion_continuation_affirmation(text: str, *, active_goal: str = "") -> bool:
    """Return True if a delegated ``kind='task'`` utterance only affirms continuing the active robot motion."""
    clean = text.strip()
    stripped = clean.strip(" ,.!，。！？")
    if not stripped or _HOT_PATCH_CUE_RE.search(clean):
        return False
    if _NEGATED_STOP_RE.search(clean) or _MOTION_CONTINUATION_RE.match(stripped):
        return True
    if active_goal:
        active_norm = _PUNCT_RE.sub("", active_goal).lower()
        text_norm = _PUNCT_RE.sub("", stripped).lower()
        if active_norm and text_norm and text_norm == active_norm:
            return True
    return False


def check_asr_safety_reflex(
    partial_caption: str,
    *,
    robot_busy: bool,
    enable_hover_hold: bool = True,
) -> BargeInCommand | None:
    """Low-latency kinematic reflex on streaming ``user.text`` BPE subwords.

    Checks ONLY emergency stops (``HARD_ABORT``) and optional pre-correction hover cues (``SPEECH_HOLD``).
    All conversational turn-taking, backchannel filtering, and task extraction are left to AmphionLive-1.0.
    """
    clean = partial_caption.strip()
    stripped = clean.strip(" ,.!，。！？")
    if not stripped or _NEGATED_STOP_RE.search(clean):
        return None
    if not _HOT_PATCH_CUE_RE.search(clean) and _HARD_ABORT_RE.match(stripped):
        return BargeInCommand("HARD_ABORT", "", source="partial_asr_reflex")
    if enable_hover_hold and robot_busy and (_PRE_CORRECTION_HOLD_RE.search(clean) or _HOT_PATCH_CUE_RE.search(clean)):
        return BargeInCommand("SPEECH_HOLD", clean, source="partial_asr_hold")
    return None


def route_delegation(
    text: str,
    *,
    delegate_kind: str = "task",
    robot_busy: bool,
    active_goal: str = "",
    filter_continuation_affirmations: bool = True,
) -> BargeInCommand:
    """Map an AmphionLive-1.0 ``delegate(kind, text)`` tool call onto a physical robot controller action."""
    clean = text.strip()
    stripped = clean.strip(" ,.!，。！？")
    if not stripped:
        return BargeInCommand("MOTION_CONTINUE", "")

    if _HESITATION_ONLY_RE.match(clean):
        if robot_busy:
            return BargeInCommand("SPEECH_HOLD", "")
        return BargeInCommand("MOTION_CONTINUE", "")

    has_negated_stop = bool(_NEGATED_STOP_RE.search(clean))
    has_replacement = bool(_HOT_PATCH_CUE_RE.search(clean)) and len(stripped) > 4
    if not has_negated_stop and not has_replacement and (delegate_kind == "cancel" or _HARD_ABORT_RE.match(stripped)):
        return BargeInCommand("HARD_ABORT", "")

    if not robot_busy:
        return BargeInCommand("START_TASK", clean)

    if (
        delegate_kind == "task"
        and filter_continuation_affirmations
        and is_motion_continuation_affirmation(clean, active_goal=active_goal)
    ):
        return BargeInCommand("MOTION_CONTINUE", "")

    if _QUEUE_NEXT_RE.search(clean) and delegate_kind != "interrupt":
        return BargeInCommand("QUEUE_NEXT", clean)

    return BargeInCommand("HOT_PATCH", clean)


class AmphionFastRuaSession:
    """Streams 80 ms 16 kHz audio to AmphionLive-1.0 and dispatches preemptible commands to Fast-RUA."""

    INSTRUCTIONS = (
        "You are the real-time full-duplex voice of a 3D robot manipulation agent. "
        "Keep spoken acknowledgements brief (<10 words). "
        "Call `delegate(kind='task', ...)` for new or queued tasks, "
        "`delegate(kind='interrupt', ...)` when the user changes target mid-motion, "
        "and `delegate(kind='cancel', ...)` when asked to stop or freeze. "
        "Do not call `delegate` when the user merely encourages the ongoing motion (e.g. 'keep going')."
    )

    def __init__(
        self,
        on_command: Callable[[BargeInCommand], None],
        *,
        ws_url: str = "ws://127.0.0.1:8765",
        voice: str = "serena",
        digest_interval_s: float = 3.5,
        enable_asr_reflex: bool = True,
        enable_asr_hover_hold: bool = True,
        filter_continuation_affirmations: bool = True,
        on_speaker_pcm48k: Callable[[bytes], None] | None = None,
        on_speaker_flush: Callable[[], None] | None = None,
    ) -> None:
        self.on_command = on_command
        self.ws_url = ws_url
        self.voice = voice
        self.digest_interval_s = float(digest_interval_s)
        self.enable_asr_reflex = bool(enable_asr_reflex)
        self.enable_asr_hover_hold = bool(enable_asr_hover_hold)
        self.filter_continuation_affirmations = bool(filter_continuation_affirmations)
        self.on_speaker_pcm48k = on_speaker_pcm48k
        self.on_speaker_flush = on_speaker_flush
        self.digest = RobotStateDigest()
        self.spoken_replies: list[str] = []
        self.user_captions: list[str] = []
        self._speaker_buf: collections.deque[bytes] = collections.deque()
        self._partial_asr_buf: list[str] = []
        self._last_partial_asr_mono = -10.0
        self._speech_hold_active = False
        self._last_semantic_key: tuple[str, bool, str] | None = None
        self._last_abort_t = -10.0
        self._last_hold_t = -10.0

    @property
    def robot_busy(self) -> bool:
        return self.digest.phase.lower() not in {"idle", "holding_aborted", "finished"}

    def build_progress_payload_if_changed(self) -> str | None:
        if self.digest.phase.lower() == "idle" and not self.digest.active_goal:
            return None
        sem_key = self.digest.semantic_key()
        if sem_key == self._last_semantic_key:
            return None
        self._last_semantic_key = sem_key
        return json.dumps(
            {"type": "input.text", "role": "tool", "text": self.digest.to_progress_notice()},
            ensure_ascii=False,
        )

    def build_result_payload(self, status: str, summary: str = "") -> str:
        if status not in {"done", "failed", "stopped"}:
            raise ValueError(f"Unsupported result status: {status!r}")
        body = f"result {status}\n{summary.strip()}" if summary.strip() else f"result {status}"
        return json.dumps({"type": "input.text", "role": "tool", "text": body}, ensure_ascii=False)

    def _emit_if_actionable(self, cmd: BargeInCommand) -> None:
        if cmd.kind == "MOTION_CONTINUE":
            return
        if cmd.kind == "HARD_ABORT":
            if cmd.t_mono - self._last_abort_t < 1.0:
                return
            self._last_abort_t = cmd.t_mono
            self._speech_hold_active = False
        elif cmd.kind == "SPEECH_HOLD":
            if self._speech_hold_active or (cmd.t_mono - self._last_hold_t < 3.0):
                return
            self._speech_hold_active = True
            self._last_hold_t = cmd.t_mono
        elif cmd.kind in {"HOT_PATCH", "START_TASK"}:
            self._speech_hold_active = False
        self.on_command(cmd)

    def handle_ws_message(self, raw: bytes | str) -> BargeInCommand | None:
        if isinstance(raw, (bytes, bytearray)):
            chunk = bytes(raw)
            self._speaker_buf.append(chunk)
            if self.on_speaker_pcm48k is not None:
                self.on_speaker_pcm48k(chunk)
            return None

        msg: dict[str, Any] = json.loads(raw)
        mtype = msg.get("type", "")
        if mtype == "yield":
            self._speaker_buf.clear()
            if self.on_speaker_flush is not None:
                self.on_speaker_flush()
            return None

        if mtype == "reply.done":
            txt = str(msg.get("text") or "").strip()
            if txt:
                self.spoken_replies.append(txt)
            return None

        if mtype == "user.text":
            is_final = bool(msg.get("final"))
            if is_final:
                final_txt = str(msg.get("text") or "".join(self._partial_asr_buf)).strip()
                self._partial_asr_buf.clear()
                if final_txt:
                    self.user_captions.append(final_txt)
                    if self.enable_asr_reflex:
                        reflex = check_asr_safety_reflex(final_txt, robot_busy=self.robot_busy, enable_hover_hold=False)
                        if reflex is not None:
                            reflex.source = "user_asr_final_reflex"
                            self._emit_if_actionable(reflex)
                            return reflex
                return None

            # Nemotron --user-asr emits incremental BPE subword deltas (preserve leading spaces)
            now_m = time.monotonic()
            if self._partial_asr_buf and (now_m - self._last_partial_asr_mono) > 1.8:
                self._partial_asr_buf.clear()
            self._last_partial_asr_mono = now_m
            piece = str(msg.get("delta") if msg.get("delta") is not None else (msg.get("text") or ""))
            if piece:
                self._partial_asr_buf.append(piece)
            if not self.enable_asr_reflex:
                return None
            cumulative = "".join(self._partial_asr_buf).strip()
            reflex = check_asr_safety_reflex(
                cumulative,
                robot_busy=self.robot_busy,
                enable_hover_hold=self.enable_asr_hover_hold,
            )
            if reflex is not None:
                self._emit_if_actionable(reflex)
            return reflex

        if mtype == "tool_call" and msg.get("name") == "delegate":
            args = msg.get("arguments") or {}
            if isinstance(args, str):
                args = json.loads(args)
            cmd = route_delegation(
                str(args.get("text") or ""),
                delegate_kind=str(args.get("kind") or "task"),
                robot_busy=self.robot_busy,
                active_goal=self.digest.active_goal,
                filter_continuation_affirmations=self.filter_continuation_affirmations,
            )
            cmd.source = "amphion_delegate"
            self._emit_if_actionable(cmd)
            return cmd
        return None

    async def run(self, mic_frames_16k: AsyncIterator[bytes], stop_event: asyncio.Event) -> None:
        import websockets

        async with websockets.connect(self.ws_url, max_size=16 * 1024 * 1024, proxy=None) as ws:
            await ws.send(
                json.dumps(
                    {
                        "type": "session.start",
                        "mode": "delegation",
                        "voice": self.voice,
                        "greeting": False,
                        "base_prompt": False,
                        "instructions": self.INSTRUCTIONS,
                    }
                )
            )
            ready_raw = await asyncio.wait_for(ws.recv(), timeout=30.0)
            ready = json.loads(ready_raw) if isinstance(ready_raw, str) else {}
            if ready.get("type") == "error":
                raise RuntimeError(f"AmphionLive rejected session.start: {ready}")

            async def _send_loop() -> None:
                last_push = 0.0
                async for pcm_frame in mic_frames_16k:
                    if stop_event.is_set():
                        break
                    t0 = time.monotonic()
                    await ws.send(pcm_frame)
                    if (t0 - last_push) >= self.digest_interval_s:
                        payload = self.build_progress_payload_if_changed()
                        if payload is not None:
                            await ws.send(payload)
                            last_push = t0
                    dt = (FRAME_MS / 1000.0) - (time.monotonic() - t0)
                    if dt > 0.002:
                        await asyncio.sleep(dt)
                try:
                    await ws.send(json.dumps({"type": "session.end"}))
                except websockets.ConnectionClosed:
                    return

            async def _recv_loop() -> None:
                try:
                    async for raw in ws:
                        self.handle_ws_message(raw)
                        if stop_event.is_set():
                            break
                except websockets.ConnectionClosed:
                    pass

            s_task = asyncio.create_task(_send_loop())
            r_task = asyncio.create_task(_recv_loop())
            await s_task
            try:
                await asyncio.wait_for(r_task, timeout=1.0)
            except TimeoutError:
                r_task.cancel()


async def _stream_wav_cli(
    ws_url: str,
    wav_path: Path,
    voice: str,
    robot_busy: bool,
    enable_asr_reflex: bool,
    filter_continuation: bool,
) -> None:
    """Standalone CLI smoke runner: streams a 16 kHz mono PCM16 WAV file to AmphionLive-1.0."""
    with wave.open(str(wav_path), "rb") as wf:
        if wf.getnchannels() != 1 or wf.getsampwidth() != 2 or wf.getframerate() != INPUT_SAMPLE_RATE:
            raise ValueError(
                f"Expected 16 kHz mono 16-bit PCM WAV, got ch={wf.getnchannels()} "
                f"width={wf.getsampwidth()} sr={wf.getframerate()}"
            )
        pcm_bytes = wf.readframes(wf.getnframes())

    frames = chunk_pcm16_frames(pcm_bytes) + [b"\x00" * BYTES_PER_FRAME] * 36

    def _on_cmd(cmd: BargeInCommand) -> None:
        print(f"[BargeInCommand] kind={cmd.kind} source={cmd.source} text={cmd.text!r}", flush=True)

    session = AmphionFastRuaSession(
        _on_cmd,
        ws_url=ws_url,
        voice=voice,
        enable_asr_reflex=enable_asr_reflex,
        filter_continuation_affirmations=filter_continuation,
    )
    if robot_busy:
        session.digest.phase = "moving"
        session.digest.active_goal = "move gripper toward wooden cabinet"

    stop_evt = asyncio.Event()

    async def _gen() -> AsyncIterator[bytes]:
        for fr in frames:
            yield fr

    await session.run(_gen(), stop_evt)
    print(f"User captions: {session.user_captions}", flush=True)
    print(f"Assistant replies: {session.spoken_replies}", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="Stream a 16 kHz PCM16 WAV into AmphionFastRuaSession.")
    parser.add_argument("--ws", default="ws://127.0.0.1:8765", help="AmphionLive-1.0 WebSocket URL")
    parser.add_argument("--wav", type=Path, required=True, help="Path to 16 kHz mono PCM16 WAV file")
    parser.add_argument("--voice", default="serena", help="AmphionLive voice name")
    parser.add_argument("--robot-busy", action="store_true", help="Simulate an active mid-motion robot turn")
    parser.add_argument(
        "--no-asr-reflex",
        action="store_true",
        help="Disable partial-ASR emergency/hover reflex and rely solely on AmphionLive delegate events",
    )
    parser.add_argument(
        "--no-continuation-filter",
        action="store_true",
        help="Forward all delegate(kind='task') calls during motion without coalescing 'keep going' affirmations",
    )
    args = parser.parse_args()
    asyncio.run(
        _stream_wav_cli(
            args.ws,
            args.wav,
            args.voice,
            args.robot_busy,
            enable_asr_reflex=not args.no_asr_reflex,
            filter_continuation=not args.no_continuation_filter,
        )
    )


if __name__ == "__main__":
    main()
