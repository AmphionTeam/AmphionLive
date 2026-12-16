"""Live adapter for AmphionLive-VoiceControl-9B releases and sealed V4.3 training runs.

Inference, layout, control and audio encoding come from AmphionLive's native stack.
No speech generation or transcript-driven routing.
"""
from __future__ import annotations

import json
import logging
import queue
import sys
import time
from collections import deque
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from typing import Callable

if __package__:
    from .native import Decoder, Writer
else:
    from native import Decoder, Writer

FORMAT = "v43_display_tool_first_xml_v1"
REPO_ID = "AmphionLive/AmphionLive-VoiceControl-9B"
REVISION = "c9e7efd04bef5c6a69b753a654c8b7f01a749700"
ENCODER_REPO = "nvidia/nemotron-3.5-asr-streaming-0.6b"
ENCODER_REVISION = "ea30d66debe3740a08b573244286791d423d6b3e"
ENCODER_FILE = "nemotron-3.5-asr-streaming-0.6b.nemo"
SERVING = Path(__file__).resolve().parents[1]
PACKET_BYTES = 640  # 20 ms of mono, 16 kHz signed little-endian PCM16
MAX_PACKETS = 10 * 60 * 50
MAX_SLOTS = 16384
MAX_BURST = 512

LOG = logging.getLogger("voice-control")
DESKTOP_IDENTITY = {
    "en": "You are AmphionLive, a full-duplex desktop voice assistant. You listen to speech, display text "
          "and control the computer on request. Answer questions about yourself directly. "
          'For example, “Who are you?” — “I’m AmphionLive, your desktop voice assistant.”',
    "zh": "你是 AmphionLive，一款全双工桌面语音助手。你听取语音，用文字回复，按用户的要求操作电脑。"
          "有人问你是谁时，直接回答“我是 AmphionLive，你的桌面语音助手”。",
}
DESKTOP_PROMPT = {
    "zh": ("用户明确要求操作电脑时，立即调用匹配的工具。打开浏览器用 open_app，"
           "打开指定网站用 open_website，滚动用 scroll。只有需要读屏或多步判断时才用 delegate。"
           "不要先口头承诺，收到工具结果后再简短回应。普通问答直接回答。"),
    "en": ("When the user asks for a computer action, immediately call the "
           "matching tool. Use open_app for a browser, open_website for a named site, and scroll for scrolling. "
           "Use delegate only for tasks that require seeing the screen. Wait for the result before a brief "
           "acknowledgment. Answer ordinary questions directly."),
}


def _system_text(layout, lang, desktop, identity="original"):
    prompt = layout.system_text("delegation", language=lang,
                                scene_instructions=DESKTOP_PROMPT[lang] if desktop else "")
    if identity == "original":
        return prompt
    if identity != "amphionlive":
        raise ValueError("Unknown voice assistant identity")
    # The first line of the training contract defines a coding assistant.
    # Keep the input conventions, tool instructions and schema intact.
    _, separator, instructions = prompt.partition("\n")
    return DESKTOP_IDENTITY[lang] + separator + instructions


def _check_profile(meta):
    profile = meta.get("notalk")
    if (not isinstance(profile, dict) or profile.get("format") != FORMAT
            or profile.get("audio_frame_ms") != 80 or profile.get("order") != "tool_first"
            or profile.get("yield_during_generation") != "learned_null"
            or meta.get("train_speech") is not False or meta.get("fused_call_after_reply") is not False):
        raise ValueError("Expected tool-first AmphionLive-VoiceControl-9B with the learned null yield state")


def _metadata(root: Path, path: Path):
    import yaml

    if path.parent != root / "checkpoints":
        raise ValueError("Select a checkpoint inside this run's checkpoints directory")
    for filename in ("complete", "duplex_config.json", "lora.pt", "audio_proj.pt", "heads.pt"):
        item = path / filename
        if not item.is_file() or item.stat().st_size == 0:
            raise ValueError("Incomplete AmphionLive-VoiceControl-9B checkpoint")
    meta = json.loads((path / "duplex_config.json").read_text())
    seal = json.loads((path / "complete").read_text())
    cfg = yaml.safe_load((path.parent / "train_config.yaml").read_text())
    step = meta.get("step")
    if (type(step) is not int or step <= 0 or seal.get("step") != step
            or path.name != f"checkpoint-{step}"):
        raise ValueError("Checkpoint step mismatch")
    _check_profile(meta)
    _check_profile(cfg)
    if meta["notalk"] != cfg["notalk"] or not cfg.get("yield_audio_head", {}).get("null_hidden"):
        raise ValueError("Expected tool-first AmphionLive-VoiceControl-9B with the learned null yield state")
    return meta, cfg


