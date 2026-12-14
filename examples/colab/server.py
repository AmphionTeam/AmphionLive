"""Launch one voice session on the GPU assigned to this notebook."""
import json
import os
import socket
import subprocess
import time
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[2]
WEIGHTS = Path("/content/amphionlive-weights")
PYTHON = "/content/amphionlive-env/bin/python"
LOG = Path("/content/amphionlive-server.log")


def stop(process):
    if process is None or process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


def launch(size, fp16, quantize_thinker=False):
    small = size in {"0.6B", "1.7B"} or quantize_thinker
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    args = [PYTHON, "-u", "-m", "amphionlive1.batched_server", "--checkpoint", str(WEIGHTS / size),
            "--config", str(WEIGHTS / "server.json"), "--host", "127.0.0.1", "--port", str(port),
            "--max-sessions", "1", "--max-slots", "2048" if small else "4096", "--talker-procs", "1",
            "--batched-dots", "--batched-dit", "--dit-rows", "1", "--dit-patches", "32" if small else "64",
            "--talker-cache-prefix", "--warmup-patches", "4", "--cpu-threads", "2",
            "--no-greeting", "--yield-threshold", "0.005", "--force-result-after", "1"]
    if size in {"0.6B", "1.7B", "4B"}:
        # These demos handle only the listed scene tools. They have no memory store.
        args.append("--no-memory-tool")
    if size == "9B":
        args += ["--prefill-chunk", "64"]
    if small:
        args += ["--ode-steps", "8"]
    env = dict(os.environ, MPLBACKEND="Agg", AMPHIONLIVE_CUDA_DTYPE="float16" if fp16 else "bfloat16",
               AMPHIONLIVE_LOW_RAM="1", AMPHIONLIVE_THINKER_NF4="1" if quantize_thinker else "0",
               TORCHINDUCTOR_COMPILE_THREADS="1",
               OMP_NUM_THREADS="2", OPENBLAS_NUM_THREADS="2")
    # Avoid spending the first call compiling kernels for this short-lived runtime.
    env["TORCH_COMPILE_DISABLE"] = "1"
    with LOG.open("w") as log:
        proc = subprocess.Popen(args, env=env, cwd=ROOT / "model_serving", stdout=log, stderr=subprocess.STDOUT)
    print("Loading the encoder, Thinker and Talker. Startup log:", LOG, flush=True)
    try:
        for attempt in range(900):
            if proc.poll() is not None:
                raise RuntimeError(f"Server exited ({proc.returncode}).\n{LOG.read_text(errors='replace')[-3200:]}")
            try:
                with urlopen(f"http://127.0.0.1:{port}/status", timeout=2) as response:
                    if json.load(response).get("ready"):
                        print("Model ready. Run the call cell.", flush=True)
                        return proc, port
            except (URLError, TimeoutError):
                pass
            if attempt and attempt % 30 == 0:
                lines = LOG.read_text(errors="replace").strip().splitlines()
                if lines:
                    print(lines[-1][:220], flush=True)
            time.sleep(1)
        raise TimeoutError(f"Model startup timed out. See {LOG}.")
    except BaseException:
        stop(proc)
        raise
