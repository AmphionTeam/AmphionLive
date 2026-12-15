"""One local Qwen3-ASR-0.6B GPU worker for completed 16 kHz voice turns.

Only a private Unix socket is opened. One big-endian pair of uint32s (byte count,
first-caption sample offset) and PCM16LE in, one UTF-8 JSON line out. A zero-size
request is a readiness check. No call metadata, audio files or text logs.
"""

import argparse
import asyncio
import contextlib
import json
import os
import signal
import socket
import struct
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

MODEL = "Qwen3-ASR-0.6B"
SR = 16000
MAX_PCM_BYTES = 16 * SR * 2
MAX_PENDING = 6


class GraphASR:
    """Run the audio encoder and prefill normally. Replay one CUDA graph per decoded token."""

    def __init__(self, recognizer):
        import torch
        from transformers import StaticCache

        limit, max_tokens = 384, 100
        self.model = recognizer.model.thinker.eval()
        self.processor = recognizer.processor
        self.device = self.model.device
        if self.device.type != "cuda":
            raise ValueError("CUDA GPU required")
        self.limit = limit
        self.max_tokens = max_tokens
        self.eos = {151645, 151643}
        self.prompt = recognizer._build_text_prompt(context="", force_language=None)
        self.cache = StaticCache(config=self.model.config.text_config, max_cache_len=limit)
        self.token = torch.zeros((1, 1), device=self.device, dtype=torch.long)
        self.pos = torch.zeros((1,), device=self.device, dtype=torch.long)
        self.columns = torch.arange(limit, device=self.device)
        self.graph = None

    def _decode(self):
        # An explicit attention mask keeps previous utterances and unfilled slots invisible.
        mask = (self.columns <= self.pos).view(1, 1, 1, self.limit)
        hidden = self.model.model(
            input_ids=self.token,
            attention_mask=mask,
            position_ids=self.pos.view(1, 1),
            past_key_values=self.cache,
            cache_position=self.pos,
            use_cache=True,
        )[0]
        self.token.copy_(self.model.lm_head(hidden).argmax(dim=-1))
        self.pos.add_(1)

    def _capture(self, n, first):
        import torch

        stream = torch.cuda.Stream(device=self.device)
        stream.wait_stream(torch.cuda.current_stream(self.device))
        with torch.cuda.stream(stream):
            self.pos.fill_(n)
            self.token.copy_(first)
            for _ in range(3):
                self._decode()
        torch.cuda.current_stream(self.device).wait_stream(stream)
        graph = torch.cuda.CUDAGraph()
        with torch.cuda.graph(graph, stream=stream):
            self._decode()
        self.graph = graph

    def transcribe(self, raw):
        """Accept one 16-kHz PCM16-LE mono utterance. Return (language, text)."""
        import numpy as np
        import torch
        from qwen_asr.inference.utils import parse_asr_output

        if not isinstance(raw, (bytes, bytearray)):
            raise TypeError("Expected raw PCM bytes")
        if len(raw) % 2 or not 1600 <= len(raw) <= 14 * 32000:
            raise ValueError("Expected a single 0.05–14 second PCM16 clip")
        with torch.inference_mode(), torch.cuda.device(self.device):
            pcm = np.frombuffer(raw, dtype="<i2").astype("f") / 32768
            x = self.processor(text=[self.prompt], audio=[pcm], return_tensors="pt", padding=True)
            x = x.to(self.device).to(self.model.dtype)
            n = x.input_ids.shape[1]
            if n + self.max_tokens + 4 > self.limit:
                raise ValueError("Utterance exceeds static KV capacity")
            self.cache.reset()
            out = self.model(
                **x,
                cache_position=torch.arange(n, device=self.device),
                past_key_values=self.cache,
                use_cache=True,
            )
            first = out.logits[:, -1, :].argmax(-1, keepdim=True)
            if self.graph is None:
                self._capture(n, first)
            self.pos.fill_(n)
            self.token.copy_(first)
            tokens = []
            for _ in range(self.max_tokens):
                k = int(self.token.item())
                if k in self.eos:
                    break
                tokens.append(k)
                self.graph.replay()
            else:
                return "", ""
            raw_text = self.processor.batch_decode(
                [tokens], skip_special_tokens=True, clean_up_tokenization_spaces=False
            )[0]
            return parse_asr_output(raw_text, user_language=None)