def resolve_checkpoint(run_dir=None, checkpoint=None, *, encoder=None, revision=None, local_files_only=False):
    """Use the standard Hub cache, a merged local export, or an explicit sealed training run."""
    if run_dir is not None:
        if checkpoint is None or encoder is not None or revision is not None:
            raise ValueError("--run requires --checkpoint and uses the training run's own encoder")
        path = Path(checkpoint).resolve()
        return (path, *_metadata(Path(run_dir).resolve(), path))
    if checkpoint is not None and revision is not None:
        raise ValueError("Use --revision only when downloading the model")
    if checkpoint is None:
        from huggingface_hub import snapshot_download

        checkpoint = snapshot_download(repo_id=REPO_ID, revision=revision or REVISION,
                                       allow_patterns=["*.json", "*.jinja", "*.safetensors"],
                                       local_files_only=local_files_only)
    path = Path(checkpoint).resolve()
    if str(SERVING) not in sys.path:
        sys.path.insert(0, str(SERVING))
    from amphionlive1.checkpoint import (
        is_merged_hf_checkpoint, read_hf_heads, released_thinker_size, validate_checkpoint,
    )
    from amphionlive1.layout import checkpoint_contract

    if not is_merged_hf_checkpoint(path):
        raise ValueError("Expected a merged VoiceControl safetensors export. Use --run for a training checkpoint.")
    _, _, heads_file = validate_checkpoint(path)
    meta = json.loads((path / "duplex_config.json").read_text(encoding="utf-8"))
    _check_profile(meta)
    if type(meta.get("step")) is not int or meta["step"] <= 0:
        raise ValueError("Missing or invalid VoiceControl checkpoint step")
    contract, _ = checkpoint_contract(path)
    if contract["sha256"] != meta.get("frontend_contract_sha256"):
        raise ValueError("Frontend contract mismatch")
    config = json.loads((path / "config.json").read_text(encoding="utf-8"))
    if (released_thinker_size(SimpleNamespace(**config), contract) != "9b"
            or config.get("dtype", config.get("torch_dtype")) != "bfloat16" or config.get("quantization_config")):
        raise ValueError("Expected the merged BF16 VoiceControl-9B release")
    if meta.get("header_frames") != 0 or meta.get("user_frame_lag") != 1:
        raise ValueError("Incompatible VoiceControl audio layout")
    heads = read_hf_heads(path / heads_file, metadata_only=True)["yield_audio_config"]
    if not heads or heads.get("null_hidden") is not True:
        raise ValueError("VoiceControl requires the learned null yield state")
    if encoder is None:
        from huggingface_hub import hf_hub_download

        encoder = hf_hub_download(repo_id=ENCODER_REPO, filename=ENCODER_FILE, revision=ENCODER_REVISION,
                                  local_files_only=local_files_only)
    encoder = Path(encoder).expanduser().absolute()
    if not encoder.is_file() or not encoder.stat().st_size:
        raise FileNotFoundError(f"Missing Nemotron encoder: {encoder}")
    # The Hub release contains the merged Thinker and its tokenizer. The
    # native loader reads the fusion and yield weights directly from heads.
    cfg = dict(encoder_path=str(encoder), att_context_size=[56, 1], encoder_prime_frames=76,
               yield_audio_head=heads)
    return path, meta, cfg


def _prompt(layout, system, tools):
    # The native training profile prepends delegate and memory, and wraps functions itself.
    names = {"delegate", "memory"}
    for spec in tools:
        if (not isinstance(spec, dict) or set(spec) != {"name", "description", "parameters"}
                or not isinstance(spec["name"], str) or not spec["name"]
                or spec["name"] in names or not isinstance(spec["description"], str)
                or not isinstance(spec["parameters"], dict)):
            raise ValueError("Expected unique, unwrapped frontend tool schemas")
        names.add(spec["name"])
    return layout.system_ids(system, tools=tools)


