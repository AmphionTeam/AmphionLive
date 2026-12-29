"""Optional local speech prompts. No motion or delegation is scripted."""

import io
import subprocess
import wave
from pathlib import Path

import numpy as np

import duplex_fastrua_bridge as bridge

DIRECTORY = Path(__file__).resolve().parent / ".prompts"
ZERO = bytes(bridge.BYTES_PER_FRAME)
SCRIPTS = {
    "start": "Move the gripper over the wooden cabinet on the left side of the table.",
    "bowl": "Pick the black bowl between the plate and the ramekin and place it on the plate.",
    "encourage": "Uh-huh, looks steady, keep going.",
    "change": "Wait, actually pick the black bowl between the plate and the ramekin and place it on the plate instead!",
    "stop": "Stop! Freeze right there!",
}


def clip(key):
    if key not in SCRIPTS:
        raise ValueError("Unknown prompt")
    with wave.open(str(DIRECTORY / f"{key}.wav")) as wav:
        if (
            wav.getparams()[:3] != (1, 2, 16000)
            or not 0 < wav.getnframes() <= 30 * 16000
        ):
            raise ValueError(
                f"{key} requires a mono 16 kHz PCM16 WAV of at most 30 seconds"
            )
        pcm = wav.readframes(wav.getnframes())
        if len(pcm) != wav.getnframes() * 2:
            raise ValueError(f"Truncated prompt: {key}")
    return bridge.chunk_pcm16_frames(pcm)


def generate():
    DIRECTORY.mkdir(exist_ok=True)
    for key, words in SCRIPTS.items():
        path = DIRECTORY / f"{key}.wav"
        if not path.exists():
            raw = subprocess.check_output(
                ["espeak-ng", "-v", "en-us", "--stdout", words]
            )
            with wave.open(io.BytesIO(raw)) as wav:
                rate = wav.getframerate()
                data = np.frombuffer(wav.readframes(rate * 30), dtype="<i2")
            samples = np.interp(
                np.arange(0, len(data), rate / 16000), np.arange(len(data)), data
            )
            with wave.open(str(path), "wb") as wav:
                wav.setparams((1, 2, 16000, 0, "NONE", ""))
                wav.writeframes(samples.astype("<i2").tobytes())
        clip(key)


if __name__ == "__main__":
    generate()
