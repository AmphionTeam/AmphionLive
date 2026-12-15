"""Local offline full-duplex WebSocket server for AmphionLive-1.0 MLX.

One call at a time across both protocols on one local FastAPI/uvicorn process:
  1. `/ws/amphionlive` : Exact AmphionLive frontend binary/JSON WebSocket protocol
     (session.start -> session.ready, binary 16 kHz PCM16 frames, input.text, session.end
      -> reply.started, reply.text, binary 48 kHz PCM16 patches, tool_call, yield, reply.done, stats)
  2. `/v1/realtime`    : OpenAI Realtime WebSocket compatibility
     (session.update, input_audio_buffer.append base64 PCM16, response.created,
      response.audio_transcript.delta, response.audio.delta, response.done)
  3. `/healthz` & `/status` : Health and latency metrics.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import functools
import json
import logging
import os
import statistics
import time
import uuid
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event
from typing import Any, NamedTuple

import uvicorn
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from starlette.websockets import WebSocketState

from .engine import MAX_INPUT_FRAMES, AmphionLiveMLXEngine, DuplexFrameOutput, DuplexSession, TalkerBackendKind
from .perception import PerceptionFrameResult
from .thinker import DEFAULT_FORCE_REPLY_AFTER_S, DEFAULT_FORCE_RESULT_AFTER_S
from amphionlive1.tool_hold import ToolHold, agent_event
from amphionlive1.tool_turn import deferred_result, tool_origin
from .spec import (
    DEFAULT_MLX_AUDIO_MODEL,
    DEFAULT_VOICE,
    FRAME_DURATION_MS,
    FRAME_SAMPLES,
    INPUT_SAMPLE_RATE_HZ,
    OUTPUT_SAMPLE_RATE_HZ,
    PCM16_BYTES_PER_SAMPLE,
    PromptLanguage,
    SessionMode,
    kokoro_model,
)

logger = logging.getLogger(__name__)

FRAME_BYTES = FRAME_SAMPLES * PCM16_BYTES_PER_SAMPLE
LOOKAHEAD_BYTES = (MAX_INPUT_FRAMES - 1) * FRAME_BYTES
STATS_INTERVAL_FRAMES = 25
PLAYBACK_TIMEOUT_S = 30.0


class _Insert(NamedTuple):
    role: str
    text: str
    origin: int | None
    respond: bool
    cancelled: Event | None


class _SessionInputs:
    """Read text once, after the next block's speech decision but before decoding it."""

    def __init__(self, engine: AmphionLiveMLXEngine, decode: dict[str, Any]):
        self.engine = engine
        wait = (float(decode.get("force_reply_after", DEFAULT_FORCE_REPLY_AFTER_S))
                + float(decode.get("force_result_after", DEFAULT_FORCE_RESULT_AFTER_S)))
        self.hold = ToolHold(until_answered=True, answer_wait_s=wait if wait > 0 else 3.1)
        self.pending: list[_Insert] = []
        self.events: list[dict[str, Any]] = []

    def enqueue(self, msg: dict[str, Any]) -> None:
        role = "tool" if msg.get("role") == "tool" else "user"
        text = str(msg.get("text") or "")
        if not text:
            return
        origin = tool_origin(msg)
        accepted, cancelled = self.hold.accept_agent_event(agent_event(msg))
        if not accepted:
            return
        if role == "user":
            self.hold.user_turn(time.monotonic())
        self.pending.append(_Insert(role, text, origin, role == "user" and msg.get("respond") is True, cancelled))

    def before_frame(self, session: DuplexSession, block: PerceptionFrameResult) -> None:
        # Only the frame loop applies queued messages. Use the same Silero
        # observation as the Thinker, including the echo floor.
        now = time.monotonic()
        voiced = block.is_talking_over_speech if self.hold.reply_active else block.is_listening_speech
        self.hold.audio_block(voiced, FRAME_DURATION_MS / 1000, now)
        if block.encoder_frame is None or not (self.pending or self.hold.held):
            return
        ready = []
        for item in self.pending:
            if item.role == "tool" and self.hold.offer(item, now, item.cancelled):
                continue
            ready.append(item)
        self.pending.clear()
        ready.extend(self.hold.release(now))
        self.events.extend(self.hold.events())
        frame = session.thinker.frame_index
        for item in ready:
            if item.cancelled is not None and item.cancelled.is_set():
                self.events.append(deferred_result(item.origin, frame, "agent_progress_superseded"))
            elif session.spoken_turns.supersedes(item.origin):
                self.events.append(deferred_result(item.origin, frame))
            else:
                self.engine.queue_text_insert(session, item.role, item.text, respond=item.respond)
                self.events.append({"type": "input.read", "role": item.role, "frame": frame})