class VoiceControl:
    """One native AmphionLive inference session at a time, without a Talker."""

    supports_tool_progress = True

    def __init__(self, run_dir: Path | None = None, checkpoint: Path | None = None, device: str = "cuda:0",
                 *, desktop_prompt=False, identity="original", fast_start=False, encoder=None, revision=None,
                 local_files_only=False):
        path, meta, cfg = resolve_checkpoint(run_dir, checkpoint, encoder=encoder, revision=revision,
                                             local_files_only=local_files_only)
        if str(SERVING) not in sys.path:
            sys.path.insert(0, str(SERVING))
        import torch
        from amphionlive1.batched_thinker import BatchedThinker
        from amphionlive1.engine import checked_session_call
        from amphionlive1.layout import MimoSessionLayout, checkpoint_contract
        from amphionlive1.live_encoder import LiveUserEncoder
        from amphionlive1.model import load_model
        from amphionlive1.speech import SpeechBlocks

        contract, _ = checkpoint_contract(path)
        if contract["sha256"] != meta.get("frontend_contract_sha256"):
            raise ValueError("Frontend contract mismatch")
        self.torch, self.device = torch, torch.device(device)
        if self.device.type != "cuda":
            raise ValueError("This checkpoint adapter requires a CUDA device")
        self.step = meta["step"]
        self.current = None
        self.prompts = {}
        self.fast_start = fast_start
        self.encoder_cls = LiveUserEncoder
        self.speech_cls = SpeechBlocks
        self.check_call = checked_session_call
        with torch.cuda.device(self.device):
            self.model, self.tokenizer = load_model(cfg, str(path), self.device, with_dots=False)
        head = self.model.audio_yield_head
        if self.model.training or self.model.dots is not None or head is None or head.null_hidden is None:
            raise ValueError("Incompatible VoiceControl model or yield head")
        self.pad, self.end = self.model.pad_id, self.model.im_end
        self.layout = MimoSessionLayout(self.tokenizer, contract, prompt_profile="training")
        if self.layout.header_ids != [248045, 74455, 198, 248068, 248069] or (self.pad, self.end) != (248044, 248046):
            raise ValueError("Unexpected V4.3 chat template")
        self.system = {lang: _system_text(self.layout, lang, desktop_prompt, identity) for lang in ("en", "zh")}
        with self.inference():
            self.thinker = BatchedThinker(self.model, max_rows=1, max_len=MAX_SLOTS, cuda_graph=True)
            # Writer owns the yield stream, including physical frames during a burst.
            # A second history here would score held audio again during replay.
            self.thinker.audio_yield_history = None
            self.thinker.capture_all()
            self._encoder().push(torch.zeros(16000))
            torch.cuda.synchronize(self.device)

    def _encoder(self):
        return self.encoder_cls(self.model.thinker.encoder, user_lag=self.model.user_lag,
                                device=self.device, cuda_graph=True)

    @contextmanager
    def inference(self):
        torch = self.torch
        with torch.cuda.device(self.device), torch.inference_mode(), torch.autocast("cuda", dtype=torch.bfloat16):
            yield

    def _prepare(self, decoder, ids):
        # Keep up to three recent app prompts in LRU order. Every snapshot is taken
        # before the first audio packet, typed message or tool receipt of the session.
        self.thinker.reset_row(0)
        key = tuple(ids)
        snapshot = self.prompts.pop(key, None)
        if snapshot is None:
            if len(self.prompts) >= 3:
                del self.prompts[next(iter(self.prompts))]
            decoder.step(ids, first=True)
            snapshot = self.thinker.snapshot(0)
        else:
            self.thinker.restore(0, snapshot)
        self.prompts[key] = snapshot

    def session(self, tools: list[dict], lang: str, emit: Callable[[dict], None], *, tool_progress=False):
        if self.current is not None and not self.current.released:
            old = self.current
            if not old.closed or (old.worker is not None and old.worker.is_alive()):
                raise RuntimeError("AmphionLive-VoiceControl-9B is busy")
            old.close()
        if lang not in self.system:
            raise ValueError("Expected language en or zh")
        ids = _prompt(self.layout, self.system[lang], tools)
        if len(ids) > 4096:
            raise ValueError("Tool prompt exceeds 4096 tokens")
        speech = self.speech_cls()
        with self.inference():
            encoder = self._encoder()
            decoder = Decoder(self.thinker, self.layout.header_ids, MAX_BURST)
            self._prepare(decoder, ids)

            def decode(tokens):
                return self.tokenizer.decode(tokens, skip_special_tokens=False, clean_up_tokenization_spaces=False)

            names = [t["name"] for t in tools] + ["delegate"] if tool_progress else ()
            screen = Writer(self.model, decode, lambda text: self.check_call(text, self.layout, tools),
                            progress_names=names)
            self.current = _Session(self, encoder, decoder, screen, emit, speech=speech,
                                     fast_start=self.fast_start and lang == "en")
            return self.current


