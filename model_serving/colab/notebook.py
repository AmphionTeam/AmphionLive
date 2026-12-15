"""Input and playback for the shared Colab notebooks. Runs in the notebook kernel."""
import base64
import json
import os
import subprocess
import tempfile
import wave
from pathlib import Path

HERE = Path(__file__).resolve().parent
EXAMPLE = HERE.parents[1] / "harness/hosts/web/info-assets/emiliaduplex-s06.m4a"
# The first channel of s06 is the user. Keep the original pause between the two turns.
EXAMPLES = {"Greeting": (0, 2.9), "Coding question": (10.9, 10.3), "Two turns": (0, 21.2)}
LIMIT = 30


def prepare(source, folder):
    if source == "Short question":
        # Generated with the released Talker and the repository's Ryan voice reference.
        clip = HERE / "question.wav"
        start, duration = 0, LIMIT
    elif source in EXAMPLES:
        clip = EXAMPLE
        start, duration = EXAMPLES[source]
    else:
        from google.colab import files, output

        clip = folder / "source"
        start, duration = 0, LIMIT
        if source == "Record":
            script = (HERE / "record.js").read_text()
            audio = output.eval_js(f"({script})({LIMIT})")
            if not audio:
                return None
            clip.write_bytes(base64.b64decode(audio, validate=True))
        elif source == "Upload":
            files.upload_file(str(clip))
        else:
            raise ValueError("Choose an example, Record, or Upload.")

    path = folder / "input.wav"
    # Select channel 1 explicitly. Downmixing a stereo conversation leaks the old reply into the prompt.
    subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-protocol_whitelist", "file",
                    "-i", str(clip), "-ss", str(start),
                    "-t", str(duration), "-vn", "-af", "pan=mono|c0=c0", "-ar", "16000",
                    "-c:a", "pcm_s16le", str(path)], check=True)
    with wave.open(str(path)) as wav:
        if not any(wav.readframes(wav.getnframes())):
            raise ValueError("The first channel is silent. Try another recording.")
    return path


def play(label, path):
    from IPython.display import Audio, Markdown, display

    # Keep embedded notebook outputs small. Downloads always use the original WAVs.
    preview = path.with_suffix(".mp3")
    subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-i", str(path),
                    "-b:a", "128k", "-joint_stereo", "0", str(preview)], check=True)
    display(Markdown(label), Audio(filename=str(preview)))


class Demo:
    """Use the isolated Python environment over stdin/stdout, with no ports or network service."""

    def __init__(self, size, fp16, quantize_thinker):
        self.size = size
        self.env = dict(os.environ, MPLBACKEND="Agg", AMPHIONLIVE_CUDA_DTYPE="float16" if fp16 else "bfloat16",
                        AMPHIONLIVE_LOW_RAM="1", AMPHIONLIVE_THINKER_NF4=str(int(quantize_thinker)),
                        TORCH_COMPILE_DISABLE="1", OMP_NUM_THREADS="2", OPENBLAS_NUM_THREADS="2")
        self.process = None

    def close(self):
        if self.process is not None:
            self.process.kill()
            self.process.wait()
            self.process = None

    def generate(self, folder):
        if self.process is None or self.process.poll() is not None:
            print(f"Loading AmphionLive {self.size}…", flush=True)
            args = ["/content/amphionlive-env/bin/python", "-u", "-m", "colab.offline",
                    f"/content/amphionlive-weights/{self.size}"]
            self.process = subprocess.Popen(args, cwd=HERE.parent, env=self.env, text=True, errors="replace",
                                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        recent = []
        try:
            print(folder, file=self.process.stdin, flush=True)
            for line in self.process.stdout:
                if line.strip() == f"ready {folder}":
                    return folder / "output"
                if line.startswith(("Generating the second channel", "Reached the 40-second")):
                    print(line, end="", flush=True)
                recent = recent[-12:] + [line]
            raise RuntimeError("Generation stopped.\n" + "".join(recent)[-1800:])
        except BaseException:
            # Discard an interrupted request so its response cannot be mistaken for the next one.
            self.close()
            raise

    def __call__(self, source):
        folder = Path(tempfile.mkdtemp(prefix="amphionlive-"))
        track = prepare(source, folder)
        if track is None:
            print("Recording cancelled.")
            return
        play("**Your track**", track)
        result = self.generate(folder)
        play("**Conversation** · You on the left, AmphionLive on the right", result / "stereo_48k.wav")
        play("**AmphionLive only**", result / "assistant_48k.wav")
        for line in (result / "events.jsonl").read_text().splitlines():
            event = json.loads(line)
            if event["type"] == "reply.done" and event.get("text"):
                print(event["text"])
        return result
