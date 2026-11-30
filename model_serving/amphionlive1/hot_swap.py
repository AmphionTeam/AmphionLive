"""Another checkpoint of the same model, swapped into the running batched server without a restart.

Every weight is copied into the tensor it replaces (``load_state_dict`` onto the loaded modules), so the captured
CUDA graphs and compiled talker steps, which hold those tensors' addresses, stay valid and no second copy of the
model needs GPU memory: the new weights stream through host memory (``mmap``). Only the files that differ from the
current checkpoint are loaded (by the sha256 in their ``.receipt.json`` when both have one).

The engine runs the swap on its own thread once no session is open, and refuses new sessions meanwhile
(``/status`` reports capacity 0, so a gateway queues its callers); the prompt prefixes cached with the old weights
are dropped and rebuilt. Trigger: ``kill -USR1 <server pid>`` after writing ``--swap-file`` (JSON:
``{"checkpoint": "/path/to/checkpoint-9000", "header_frames": "1", "talker_number_words": "on"}``); the result goes
to the same path with ``.result`` appended.

Only the Thinker side swaps this way. The talker's dots are fused for speed when they load (``set_optimize``: q/k/v
and adaLN into single projections) and the batched DiT and dots LLM pools keep their own copies of those weights, so
a checkpoint whose ``bridge.pt`` or ``dots_core.pt`` differs is refused before any weight is touched (a partial
``load_state_dict`` would leave the talker half old, half new); that needs a restart behind a standby.
"""
from __future__ import annotations

import json
import time
from pathlib import Path

import torch

from amphionlive1.checkpoint import is_hf_checkpoint
from amphionlive1.model import checkpoint_fusion_window, checkpoint_open_user_norm
from amphionlive1.yield_head import validate_audio_yield_checkpoint

THINKER_FILES = ('lm.pt', 'audio_proj.pt', 'heads.pt')
TALKER_FILES = ('bridge.pt', 'dots_core.pt')


class TalkerChanged(RuntimeError):
    """The new checkpoint's talker weights differ: not swappable in place."""


def file_digest(path: Path):
    receipt = path.with_name(path.name + '.receipt.json')
    if receipt.is_file():
        try:
            return json.loads(receipt.read_text()).get('sha256')
        except ValueError:
            return None
    return None


def changed_files(old: str, new: str, names=THINKER_FILES + TALKER_FILES) -> list[str]:
    """The checkpoint files of ``new`` that differ from ``old``; a file without a receipt on either side counts as
    changed."""
    changed = []
    for name in names:
        a, b = file_digest(Path(old) / name), file_digest(Path(new) / name)
        if a is None or b is None or a != b:
            changed.append(name)
    return changed


def _load(path: Path):
    return torch.load(path, map_location='cpu', mmap=True)


@torch.no_grad()
def swap_thinker(model, checkpoint: str, files) -> None:
    """``files`` of ``checkpoint`` into the loaded Thinker, fusion and control heads, in place."""
    ckpt = Path(checkpoint)
    if not (ckpt / 'lm.pt').is_file():
        # The adapters merge into base weights at load; swapping them in place would need the base again.
        raise ValueError(f'{ckpt} is a LoRA checkpoint (no lm.pt); restart with it instead of swapping')
    heads = _load(ckpt / 'heads.pt') if 'heads.pt' in files else None
    if heads is not None:
        if heads.get('interleave_config') != getattr(model, 'interleave', None):
            raise ValueError('interleave layout changed; restart with the new checkpoint')
        if heads.get('interleave_config') and 'fusion' in heads:
            raise ValueError('interleaved checkpoint contains fusion weights')
        validate_audio_yield_checkpoint(model, heads)
        if (heads.get('yield_audio_config') is not None
                and checkpoint_fusion_window(heads) != model.fusion.window_frames):
            raise ValueError('V4 fusion window changed; restart with the new checkpoint')
        if model.fusion is not None and checkpoint_open_user_norm(heads) != model.fusion.open_user_norm:
            raise ValueError('open-user normalization changed; restart with the new checkpoint')
    if 'lm.pt' in files:
        model.thinker.lm.load_state_dict(_load(ckpt / 'lm.pt'))
    if 'audio_proj.pt' in files:
        model.thinker.audio_proj.load_state_dict(_load(ckpt / 'audio_proj.pt'))
    if heads is not None:
        if model.fusion is not None:
            model.fusion.load_state_dict(heads['fusion'])
        model.control_embedding.load_state_dict(heads['control_embedding'])
        model.control_head.load_state_dict(heads['control_head'])
        if getattr(model, 'audio_yield_head', None) is not None:
            model.audio_yield_head.load_state_dict(heads['audio_yield_head'])
    if torch.cuda.is_available():
        torch.cuda.synchronize()