class InputActivity:
    """Authorize one generation per utterance. Receipts can elicit text only."""

    def __init__(self):
        self.recent = deque(maxlen=3)
        self.wait_for_pause = False
        self.request = None
        self.receipt = None

    def observe(self, spoken, packet):
        if self.wait_for_pause:
            if not spoken:
                self.wait_for_pause = False
            return
        self.recent.append(spoken)
        if spoken and sum(self.recent) >= 2:
            self.request = (packet, time.monotonic())

    def insert(self, role, packet):
        if role == "user":
            self.request = (packet, time.monotonic())
        else:
            self.receipt = (packet, time.monotonic())

    @staticmethod
    def fresh(stamp, packet):
        # Bound both real time and the audio clock, even during a stalled
        # connection or a burst of queued packets after a context switch.
        return stamp is not None and packet - stamp[0] <= 100 and time.monotonic() - stamp[1] <= 2

    def take(self, packet):
        if self.fresh(self.request, packet):
            self.wait_for_pause = bool(self.recent and self.recent[-1])
            self.recent.clear()
            self.request = self.receipt = None
            return "user"
        if self.fresh(self.receipt, packet):
            self.receipt = None
            return "receipt"
        return None


class _Session:
    """Only the generation thread touches the LM cache while a burst is active."""

    # Optional English desktop preset. Each packet spans 20 ms. This
    # changes the START logit only in a short post-speech window. Natural
    # starts and incoming audio still follow the native 80 ms frame clock.
    START_WINDOW = (17, 44)
    START_MARGIN = 8.5

    def __init__(self, runtime, encoder, decoder, screen, emit, *, speech, fast_start=False):
        self.runtime, self.encoder, self.decoder = runtime, encoder, decoder
        self.screen, self.emit = screen, emit
        self.frame = self.packets = self.typed = 0
        self.prev, self.consumed = runtime.pad, False
        self.speech = speech
        self.activity = InputActivity()
        self.generation = None
        self.fast_start = fast_start
        self.voiced = self.quiet = 0
        self.closed = self.released = False
        self.worker = self.stop = None
        self.held = deque()
        self.pending = []

    def _check_open(self):
        if self.closed:
            raise RuntimeError("AmphionLive-VoiceControl-9B session is closed")

    def insert(self, role: str, text: str):
        self._check_open()
        if (role not in ("tool", "user") or not isinstance(text, str)
                or not text or len(text) > 4096 or "<|" in text or len(self.pending) >= 16):
            raise ValueError("Invalid or excessive input message")
        self.activity.insert(role, self.packets)
        if role == "user":
            self._reset_start()
            self.typed += 1
            text = f"[USER TEXT #{self.typed}]\n{text}"
        self.pending.append(self.runtime.layout.message_ids(role, text))

    def _reset_start(self):
        if self.fast_start:
            self.voiced = self.quiet = 0
            self.decoder.start_margin = 0.0

    def _observe_input(self, samples):
        if not self.fast_start:
            return
        active = sum(v * v for v in samples) >= len(samples) * 164 ** 2
        if self.worker is not None and self.worker.is_alive():
            self._reset_start()
            return
        if active:
            self.voiced = min(4, self.voiced + 1)
            self.quiet = 0
        else:
            self.quiet += 1
        lo, hi = self.START_WINDOW
        if self.quiet > hi:
            self.voiced = 0
        eligible = self.activity.fresh(self.activity.request, self.packets) and self.voiced >= 4 and lo <= self.quiet <= hi
        self.decoder.start_margin = self.START_MARGIN if eligible else 0.0

    def push(self, pcm: bytes):
        self._check_open()
        if len(pcm) != PACKET_BYTES:
            raise ValueError("Expected a 20 ms PCM16 packet")
        if self.packets >= MAX_PACKETS:
            raise RuntimeError("AmphionLive-VoiceControl-9B session time limit reached")
        self.packets += 1
        self._observe_input(memoryview(pcm).cast("h"))
        torch = self.runtime.torch
        with self.runtime.inference():
            samples = torch.frombuffer(bytearray(pcm), dtype=torch.int16).float().div_(32768)
            from amphionlive1.speech import listening
            for probability, rms in self.speech.push(samples):
                self.activity.observe(listening(probability, rms), self.packets)
            ready = self.encoder.push(samples)
            while self.frame < ready:
                raw = self.encoder.frames[self.frame]
                self.encoder.frames[self.frame] = None
                self._frame(raw)
                self.frame += 1
            self._poll()

    def _drain(self):
        while True:
            try:
                event = self.screen.events.get_nowait()
            except queue.Empty:
                return
            if self.generation != "user" and event["type"].startswith("tool_call"):
                if event["type"] != "tool_call.started" and (event.get("call") or {}).get("name") != "memory":
                    LOG.warning("Dropped tool call at frame %s (no fresh user input)", self.frame)
                continue
            if event["type"] == "yield":
                self.consumed = True
            event.setdefault("frame", max(0, self.frame - 1))
            self.emit(event)

    def _poll(self):
        self._drain()
        if self.worker is None or self.worker.is_alive():
            return
        self.worker.join()
        self.worker = self.stop = None
        self._drain()
        self.prev = self.runtime.end
        # Reconcile skipped LM inputs, including inserts, at their actual
        # positions. The audio yield head already scored these frames once.
        while self.held:
            inserts, raw = self.held.popleft()
            for ids in inserts:
                self.decoder.step(ids)
            frames = [raw]
            while self.held and not self.held[0][0] and len(frames) < 64:
                frames.append(self.held.popleft()[1])
            self.decoder.replay(self.prev, frames)
            self.prev = self.runtime.pad

    def poll(self):
        self._check_open()
        with self.runtime.inference():
            self._poll()

    def _frame(self, raw):
        self._poll()
        inserts, self.pending = self.pending, []
        if self.worker is not None:
            score = self.screen.audio_frame(self.frame, raw, only_if_writing=True)
            if score is not None:
                if len(self.held) >= 512:
                    raise RuntimeError("AmphionLive-VoiceControl-9B decoder backlog limit reached")
                self.held.append((inserts, raw))
                self._drain()
                return
            # EOS or cancellation won the race with this frame. The frame
            # still needs its contextual state and has not yet been scored.
            self.worker.join(timeout=2)
            self._poll()
            if self.worker is not None:
                raise RuntimeError("AmphionLive-VoiceControl-9B decoder failed to release its cache")
        for ids in inserts:
            self.decoder.step(ids)
        hidden, start = self.decoder.physical(raw, self.prev, self.consumed)
        generation = self.activity.take(self.packets) if start else None
        start = generation is not None
        self.screen.audio_frame(self.frame, raw, hidden,
                                generation_boundary=start or self.prev == self.runtime.end)
        self.prev, self.consumed = self.runtime.pad, False
        if start:
            self.generation = generation
            self._reset_start()
            self.worker = self.screen.start(self._generate)

    def _generate(self, stop):
        self.stop = stop
        if self.closed:
            stop.set()
        # Autocast and the selected CUDA device are thread-local.
        with self.runtime.inference():
            yield from self.decoder.generate(stop)

    def close(self):
        if self.released:
            return
        self.closed = True
        if self.stop is not None:
            self.stop.set()
        if self.worker is not None:
            self.worker.join(timeout=2)
            if self.worker.is_alive():
                raise RuntimeError("AmphionLive-VoiceControl-9B decoder still shutting down")
        self.pending.clear()
        self.held.clear()
        self.decoder = self.encoder = self.screen = self.speech = self.emit = None
        self.released = True