def load_local_asr(model_dir, device="cuda:0"):
    """Load a local Qwen3-ASR checkpoint once in an isolated GPU worker."""
    import torch
    from qwen_asr import Qwen3ASRModel

    model_dir = Path(model_dir).expanduser().resolve(strict=True)
    if not (model_dir / "config.json").is_file() or not list(model_dir.glob("*.safetensors")):
        raise ValueError("Missing local model config or safetensors")
    if torch.device(device).type != "cuda" or not torch.cuda.is_available():
        raise RuntimeError("This CUDA Graph implementation requires an NVIDIA GPU")
    with torch.cuda.device(device):
        recognizer = Qwen3ASRModel.from_pretrained(
            str(model_dir),
            dtype=torch.bfloat16,
            device_map=device,
            max_inference_batch_size=1,
            max_new_tokens=100,
            local_files_only=True,
        )
        recognizer.model.eval()
        return GraphASR(recognizer)


def limits(samples, first, segments):
    """Find speech near the first partial, with leading silence and a complete tail."""
    if not segments:
        return "no_speech", 0, 0, []
    # A previous phrase ending well before the first token is not part of this utterance.
    recent = [s for s in segments if s["end"] >= first - int(0.65 * SR)]
    if not recent:
        return "stale_audio", 0, 0, []
    lo, hi = int(recent[0]["start"]), int(recent[-1]["end"])
    if hi - lo > 14 * SR:
        return "too_long", 0, 0, []
    if samples - hi > 1.95 * SR:
        return "stale_audio", 0, 0, []
    status = "ok"
    if samples - hi < 0.09 * SR:
        status = "open_audio"
    elif (
        first - lo > 4.75 * SR
        or lo - first > 0.45 * SR
        or (first - lo > 1.75 * SR and (lo < 0.05 * SR or len(recent) != 1))
    ):
        status = "unclear_start"
    elif len(recent) > 1 and any(
        x["end"] + int(0.65 * SR) < y["start"] for x, y in zip(recent, recent[1:])
    ):
        status = "multiple_segments"
    return status, lo, hi, [(int(s["start"]), int(s["end"])) for s in recent]