@torch.no_grad()
def swap_talker(dots, bridge, checkpoint: str, files) -> None:
    """The talker's ``files`` of ``checkpoint`` into its loaded dots and bridge, in place (bf16 stays bf16)."""
    ckpt = Path(checkpoint)
    if 'bridge.pt' in files and bridge is not None:     # a text-only talker (talker_bridge: false) has none
        bridge.load_state_dict(_load(ckpt / 'bridge.pt'))
    if 'dots_core.pt' in files:
        dots.core.load_state_dict(_load(ckpt / 'dots_core.pt'))
    if torch.cuda.is_available():
        torch.cuda.synchronize()


def swap(engine, current: str, request: dict, run_settings, log=print) -> dict:
    """Runs on the engine thread with no session open: the new weights, the run settings and fresh prompt caches.
    ``run_settings(checkpoint, request)`` gives this checkpoint's header_frames / talker_number_words."""
    t = time.time()
    checkpoint = str(request['checkpoint'])
    if not Path(checkpoint).is_dir():
        raise FileNotFoundError(f'no checkpoint at {checkpoint}')
    if is_hf_checkpoint(current) or is_hf_checkpoint(checkpoint):
        raise ValueError('Hugging Face LoRA checkpoints are merged at startup. Restart to change checkpoints.')
    run, source = run_settings(checkpoint, request)
    from amphionlive1.layout import checkpoint_contract
    old_contract, _ = checkpoint_contract(current)
    new_contract, _ = checkpoint_contract(checkpoint)
    if new_contract['sha256'] != old_contract['sha256']:
        raise ValueError('frontend contract changed; restart with the matching serving release behind a standby')
    files = changed_files(current, checkpoint)
    log(f'[swap] {current} -> {checkpoint}: {", ".join(files) or "no file changed"}; run {run} from {source}')
    thinker_files = [f for f in files if f in THINKER_FILES]
    talker_files = [f for f in files if f in TALKER_FILES]
    if talker_files and engine.talker is not None:
        raise TalkerChanged(f'talker weights differ ({", ".join(talker_files)}); restart behind a standby instead')
    old_number_words = bool(getattr(engine, 'talker_number_words', False))
    try:
        swap_thinker(engine.model, checkpoint, thinker_files)
        if engine.talker is not None:
            engine.talker.swap(checkpoint, talker_files, run['talker_number_words'])
    except Exception:
        # Never serve half of each: the current checkpoint's files go back in before the error is reported.
        log(f'[swap] failed; restoring {current}')
        swap_thinker(engine.model, current, thinker_files)
        if engine.talker is not None:
            engine.talker.swap(current, talker_files, old_number_words)
        engine.refresh_prompts()
        raise
    engine.talker_number_words = run['talker_number_words']
    header = list(engine.layout.header_ids)
    engine.header_tail = header[1:] if run['header_frames'] in (0, 1) else None
    engine.decision_with_word = run['header_frames'] == 0
    engine.speech_delay = run.get('speech_delay_frames', 2)
    engine.refresh_prompts()
    took = round(time.time() - t, 1)
    log(f'[swap] done in {took} s')
    return {'checkpoint': checkpoint, 'files': files, 'run': run, 'seconds': took}
