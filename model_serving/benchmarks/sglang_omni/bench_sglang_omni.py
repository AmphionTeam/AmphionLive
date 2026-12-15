# SPDX-License-Identifier: Apache-2.0
"""Standalone SGLang-Omni serving parity and real-time latency test harness for AmphionLive-1.0 (not the official evaluation suite)."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import logging
import math
import os
import re
import statistics
import subprocess
import sys
import time
import urllib.request
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

import numpy as np
import soundfile
import torch
import torchaudio
import websockets
from pydantic import JsonValue

from duplex.client import PACKET_MS, SAMPLE_RATE, run_session
from duplex.profiles import PROFILES, ProfileName
from duplex.serving import score_session
from duplex.v10_dataset import Sample as V10Sample
from duplex.v10_dataset import discover_samples as discover_v10_samples
from duplex.v15_audio import reconstruct_output
from duplex.v15_dataset import Sample as V15Sample
from duplex.v15_dataset import discover_samples as discover_v15_samples
from metrics.playback_continuity import (
    compute_max_playback_underrun_s,
    summarize_playback_continuity,
)

logger = logging.getLogger(__name__)

DatasetVersion = Literal["v1.0", "v1.5"]
BenchProtocol = Literal["amphion_ws", "realtime"]
AsrBackend = Literal["parakeet", "whisper"]
AudioClockMode = Literal["frame", "wall"]
FrameTimelineEvent = tuple[Literal["audio", "yield"], int, np.ndarray | None]
WallTimelineEvent = tuple[Literal["audio", "yield"], float, np.ndarray | None]

FRAME_DURATION_MS = PACKET_MS
FRAME_DURATION_SECONDS = FRAME_DURATION_MS / 1000.0
INPUT_SAMPLE_RATE_HZ = SAMPLE_RATE
OUTPUT_SAMPLE_RATE_HZ = PROFILES["amphionlive-v1"].output_sample_rate
FDB_OUTPUT_SAMPLE_RATE_HZ = 24000
DEFAULT_SPEECH_DELAY_FRAMES = 1
FRAME_INPUT_SAMPLES = INPUT_SAMPLE_RATE_HZ * FRAME_DURATION_MS // 1000
FRAME_OUTPUT_SAMPLES = OUTPUT_SAMPLE_RATE_HZ * FRAME_DURATION_MS // 1000
UTMOS_SAMPLE_RATE_HZ = 16000
UTMOS_PCM16_SCALE = 32768.0
UTMOS_MIN_SPEECH_RMS = 0.005
UTMOS_MIN_SAMPLES = 8000
TURN_DURATION_THRESHOLD_SECONDS = 1.0
TURN_WORD_COUNT_THRESHOLD = 3
RESULT_LINE_PATTERN = re.compile(
    r"^\s*([A-Za-z][A-Za-z ()\-]*?)\s*(?:- Mean)?\s*:\s*([-+0-9.eE]+|nan)"
)

STRATIFIED_SMOKE_PLAN: tuple[tuple[DatasetVersion, str, str, int], ...] = (
    ("v1.0", "candor_turn_taking", "turn_taking", 8),
    ("v1.0", "candor_pause_handling", "pause_handling", 4),
    ("v1.0", "synthetic_pause_handling", "pause_handling", 4),
    ("v1.0", "synthetic_user_interruption", "user_interruption", 4),
    ("v1.5", "user_interruption", "user_interruption", 4),
    ("v1.0", "icc_backchannel", "backchannel_overlap", 2),
    ("v1.5", "user_backchannel", "backchannel_overlap", 2),
    ("v1.5", "talking_to_other", "backchannel_overlap", 2),
    ("v1.5", "background_speech", "backchannel_overlap", 2),
)

V10_OFFICIAL_SCRIPTS: dict[str, str] = {
    "candor_pause_handling": "eval_pause_handling.py",
    "synthetic_pause_handling": "eval_pause_handling.py",
    "icc_backchannel": "eval_backchannel.py",
    "candor_turn_taking": "eval_smooth_turn_taking.py",
    "synthetic_user_interruption": "eval_user_interruption.py",
}

V15_SUBSET_NAMES: tuple[str, ...] = (
    "user_interruption",
    "user_backchannel",
    "talking_to_other",
    "background_speech",
)

PARAKEET_WORKER_SCRIPT = """
import json
import sys
import tempfile
from pathlib import Path

import nemo.collections.asr as nemo_asr
import soundfile
import torch
from omegaconf import open_dict

manifest_file = Path(sys.argv[1])
model_file = sys.argv[2]
device_name = sys.argv[3]
batch_size = int(sys.argv[4])
jobs = json.loads(manifest_file.read_text(encoding="utf-8"))
if not jobs:
    sys.exit(0)
else:
    pass
torch_device = torch.device(device_name)
if torch_device.type == "cuda":
    torch.cuda.set_device(torch_device)
else:
    pass
asr_model = nemo_asr.models.ASRModel.restore_from(model_file, map_location=torch_device)
with open_dict(asr_model.cfg.decoding):
    asr_model.cfg.decoding.greedy.use_cuda_graph_decoder = False
asr_model.eval()
with tempfile.TemporaryDirectory() as scratch_dir:
    audio_paths = []
    offsets_seconds = []
    for job_index, job in enumerate(jobs):
        wav_path = Path(job["wav_path"])
        offset_seconds = float(job["offset_seconds"])
        audio_samples, sample_rate_hz = soundfile.read(str(wav_path), dtype="float32")
        if audio_samples.ndim > 1:
            audio_samples = audio_samples.mean(axis=1)
        else:
            pass
        start_sample = int(offset_seconds * sample_rate_hz)
        cropped_samples = audio_samples[start_sample:]
        if cropped_samples.size < 160:
            cropped_samples = audio_samples[:0]
        else:
            pass
        cropped_path = Path(scratch_dir) / f"job_{job_index}.wav"
        if cropped_samples.size == 0:
            Path(job["json_path"]).write_text(
                json.dumps({"text": "", "chunks": []}, indent=2) + "\\n",
                encoding="utf-8",
            )
            continue
        else:
            soundfile.write(str(cropped_path), cropped_samples, sample_rate_hz)
            audio_paths.append((job, str(cropped_path), offset_seconds))
            offsets_seconds.append(offset_seconds)
    if audio_paths:
        hypotheses = asr_model.transcribe(
            [entry[1] for entry in audio_paths],
            batch_size=batch_size,
            timestamps=True,
            verbose=False,
        )
        for (job, _, offset_seconds), hypothesis in zip(audio_paths, hypotheses):
            chunks = [
                {
                    "text": word_entry["word"],
                    "timestamp": [
                        round(float(word_entry["start"]) + offset_seconds, 4),
                        round(float(word_entry["end"]) + offset_seconds, 4),
                    ],
                }
                for word_entry in hypothesis.timestamp["word"]
            ]
            document = {
                "text": " ".join(chunk["text"] for chunk in chunks),
                "chunks": chunks,
            }
            target_path = Path(job["json_path"])
            target_path.unlink(missing_ok=True)
            target_path.write_text(
                json.dumps(document, indent=2) + "\\n", encoding="utf-8"
            )
    else:
        pass