class Recognizer:
    """The single executor thread owns the model, CUDA graph and cache."""

    def __init__(self, path, device, memory_fraction):
        import torch
        from faster_whisper.vad import VadOptions

        torch.set_num_threads(2)
        if memory_fraction is not None:
            torch.cuda.set_per_process_memory_fraction(memory_fraction, device=device)
        self.options = VadOptions(
            threshold=0.33, min_speech_duration_ms=110, min_silence_duration_ms=450, speech_pad_ms=160
        )
        self.engine = load_local_asr(path, device)
        self.detect(bytes(2 * SR))
        for _ in range(3):
            self.engine.transcribe(bytes(4 * SR))

    def detect(self, raw):
        import numpy as np
        from faster_whisper.vad import get_speech_timestamps

        # Silero may pad its final window. Decode from the original PCM instead.
        audio = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768
        return get_speech_timestamps(audio, self.options)

    def run(self, raw, first, submitted):
        started = time.monotonic()
        wait_ms = round((started - submitted) * 1000, 1)
        if wait_ms > 850:
            return dict(status="queue_expired", queue_ms=wait_ms)
        status, left, right, spans = limits(len(raw) // 2, first, self.detect(raw))
        lang = text = ""
        vad_end = time.monotonic()
        if right > left:
            lang, text = self.engine.transcribe(raw[2 * left : 2 * right])
            if not text.strip() or len(text) > 2000:
                text = ""
                status = "empty"
        return dict(
            status=status,
            language=lang,
            text=text,
            begin=left,
            end=right,
            spans=spans,
            queue_ms=wait_ms,
            vad_ms=round((vad_end - started) * 1000, 1),
            inference_ms=round((time.monotonic() - vad_end) * 1000, 1),
        )


class Server:
    def __init__(self, executor, recognizer):
        self.executor = executor
        self.recognizer = recognizer
        self.pending = 0

    async def reply(self, reader):
        size, first = struct.unpack("!II", await reader.readexactly(8))
        if size == 0:
            return dict(status="ready", model=MODEL, pending=self.pending)
        if size % 2 or size > MAX_PCM_BYTES or first > size // 2:
            return {"status": "invalid_audio"}
        if self.pending >= MAX_PENDING:
            return {"status": "busy"}
        self.pending += 1
        try:
            raw = await asyncio.wait_for(reader.readexactly(size), 0.45)
            return await asyncio.get_running_loop().run_in_executor(
                self.executor, self.recognizer.run, raw, first, time.monotonic()
            )
        finally:
            self.pending -= 1

    async def handle(self, reader, writer):
        try:
            try:
                result = await asyncio.wait_for(self.reply(reader), 2.5)
            except (asyncio.IncompleteReadError, ConnectionError):
                return
            except Exception as exc:
                print("recognizer error", type(exc).__name__, flush=True)
                result = {"status": "error"}
            writer.write(json.dumps(result, ensure_ascii=False).encode() + b"\n")
            await writer.drain()
        except ConnectionError:
            pass
        finally:
            writer.close()
            with contextlib.suppress(OSError):
                await writer.wait_closed()


@contextlib.contextmanager
def bind_socket(path):
    """Bind exclusively. asyncio's path-based helper can unlink an existing socket."""
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
        sock.bind(os.fspath(path))
        owned = path.lstat()
        try:
            path.chmod(0o600)
            sock.setblocking(False)
            yield sock
        finally:
            with contextlib.suppress(FileNotFoundError):
                if os.path.samestat(owned, path.lstat()):
                    path.unlink()


async def serve(args, worker):
    loop = asyncio.get_running_loop()
    with bind_socket(args.socket) as sock:
        recognizer = await loop.run_in_executor(worker, Recognizer, args.model_dir, args.device, args.gpu_memory_fraction)
        handler = Server(worker, recognizer)
        server = await asyncio.start_unix_server(handler.handle, sock=sock, backlog=16, limit=MAX_PCM_BYTES + 8)
        async with server:
            print(MODEL, "ready", flush=True)
            await server.serve_forever()


async def main(args):
    loop = asyncio.get_running_loop()
    loop.add_signal_handler(signal.SIGTERM, asyncio.current_task().cancel)
    try:
        with ThreadPoolExecutor(max_workers=1, thread_name_prefix="qwen-offline") as worker:
            await serve(args, worker)
    finally:
        loop.remove_signal_handler(signal.SIGTERM)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-dir", required=True, type=Path, help="Directory containing local Qwen3-ASR-0.6B weights")
    parser.add_argument("--socket", required=True, type=Path, help="Unused socket path inside a private directory")
    parser.add_argument("--device", default="cuda:0", help="CUDA device, e.g. cuda:0")
    parser.add_argument("--gpu-memory-fraction", type=float, help="Optional per-process PyTorch memory limit in (0, 1]")
    args = parser.parse_args()
    if args.gpu_memory_fraction is not None and not 0 < args.gpu_memory_fraction <= 1:
        parser.error("--gpu-memory-fraction must be in (0, 1]")
    os.umask(0o077)
    with contextlib.suppress(KeyboardInterrupt, asyncio.CancelledError):
        asyncio.run(main(args))
