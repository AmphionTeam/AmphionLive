"""Render one recorded user track with the released Thinker and Talker, without a server."""
from functools import partial
import os
import sys
from pathlib import Path

import soundfile as sf
import torch

from amphionlive1.checkpoint import checkpoint_metadata, resolve_prompt_profile
from amphionlive1.decode_presets import DEFAULT_FORCE_REPLY_AFTER, DECODE_PRESETS, checkpoint_preset
from amphionlive1.encoder import FRAME_SAMPLES as FRAME, SAMPLE_RATE
from amphionlive1.engine import LiveDuplexSession
from amphionlive1.layout import MimoSessionLayout, checkpoint_contract
from amphionlive1.model import load_dots, load_model
from amphionlive1.precision import CUDA_DTYPE
from amphionlive1.recording import CallRecorder
from amphionlive1.talker import (DEFAULT_INITIAL_SILENCE_PATCHES, DotsTurn, initial_silence_patches,
                                 load_wave, voice_condition)


@torch.no_grad()
def load_model_once(checkpoint):
    weights = checkpoint.parent
    config = dict(encoder_path=str(weights / "encoder/modules"), att_context_size=[56, 1])
    device = torch.device("cuda")
    model, tokenizer = load_model(config, str(checkpoint), device, with_dots=False)
    contract, _ = checkpoint_contract(checkpoint)
    profile = resolve_prompt_profile(model._causal().config, contract)
    layout = MimoSessionLayout(tokenizer, contract, prompt_profile=profile)

    # The releases use a separate, text-only Talker. Cast on CPU to avoid a second FP32 copy on a T4.
    model.dots = load_dots(str(weights / "talker"), "cpu").eval()
    model.dots.core.to(CUDA_DTYPE)
    model.dots.to(device)
    model.dots.set_optimize(True)
    DotsTurn.cached_vocoder = True
    small = checkpoint.name in {"0.6B", "1.7B"} or os.environ.get("AMPHIONLIVE_THINKER_NF4") == "1"
    DotsTurn.ode_steps = 8 if small else 10
    with torch.autocast("cuda", dtype=CUDA_DTYPE):
        model.talker_initial_silence = initial_silence_patches(model.dots, DEFAULT_INITIAL_SILENCE_PATCHES)
        voice = voice_condition(model, load_wave("voices/serena_en_ref_16k.wav"), device)

    metadata = checkpoint_metadata(checkpoint)
    header = metadata["header_frames"]
    return partial(
        LiveDuplexSession, model, layout, mode="qa", g_cond=voice, speech_delay=0,
        header_tail=layout.header_ids[1:] if header in (0, 1) else None,
        decision_with_word=header == 0, talker_number_words=metadata["talker_number_words"],
        force_reply_after=DEFAULT_FORCE_REPLY_AFTER, **DECODE_PRESETS[checkpoint_preset(checkpoint)],
    )


def render(session, samples, destination):
    """Keep the recorded pauses. The model clock advances on input frames, independent of GPU speed."""
    recording = CallRecorder(destination.parent, destination.name, {}, stereo=True)
    recording.audio_in(samples.tobytes())
    pcm = torch.from_numpy(samples).float() / 32768
    padded = torch.nn.functional.pad(pcm, (0, -len(pcm) % FRAME))
    try:
        for block in padded.split(FRAME):
            for event in session.push_audio(block):
                recording.event(event)

        # Flush encoder lookahead and give even a late final turn time to start and finish.
        silence = torch.zeros(FRAME)
        quiet = 0
        # Allow 3.2 s for a reply to start, then stop after 1.2 s idle. Cap the tail at 40 s.
        for elapsed in range(1, 501):
            events = session.push_audio(silence)
            for event in events:
                recording.event(event)
            quiet = 0 if events or session.reply or session.draining else quiet + 1
            if elapsed >= 40 and quiet >= 15:
                break
        else:
            print("Reached the 40-second reply limit. The final reply may be incomplete.")
    finally:
        for event in session.close():
            recording.event(event)
        recording.close()
    if not recording.patches:
        raise RuntimeError("No speech generated. Try a clearer recording or the greeting example.")


def run(checkpoint):
    # Keep the weights across cell runs. Each input starts a fresh session, including the encoder and VAD.
    new_session = load_model_once(checkpoint)
    for line in sys.stdin:
        folder = Path(line.rstrip("\n"))
        samples, rate = sf.read(folder / "input.wav", dtype="int16")
        if rate != SAMPLE_RATE or samples.ndim != 1 or not len(samples):
            raise ValueError("Expected a nonempty 16 kHz mono WAV.")
        print("Generating the second channel…", flush=True)
        render(new_session(), samples, folder / "output")
        print(f"\nready {folder}", flush=True)


if __name__ == "__main__":
    run(Path(sys.argv[1]))
