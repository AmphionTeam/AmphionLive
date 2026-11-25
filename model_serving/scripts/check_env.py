"""Check that this environment can run the server: packages, GPU, base models and (optionally) a checkpoint.

    python scripts/check_env.py [--checkpoint /path/to/checkpoint-4000] [--config config/model.yaml]
"""
import argparse
import importlib
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
ok = True


def check(label, fn):
    global ok
    try:
        detail = fn()
        print(f'  ok    {label}' + (f'  ({detail})' if detail else ''))
    except Exception as error:      # report every problem, not only the first
        ok = False
        print(f'  FAIL  {label}: {type(error).__name__}: {error}')


def version(name):
    return importlib.import_module(name).__version__


ap = argparse.ArgumentParser()
ap.add_argument('--checkpoint')
ap.add_argument('--config', default=str(ROOT / 'config/model.yaml'))
args = ap.parse_args()

print('packages')
check('python 3.12', lambda: sys.version.split()[0] if sys.version_info[:2] == (3, 12) else (_ for _ in ()).throw(
    RuntimeError(f'python {sys.version.split()[0]}')))
check('torch', lambda: version('torch'))
check('CUDA GPU', lambda: __import__('torch').cuda.get_device_name(0))
check('transformers with Qwen3.5', lambda: (importlib.import_module('transformers.models.qwen3_5'), version('transformers'))[1])
check('NeMo ASR modules', lambda: (importlib.import_module('nemo.collections.asr.modules'), version('nemo'))[1])
check('websockets', lambda: version('websockets'))


def dots():
    from amphionlive1.model import DOTS_SRC, dots_on_path
    dots_on_path()
    importlib.import_module('dots_tts.models.dots_tts.model')
    return str(DOTS_SRC)


check('dots.tts', dots)
check('amphionlive1', lambda: (importlib.import_module('amphionlive1.layout'), 'frontend contract hash ok')[1])

print('models')
import yaml
cfg = yaml.safe_load(open(args.config))
for key in ('mimo_path', 'encoder_path', 'dots_path'):
    check(f'{key}: {cfg[key]}', lambda p=cfg[key]: None if Path(p).exists() else (_ for _ in ()).throw(
        FileNotFoundError('missing (edit config/model.yaml)')))
if args.checkpoint:
    ckpt = Path(args.checkpoint)
    # lm.pt, or lora.pt for LoRA checkpoints; no talker files for checkpoints trained without speech (dots as released).
    thinker = 'lm.pt' if (ckpt / 'lm.pt').is_file() or not (ckpt / 'lora.pt').is_file() else 'lora.pt'
    talker = ('bridge.pt', 'dots_core.pt') if (ckpt / 'bridge.pt').is_file() or (ckpt / 'dots_core.pt').is_file() else ()
    for name in (thinker, 'audio_proj.pt', 'heads.pt') + talker:
        check(f'checkpoint {name}', lambda n=name: None if (ckpt / n).is_file() else (_ for _ in ()).throw(
            FileNotFoundError(str(ckpt / n))))
if cfg.get('talker_from'):
    from amphionlive1.model import talker_weights
    check('trained Talker donor', lambda: str(talker_weights(Path(args.checkpoint or '.'), cfg['talker_from'])))
print('all good' if ok else 'some checks failed')
sys.exit(0 if ok else 1)
