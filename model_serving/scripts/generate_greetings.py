#!/usr/bin/env python3
"""Render the connection greetings offline with AmphionLive's dots.tts speaker conditioning."""
import argparse
from hashlib import sha256
from pathlib import Path
import sys

import numpy as np
import soundfile as sf
import torch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from amphionlive1.greeting import GREETING_DIR, MAX_SECONDS, SAMPLE_RATE, language_directory, voice_folder
from amphionlive1.model import load_dots
from amphionlive1.talker import load_wave


def render_line(dots, prompt_audio, line: str, number: int, precision: str):
    from dots_tts.data.pipelines.tokenizing import build_generation_schedule
    from dots_tts.data.pipelines.tts_pipeline import DEFAULT_TRAIN_TEMPLATE

    schedule = build_generation_schedule(text=line, tokenizer=dots.tokenizer,
                                         template=DEFAULT_TRAIN_TEMPLATE, max_audio_tokens=30)
    inputs = {'generation_schedule': torch.tensor([schedule['schedule_ids']], device=prompt_audio.device),
              'prompt_audio': prompt_audio}
    for attempt in range(1, 9):
        torch.manual_seed(number + 9000 * attempt)
        audio = dots.generate_audio(inputs, precision=precision, ode_method='euler', num_steps=10, guidance_scale=1.2)
        pcm = audio.float().cpu().numpy().reshape(-1)
        active = np.flatnonzero(np.abs(pcm) >= 0.006)
        if not len(active) or not np.isfinite(pcm).all():
            continue
        pcm = pcm[max(0, active[0] - SAMPLE_RATE // 20):active[-1] + SAMPLE_RATE // 10]
        if SAMPLE_RATE // 2 <= len(pcm) <= MAX_SECONDS * SAMPLE_RATE:
            return pcm
    raise ValueError(f'could not render a complete greeting in {MAX_SECONDS} seconds: {line}')


@torch.no_grad()
def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dots-path', required=True, help='path to AmphionLive-1.0-Talker')
    parser.add_argument('--voices-dir', type=Path, default=ROOT / 'voices')
    parser.add_argument('--output-dir', type=Path, default=GREETING_DIR)
    parser.add_argument('--language', choices=('en', 'zh'), default='en')
    parser.add_argument('--cpu-threads', type=int, default=8)
    args = parser.parse_args()

    lines = (language_directory(GREETING_DIR, args.language) / 'lines.txt').read_text().splitlines()
    output_dir = language_directory(args.output_dir, args.language)
    output_dir.mkdir(parents=True, exist_ok=True)
    (output_dir / 'lines.txt').write_text('\n'.join(lines) + '\n')
    device = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
    if device.type == 'cpu':
        torch.set_num_threads(args.cpu_threads)
    dots = load_dots(args.dots_path, device).eval()
    dots.set_optimize(False, max_sequence_length=512)
    precision = 'float32'
    if device.type == 'cuda':
        dots.core.to(dtype=torch.bfloat16)
        precision = 'bfloat16'
    from dots_tts.utils.audio import high_quality_resample

    references = sorted(path for path in args.voices_dir.glob('*.wav') if not path.name.startswith('.'))
    for reference in references:
        voice = voice_folder(reference)
        wave = load_wave(str(reference))[None]
        prompt_audio = high_quality_resample(wave, orig_sr=16000, target_sr=SAMPLE_RATE)[0].to(device)
        folder = output_dir / voice
        folder.mkdir(parents=True, exist_ok=True)
        (folder / 'reference.sha256').write_text(sha256(reference.read_bytes()).hexdigest() + '\n')
        for number, line in enumerate(lines, 1):
            pcm = render_line(dots, prompt_audio, line, number, precision)
            sf.write(folder / f'{number:02d}.flac', pcm, SAMPLE_RATE, subtype='PCM_16')
            print(f'{voice}/{number:02d} {len(pcm) / SAMPLE_RATE:.2f}s {line}', flush=True)


if __name__ == '__main__':
    main()
