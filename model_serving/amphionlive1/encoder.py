"""Frozen cache-aware Nemotron FastConformer: 16 kHz waveform to 80 ms frames.

English ``nemotron-speech-streaming-en-0.6b`` was trained with attention contexts
[70, 13], [70, 6], [70, 1] and [70, 0]; multilingual ``nemotron-3.5-asr-streaming-0.6b``
lists [56, 0|1|3|6|13] (its config trains 0/3/6/13; NVIDIA reports 160 ms = [56, 1]
WER between the 80 ms and 320 ms ones). Both are ``chunked_limited`` with causal
convolutions and no feature normalization. A right context of 1 groups encoder
frames in chunks of two, so a frame sees at most one future frame (80 ms).

NeMo 2.4 has no class for the 3.5 model's language-prompt RNNT, so when
the checkpoint's model class is missing, the preprocessor and encoder are built
from its ``model_config.yaml`` and loaded from ``model_weights.ckpt``.
"""
from __future__ import annotations

from pathlib import Path

import importlib
import tarfile

import torch
import yaml
from torch import nn

SAMPLE_RATE = 16000
FRAME_SAMPLES = 1280
ENCODER_DIM = 1024


def _keep_length_sync_local(module: nn.Module) -> None:
    """Run NeMo's max-length bookkeeping without its NCCL allreduce."""
    method = module.update_max_sequence_length

    def update(seq_length, device, _method=method):
        initialized = torch.distributed.is_initialized
        torch.distributed.is_initialized = lambda: False
        try:
            return _method(seq_length, device)
        finally:
            torch.distributed.is_initialized = initialized

    module.update_max_sequence_length = update


def _class_exists(target: str) -> bool:
    module, _, name = target.rpartition('.')
    try:
        return hasattr(importlib.import_module(module), name)
    except ImportError:
        return False


def load_preprocessor_and_encoder(path: str):
    """(preprocessor, encoder, preprocessor cfg) from a .nemo, whole model or modules only."""
    folder = Path(path)
    if folder.is_dir():
        # Colab stages the two encoder assets once. mmap keeps the frozen ASR
        # decoder off the heap and avoids seeking repeatedly in a gzip stream.
        cfg = yaml.safe_load((folder / 'model_config.yaml').read_text())
        state = torch.load(folder / 'model_weights.ckpt', map_location='cpu', mmap=True)
    else:
        with tarfile.open(path) as tar:
            names = {Path(n).name: n for n in tar.getnames()}
            cfg = yaml.safe_load(tar.extractfile(names['model_config.yaml']))
            if _class_exists(cfg['target']):
                from nemo.collections.asr.models import ASRModel
                asr = ASRModel.restore_from(path, map_location='cpu')
                return asr.preprocessor, asr.encoder, dict(asr.preprocessor._cfg)
            state = torch.load(tar.extractfile(names['model_weights.ckpt']), map_location='cpu')
    from omegaconf import OmegaConf
    from nemo.collections.asr.modules import AudioToMelSpectrogramPreprocessor, ConformerEncoder
    pre_cfg = {k: v for k, v in cfg['preprocessor'].items() if k != '_target_'}
    enc_cfg = OmegaConf.to_container(OmegaConf.create({k: v for k, v in cfg['encoder'].items() if k != '_target_'}))
    preprocessor, encoder = AudioToMelSpectrogramPreprocessor(**pre_cfg), ConformerEncoder(**enc_cfg)
    for prefix, module in (('preprocessor.', preprocessor), ('encoder.', encoder)):
        sub = {k[len(prefix):]: v for k, v in state.items() if k.startswith(prefix)}
        missing, unexpected = module.load_state_dict(sub, strict=False)
        # The mel filterbank and window are buffers the preprocessor rebuilds; anything else must load.
        missing = [k for k in missing if not k.startswith('featurizer.')]
        if missing or unexpected:
            raise RuntimeError(f'{path} {prefix} missing {missing[:5]} unexpected {unexpected[:5]}')
    return preprocessor, encoder, pre_cfg


class NemotronStreamingEncoder(nn.Module):
    def __init__(self, path: str, att_context_size=(56, 1)):
        super().__init__()
        preprocessor, encoder, pre_cfg = load_preprocessor_and_encoder(path)
        self.att_context_size = [int(x) for x in att_context_size]
        encoder.set_default_att_context_size(self.att_context_size)
        if encoder.att_context_style != 'chunked_limited':
            raise ValueError(f'expected chunked_limited attention, got {encoder.att_context_style}')
        normalize = pre_cfg.get('normalize')
        if normalize not in (None, 'NA', 'none'):
            raise ValueError(f'per-utterance feature normalization ({normalize}) leaks future audio')
        self.preprocessor = preprocessor
        self.encoder = encoder
        # NeMo allreduces the current max length on every forward once this
        # process group exists. A text-only rank never enters that forward, so
        # the ranks that still have audio wait there and the others move on to
        # the gradient average. Each rank can grow its own positional buffer.
        self.encoder.sync_max_audio_length = False
        for module in self.encoder.modules():
            if hasattr(module, 'update_max_sequence_length'):
                _keep_length_sync_local(module)
        self.dim = int(encoder.d_model)
        self.requires_grad_(False)
        self.eval()

    def train(self, mode: bool = True):
        # Frozen: dropout and preprocessor dither stay off.
        return super().train(False)

    @staticmethod
    def num_frames(num_samples: torch.Tensor | int):
        """Encoder frames for a waveform: one per started 1280-sample block."""
        if isinstance(num_samples, torch.Tensor):
            return torch.div(num_samples + FRAME_SAMPLES - 1, FRAME_SAMPLES, rounding_mode='floor')
        return (int(num_samples) + FRAME_SAMPLES - 1) // FRAME_SAMPLES

    @torch.no_grad()
    def forward(self, wave: torch.Tensor, lengths: torch.Tensor):
        """wave [B, N] float at 16 kHz, lengths [B] -> frames [B, T, D] fp32, frame lengths [B].

        Frame k covers samples [1280k, 1280k + 1280). NeMo's trailing
        padding-only frame is dropped, so lengths are ceil(samples / 1280).
        """
        lengths = lengths.to(device=wave.device, dtype=torch.long)
        prime = getattr(self, 'silence_prime', None)
        prefix = prime.frames if prime is not None else 0
        if prefix:
            wave = torch.nn.functional.pad(wave, (prefix * FRAME_SAMPLES, 0))
            lengths = lengths + prefix * FRAME_SAMPLES
        # bf16 encoding drifts by about 5% relative to fp32.
        with torch.autocast(device_type=wave.device.type, enabled=False):
            feats, feat_lens = self.preprocessor(input_signal=wave.float(), length=lengths)
            encoded, encoded_lens = self.encoder(audio_signal=feats, length=feat_lens)
        frames = (torch.minimum(self.num_frames(lengths), encoded_lens) - prefix).clamp_min(0)
        encoded = encoded.transpose(1, 2)[:, prefix:prefix + int(frames.max())]
        return encoded, frames
