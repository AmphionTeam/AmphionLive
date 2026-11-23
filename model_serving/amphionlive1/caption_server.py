"""Optional Qwen3-ASR-0.6B caption sidecar; independent of duplex inference/yield.

Install qwen-asr==0.0.6 in a separate environment. Bind loopback only; a trusted
gateway provides authentication, per-call segmentation and bounded snapshots.
POST /transcribe: raw little-endian PCM16, 16 kHz mono, at most 20 seconds.
"""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import threading
import time

MODEL = "qwen3-asr-0.6b"
MAX_BYTES = 16000 * 2 * 20


def handler(transcribe):
    capacity = threading.BoundedSemaphore(4)
    inference = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass  # no audio, transcript or credentials in request logs

        def reply(self, status, data):
            raw = json.dumps(data, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            self.reply(200 if self.path == "/healthz" else 404,
                       {"ready": True, "model": MODEL} if self.path == "/healthz" else {"error": "not_found"})

        def do_POST(self):
            self.connection.settimeout(5)
            if self.path != "/transcribe":
                self.reply(404, {"error": "not_found"})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                length = 0
            if not 640 <= length <= MAX_BYTES or length % 2:
                self.reply(413, {"error": "invalid_audio_size"})
                return
            if not capacity.acquire(blocking=False):
                self.reply(429, {"error": "busy"})
                return
            try:
                pcm = self.rfile.read(length)
                if len(pcm) != length:
                    self.reply(400, {"error": "incomplete_audio"})
                    return
                started = time.monotonic()
                if not inference.acquire(timeout=15):
                    self.reply(429, {"error": "busy"})
                    return
                try:
                    text = transcribe(pcm)
                finally:
                    inference.release()
                self.reply(200, {"text": text, "model": MODEL,
                                 "elapsed_ms": round(1000 * (time.monotonic() - started))})
            except Exception as error:
                print(json.dumps({"event": "caption_error", "error": type(error).__name__}), flush=True)
                self.reply(503, {"error": "recognition_failed"})
            finally:
                capacity.release()

    return Handler


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True, help="Local official Qwen3-ASR-0.6B directory")
    parser.add_argument("--port", type=int, default=8802)
    parser.add_argument("--device", choices=("cpu", "cuda:0"), default="cpu")
    parser.add_argument("--threads", type=int, default=4)
    args = parser.parse_args()
    import numpy as np
    import torch
    from qwen_asr import Qwen3ASRModel
    torch.set_num_threads(args.threads)
    model = Qwen3ASRModel.from_pretrained(args.model,
        dtype=torch.float32 if args.device == "cpu" else torch.bfloat16,
        device_map=args.device, max_inference_batch_size=1, max_new_tokens=256)

    def transcribe(pcm):
        audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
        with torch.inference_mode():
            return model.transcribe(audio=(audio, 16000), language=None)[0].text

    # Warm up before health/readiness. No synthetic caption is emitted to users.
    transcribe(bytes(16000 * 2))
    server = ThreadingHTTPServer(("127.0.0.1", args.port), handler(transcribe))
    server.daemon_threads = True
    print(json.dumps({"event": "caption_ready", "model": MODEL, "device": args.device}), flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