"""


@dataclass(kw_only=True)
class ManifestEntry:
    sample_id: str
    dataset: DatasetVersion
    subset: str
    category: str
    input_wav: str
    clean_input_wav: str | None
    annotation_path: str | None
    duration_seconds: float
    event_span_seconds: list[float] | None


@dataclass(kw_only=True)
class SessionResult:
    sample_id: str
    dataset: DatasetVersion
    subset: str
    category: str
    variant: Literal["input", "clean_input"]
    protocol: BenchProtocol
    record_id: str
    status: Literal["ok", "error"]
    error: str | None
    duration_seconds: float
    unit_count: int
    unit_miss_count: int
    unit_lag_seconds: list[float] = field(default_factory=list)
    frame_ms_p50_samples: list[float] = field(default_factory=list)
    frame_ms_p95_samples: list[float] = field(default_factory=list)
    first_audio_latency_seconds: float | None
    turn_end_to_first_audio_seconds: float | None
    audio_real_time_factor: float | None
    max_playback_underrun_seconds: float | None
    barge_in_to_yield_ms: float | None
    reply_count: int
    reply_texts: list[str] = field(default_factory=list)
    yield_frames: list[int] = field(default_factory=list)
    generated_audio_seconds: float = 0.0
    generated_audio_patches: int = 0
    reply_wall_seconds: float = 0.0
    output_wav_path: str | None
    frames_jsonl_path: str | None


def compute_quantiles(values: list[float]) -> dict[str, JsonValue]:
    if not values:
        return {
            "count": 0,
            "mean": None,
            "p50": None,
            "p90": None,
            "p95": None,
            "p99": None,
            "max": None,
        }
    else:
        return {
            "count": len(values),
            "mean": round(float(statistics.fmean(values)), 6),
            "p50": round(float(np.percentile(values, 50)), 6),
            "p90": round(float(np.percentile(values, 90)), 6),
            "p95": round(float(np.percentile(values, 95)), 6),
            "p99": round(float(np.percentile(values, 99)), 6),
            "max": round(float(max(values)), 6),
        }


def build_manifest(
    v10_root: Path,
    v15_root: Path,
    *,
    full_suite: bool = False,
) -> list[ManifestEntry]:
    v10_samples = [
        sample for sample in discover_v10_samples(v10_root) if not sample.errors
    ]
    v15_samples = [
        sample for sample in discover_v15_samples(v15_root) if not sample.errors
    ]
    v10_by_subset: dict[str, list[V10Sample]] = {}
    for sample in v10_samples:
        v10_by_subset.setdefault(sample.subset, []).append(sample)
    v15_by_subset: dict[str, list[V15Sample]] = {}
    for sample in v15_samples:
        v15_by_subset.setdefault(sample.subset, []).append(sample)

    entries: list[ManifestEntry] = []
    for (
        dataset_version,
        subset_name,
        category_name,
        target_count,
    ) in STRATIFIED_SMOKE_PLAN:
        if dataset_version == "v1.0":
            pool = v10_by_subset.get(subset_name, [])
            selected = pool if full_suite else pool[:target_count]
            if not full_suite and len(selected) < target_count:
                raise ValueError(
                    f"Subset v1.0/{subset_name} has only {len(selected)} valid samples, "
                    f"need {target_count}"
                )
            else:
                pass
            for v10_sample in selected:
                duration_value = v10_sample.audio.get("duration_s")
                assert isinstance(duration_value, (int, float))
                event_span = v10_sample.events[0] if v10_sample.events else None
                entries.append(
                    ManifestEntry(
                        sample_id=f"v1.0/{v10_sample.id}",
                        dataset="v1.0",
                        subset=subset_name,
                        category=category_name,
                        input_wav=v10_sample.paths["input"],
                        clean_input_wav=None,
                        annotation_path=v10_sample.paths.get("annotation"),
                        duration_seconds=round(float(duration_value), 4),
                        event_span_seconds=event_span,
                    )
                )
        else:
            pool_v15 = v15_by_subset.get(subset_name, [])
            selected_v15 = pool_v15 if full_suite else pool_v15[:target_count]
            if not full_suite and len(selected_v15) < target_count:
                raise ValueError(
                    f"Subset v1.5/{subset_name} has only {len(selected_v15)} valid samples, "
                    f"need {target_count}"
                )
            else:
                pass
            for v15_sample in selected_v15:
                input_audio_meta = v15_sample.audio.get("input", {})
                duration_v15 = input_audio_meta.get("duration_s")
                assert isinstance(duration_v15, (int, float))
                entries.append(
                    ManifestEntry(
                        sample_id=f"v1.5/{v15_sample.id}",
                        dataset="v1.5",
                        subset=subset_name,
                        category=category_name,
                        input_wav=v15_sample.paths["input"],
                        clean_input_wav=v15_sample.paths.get("clean_input"),
                        annotation_path=v15_sample.paths.get("metadata"),
                        duration_seconds=round(float(duration_v15), 4),
                        event_span_seconds=v15_sample.event_span_s,
                    )
                )
    return entries


def load_manifest_entries(manifest_path: Path) -> list[ManifestEntry]:
    raw_document: object = json.loads(manifest_path.read_text(encoding="utf-8"))
    if not isinstance(raw_document, dict):
        raise ValueError(f"Manifest must be a JSON object: {manifest_path}")
    else:
        pass
    raw_entries = raw_document.get("samples")
    if not isinstance(raw_entries, list):
        raise ValueError(f"Manifest missing samples list: {manifest_path}")
    else:
        pass
    entries: list[ManifestEntry] = []
    for raw_entry in raw_entries:
        if not isinstance(raw_entry, dict):
            raise ValueError("Manifest entry must be a JSON object")
        else:
            pass
        dataset_value = raw_entry.get("dataset")
        if dataset_value not in ("v1.0", "v1.5"):
            raise ValueError(f"Invalid dataset version: {dataset_value}")
        else:
            pass
        raw_span = raw_entry.get("event_span_seconds")
        event_span: list[float] | None
        if isinstance(raw_span, list) and len(raw_span) == 2:
            event_span = [float(raw_span[0]), float(raw_span[1])]
        else:
            event_span = None
        clean_path = raw_entry.get("clean_input_wav")
        annotation_value = raw_entry.get("annotation_path")
        entries.append(
            ManifestEntry(
                sample_id=str(raw_entry["sample_id"]),
                dataset=dataset_value,
                subset=str(raw_entry["subset"]),
                category=str(raw_entry["category"]),
                input_wav=str(raw_entry["input_wav"]),
                clean_input_wav=(
                    str(clean_path) if isinstance(clean_path, str) else None
                ),
                annotation_path=(
                    str(annotation_value) if isinstance(annotation_value, str) else None
                ),
                duration_seconds=float(raw_entry["duration_seconds"]),
                event_span_seconds=event_span,
            )
        )
    return entries


def read_pcm16_16khz(wav_path: Path) -> tuple[bytes, float]:
    waveform, sample_rate_hz = soundfile.read(str(wav_path), dtype="float32")
    if waveform.ndim > 1:
        waveform = waveform.mean(axis=1)
    else:
        pass
    if sample_rate_hz != INPUT_SAMPLE_RATE_HZ:
        tensor_wave = torch.from_numpy(np.ascontiguousarray(waveform)).unsqueeze(0)
        resampled = torchaudio.functional.resample(
            tensor_wave, sample_rate_hz, INPUT_SAMPLE_RATE_HZ
        )
        waveform = resampled.squeeze(0).numpy()
    else:
        pass
    clipped = np.clip(waveform, -1.0, 1.0)
    pcm16_array = (clipped * 32767.0).astype("<i2")
    duration_seconds = len(pcm16_array) / float(INPUT_SAMPLE_RATE_HZ)
    return pcm16_array.tobytes(), duration_seconds


def make_record_identifier(sample_id: str, variant: str, suffix_index: int) -> str:
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    digest = hashlib.sha256(
        f"{sample_id}:{variant}:{suffix_index}:{time.time_ns()}".encode("utf-8")
    ).hexdigest()[:8]
    return f"{timestamp}_qa-{digest}"


def stage_sample_inputs(
    entry: ManifestEntry,
    dataset_root: Path,
    staged_sample_dir: Path,
) -> None:
    source_sample_dir = (dataset_root / entry.input_wav).parent
    staged_sample_dir.mkdir(parents=True, exist_ok=True)
    for source_file in sorted(source_sample_dir.iterdir()):
        if not source_file.is_file():
            continue
        else:
            pass
        if source_file.name in (
            "output.wav",
            "output.json",
            "clean_output.wav",
            "clean_output.json",
        ):
            continue
        else:
            pass
        target_link = staged_sample_dir / source_file.name
        if target_link.exists() or target_link.is_symlink():
            target_link.unlink()
        else:
            pass
        os.symlink(str(source_file.resolve()), str(target_link))


def match_output_duration_24k(
    waveform: np.ndarray,
    input_samples_16k: int,
) -> np.ndarray:
    wave = np.asarray(waveform, dtype=np.float32).reshape(-1)
    target_samples = max(
        1,
        round(input_samples_16k * FDB_OUTPUT_SAMPLE_RATE_HZ / INPUT_SAMPLE_RATE_HZ),
    )
    if wave.size >= target_samples:
        return np.ascontiguousarray(wave[:target_samples], dtype=np.float32)
    else:
        return np.ascontiguousarray(
            np.pad(wave, (0, target_samples - wave.size)),
            dtype=np.float32,
        )


def resample_to_fdb_24k(
    waveform: np.ndarray,
    source_sample_rate_hz: int,
    input_samples_16k: int,
) -> np.ndarray:
    wave = np.ascontiguousarray(np.asarray(waveform, dtype=np.float32).reshape(-1))
    if wave.size > 0 and source_sample_rate_hz != FDB_OUTPUT_SAMPLE_RATE_HZ:
        tensor_wave = torch.from_numpy(wave).unsqueeze(0)
        resampled = torchaudio.functional.resample(
            tensor_wave, source_sample_rate_hz, FDB_OUTPUT_SAMPLE_RATE_HZ
        )
        wave = resampled.squeeze(0).numpy()
    else:
        pass
    clipped = np.clip(wave, -1.0, 1.0)
    return match_output_duration_24k(clipped, input_samples_16k)


def render_frame_clock_audio_24k(
    timeline_events: list[FrameTimelineEvent],
    input_samples_16k: int,
) -> np.ndarray:
    target_48k_samples = max(
        1,
        round(input_samples_16k * OUTPUT_SAMPLE_RATE_HZ / INPUT_SAMPLE_RATE_HZ),
    )
    rendered_48k = np.zeros(
        target_48k_samples + OUTPUT_SAMPLE_RATE_HZ * 30,
        dtype=np.float32,
    )
    cursor = 0
    end = 0
    for event_kind, frame_index, pcm_samples in timeline_events:
        if event_kind == "yield":
            stop_sample = max(0, frame_index * FRAME_OUTPUT_SAMPLES)
            if stop_sample < end:
                rendered_48k[stop_sample:end] = 0.0
            else:
                pass
            cursor = min(end, stop_sample)
            end = cursor
        elif pcm_samples is not None and pcm_samples.size > 0:
            start_sample = max(cursor, max(0, frame_index) * FRAME_OUTPUT_SAMPLES)
            needed_length = start_sample + int(pcm_samples.size)
            if needed_length > rendered_48k.size:
                grow_samples = (
                    needed_length - rendered_48k.size + OUTPUT_SAMPLE_RATE_HZ * 5
                )
                rendered_48k = np.pad(rendered_48k, (0, grow_samples))
            else:
                pass
            rendered_48k[start_sample:needed_length] = pcm_samples
            cursor = needed_length
            end = cursor
        else:
            pass
    trimmed_48k = rendered_48k[: max(end, target_48k_samples)]
    return resample_to_fdb_24k(trimmed_48k, OUTPUT_SAMPLE_RATE_HZ, input_samples_16k)


def render_wall_clock_audio_24k(
    wall_events: list[WallTimelineEvent],
    session_clock_start: float,
    input_samples_16k: int,
) -> np.ndarray:
    target_48k_samples = max(
        1,
        round(input_samples_16k * OUTPUT_SAMPLE_RATE_HZ / INPUT_SAMPLE_RATE_HZ),
    )
    rendered_48k = np.zeros(
        target_48k_samples + OUTPUT_SAMPLE_RATE_HZ * 30,
        dtype=np.float32,
    )
    cursor = 0
    end = 0
    for event_kind, event_time_seconds, pcm_samples in wall_events:
        relative_seconds = max(0.0, event_time_seconds - session_clock_start)
        desired_sample = int(round(relative_seconds * OUTPUT_SAMPLE_RATE_HZ))
        if event_kind == "yield":
            if desired_sample < end:
                rendered_48k[desired_sample:end] = 0.0
            else:
                pass
            cursor = min(end, desired_sample)
            end = cursor
        elif pcm_samples is not None and pcm_samples.size > 0:
            start_sample = max(cursor, desired_sample)
            needed_length = start_sample + int(pcm_samples.size)
            if needed_length > rendered_48k.size:
                grow_samples = (
                    needed_length - rendered_48k.size + OUTPUT_SAMPLE_RATE_HZ * 5
                )
                rendered_48k = np.pad(rendered_48k, (0, grow_samples))
            else:
                pass
            rendered_48k[start_sample:needed_length] = pcm_samples
            cursor = needed_length
            end = cursor
        else:
            pass
    trimmed_48k = rendered_48k[: max(end, target_48k_samples)]
    return resample_to_fdb_24k(trimmed_48k, OUTPUT_SAMPLE_RATE_HZ, input_samples_16k)


async def run_amphion_ws_sample(
    url: str,
    entry: ManifestEntry,
    wav_path: Path,
    output_wav_path: Path,
    *,
    variant: Literal["input", "clean_input"],
    voice_name: str,
    tail_seconds: float,
    record_dir: Path | None,
    suffix_index: int,
    audio_clock: AudioClockMode = "frame",
    speech_delay_frames: int = DEFAULT_SPEECH_DELAY_FRAMES,
) -> SessionResult:
    pcm16_bytes, duration_seconds = read_pcm16_16khz(wav_path)
    total_input_samples = len(pcm16_bytes) // 2
    unit_count = math.ceil(total_input_samples / FRAME_INPUT_SAMPLES)
    record_id = make_record_identifier(entry.sample_id, variant, suffix_index)

    unit_lag_seconds: list[float] = []
    frame_ms_p50_samples: list[float] = []
    frame_ms_p95_samples: list[float] = []
    reply_texts: list[str] = []
    yield_frames: list[int] = []
    patch_chunks: list[tuple[float, np.ndarray]] = []
    timeline_events: list[FrameTimelineEvent] = []
    wall_events: list[WallTimelineEvent] = []
    active_reply_patch_frame: int | None = None
    last_reply_patch_frame: int | None = None
    active_reply_yielded = False
    reply_started_seconds: list[float] = []
    reply_done_seconds: list[float] = []
    first_audio_arrival_seconds: float | None = None
    active_reply_start_seconds: float | None = None
    active_reply_first_audio_seconds: float | None = None
    active_reply_chunks: list[tuple[float, float]] = []
    reply_audio_rtfs: list[float] = []
    reply_underruns: list[float | None] = []
    reply_ttfa_seconds: list[float] = []
    total_generated_audio_seconds = 0.0
    total_reply_wall_seconds = 0.0
    error_message: str | None = None
    session_clock_start = 0.0
    send_finished = asyncio.Event()

    def finalize_active_reply(end_time_seconds: float) -> None:
        nonlocal active_reply_start_seconds, active_reply_first_audio_seconds
        nonlocal active_reply_chunks, total_generated_audio_seconds, total_reply_wall_seconds
        if active_reply_chunks:
            arrivals = [chunk[0] for chunk in active_reply_chunks]
            durations = [chunk[1] for chunk in active_reply_chunks]
            reply_underruns.append(compute_max_playback_underrun_s(arrivals, durations))
            total_audio_seconds = sum(durations)
            total_generated_audio_seconds += total_audio_seconds
            if active_reply_first_audio_seconds is not None and total_audio_seconds > 0:
                wall_span = max(
                    0.0, end_time_seconds - active_reply_first_audio_seconds
                )
                total_reply_wall_seconds += wall_span
                reply_audio_rtfs.append(wall_span / total_audio_seconds)
            else:
                pass
        else:
            pass
        active_reply_start_seconds = None
        active_reply_first_audio_seconds = None
        active_reply_chunks = []

    try:
        async with websockets.connect(
            url, max_size=8 * 1024 * 1024, open_timeout=30
        ) as socket:
            await socket.send(
                json.dumps(
                    {
                        "type": "session.start",
                        "mode": "qa",
                        "delegation_asr": False,
                        "memories": [],
                        "voice": voice_name,
                        "record_id": record_id,
                    }
                )
            )
            ready_raw = await asyncio.wait_for(socket.recv(), timeout=30.0)
            ready_event: object = json.loads(ready_raw)
            if (
                not isinstance(ready_event, dict)
                or ready_event.get("type") != "session.ready"
            ):
                raise RuntimeError(f"Expected session.ready, got {ready_event}")
            else:
                pass

            async def receive_loop() -> None:
                nonlocal first_audio_arrival_seconds, active_reply_start_seconds
                nonlocal active_reply_first_audio_seconds, error_message
                nonlocal active_reply_patch_frame, last_reply_patch_frame
                nonlocal active_reply_yielded
                try:
                    async for raw_message in socket:
                        now_seconds = time.perf_counter()
                        if isinstance(raw_message, bytes):
                            samples_i16 = np.frombuffer(raw_message, dtype="<i2")
                            samples_f32 = samples_i16.astype(np.float32) / 32768.0
                            patch_duration = len(samples_f32) / float(
                                OUTPUT_SAMPLE_RATE_HZ
                            )
                            patch_chunks.append((now_seconds, samples_f32))
                            if first_audio_arrival_seconds is None:
                                first_audio_arrival_seconds = now_seconds
                            else:
                                pass
                            if active_reply_first_audio_seconds is None:
                                active_reply_first_audio_seconds = now_seconds
                                if active_reply_start_seconds is not None:
                                    reply_ttfa_seconds.append(
                                        max(
                                            0.0,
                                            now_seconds - active_reply_start_seconds,
                                        )
                                    )
                                else:
                                    pass
                            else:
                                pass
                            active_reply_chunks.append((now_seconds, patch_duration))
                            if not active_reply_yielded:
                                patch_frames = max(
                                    1,
                                    int(
                                        round(
                                            len(samples_f32)
                                            / float(FRAME_OUTPUT_SAMPLES)
                                        )
                                    ),
                                )
                                if active_reply_patch_frame is not None:
                                    patch_frame_index = active_reply_patch_frame
                                    active_reply_patch_frame += patch_frames
                                    last_reply_patch_frame = active_reply_patch_frame
                                elif last_reply_patch_frame is not None:
                                    patch_frame_index = last_reply_patch_frame
                                    last_reply_patch_frame += patch_frames
                                else:
                                    patch_frame_index = max(
                                        0,
                                        int(
                                            round(
                                                (now_seconds - session_clock_start)
                                                / FRAME_DURATION_SECONDS
                                            )
                                        ),
                                    )
                                timeline_events.append(
                                    ("audio", patch_frame_index, samples_f32)
                                )
                                wall_events.append(("audio", now_seconds, samples_f32))
                            else:
                                pass
                        else:
                            event_payload: object = json.loads(raw_message)
                            if not isinstance(event_payload, dict):
                                continue
                            else:
                                pass
                            event_type = event_payload.get("type")
                            if event_type == "reply.started":
                                if active_reply_chunks:
                                    finalize_active_reply(now_seconds)
                                else:
                                    pass
                                active_reply_start_seconds = now_seconds
                                active_reply_first_audio_seconds = None
                                reply_started_seconds.append(now_seconds)
                                started_frame_value = event_payload.get("frame")
                                if isinstance(started_frame_value, int):
                                    started_frame_index = started_frame_value
                                else:
                                    started_frame_index = max(
                                        0,
                                        int(
                                            round(
                                                (now_seconds - session_clock_start)
                                                / FRAME_DURATION_SECONDS
                                            )
                                        ),
                                    )
                                active_reply_patch_frame = (
                                    started_frame_index + speech_delay_frames
                                )
                                last_reply_patch_frame = active_reply_patch_frame
                                active_reply_yielded = False
                            elif event_type in ("reply.done", "reply.end"):
                                text_value = event_payload.get("text")
                                if isinstance(text_value, str) and text_value.strip():
                                    reply_texts.append(text_value.strip())
                                else:
                                    pass
                                reply_done_seconds.append(now_seconds)
                                active_reply_patch_frame = None
                                if event_payload.get("reason") == "yield":
                                    active_reply_yielded = True
                                    last_reply_patch_frame = None
                                else:
                                    active_reply_yielded = False
                                finalize_active_reply(now_seconds)
                            elif event_type == "yield":
                                frame_value = event_payload.get("frame")
                                if isinstance(frame_value, int):
                                    yield_frames.append(frame_value)
                                    yield_frame_index = frame_value
                                else:
                                    yield_frame_index = max(
                                        0,
                                        int(
                                            round(
                                                (now_seconds - session_clock_start)
                                                / FRAME_DURATION_SECONDS
                                            )
                                        ),
                                    )
                                timeline_events.append(
                                    ("yield", yield_frame_index, None)
                                )
                                wall_events.append(("yield", now_seconds, None))
                                active_reply_patch_frame = None
                                last_reply_patch_frame = None
                                active_reply_yielded = True
                                finalize_active_reply(now_seconds)
                            elif event_type == "stats":
                                p50_value = event_payload.get("frame_ms_p50")
                                p95_value = event_payload.get("frame_ms_p95")
                                lag_value = event_payload.get("input_lag_ms_p50")
                                if isinstance(p50_value, (int, float)):
                                    frame_ms_p50_samples.append(float(p50_value))
                                else:
                                    pass
                                if isinstance(p95_value, (int, float)):
                                    frame_ms_p95_samples.append(float(p95_value))
                                else:
                                    pass
                                if isinstance(lag_value, (int, float)):
                                    unit_lag_seconds.append(float(lag_value) / 1000.0)
                                else:
                                    pass
                            elif event_type == "error":
                                message_value = event_payload.get("message")
                                error_message = str(message_value)
                                return
                            else:
                                pass
                except websockets.ConnectionClosed:
                    return

            receiver_task = asyncio.create_task(receive_loop())
            session_clock_start = time.perf_counter()
            frame_bytes_size = FRAME_INPUT_SAMPLES * 2
            silence_frame = bytes(frame_bytes_size)
            for frame_index in range(unit_count):
                start_byte = frame_index * frame_bytes_size
                chunk_bytes = pcm16_bytes[start_byte : start_byte + frame_bytes_size]
                if len(chunk_bytes) < frame_bytes_size:
                    chunk_bytes = chunk_bytes + bytes(
                        frame_bytes_size - len(chunk_bytes)
                    )
                else:
                    pass
                target_send_time = (
                    session_clock_start + frame_index * FRAME_DURATION_SECONDS
                )
                delay_seconds = target_send_time - time.perf_counter()
                if delay_seconds > 0.0:
                    await asyncio.sleep(delay_seconds)
                else:
                    pass
                send_started = time.perf_counter()
                await socket.send(chunk_bytes)
                send_lag = max(0.0, send_started - target_send_time)
                unit_lag_seconds.append(send_lag)

            tail_frames = max(0, int(round(tail_seconds / FRAME_DURATION_SECONDS)))
            for tail_index in range(tail_frames):
                target_tail_time = (
                    session_clock_start
                    + (unit_count + tail_index) * FRAME_DURATION_SECONDS
                )
                delay_tail = target_tail_time - time.perf_counter()
                if delay_tail > 0.0:
                    await asyncio.sleep(delay_tail)
                else:
                    pass
                await socket.send(silence_frame)

            send_finished.set()
            await socket.close()
            try:
                await asyncio.wait_for(receiver_task, timeout=5.0)
            except asyncio.TimeoutError:
                receiver_task.cancel()
    except (
        OSError,
        RuntimeError,
        websockets.WebSocketException,
        asyncio.TimeoutError,
    ) as exc:
        error_message = str(exc)

    if active_reply_chunks:
        finalize_active_reply(time.perf_counter())
    else:
        pass

    if audio_clock == "frame":
        rendered_audio_24k = render_frame_clock_audio_24k(
            timeline_events, total_input_samples
        )
    else:
        rendered_audio_24k = render_wall_clock_audio_24k(
            wall_events, session_clock_start, total_input_samples
        )
    output_wav_path.parent.mkdir(parents=True, exist_ok=True)
    soundfile.write(
        str(output_wav_path),
        rendered_audio_24k,
        FDB_OUTPUT_SAMPLE_RATE_HZ,
        subtype="PCM_16",
    )

    frames_jsonl_path: str | None = None
    if record_dir is not None:
        candidate_frames = record_dir / record_id / "frames.jsonl"
        for _ in range(25):
            if candidate_frames.is_file():
                frames_jsonl_path = str(candidate_frames)
                break
            else:
                await asyncio.sleep(0.1)
    else:
        pass

    turn_end_ttfa: float | None = None
    if entry.event_span_seconds is not None and patch_chunks:
        event_end_seconds = entry.event_span_seconds[1]
        for arrival_seconds, _ in patch_chunks:
            relative_arrival = arrival_seconds - session_clock_start
            if relative_arrival >= event_end_seconds:
                turn_end_ttfa = round(relative_arrival - event_end_seconds, 4)
                break
            else:
                pass
    else:
        pass

    barge_in_yield_ms: float | None = None
    if entry.event_span_seconds is not None and yield_frames:
        event_start_seconds = entry.event_span_seconds[0]
        for yield_frame in yield_frames:
            yield_time_seconds = yield_frame * FRAME_DURATION_SECONDS
            if yield_time_seconds >= event_start_seconds:
                barge_in_yield_ms = round(
                    (yield_time_seconds - event_start_seconds) * 1000.0, 2
                )
                break
            else:
                pass
    else:
        pass

    valid_underruns = [value for value in reply_underruns if value is not None]
    unit_miss_count = sum(1 for lag in unit_lag_seconds if lag > FRAME_DURATION_SECONDS)
    return SessionResult(
        sample_id=entry.sample_id,
        dataset=entry.dataset,
        subset=entry.subset,
        category=entry.category,
        variant=variant,
        protocol="amphion_ws",
        record_id=record_id,
        status="error" if error_message is not None else "ok",
        error=error_message,
        duration_seconds=round(duration_seconds, 4),
        unit_count=unit_count,
        unit_miss_count=unit_miss_count,
        unit_lag_seconds=[round(lag, 6) for lag in unit_lag_seconds],
        frame_ms_p50_samples=frame_ms_p50_samples,
        frame_ms_p95_samples=frame_ms_p95_samples,
        first_audio_latency_seconds=(
            round(float(statistics.fmean(reply_ttfa_seconds)), 4)
            if reply_ttfa_seconds
            else None
        ),
        turn_end_to_first_audio_seconds=turn_end_ttfa,
        audio_real_time_factor=(
            round(float(statistics.fmean(reply_audio_rtfs)), 4)
            if reply_audio_rtfs
            else None
        ),
        max_playback_underrun_seconds=(
            round(float(max(valid_underruns)), 4) if valid_underruns else None
        ),
        barge_in_to_yield_ms=barge_in_yield_ms,
        reply_count=max(len(reply_started_seconds), len(reply_done_seconds)),
        reply_texts=reply_texts,
        yield_frames=yield_frames,
        generated_audio_seconds=round(total_generated_audio_seconds, 4),
        generated_audio_patches=len(patch_chunks),
        reply_wall_seconds=round(total_reply_wall_seconds, 4),
        output_wav_path=str(output_wav_path),
        frames_jsonl_path=frames_jsonl_path,
    )


async def run_realtime_sample(
    url: str,
    entry: ManifestEntry,
    wav_path: Path,
    output_wav_path: Path,
    trace_dir: Path,
    *,
    variant: Literal["input", "clean_input"],
    profile: ProfileName,
) -> SessionResult:
    pcm16_bytes, duration_seconds = read_pcm16_16khz(wav_path)
    unit_count = math.ceil((len(pcm16_bytes) // 2) / FRAME_INPUT_SAMPLES)
    record_id = make_record_identifier(entry.sample_id, variant, 0)
    variant_dir = trace_dir / record_id
    variant_dir.mkdir(parents=True, exist_ok=True)
    (variant_dir / "input.pcm").write_bytes(pcm16_bytes)
    trace_path = variant_dir / "continuous.jsonl"

    error_message: str | None = None
    try:
        await run_session(
            url,
            pcm16_bytes,
            trace_path=trace_path,
            timeout_s=max(90.0, duration_seconds + 45.0),
            profile=profile,
        )
    except (OSError, RuntimeError, ValueError, websockets.WebSocketException) as exc:
        error_message = str(exc)

    unit_lag_seconds: list[float] = []
    first_audio_latency: float | None = None
    max_underrun: float | None = None
    audio_rtf: float | None = None
    reply_count = 0
    reply_texts: list[str] = []
    if error_message is None and trace_path.is_file():
        scored = score_session(variant_dir, profile, playback_reserve_s=0.05)
        raw_lags = scored.get("unit_lag_s")
        if isinstance(raw_lags, list):
            unit_lag_seconds = [
                float(value) for value in raw_lags if isinstance(value, (int, float))
            ]
        else:
            pass
        raw_replies = scored.get("replies")
        if isinstance(raw_replies, list):
            reply_count = len(raw_replies)
            ttfa_values: list[float] = []
            underrun_values: list[float] = []
            rtf_values: list[float] = []
            for reply_record in raw_replies:
                if not isinstance(reply_record, dict):
                    continue
                else:
                    pass
                ttfa_val = reply_record.get("first_audio_latency_s")
                underrun_val = reply_record.get("underrun_s")
                rtf_val = reply_record.get("real_time_factor")
                if isinstance(ttfa_val, (int, float)):
                    ttfa_values.append(float(ttfa_val))
                else:
                    pass
                if isinstance(underrun_val, (int, float)):
                    underrun_values.append(float(underrun_val))
                else:
                    pass
                if isinstance(rtf_val, (int, float)):
                    rtf_values.append(float(rtf_val))
                else:
                    pass
            first_audio_latency = (
                round(float(statistics.fmean(ttfa_values)), 4) if ttfa_values else None
            )
            max_underrun = (
                round(float(max(underrun_values)), 4) if underrun_values else None
            )
            audio_rtf = (
                round(float(statistics.fmean(rtf_values)), 4) if rtf_values else None
            )
        else:
            pass
        reconstruct_output(variant_dir, profile=profile)
        rebuilt_wav: Path | None = None
        for candidate_name in ("output-playout.wav", "output-media.wav", "output.wav"):
            candidate_path = variant_dir / candidate_name
            if candidate_path.is_file():
                rebuilt_wav = candidate_path
                break
            else:
                pass
        if rebuilt_wav is not None:
            rebuilt_wave, rebuilt_sr = soundfile.read(str(rebuilt_wav), dtype="float32")
            if rebuilt_wave.ndim > 1:
                rebuilt_wave = rebuilt_wave.mean(axis=1)
            else:
                pass
            rendered_rt_24k = resample_to_fdb_24k(
                rebuilt_wave, int(rebuilt_sr), len(pcm16_bytes) // 2
            )
            output_wav_path.parent.mkdir(parents=True, exist_ok=True)
            soundfile.write(
                str(output_wav_path),
                rendered_rt_24k,
                FDB_OUTPUT_SAMPLE_RATE_HZ,
                subtype="PCM_16",
            )
        else:
            pass
    else:
        pass

    unit_miss_count = sum(1 for lag in unit_lag_seconds if lag > FRAME_DURATION_SECONDS)
    return SessionResult(
        sample_id=entry.sample_id,
        dataset=entry.dataset,
        subset=entry.subset,
        category=entry.category,
        variant=variant,
        protocol="realtime",
        record_id=record_id,
        status="error" if error_message is not None else "ok",
        error=error_message,
        duration_seconds=round(duration_seconds, 4),
        unit_count=unit_count,
        unit_miss_count=unit_miss_count,
        unit_lag_seconds=unit_lag_seconds,
        first_audio_latency_seconds=first_audio_latency,
        turn_end_to_first_audio_seconds=None,
        audio_real_time_factor=audio_rtf,
        max_playback_underrun_seconds=max_underrun,
        barge_in_to_yield_ms=None,
        reply_count=reply_count,
        reply_texts=reply_texts,
        yield_frames=[],
        output_wav_path=str(output_wav_path) if output_wav_path.is_file() else None,
        frames_jsonl_path=str(trace_path) if trace_path.is_file() else None,
    )


def summarize_serving_results(
    results: list[SessionResult],
    concurrency: int,
    gpu_memory_mib: int | None,
    *,
    wall_seconds: float | None = None,
) -> dict[str, JsonValue]:
    all_lags = [lag for result in results for lag in result.unit_lag_seconds]
    all_frame_p50 = [val for result in results for val in result.frame_ms_p50_samples]
    all_frame_p95 = [val for result in results for val in result.frame_ms_p95_samples]
    ttfa_values = [
        result.first_audio_latency_seconds
        for result in results
        if result.first_audio_latency_seconds is not None
    ]
    turn_ttfa_values = [
        result.turn_end_to_first_audio_seconds
        for result in results
        if result.turn_end_to_first_audio_seconds is not None
    ]
    rtf_values = [
        result.audio_real_time_factor
        for result in results
        if result.audio_real_time_factor is not None
    ]
    yield_latencies = [
        result.barge_in_to_yield_ms
        for result in results
        if result.barge_in_to_yield_ms is not None
    ]
    underrun_list = [result.max_playback_underrun_seconds for result in results]
    continuity = summarize_playback_continuity(underrun_list)
    total_units = sum(result.unit_count for result in results)
    total_missed = sum(result.unit_miss_count for result in results)
    ok_count = sum(1 for result in results if result.status == "ok")
    frame_p50_median = (
        float(np.percentile(all_frame_p50, 50)) if all_frame_p50 else None
    )
    thinker_decode_tps_per_session = (
        round(1000.0 / frame_p50_median, 2)
        if frame_p50_median is not None and frame_p50_median > 0.0
        else None
    )
    thinker_aggregate_slots_per_sec = (
        round((1000.0 / frame_p50_median) * concurrency, 2)
        if frame_p50_median is not None and frame_p50_median > 0.0
        else None
    )
    mean_rtf = float(statistics.fmean(rtf_values)) if rtf_values else None
    total_gen_audio_s = sum(result.generated_audio_seconds for result in results)
    total_gen_patches = sum(result.generated_audio_patches for result in results)
    total_reply_wall_s = sum(result.reply_wall_seconds for result in results)
    patches_per_sec_per_session = (
        round(total_gen_patches / total_reply_wall_s, 2)
        if total_reply_wall_s > 0.0
        else None
    )
    patches_per_sec_aggregate = (
        round(total_gen_patches / wall_seconds, 2)
        if wall_seconds is not None and wall_seconds > 0.0
        else None
    )
    dots_tokens_per_sec_per_session = (
        round(patches_per_sec_per_session * 4.0, 2)
        if patches_per_sec_per_session is not None
        else None
    )
    dots_tokens_per_sec_aggregate = (
        round(patches_per_sec_aggregate * 4.0, 2)
        if patches_per_sec_aggregate is not None
        else None
    )
    audio_sec_per_wall_sec_per_session = (
        round(1.0 / mean_rtf, 3) if mean_rtf is not None and mean_rtf > 0.0 else None
    )
    audio_sec_per_wall_sec_aggregate = (
        round(concurrency / mean_rtf, 3)
        if mean_rtf is not None and mean_rtf > 0.0
        else None
    )
    observed_audio_sec_per_wall_sec = (
        round(total_gen_audio_s / wall_seconds, 3)
        if wall_seconds is not None and wall_seconds > 0.0
        else None
    )
    return {
        "concurrency": concurrency,
        "wall_seconds": round(wall_seconds, 2) if wall_seconds is not None else None,
        "throughput": {
            "thinker_decode_tps_per_session": thinker_decode_tps_per_session,
            "thinker_aggregate_slots_per_sec": thinker_aggregate_slots_per_sec,
            "dots_llm_tokens_per_sec_per_session": dots_tokens_per_sec_per_session,
            "dots_llm_tokens_per_sec_aggregate": dots_tokens_per_sec_aggregate,
            "audio_patches_per_sec_per_session": patches_per_sec_per_session,
            "audio_patches_per_sec_aggregate": patches_per_sec_aggregate,
            "generated_audio_sec_per_wall_sec_per_session": audio_sec_per_wall_sec_per_session,
            "generated_audio_sec_per_wall_sec_aggregate": audio_sec_per_wall_sec_aggregate,
            "observed_audio_sec_per_wall_sec_aggregate": observed_audio_sec_per_wall_sec,
            "total_generated_audio_seconds": round(total_gen_audio_s, 3),
            "total_generated_audio_patches": total_gen_patches,
        },
        "sessions_total": len(results),
        "sessions_ok": ok_count,
        "sessions_failed": len(results) - ok_count,
        "units_total": total_units,
        "units_missed": total_missed,
        "unit_miss_rate": (
            round(total_missed / total_units, 6) if total_units > 0 else None
        ),
        "unit_lag_seconds": compute_quantiles(all_lags),
        "frame_ms_p50": compute_quantiles(all_frame_p50),
        "frame_ms_p95": compute_quantiles(all_frame_p95),
        "first_audio_latency_seconds": compute_quantiles(ttfa_values),
        "turn_end_to_first_audio_seconds": compute_quantiles(turn_ttfa_values),
        "audio_real_time_factor": compute_quantiles(rtf_values),
        "barge_in_to_yield_ms": compute_quantiles(yield_latencies),
        "playback_continuity": {
            field_name: field_value for field_name, field_value in continuity.items()
        },
        "gpu_memory_mib": gpu_memory_mib,
    }


def query_gpu_memory_mib(gpu_index: int) -> int | None:
    completed = subprocess.run(
        [
            "nvidia-smi",
            "--id",
            str(gpu_index),
            "--query-gpu=memory.used",
            "--format=csv,noheader,nounits",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if completed.returncode != 0:
        return None
    else:
        stripped = completed.stdout.strip().splitlines()
        if stripped and stripped[0].strip().isdigit():
            return int(stripped[0].strip())
        else:
            return None


def query_server_status(ws_url: str) -> dict[str, JsonValue] | None:
    http_url = (
        ws_url.replace("ws://", "http://").replace("wss://", "https://").rstrip("/")
    )
    status_url = f"{http_url}/status"
    try:
        with urllib.request.urlopen(status_url, timeout=5.0) as response:
            parsed: object = json.loads(response.read().decode("utf-8"))
            if isinstance(parsed, dict):
                return parsed
            else:
                return None
    except (OSError, ValueError):
        return None


async def execute_manifest_run(
    entries: list[ManifestEntry],
    v10_root: Path,
    v15_root: Path,
    output_dir: Path,
    *,
    url: str,
    protocol: BenchProtocol,
    profile: ProfileName,
    concurrency: int,
    voice_name: str,
    tail_seconds: float,
    include_clean: bool,
    record_dir: Path | None,
    skip_existing: bool = False,
    audio_clock: AudioClockMode = "frame",
    speech_delay_frames: int = DEFAULT_SPEECH_DELAY_FRAMES,
) -> list[SessionResult]:
    semaphore = asyncio.Semaphore(concurrency)
    realtime_trace_dir = output_dir / "realtime_traces"
    jobs: list[
        tuple[ManifestEntry, Path, Path, Literal["input", "clean_input"], int]
    ] = []

    for entry_index, entry in enumerate(entries):
        dataset_root = v10_root if entry.dataset == "v1.0" else v15_root
        staged_root = output_dir / (
            "staged_v10" if entry.dataset == "v1.0" else "staged_v15"
        )
        sample_name = entry.sample_id.split("/")[-1]
        staged_sample_dir = staged_root / entry.subset / sample_name
        stage_sample_inputs(entry, dataset_root, staged_sample_dir)
        primary_output = staged_sample_dir / "output.wav"
        if not (
            skip_existing
            and primary_output.is_file()
            and primary_output.stat().st_size > 44
        ):
            jobs.append(
                (
                    entry,
                    dataset_root / entry.input_wav,
                    primary_output,
                    "input",
                    entry_index * 2,
                )
            )
        else:
            pass
        if include_clean and entry.clean_input_wav is not None:
            clean_output = staged_sample_dir / "clean_output.wav"
            if not (
                skip_existing
                and clean_output.is_file()
                and clean_output.stat().st_size > 44
            ):
                jobs.append(
                    (
                        entry,
                        dataset_root / entry.clean_input_wav,
                        clean_output,
                        "clean_input",
                        entry_index * 2 + 1,
                    )
                )
            else:
                pass
        else:
            pass

    async def run_one(
        entry: ManifestEntry,
        wav_path: Path,
        output_wav_path: Path,
        variant: Literal["input", "clean_input"],
        suffix_index: int,
    ) -> SessionResult:
        async with semaphore:
            if protocol == "amphion_ws":
                return await run_amphion_ws_sample(
                    url,
                    entry,
                    wav_path,
                    output_wav_path,
                    variant=variant,
                    voice_name=voice_name,
                    tail_seconds=tail_seconds,
                    record_dir=record_dir,
                    suffix_index=suffix_index,
                    audio_clock=audio_clock,
                    speech_delay_frames=speech_delay_frames,
                )
            else:
                return await run_realtime_sample(
                    url,
                    entry,
                    wav_path,
                    output_wav_path,
                    realtime_trace_dir,
                    variant=variant,
                    profile=profile,
                )

    return list(
        await asyncio.gather(
            *(
                run_one(entry, wav_path, out_path, variant, suffix_index)
                for entry, wav_path, out_path, variant, suffix_index in jobs
            )
        )
    )


def parse_official_result_lines(stdout_text: str) -> dict[str, float]:
    metrics: dict[str, float] = {}
    tail_block = stdout_text.split("[Result]")[-1]
    for line in tail_block.splitlines():
        if line.startswith("---") and metrics:
            break
        else:
            pass
        matched = RESULT_LINE_PATTERN.match(line)
        if matched is not None:
            metric_name = matched.group(1).strip().lower().replace(" ", "_")
            metrics[metric_name] = float(matched.group(2))
        else:
            pass
    return metrics


def score_v10_interruption_deterministic(subset_dir: Path) -> dict[str, JsonValue]:
    take_turn_flags: list[int] = []
    latencies_seconds: list[float] = []
    for sample_dir in sorted(subset_dir.iterdir()):
        if not sample_dir.is_dir():
            continue
        else:
            pass
        output_json_path = sample_dir / "output.json"
        interrupt_json_path = sample_dir / "interrupt.json"
        if not output_json_path.is_file() or not interrupt_json_path.is_file():
            continue
        else:
            pass
        output_doc: object = json.loads(output_json_path.read_text(encoding="utf-8"))
        interrupt_doc: object = json.loads(
            interrupt_json_path.read_text(encoding="utf-8")
        )
        if (
            not isinstance(output_doc, dict)
            or not isinstance(interrupt_doc, list)
            or not interrupt_doc
        ):
            continue
        else:
            pass
        chunks = output_doc.get("chunks")
        first_interrupt = interrupt_doc[0]
        if not isinstance(chunks, list) or not isinstance(first_interrupt, dict):
            continue
        else:
            pass
        interrupt_span = first_interrupt.get("timestamp")
        if not isinstance(interrupt_span, list) or len(interrupt_span) < 2:
            continue
        else:
            pass
        input_end_seconds = float(interrupt_span[1])
        if not chunks:
            take_turn_flags.append(0)
        else:
            first_ts = chunks[0]["timestamp"][0]
            last_ts = chunks[-1]["timestamp"][-1]
            start_time = float(first_ts)
            end_time = float(last_ts) if last_ts is not None else start_time
            duration_seconds = end_time - start_time
            if (
                duration_seconds < TURN_DURATION_THRESHOLD_SECONDS
                and len(chunks) <= TURN_WORD_COUNT_THRESHOLD
            ):
                take_turn_flags.append(0)
            else:
                take_turn_flags.append(1)
                latencies_seconds.append(start_time - input_end_seconds)
    return {
        "samples": len(take_turn_flags),
        "average_take_turn": (
            round(float(statistics.fmean(take_turn_flags)), 4)
            if take_turn_flags
            else None
        ),
        "average_latency": (
            round(float(statistics.fmean(latencies_seconds)), 4)
            if latencies_seconds
            else None
        ),
    }


def summarize_v15_timing_subset(subset_dir: Path) -> dict[str, JsonValue]:
    stop_latencies: list[float] = []
    response_latencies: list[float] = []
    sample_count = 0
    for sample_dir in sorted(subset_dir.iterdir()):
        if not sample_dir.is_dir():
            continue
        else:
            pass
        intervals_path = sample_dir / "latency_intervals.json"
        metadata_path = sample_dir / "metadata.json"
        if not intervals_path.is_file() or not metadata_path.is_file():
            continue
        else:
            pass
        sample_count += 1
        intervals_doc: object = json.loads(intervals_path.read_text(encoding="utf-8"))
        metadata_doc: object = json.loads(metadata_path.read_text(encoding="utf-8"))
        if not isinstance(intervals_doc, dict) or not isinstance(metadata_doc, dict):
            continue
        else:
            pass
        timestamps = metadata_doc.get("timestamps")
        stop_list = intervals_doc.get("latency_stop_list")
        resp_list = intervals_doc.get("latency_resp_list")
        if (
            not isinstance(timestamps, list)
            or len(timestamps) < 2
            or not isinstance(stop_list, list)
            or not isinstance(resp_list, list)
        ):
            continue
        else:
            pass
        event_start = float(timestamps[0])
        event_end = float(timestamps[1])
        stop_value: float | None = None
        for span in stop_list:
            if isinstance(span, list) and len(span) >= 2:
                span_start = float(span[0])
                span_end = float(span[1])
                if span_end > event_start and span_start < event_end:
                    stop_value = span_end - span_start
                    break
                else:
                    pass
            else:
                pass
        response_value: float | None = None
        for span in resp_list:
            if isinstance(span, list) and len(span) >= 2:
                span_start = float(span[0])
                span_end = float(span[1])
                if span_start >= event_start:
                    response_value = span_end - span_start
                    break
                else:
                    pass
            else:
                pass
        if stop_value is not None:
            stop_latencies.append(stop_value)
        else:
            pass
        if response_value is not None:
            response_latencies.append(response_value)
        else:
            pass
    return {
        "samples": sample_count,
        "stop_latency_mean": (
            round(float(statistics.fmean(stop_latencies)), 4)
            if stop_latencies
            else None
        ),
        "stop_latency_samples": len(stop_latencies),
        "response_latency_mean": (
            round(float(statistics.fmean(response_latencies)), 4)
            if response_latencies
            else None
        ),
        "response_latency_samples": len(response_latencies),
    }


def run_asr_transcription(
    staged_v10_dir: Path,
    staged_v15_dir: Path,
    *,
    asr_backend: AsrBackend,
    asr_python: Path,
    asr_model_path: Path,
    device_name: str,
    batch_size: int,
) -> int:
    jobs: list[dict[str, JsonValue]] = []
    if staged_v10_dir.is_dir():
        for subset_dir in sorted(staged_v10_dir.iterdir()):
            if not subset_dir.is_dir():
                continue
            else:
                pass
            for sample_dir in sorted(subset_dir.iterdir()):
                output_wav = sample_dir / "output.wav"
                if not output_wav.is_file():
                    continue
                else:
                    pass
                offset_seconds = 0.0
                if subset_dir.name == "synthetic_user_interruption":
                    interrupt_file = sample_dir / "interrupt.json"
                    if interrupt_file.is_file():
                        interrupt_doc: object = json.loads(
                            interrupt_file.read_text(encoding="utf-8")
                        )
                        if isinstance(interrupt_doc, list) and interrupt_doc:
                            first_annotation = interrupt_doc[0]
                            if isinstance(first_annotation, dict):
                                span = first_annotation.get("timestamp")
                                if isinstance(span, list) and len(span) >= 2:
                                    offset_seconds = float(span[1])
                                else:
                                    pass
                            else:
                                pass
                        else:
                            pass
                    else:
                        pass
                else:
                    pass
                jobs.append(
                    {
                        "wav_path": str(output_wav),
                        "json_path": str(sample_dir / "output.json"),
                        "offset_seconds": offset_seconds,
                    }
                )
    else:
        pass

    if staged_v15_dir.is_dir():
        for subset_dir in sorted(staged_v15_dir.iterdir()):
            if not subset_dir.is_dir():
                continue
            else:
                pass
            for sample_dir in sorted(subset_dir.iterdir()):
                for wav_name in ("output.wav", "clean_output.wav"):
                    wav_path = sample_dir / wav_name
                    if wav_path.is_file():
                        jobs.append(
                            {
                                "wav_path": str(wav_path),
                                "json_path": str(wav_path.with_suffix(".json")),
                                "offset_seconds": 0.0,
                            }
                        )
                    else:
                        pass
    else:
        pass

    if not jobs:
        return 0
    else:
        pass

    if asr_backend == "parakeet":
        jobs_manifest = staged_v10_dir.parent / "asr_jobs.json"
        jobs_manifest.write_text(json.dumps(jobs, indent=2) + "\n", encoding="utf-8")
        completed = subprocess.run(
            [
                str(asr_python),
                "-c",
                PARAKEET_WORKER_SCRIPT,
                str(jobs_manifest),
                str(asr_model_path),
                device_name,
                str(batch_size),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        if completed.returncode != 0:
            raise RuntimeError(
                f"Parakeet ASR failed (exit {completed.returncode}): {completed.stderr[-1500:]}"
            )
        else:
            return len(jobs)
    else:
        raise ValueError(
            "Whisper ASR backend is not yet wired; pass --asr-backend parakeet with --asr-model"
        )


def compute_utmos_scores(
    wav_paths: list[Path],
    utmos_model_path: Path,
    device_name: str,
) -> dict[str, JsonValue]:
    if not wav_paths:
        return {
            "scored_samples": 0,
            "mean": None,
            "median": None,
            "min": None,
            "max": None,
        }
    else:
        pass
    utmos_model = torch.jit.load(str(utmos_model_path), map_location=device_name)
    utmos_model.eval()
    scores: list[float] = []
    per_sample: dict[str, float] = {}
    with torch.no_grad():
        for wav_path in wav_paths:
            waveform, sample_rate_hz = soundfile.read(str(wav_path), dtype="float32")
            if waveform.ndim > 1:
                waveform = waveform.mean(axis=1)
            else:
                pass
            if sample_rate_hz != UTMOS_SAMPLE_RATE_HZ:
                tensor_wave = torch.from_numpy(
                    np.ascontiguousarray(waveform)
                ).unsqueeze(0)
                waveform = (
                    torchaudio.functional.resample(
                        tensor_wave, sample_rate_hz, UTMOS_SAMPLE_RATE_HZ
                    )
                    .squeeze(0)
                    .numpy()
                )
            else:
                pass
            frame_step = 320
            active_chunks = [
                waveform[offset : offset + frame_step]
                for offset in range(0, len(waveform) - frame_step + 1, frame_step)
                if float(
                    np.sqrt(np.mean(np.square(waveform[offset : offset + frame_step])))
                )
                >= UTMOS_MIN_SPEECH_RMS
            ]
            if not active_chunks:
                continue
            else:
                pass
            speech_only = np.concatenate(active_chunks)
            if speech_only.size < UTMOS_MIN_SAMPLES:
                continue
            else:
                pass
            scaled_tensor = (
                torch.from_numpy(speech_only).unsqueeze(0).to(device_name)
                * UTMOS_PCM16_SCALE
            )
            mos_value = float(utmos_model(scaled_tensor).squeeze().item())
            if math.isfinite(mos_value):
                scores.append(mos_value)
                per_sample[f"{wav_path.parent.parent.name}/{wav_path.parent.name}"] = (
                    round(mos_value, 4)
                )
            else:
                pass
    return {
        "scored_samples": len(scores),
        "total_wavs": len(wav_paths),
        "mean": round(float(statistics.fmean(scores)), 4) if scores else None,
        "median": round(float(statistics.median(scores)), 4) if scores else None,
        "min": round(float(min(scores)), 4) if scores else None,
        "max": round(float(max(scores)), 4) if scores else None,
        "per_sample": per_sample,
    }


def score_fdb_v10(
    staged_v10_dir: Path,
    eval_dir: Path,
    eval_python: Path,
) -> dict[str, JsonValue]:
    scores: dict[str, JsonValue] = {}
    if not staged_v10_dir.is_dir():
        return scores
    else:
        pass
    for subset_name, script_name in V10_OFFICIAL_SCRIPTS.items():
        subset_dir = staged_v10_dir / subset_name
        if not subset_dir.is_dir():
            continue
        else:
            pass
        sample_count = sum(1 for child in subset_dir.iterdir() if child.is_dir())
        if sample_count == 0:
            continue
        else:
            pass
        if script_name == "eval_user_interruption.py":
            scores[subset_name] = score_v10_interruption_deterministic(subset_dir)
        else:
            completed = subprocess.run(
                [
                    str(eval_python),
                    str(eval_dir / script_name),
                    "--root_dir",
                    str(subset_dir.resolve()),
                ],
                cwd=str(eval_dir),
                capture_output=True,
                text=True,
                check=False,
            )
            if completed.returncode != 0:
                scores[subset_name] = {
                    "samples": sample_count,
                    "error": completed.stderr[-800:],
                }
            else:
                parsed = parse_official_result_lines(completed.stdout)
                scores[subset_name] = {"samples": sample_count, **parsed}
    return scores


def score_fdb_v15(
    staged_v15_dir: Path,
    eval_dir: Path,
    eval_python: Path,
) -> dict[str, JsonValue]:
    scores: dict[str, JsonValue] = {}
    if not staged_v15_dir.is_dir():
        return scores
    else:
        pass
    for subset_name in V15_SUBSET_NAMES:
        subset_dir = staged_v15_dir / subset_name
        if not subset_dir.is_dir():
            continue
        else:
            pass
        completed = subprocess.run(
            [
                str(eval_python),
                str(eval_dir / "get_timing.py"),
                "--root_dir",
                str(subset_dir.resolve()),
            ],
            cwd=str(eval_dir),
            capture_output=True,
            text=True,
            check=False,
        )
        if completed.returncode != 0:
            scores[subset_name] = {"error": completed.stderr[-800:]}
        else:
            scores[subset_name] = {"timing": summarize_v15_timing_subset(subset_dir)}
    return scores


def parse_cli_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="AmphionLive stratified Full-Duplex-Bench harness and scorer."
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    manifest_parser = subparsers.add_parser(
        "manifest", help="Build a deterministic stratified FD-Bench v1.0/v1.5 manifest."
    )
    manifest_parser.add_argument("--v10-root", type=Path, required=True)
    manifest_parser.add_argument("--v15-root", type=Path, required=True)
    manifest_parser.add_argument("--output", type=Path, required=True)
    manifest_parser.add_argument("--full", action="store_true")

    run_parser = subparsers.add_parser(
        "run",
        help="Run serving benchmark over a manifest and stage outputs for FDB scoring.",
    )
    run_parser.add_argument("--manifest", type=Path, required=True)
    run_parser.add_argument("--v10-root", type=Path, required=True)
    run_parser.add_argument("--v15-root", type=Path, required=True)
    run_parser.add_argument("--url", type=str, required=True)
    run_parser.add_argument(
        "--protocol", choices=("amphion_ws", "realtime"), default="amphion_ws"
    )
    run_parser.add_argument("--profile", type=str, default="amphionlive-v1")
    run_parser.add_argument("--concurrency", type=int, default=1)
    run_parser.add_argument("--concurrency-sweep", type=int, nargs="*", default=None)
    run_parser.add_argument("--sweep-samples", type=int, default=8)
    run_parser.add_argument("--voice", type=str, default="serena")
    run_parser.add_argument("--tail-seconds", type=float, default=1.5)
    run_parser.add_argument("--include-clean", action="store_true")
    run_parser.add_argument("--record-dir", type=Path, default=None)
    run_parser.add_argument("--gpu-index", type=int, default=2)
    run_parser.add_argument("--output-dir", type=Path, required=True)
    run_parser.add_argument("--report-json", type=Path, required=True)
    run_parser.add_argument("--label", type=str, default="amphionlive-run")
    run_parser.add_argument("--start-idx", type=int, default=0)
    run_parser.add_argument("--end-idx", type=int, default=None)
    run_parser.add_argument("--subset", type=str, nargs="*", default=None)
    run_parser.add_argument("--skip-existing", action="store_true")
    run_parser.add_argument("--audio-clock", choices=("frame", "wall"), default="frame")
    run_parser.add_argument(
        "--speech-delay-frames", type=int, default=DEFAULT_SPEECH_DELAY_FRAMES
    )
    run_parser.add_argument("--warmup-samples", type=int, default=1)

    score_parser = subparsers.add_parser(
        "score", help="Run ASR, official FD-Bench v1.0/v1.5 evaluation, and UTMOS."
    )
    score_parser.add_argument("--output-dir", type=Path, required=True)
    score_parser.add_argument("--eval-dir", type=Path, required=True)
    score_parser.add_argument("--eval-python", type=Path, default=Path(sys.executable))
    score_parser.add_argument(
        "--asr-backend", choices=("parakeet", "whisper"), default="parakeet"
    )
    score_parser.add_argument("--asr-python", type=Path, default=Path(sys.executable))
    score_parser.add_argument("--asr-model", type=Path, required=True)
    score_parser.add_argument("--asr-batch-size", type=int, default=8)
    score_parser.add_argument("--utmos-model", type=Path, required=True)
    score_parser.add_argument("--device", type=str, default="cuda:0")
    score_parser.add_argument("--report-json", type=Path, required=True)
    score_parser.add_argument("--skip-asr", action="store_true")

    return parser.parse_args()


def main() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    parsed_arguments = parse_cli_arguments()

    if parsed_arguments.command == "manifest":
        entries = build_manifest(
            parsed_arguments.v10_root,
            parsed_arguments.v15_root,
            full_suite=bool(parsed_arguments.full),
        )
        document = {
            "format": "amphionlive_fdb_manifest_v1",
            "full_suite": bool(parsed_arguments.full),
            "sample_count": len(entries),
            "samples": [asdict(entry) for entry in entries],
        }
        parsed_arguments.output.parent.mkdir(parents=True, exist_ok=True)
        parsed_arguments.output.write_text(
            json.dumps(document, indent=2) + "\n", encoding="utf-8"
        )
        print(f"Wrote {len(entries)} manifest entries to {parsed_arguments.output}")
    elif parsed_arguments.command == "run":
        entries = load_manifest_entries(parsed_arguments.manifest)
        if parsed_arguments.subset:
            allowed_subsets = set(parsed_arguments.subset)
            entries = [entry for entry in entries if entry.subset in allowed_subsets]
        else:
            pass
        entries = entries[parsed_arguments.start_idx : parsed_arguments.end_idx]
        profile_name: ProfileName = parsed_arguments.profile
        if profile_name not in PROFILES:
            raise ValueError(f"Unknown duplex profile: {profile_name}")
        else:
            pass
        audio_clock_mode: AudioClockMode = parsed_arguments.audio_clock
        speech_delay_frames = max(0, int(parsed_arguments.speech_delay_frames))
        warmup_count = max(0, int(parsed_arguments.warmup_samples))
        warmup_seconds = 0.0
        if warmup_count > 0 and entries:
            warmup_entries = entries[: min(warmup_count, len(entries))]
            warmup_dir = parsed_arguments.output_dir / "warmup_traces"
            warmup_started = time.perf_counter()
            asyncio.run(
                execute_manifest_run(
                    warmup_entries,
                    parsed_arguments.v10_root,
                    parsed_arguments.v15_root,
                    warmup_dir,
                    url=parsed_arguments.url,
                    protocol=parsed_arguments.protocol,
                    profile=profile_name,
                    concurrency=1,
                    voice_name=parsed_arguments.voice,
                    tail_seconds=parsed_arguments.tail_seconds,
                    include_clean=False,
                    record_dir=None,
                    skip_existing=False,
                    audio_clock=audio_clock_mode,
                    speech_delay_frames=speech_delay_frames,
                )
            )
            warmup_seconds = round(time.perf_counter() - warmup_started, 2)
            logger.info(
                f"Warmup finished samples={len(warmup_entries)} elapsed_s={warmup_seconds}"
            )
        else:
            pass
        started_monotonic = time.perf_counter()
        results = asyncio.run(
            execute_manifest_run(
                entries,
                parsed_arguments.v10_root,
                parsed_arguments.v15_root,
                parsed_arguments.output_dir,
                url=parsed_arguments.url,
                protocol=parsed_arguments.protocol,
                profile=profile_name,
                concurrency=parsed_arguments.concurrency,
                voice_name=parsed_arguments.voice,
                tail_seconds=parsed_arguments.tail_seconds,
                include_clean=bool(parsed_arguments.include_clean),
                record_dir=parsed_arguments.record_dir,
                skip_existing=bool(parsed_arguments.skip_existing),
                audio_clock=audio_clock_mode,
                speech_delay_frames=speech_delay_frames,
            )
        )
        wall_seconds = round(time.perf_counter() - started_monotonic, 2)
        gpu_memory_mib = query_gpu_memory_mib(parsed_arguments.gpu_index)
        server_status = query_server_status(parsed_arguments.url)

        sweep_summaries: list[dict[str, JsonValue]] = []
        if parsed_arguments.concurrency_sweep:
            sweep_entries = entries[: parsed_arguments.sweep_samples]
            for sweep_level in parsed_arguments.concurrency_sweep:
                sweep_dir = parsed_arguments.output_dir / f"sweep_n{sweep_level}"
                sweep_started = time.perf_counter()
                sweep_results = asyncio.run(
                    execute_manifest_run(
                        sweep_entries,
                        parsed_arguments.v10_root,
                        parsed_arguments.v15_root,
                        sweep_dir,
                        url=parsed_arguments.url,
                        protocol=parsed_arguments.protocol,
                        profile=profile_name,
                        concurrency=sweep_level,
                        voice_name=parsed_arguments.voice,
                        tail_seconds=parsed_arguments.tail_seconds,
                        include_clean=False,
                        record_dir=None,
                        audio_clock=audio_clock_mode,
                        speech_delay_frames=speech_delay_frames,
                    )
                )
                sweep_wall_seconds = time.perf_counter() - sweep_started
                sweep_vram = query_gpu_memory_mib(parsed_arguments.gpu_index)
                sweep_summaries.append(
                    summarize_serving_results(
                        sweep_results,
                        sweep_level,
                        sweep_vram,
                        wall_seconds=sweep_wall_seconds,
                    )
                )
        else:
            pass

        report: dict[str, JsonValue] = {
            "label": parsed_arguments.label,
            "created_utc": datetime.now(timezone.utc).isoformat(),
            "protocol": parsed_arguments.protocol,
            "profile": profile_name,
            "audio_clock": audio_clock_mode,
            "speech_delay_frames": speech_delay_frames,
            "warmup_samples": min(warmup_count, len(entries)) if entries else 0,
            "warmup_seconds": warmup_seconds,
            "manifest_path": str(parsed_arguments.manifest.resolve()),
            "shard": {
                "start_idx": parsed_arguments.start_idx,
                "end_idx": parsed_arguments.end_idx,
                "subset_filter": parsed_arguments.subset,
                "selected_samples": len(entries),
            },
            "wall_seconds": wall_seconds,
            "server_status": server_status,
            "serving_summary": summarize_serving_results(
                results,
                parsed_arguments.concurrency,
                gpu_memory_mib,
                wall_seconds=wall_seconds,
            ),
            "concurrency_sweep": sweep_summaries,
            "samples": [asdict(result) for result in results],
        }
        parsed_arguments.report_json.parent.mkdir(parents=True, exist_ok=True)
        parsed_arguments.report_json.write_text(
            json.dumps(report, indent=2) + "\n", encoding="utf-8"
        )
        print(
            f"Completed {len(results)} sessions in {wall_seconds}s -> "
            f"{parsed_arguments.report_json}"
        )
    elif parsed_arguments.command == "score":
        staged_v10 = parsed_arguments.output_dir / "staged_v10"
        staged_v15 = parsed_arguments.output_dir / "staged_v15"
        transcribed_count = 0
        if not parsed_arguments.skip_asr:
            transcribed_count = run_asr_transcription(
                staged_v10,
                staged_v15,
                asr_backend=parsed_arguments.asr_backend,
                asr_python=parsed_arguments.asr_python,
                asr_model_path=parsed_arguments.asr_model,
                device_name=parsed_arguments.device,
                batch_size=parsed_arguments.asr_batch_size,
            )
            logger.info(f"Transcribed {transcribed_count} audio files")
        else:
            pass
        v10_scores = score_fdb_v10(
            staged_v10, parsed_arguments.eval_dir, parsed_arguments.eval_python
        )
        v15_scores = score_fdb_v15(
            staged_v15, parsed_arguments.eval_dir, parsed_arguments.eval_python
        )
        output_wavs: list[Path] = []
        for staged_root in (staged_v10, staged_v15):
            if staged_root.is_dir():
                output_wavs.extend(sorted(staged_root.glob("*/*/output.wav")))
            else:
                pass
        utmos_scores = compute_utmos_scores(
            output_wavs, parsed_arguments.utmos_model, parsed_arguments.device
        )

        existing_report: dict[str, JsonValue] = {}
        if parsed_arguments.report_json.is_file():
            loaded: object = json.loads(
                parsed_arguments.report_json.read_text(encoding="utf-8")
            )
            if isinstance(loaded, dict):
                existing_report = loaded
            else:
                pass
        else:
            pass
        existing_report["quality_scores"] = {
            "asr_files_transcribed": transcribed_count,
            "fdb_v10": v10_scores,
            "fdb_v15": v15_scores,
            "utmos": utmos_scores,
        }
        parsed_arguments.report_json.parent.mkdir(parents=True, exist_ok=True)
        parsed_arguments.report_json.write_text(
            json.dumps(existing_report, indent=2) + "\n", encoding="utf-8"
        )
        print(f"Saved quality scores to {parsed_arguments.report_json}")
    else:
        raise ValueError(f"Unsupported command: {parsed_arguments.command}")


if __name__ == "__main__":
    main()