class _QueuedInput:
    """Read ahead during inference without applying controls or advancing the session."""

    def __init__(self) -> None:
        self.pending: deque[dict[str, Any] | Exception] = deque()
        self.ready = asyncio.Event()
        self.consumed = asyncio.Event()
        self.size = 0

    async def read(self, ws: WebSocket) -> None:
        try:
            while True:
                msg = await ws.receive()
                pcm = msg.get("bytes")
                self.pending.append(msg)
                self.size += len(pcm or b"")
                self.ready.set()
                if msg["type"] == "websocket.disconnect":
                    return
                # Pause reads after one window or 32 small packets. A single
                # large message stays intact, but previews never exceed the
                # window. Do not read past a control until it is consumed.
                while (self.size >= FRAME_BYTES + LOOKAHEAD_BYTES or len(self.pending) >= 32
                       or (pcm is None and self.pending)):
                    self.consumed.clear()
                    await self.consumed.wait()
        except Exception as exc:
            self.pending.append(exc)
            self.ready.set()

    async def receive(self) -> dict[str, Any]:
        await self.ready.wait()
        msg = self.pending.popleft()
        if not self.pending:
            self.ready.clear()
        self.consumed.set()
        if isinstance(msg, Exception):
            raise msg
        self.size -= len(msg.get("bytes") or b"")
        return msg

    def preview(self, remaining: bytearray) -> bytes:
        # Peek only. The normal receive loop still accounts for every packet,
        # including playback deadlines and odd trailing bytes in each packet.
        data = remaining[:LOOKAHEAD_BYTES]
        for msg in self.pending:
            if len(data) == LOOKAHEAD_BYTES or isinstance(msg, Exception):
                break
            pcm = msg.get("bytes")
            if pcm is None:
                break
            data.extend(pcm[:min(len(pcm) // 2 * 2, LOOKAHEAD_BYTES - len(data))])
        return bytes(data[:len(data) // FRAME_BYTES * FRAME_BYTES])


def _percentile(samples: deque[float], q: float) -> float:
    if not samples:
        return 0.0
    ordered = sorted(samples)
    idx = min(len(ordered) - 1, max(0, int(round((len(ordered) - 1) * q))))
    return round(ordered[idx], 2)


def _wire_messages_for_frame(
    out: DuplexFrameOutput,
    state: dict[str, Any],
) -> tuple[list[dict[str, Any]], list[bytes]]:
    events: list[dict[str, Any]] = []
    patches: list[bytes] = list(out.pcm_patches)

    if out.previous_reply_finished:
        events.append(
            {
                "type": "reply.done",
                "frame": out.frame_index,
                "reason": out.previous_reply_done_reason or "next_reply",
                "text": out.previous_reply_text or state["active_text"],
            }
        )
        state["is_speaking"] = False
        state["active_text"] = ""

    if out.reply_started:
        ev: dict[str, Any] = {"type": "reply.started", "frame": out.frame_index}
        if out.reply_forced:
            ev["forced"] = True
        events.append(ev)
        state["is_speaking"] = True
        state["active_text"] = ""

    if out.text_delta:
        state["active_text"] += out.text_delta
        events.append({"type": "reply.text", "frame": out.frame_index, "delta": out.text_delta})

    if (out.retract_audio_id is not None and state.get("playback_edits")
            and state.get("last_audio_id") == out.retract_audio_id):
        events.append({"type": "audio.retract", "id": str(out.retract_audio_id)})

    for tc in out.tool_calls:
        events.append({"type": "tool_call", "frame": out.frame_index, **tc.to_payload_dict()})

    if out.yield_fired:
        events.append({"type": "yield", "frame": out.frame_index, "prob": round(out.yield_prob, 4)})
        if out.reply_finished or state["is_speaking"]:
            events.append(
                {
                    "type": "reply.done",
                    "frame": out.frame_index,
                    "reason": out.reply_done_reason or "yield",
                    "text": out.reply_text or state["active_text"],
                }
            )
            state["is_speaking"] = False
            state["active_text"] = ""
    elif out.reply_finished:
        events.append(
            {
                "type": "reply.done",
                "frame": out.frame_index,
                "reason": out.reply_done_reason or "eos",
                "text": out.reply_text or state["active_text"],
                **({"audio_suppressed": "repeat"} if out.audio_suppressed else {}),
            }
        )
        state["is_speaking"] = False
        state["active_text"] = ""

    if out.tool_rejection is not None:
        events.append(out.tool_rejection.event(out.frame_index))
    return events, patches


def create_app(
    engine: AmphionLiveMLXEngine,
    *,
    gpu_executor: ThreadPoolExecutor | None = None,
) -> FastAPI:
    app = FastAPI(title="AmphionLive-1.0 MLX (Apple Silicon)", version="0.1.0")
    gpu_lock = asyncio.Lock()
    # MLX Metal streams / compiled graphs are thread-affine; pin all engine calls to one worker thread.
    executor = gpu_executor or ThreadPoolExecutor(max_workers=1, thread_name_prefix="mlx-gpu")
    active_sessions: dict[str, dict[str, Any]] = {}
    recent_frame_ms: deque[float] = deque(maxlen=256)

    async def run_gpu(fn: Any, *args: Any, **kwargs: Any) -> Any:
        loop = asyncio.get_running_loop()
        async with gpu_lock:
            return await loop.run_in_executor(executor, functools.partial(fn, *args, **kwargs))

    async def send_json(ws: WebSocket, payload: dict[str, Any]) -> None:
        if ws.application_state == WebSocketState.CONNECTED:
            await ws.send_text(json.dumps(payload, ensure_ascii=False))

    async def admit(ws: WebSocket, sid: str, meta: dict[str, Any]) -> bool:
        # A per-frame GPU lock cannot isolate the shared streaming decoder.
        # Claim the slot without yielding to another connection.
        if not active_sessions:
            active_sessions[sid] = meta
            return True
        await send_json(ws, {"type": "error", "message": "another session is running"})
        await ws.close(code=1013)
        return False

    @app.get("/healthz")
    async def healthz() -> dict[str, Any]:
        return {"ok": True, "backend": "mlx", "talker": engine.talker_backend_kind}

    @app.get("/status")
    async def status() -> dict[str, Any]:
        return {
            "active_sessions": len(active_sessions),
            "capacity": 1,
            "speaking": sum(1 for s in active_sessions.values() if s.get("is_speaking")),
            "frame_ms_p50": _percentile(recent_frame_ms, 0.50),
            "frame_ms_p95": _percentile(recent_frame_ms, 0.95),
            "frame_ms_p99": _percentile(recent_frame_ms, 0.99),
            "model": engine.model_dir.name,
            "talker_backend": engine.talker_backend_kind,
            "voices": list(engine.voices),
            "output_sample_rate": engine.output_sample_rate_hz,
        }

    @app.websocket("/ws/amphionlive")
    async def ws_amphionlive(websocket: WebSocket) -> None:
        await websocket.accept()
        sid = f"mlx-ws-{uuid.uuid4().hex[:12]}"
        s_meta: dict[str, Any] = {
            "is_speaking": False,
            "active_text": "",
            "frame_count": 0,
            "latencies": deque(maxlen=256),
        }
        session = None
        reader = None
        try:
            opening = await websocket.receive()
            if opening["type"] == "websocket.disconnect":
                return
            raw_text = opening.get("text")
            if raw_text is None:
                await send_json(websocket, {"type": "error", "message": "first message must be JSON text"})
                await websocket.close()
                return
            msg = json.loads(raw_text)
            if msg.get("type") != "session.start":
                await send_json(websocket, {"type": "error", "message": "expected session.start"})
                await websocket.close()
                return
            if not await admit(websocket, sid, s_meta):
                return

            mode: SessionMode = "delegation" if msg.get("mode") == "delegation" else "qa"
            lang: PromptLanguage = "zh" if msg.get("prompt_language") == "zh" else "en"
            voice = str(msg.get("voice") or engine.default_voice)
            instructions = msg.get("instructions", "")
            base_prompt = msg.get("base_prompt", True)
            # Training profiles validate these values in the shared session_context.
            layout = getattr(getattr(engine, "thinker", None), "layout", None)
            if getattr(layout, "native_layout", None) is None:
                instructions = str(instructions or "")
                base_prompt = bool(base_prompt)
            if getattr(getattr(layout, "native_layout", None), "memory_disabled", False):
                msg.pop("memories", None)
            memories = [str(x) for x in (msg.get("memories") or [])]
            decode_overrides = dict(msg.get("decode") or {})

            logger.info(
                "[%s] session.start mode=%s lang=%s voice=%s decode=%s",
                sid,
                mode,
                lang,
                voice,
                decode_overrides,
            )

            loop = asyncio.get_running_loop()
            s_meta["playback_edits"] = msg.get("playback_edits") is True
            streaming: asyncio.Queue[tuple[int | None, bytes] | None] = asyncio.Queue()

            async def send_patch(rid: int | None, patch: bytes) -> None:
                if s_meta["playback_edits"] and rid is not None and s_meta.get("last_audio_id") != rid:
                    s_meta["last_audio_id"] = rid
                    await send_json(websocket, {"type": "audio.segment", "id": str(rid)})
                await websocket.send_bytes(patch)

            def send_during_tool(patch: bytes) -> None:
                # Keep network backpressure off the shared Metal worker.
                rid = session.audio_reply_id if s_meta["playback_edits"] else None
                loop.call_soon_threadsafe(streaming.put_nowait, (rid, patch))

            inputs = _SessionInputs(engine, decode_overrides)
            session = await run_gpu(
                engine.open_session,
                sid,
                mode=mode,
                language=lang,
                voice=voice,
                instructions=instructions,
                base_prompt=base_prompt,
                memories=memories,
                scene_instructions=msg.get("scene_instructions", ""),
                session_tools=msg.get("session_tools"),
                without_tools=msg.get("without_tools"),
                decode_overrides=decode_overrides,
                on_audio=send_during_tool,
                on_input=inputs.before_frame,
            )

            await send_json(
                websocket,
                {
                    "type": "session.ready",
                    "mode": mode,
                    "prompt_language": lang,
                    "input_sample_rate": INPUT_SAMPLE_RATE_HZ,
                    "output_sample_rate": engine.output_sample_rate_hz,
                    "frame_ms": FRAME_DURATION_MS,
                    "agent_event_queue": True,
                    "voice": voice,
                    "model": engine.model_dir.name,
                    "idle_pause": False,
                    "interruption": "model_yield",
                    "decode": decode_overrides,
                    **({"memory_enabled": False} if getattr(getattr(layout, "native_layout", None),
                                                            "memory_disabled", False) else {}),
                    **({
                        "system_prompt": session.thinker.system_text,
                        "tools": [tool["function"] for tool in session.thinker.system_tools or []],
                    } if msg.get("show_prompt") is True else {}),
                },
            )

            feedback = msg.get("playback_feedback") is True
            sent_audio = False
            waiting_id: int | None = None
            deadline = 0.0
            inbox = None
            receive = websocket.receive
            if getattr(engine, "pair_listening", False) is True:
                inbox = _QueuedInput()
                reader = asyncio.create_task(inbox.read(websocket))
                receive = inbox.receive

            async def compute_frame(pcm: bytes) -> DuplexFrameOutput:
                try:
                    queued = inbox.preview(pcm_buf) if inbox is not None else b""
                    return await run_gpu(engine.step_pcm16_frame, session, pcm, eos=False,
                                         playback_pending=sent_audio if feedback else None,
                                         **({"queued_pcm": queued} if queued else {}))
                finally:
                    # All callbacks from the worker were scheduled before its
                    # result. Drain their PCM before the tool or audio.end.
                    streaming.put_nowait(None)

            async def live_frame(pcm: bytes) -> DuplexFrameOutput:
                task = asyncio.create_task(compute_frame(pcm))
                try:
                    while (item := await streaming.get()) is not None:
                        await send_patch(*item)
                    return await task
                finally:
                    if not task.done():
                        task.cancel()

            async def release_playback() -> None:
                nonlocal waiting_id, sent_audio
                if waiting_id is None:
                    return
                finished = await run_gpu(engine.finish_playback, session, waiting_id)
                waiting_id = None
                sent_audio = False
                if finished is not None:
                    rid, text = finished
                    done = DuplexFrameOutput(frame_index=session.frame_counter, reply_id=rid,
                                             reply_finished=True, reply_done_reason="eos", reply_text=text)
                    for event in _wire_messages_for_frame(done, s_meta)[0]:
                        inputs.hold.observe(event, time.monotonic())
                        await send_json(websocket, event)

            pcm_buf = bytearray()
            while True:
                if waiting_id is None:
                    incoming = await receive()
                else:
                    try:
                        incoming = await asyncio.wait_for(receive(), deadline - time.monotonic())
                    except asyncio.TimeoutError:
                        await release_playback()
                        continue
                if incoming["type"] == "websocket.disconnect":
                    break
                raw_bytes = incoming.get("bytes")
                if raw_bytes is not None:
                    even = (len(raw_bytes) // 2) * 2
                    if even > 0:
                        pcm_buf.extend(raw_bytes[:even])
                    while len(pcm_buf) >= FRAME_BYTES:
                        frame_bytes = bytes(pcm_buf[:FRAME_BYTES])
                        del pcm_buf[:FRAME_BYTES]
                        out = await live_frame(frame_bytes)
                        s_meta["frame_count"] += 1
                        s_meta["latencies"].append(out.total_ms)
                        recent_frame_ms.append(out.total_ms)
                        events, patches = _wire_messages_for_frame(out, s_meta)
                        if inputs.events:
                            events[:0] = inputs.events
                            inputs.events.clear()
                        if out.yield_fired and waiting_id is not None and out.reply_id == waiting_id:
                            for event in events:
                                if event["type"] == "yield":
                                    event["audio_complete"] = True
                        if out.reply_started or out.reply_finished or out.yield_fired:
                            waiting_id = None
                            sent_audio = False
                        for ev in events:
                            inputs.hold.observe(ev, time.monotonic())
                            et = ev.get("type")
                            if et in ("reply.started", "reply.done", "yield", "tool_call"):
                                # A memory call contains the saved note in both arguments and raw XML.
                                logged = {"type": et, "name": "memory"} if ev.get("name") == "memory" else ev
                                logger.info(
                                    "[%s] f=%d %s (p=%.1f th=%.1f tk=%.1f llm=%.1f voc=%.1f tot=%.1f ms)",
                                    sid,
                                    out.frame_index,
                                    json.dumps(logged, ensure_ascii=False),
                                    out.perception_ms,
                                    out.thinker_ms,
                                    out.talker_ms,
                                    out.dots_llm_ms,
                                    out.vocoder_ms,
                                    out.total_ms,
                                )
                            await send_json(websocket, ev)
                        if out.total_ms >= 100.0:
                            logger.warning(
                                "[%s] slow f=%d tot=%.1fms (p=%.1f th=%.1f tk=%.1f llm=%.1f voc=%.1f patches=%d buf=%d)",
                                sid,
                                out.frame_index,
                                out.total_ms,
                                out.perception_ms,
                                out.thinker_ms,
                                out.talker_ms,
                                out.dots_llm_ms,
                                out.vocoder_ms,
                                len(patches) + out.streamed_patches,
                                len(pcm_buf) // FRAME_BYTES,
                            )
                        for patch in patches:
                            if websocket.application_state == WebSocketState.CONNECTED:
                                await send_patch(out.audio_reply_id, patch)
                        if feedback:
                            sent_audio = sent_audio or out.streamed_patches > 0 or any(patches)
                            if session.draining_reply_id is not None and waiting_id is None:
                                # The marker follows the last binary patch, including same-frame EOS.
                                waiting_id = session.draining_reply_id
                                await send_json(websocket, {
                                    "type": "audio.end", "id": str(waiting_id),
                                    "samples": session.audio_samples, "finish_samples": session.finish_samples,
                                })
                                deadline = time.monotonic() + PLAYBACK_TIMEOUT_S
                        if s_meta["frame_count"] % STATS_INTERVAL_FRAMES == 0:
                            await send_json(
                                websocket,
                                {
                                    "type": "stats",
                                    "frame": s_meta["frame_count"],
                                    "frame_ms_p50": round(statistics.median(s_meta["latencies"]), 2),
                                    "frame_ms_p95": _percentile(s_meta["latencies"], 0.95),
                                    "frame_ms_max": round(max(s_meta["latencies"]), 2),
                                },
                            )
                else:
                    txt = incoming.get("text")
                    if txt is None:
                        continue
                    cmsg = json.loads(txt)
                    ctype = cmsg.get("type")
                    if ctype == "input.text":
                        try:
                            inputs.enqueue(cmsg)
                        except ValueError as error:
                            await send_json(websocket, {"type": "error", "message": str(error)})
                    elif ctype == "playback.drained":
                        if waiting_id is not None and cmsg.get("id") == str(waiting_id):
                            await release_playback()
                    elif ctype == "session.end":
                        tail = bytes(pcm_buf) + bytes(FRAME_BYTES - len(pcm_buf)) if pcm_buf else b""
                        pcm_buf.clear()
                        out = await run_gpu(engine.step_pcm16_frame, session, tail, eos=True,
                                            playback_pending=False if feedback else None)
                        events, patches = _wire_messages_for_frame(out, s_meta)
                        for ev in events:
                            await send_json(websocket, ev)
                        for patch in patches:
                            if websocket.application_state == WebSocketState.CONNECTED:
                                await send_patch(out.audio_reply_id, patch)
                        break
                    else:
                        await send_json(websocket, {"type": "error", "message": f"unknown type {ctype!r}"})
        except WebSocketDisconnect:
            pass
        except Exception as exc:  # noqa: BLE001
            logger.exception("WS %s failed", sid)
            await send_json(websocket, {"type": "error", "message": str(exc)})
        finally:
            if session is not None:
                # Break the session -> audio callback -> session reference cycle.
                session.on_audio = None
            active_sessions.pop(sid, None)
            if reader is not None:
                reader.cancel()
                await asyncio.gather(reader, return_exceptions=True)

    @app.websocket("/v1/realtime")
    async def ws_openai_realtime(websocket: WebSocket) -> None:
        """OpenAI Realtime-compatible WebSocket endpoint (PCM16 base64 streaming)."""
        await websocket.accept()
        sid = f"mlx-rt-{uuid.uuid4().hex[:12]}"
        s_meta: dict[str, Any] = {"is_speaking": False, "active_text": "", "resp_id": None}
        if not await admit(websocket, sid, s_meta):
            return
        try:
            session = await run_gpu(engine.open_session, sid)
            await send_json(
                websocket,
                {
                    "type": "session.created",
                    "session": {
                        "id": sid,
                        "model": engine.model_dir.name,
                        "modalities": ["audio", "text"],
                        "voice": engine.default_voice,
                        "input_audio_format": "pcm16",
                        "output_audio_format": "pcm16",
                        "input_sample_rate": INPUT_SAMPLE_RATE_HZ,
                        "output_sample_rate": engine.output_sample_rate_hz,
                    },
                },
            )
            pcm_buf = bytearray()
            while True:
                raw = await websocket.receive_text()
                msg = json.loads(raw)
                mtype = msg.get("type")
                if mtype == "session.update":
                    scfg = msg.get("session") or {}
                    session = await run_gpu(
                        engine.open_session,
                        sid,
                        voice=str(scfg.get("voice") or engine.default_voice),
                        instructions=str(scfg.get("instructions") or ""),
                    )
                    await send_json(websocket, {"type": "session.updated", "session": scfg})
                elif mtype == "input_audio_buffer.append":
                    chunk_bytes = base64.b64decode(msg.get("audio") or "")
                    pcm_buf.extend(chunk_bytes)
                    while len(pcm_buf) >= FRAME_BYTES:
                        fb = bytes(pcm_buf[:FRAME_BYTES])
                        del pcm_buf[:FRAME_BYTES]
                        out = await run_gpu(engine.step_pcm16_frame, session, fb, eos=False)
                        out.warn_undispatched_tools("/v1/realtime")
                        recent_frame_ms.append(out.total_ms)
                        if out.previous_reply_finished and s_meta["resp_id"] is not None:
                            await send_json(
                                websocket,
                                {
                                    "type": "response.done",
                                    "response": {
                                        "id": s_meta["resp_id"],
                                        "status": "completed",
                                        "text": out.previous_reply_text or s_meta["active_text"],
                                    },
                                },
                            )
                            s_meta["is_speaking"] = False
                            s_meta["resp_id"] = None
                        if out.reply_started:
                            s_meta["resp_id"] = f"resp_{out.reply_id}"
                            s_meta["is_speaking"] = True
                            s_meta["active_text"] = ""
                            await send_json(
                                websocket,
                                {"type": "response.created", "response": {"id": s_meta["resp_id"]}},
                            )
                        if out.text_delta:
                            s_meta["active_text"] += out.text_delta
                            await send_json(
                                websocket,
                                {
                                    "type": "response.audio_transcript.delta",
                                    "response_id": s_meta["resp_id"],
                                    "delta": out.text_delta,
                                },
                            )
                        for patch in out.pcm_patches:
                            await send_json(
                                websocket,
                                {
                                    "type": "response.audio.delta",
                                    "response_id": s_meta["resp_id"],
                                    "delta": base64.b64encode(patch).decode("ascii"),
                                },
                            )
                        if out.yield_fired or out.reply_finished:
                            status_val = "cancelled" if out.yield_fired else "completed"
                            await send_json(
                                websocket,
                                {
                                    "type": "response.done",
                                    "response": {
                                        "id": s_meta["resp_id"],
                                        "status": status_val,
                                        "text": out.reply_text or s_meta["active_text"],
                                    },
                                },
                            )
                            s_meta["is_speaking"] = False
                            s_meta["resp_id"] = None
                elif mtype == "input_audio_buffer.commit":
                    if pcm_buf:
                        tail = bytes(pcm_buf) + bytes(FRAME_BYTES - len(pcm_buf))
                        pcm_buf.clear()
                        out = await run_gpu(engine.step_pcm16_frame, session, tail, eos=False)
                        out.warn_undispatched_tools("/v1/realtime")
                    await send_json(websocket, {"type": "input_audio_buffer.committed"})
        except WebSocketDisconnect:
            pass
        finally:
            active_sessions.pop(sid, None)

    return app


def main() -> None:
    ap = argparse.ArgumentParser(description="AmphionLive-1.0 MLX local WebSocket server.")
    ap.add_argument(
        "--model-dir",
        default=os.environ.get(
            "AMPHIONLIVE_MLX_MODEL",
            str(Path.home() / ".cache/amphionlive-mlx/mlx-v4.3-1.7b"),
        ),
    )
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--pair-listening", action="store_true",
                    help="Process two available listening frames together on the 9B bundle")
    ap.add_argument("--talker-backend", choices=("mlx-audio", "dots", "none"), default="mlx-audio")
    ap.add_argument("--ode-steps", type=int, default=4)
    ap.add_argument("--voice", default=DEFAULT_VOICE, help="Speaker voice (default: %(default)s)")
    ap.add_argument(
        "--mlx-audio-model",
        default=DEFAULT_MLX_AUDIO_MODEL,
        type=kokoro_model,
        help="Kokoro weights directory or the default model ID (%(default)s)",
    )
    ap.add_argument("--memory-tool", action=argparse.BooleanOptionalAction, default=None,
                    help="Enable saved notes and edits, or omit the tool with --no-memory-tool "
                         "(released models default to the definition only)")
    args = ap.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    gpu_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="mlx-gpu")
    engine = gpu_executor.submit(
        AmphionLiveMLXEngine,
        args.model_dir,
        talker_backend=args.talker_backend,  # type: ignore[arg-type]
        pair_listening=args.pair_listening,
        ode_steps=args.ode_steps,
        default_voice=args.voice,
        memory_tool=args.memory_tool,
        mlx_audio_model=args.mlx_audio_model,
    ).result()
    app = create_app(engine, gpu_executor=gpu_executor)
    uvicorn.run(app, host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
    main()
