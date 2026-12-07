"""管理 → 模型与服务: every model and service a call passes through, read live, in the order of the call chain.

  GET /admin/services -> {ok, generated, voice:[...], routing:{lines, default}, captions:{available}, agent:{...},
                          prompts:{qa, delegation, agent} | null}

Read only. Each voice worker's own /status is read fresh (2 s timeout) and reduced to the fields an operator needs:
what it runs (checkpoint, TTS line, user ASR, interruption settings), whether it takes calls (ready, draining,
capacity, active) and how it performs (frame time, input lag, recording disk). Agent model profiles come from the
hosted supervisor without any credential. Changing a voice model is a release (interruption acceptance), not a
button here; the 服务端 Agent model is changed through /admin/model.
"""
import asyncio
import json
import time

DECODE_KEYS = ("yield_threshold", "yield_window", "eos_threshold", "min_user_speech_frames", "yield_speech_grace_frames")


def voice_entry(worker, status, age):
    entry = {"name": worker.name, "line": worker.reported_line or "standard", "ready": worker.ready,
             "capacity": worker.capacity, "active": worker.load(age), "sessions_total": worker.sessions_total}
    if not isinstance(status, dict):
        entry["error"] = "status_unavailable"
        return entry
    decode = status.get("decode") if isinstance(status.get("decode"), dict) else {}
    talker = status.get("talker") if isinstance(status.get("talker"), dict) else {}
    recording = status.get("recording") if isinstance(status.get("recording"), dict) else {}
    entry.update({
        "ready": status.get("ready", worker.ready), "draining": bool(status.get("draining")),
        "reported_capacity": status.get("capacity"), "active": status.get("active_sessions", entry["active"]),
        "checkpoint": status.get("checkpoint"), "line": status.get("talker_line") or entry["line"],
        "user_asr": status.get("user_asr"), "interruption": status.get("interruption"),
        "yield_readout": status.get("yield_readout"), "yield_null_logit_penalty": status.get("yield_null_logit_penalty"),
        "decode": {k: decode.get(k) for k in DECODE_KEYS if k in decode},
        "latency": {"frame_ms_p99": status.get("frame_ms_p99"), "input_lag_ms_p99": status.get("input_lag_ms_p99")},
        "talker_alive": all(talker.get("alive") or [False]) if talker else None,
        "recording": {k: recording.get(k) for k in ("enabled", "ok", "free_gb", "minimum_free_gb") if k in recording},
        "errors": {"refused": status.get("refused"), "closed_with_error": status.get("closed_with_error")},
    })
    return entry


async def worker_status(worker):
    from auth_gateway import http_get
    if not worker.status_url:
        return None
    try:
        status, body = await asyncio.wait_for(http_get(worker.status_url), 2)
        return json.loads(body) if status == 200 else None
    except (asyncio.TimeoutError, OSError, ValueError):
        return None


async def view(api):
    gateway = api.gateway
    workers = list(getattr(gateway, "workers", ()) or ())
    age = getattr(gateway, "status_max_age", 15)
    statuses = await asyncio.gather(*(worker_status(w) for w in workers))
    voice = [voice_entry(w, s, age) for w, s in zip(workers, statuses)]
    lines = sorted({v["line"] for v in voice})
    captions = getattr(gateway, "caption_asr", None)
    caption_state = None
    if captions is not None:
        try:
            caption_state = bool(await asyncio.wait_for(captions.available(), 3))
        except (asyncio.TimeoutError, OSError):
            caption_state = False
    hosted = getattr(gateway, "hosted", None)
    agent = {"enabled": bool(hosted and hosted.enabled)}
    if agent["enabled"]:
        try:
            model = await asyncio.wait_for(hosted.model(), 5)
            agent["model"] = {"current": model.get("current"), "effective": model.get("effective"),
                              "profiles": [{k: p.get(k) for k in ("id", "label", "model", "provider_url", "configured",
                                                                  "current")} for p in model.get("profiles") or []]}
        except Exception:   # the supervisor is down or older: the page says so, the rest still shows
            agent["model"] = {"error": "unavailable"}
    prompts = None
    defaults = getattr(gateway, "prompt_defaults", None)
    if defaults is not None:
        try:
            body = defaults.view(workers)
            def entry(item):
                text = item.get("text") or "\n\n".join(x for x in (item.get("prefix"), item.get("suffix")) if x)
                return {"sha256": item.get("sha256"), "source": item.get("source"), "length": len(text)}
            prompts = {key: entry(body[key]) if body.get(key) else None for key in ("qa", "delegation", "agent")}
            prompts["unavailable"] = body.get("unavailable") or []
        except Exception:
            prompts = None
    return {"ok": True, "generated": time.time(), "voice": voice,
            "routing": {"lines": lines, "default": "standard" if "standard" in lines else (lines[0] if lines else None)},
            "captions": {"available": caption_state}, "agent": agent, "prompts": prompts}
