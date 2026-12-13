"""The AmphionLive-1.0 duplex model, for inference: build it and load a checkpoint.

Parts (module names match the checkpoint's state dicts):

- Thinker: MiMo-V2.6-Distill-Qwen-9B (``Qwen3_5ForCausalLM``, text stack only) reading one slot per 80 ms frame.
- User channel: a frozen cache-aware Nemotron streaming encoder (``encoder.py``) and ``audio_proj``, an MLP from
  encoder frames to Thinker embeddings.
- ``fusion``: mixes each slot's text (or yield) embedding with the user's audio embedding over a causal 38-frame
  window (``UserChannelFusion``).
- ``control_head`` / ``control_embedding``: the yield head (slot 0 = stop talking) and the embedding the next slot
  reads after a yield.
- Talker: dots.tts (``third_party/dots.tts``), speaking each reply patch by patch (160 ms), with ``bridge`` adding a
  projection of the Thinker state that wrote each text token to that token's dots embedding.

Native checkpoints contain ``audio_proj.pt``, ``heads.pt`` and either ``lm.pt`` or ``lora.pt``. For LoRA,
``load_thinker_weights`` reads the rank, alpha and base from ``duplex_config.json`` and merges the adapters
at load time. The optional pair ``bridge.pt`` and ``dots_core.pt`` supplies the trained Talker. See the
serving guide for released checkpoints and the Talker fallback.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Optional

import torch
import torch.nn.functional as F
from torch import nn

from amphionlive1.precision import CUDA_DTYPE
from amphionlive1 import fused_norm
from amphionlive1.encoder import ENCODER_DIM, NemotronStreamingEncoder
from amphionlive1.interleave_config import interleave_config
from amphionlive1.checkpoint import (
    HF_FILES, checkpoint_files, checkpoint_metadata, is_merged_hf_checkpoint, read_hf_heads, validate_checkpoint,
)
from amphionlive1.yield_head import CausalAudioYieldHead, audio_yield_is_banded, validate_audio_yield_checkpoint

REPO_ROOT = Path(__file__).resolve().parents[1]


def _dots_source() -> Path:
    return Path(os.environ.get('AMPHIONLIVE_DOTS_SRC') or os.environ.get('FLEXISLM_DOTS_SRC')
                or REPO_ROOT / 'third_party/dots.tts/src')


DOTS_SRC = _dots_source()

SPEECH_DELAY_FRAMES = 2       # a reply's first dots patch is generated two frames after its first text slot
FRAMES_PER_PATCH = 2          # one dots patch (160 ms) per two 80 ms frames
USER_FRAME_LAG = 1            # frame f hears the encoder frame over audio block f - 1
CONTROL_SLOTS = 5
YIELD_SLOT = 0
DOTS_YIELD_TOKEN = '<|audio_gen_yield|>'


def dots_on_path() -> None:
    if not (DOTS_SRC / 'dots_tts').is_dir():
        raise FileNotFoundError(f'dots.tts source not found at {DOTS_SRC} (see README: third_party/dots.tts)')
    if str(DOTS_SRC) not in sys.path:
        sys.path.insert(0, str(DOTS_SRC))


class AudioProjector(nn.Module):
    """LayerNorm, then a two-layer MLP from encoder frames to Thinker embeddings."""

    def __init__(self, in_dim: int = ENCODER_DIM, hidden_size: int = 4096):
        super().__init__()
        self.norm = nn.LayerNorm(in_dim)
        self.fc1 = nn.Linear(in_dim, hidden_size)
        self.fc2 = nn.Linear(hidden_size, hidden_size)

    def forward(self, x):
        return self.fc2(F.gelu(self.fc1(self.norm(x))))


class Thinker(nn.Module):
    """The MiMo text stack plus the user-audio encoder and projector."""

    def __init__(self, mimo_path: str, encoder: NemotronStreamingEncoder, attn_implementation: str = 'sdpa',
                 *, nf4_device=None):
        super().__init__()
        from transformers import AutoConfig

        if AutoConfig.from_pretrained(mimo_path).model_type == 'qwen3':
            from transformers.models.qwen3 import Qwen3ForCausalLM as CausalLM
        else:
            # MiMo's Hub config advertises conditional generation. Use only its language model.
            from transformers.models.qwen3_5 import Qwen3_5ForCausalLM as CausalLM
        options = {}
        if nf4_device is not None:
            from transformers import BitsAndBytesConfig
            options["device_map"] = {"": nf4_device}
            options["quantization_config"] = BitsAndBytesConfig(
                load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_use_double_quant=True,
                bnb_4bit_compute_dtype=CUDA_DTYPE)
        self.lm = CausalLM.from_pretrained(mimo_path, dtype=CUDA_DTYPE,
                                           attn_implementation=attn_implementation, **options)
        self.lm.requires_grad_(False)
        self.encoder = encoder
        self.audio_proj = AudioProjector(encoder.dim, self.lm.config.hidden_size)

    def _causal(self):
        return self.lm


class _WindowLayer(nn.Module):
    """Pre-norm GELU block whose attention reaches ``lookback`` earlier frames."""

    def __init__(self, dim: int, num_heads: int, ffn_dim: int, lookback: int):
        super().__init__()
        self.num_heads, self.lookback = num_heads, lookback
        self.norm1 = nn.LayerNorm(dim)
        self.qkv = nn.Linear(dim, 3 * dim)
        self.out_proj = nn.Linear(dim, dim)
        self.norm2 = nn.LayerNorm(dim)
        self.linear1 = nn.Linear(dim, ffn_dim)
        self.linear2 = nn.Linear(ffn_dim, dim)
        self.relative_bias = nn.Parameter(torch.zeros(num_heads, lookback + 1))

    def forward(self, x: torch.Tensor, *, query_chunk_size: int | None = None) -> torch.Tensor:
        """Use the chunked path for training and any call that records gradients.

        For teacher-forced evaluation with the training numerics, pass a
        query chunk size of 256 explicitly, even in eval/no-grad mode.
        Query chunks preserve the configured lookback across boundaries.
        """
        b, t, d = x.shape
        w = self.lookback
        q, k, v = self.qkv(self.norm1(x)).view(b, t, 3, self.num_heads, d // self.num_heads).permute(2, 0, 3, 1, 4)
        if query_chunk_size is None and (self.training or torch.is_grad_enabled()):
            query_chunk_size = 256

        if query_chunk_size is None:
            index = torch.arange(t, device=x.device)
            distance = index[:, None] - index[None, :]
            bias = self.relative_bias[:, distance.clamp(0, w)]
            bias = bias.masked_fill((distance < 0) | (distance > w), float('-inf'))
            attn = F.scaled_dot_product_attention(q, k, v, attn_mask=bias.to(q.dtype).unsqueeze(0))
        else:
            if query_chunk_size < 1:
                raise ValueError("query_chunk_size must be positive")
            windows = []
            for start in range(0, t, query_chunk_size):
                end = min(t, start + query_chunk_size)
                lo = max(0, start - w)
                distance = (torch.arange(start, end, device=x.device)[:, None]
                            - torch.arange(lo, end, device=x.device)[None, :])
                # Embedding lookup avoids the contended backward of gathering the bias by advanced indexing.
                bias = F.embedding(distance.clamp(0, w), self.relative_bias.t()).permute(2, 0, 1)
                bias = bias.masked_fill((distance < 0) | (distance > w), float('-inf'))
                windows.append(F.scaled_dot_product_attention(
                    q[:, :, start:end], k[:, :, lo:end], v[:, :, lo:end], attn_mask=bias.to(q.dtype).unsqueeze(0)
                ))
            attn = torch.cat(windows, dim=2)

        x = x + self.out_proj(attn.transpose(1, 2).reshape(b, t, d))
        return x + self.linear2(F.gelu(self.linear1(self.norm2(x))))


class UserChannelFusion(nn.Module):
    """The Thinker input per slot: the carrier (the text or yield embedding on open slots, the user embedding on
    closed ones) plus ``open_user_scale * user`` on open slots plus ``residual_scale * up(LN(window))``, where the
    window is a causal ``window_frames`` band over ``carrier_proj(carrier) + user_proj(user)``.

    ``open_user_norm`` (V5 checkpoints, whose fusion state holds ``text_rms``): the open-slot user term is each
    frame's user embedding scaled to RMS ``text_rms``, as in training (Duplex models.duplex.UserChannelFusion)."""

    def __init__(self, hidden_size: int, *, dim: int = 1024, window_frames: int = 38, num_layers: int = 2,
                 num_heads: int = 8, ffn_mult: int = 4, open_user_norm: bool = False):
        super().__init__()
        self.hidden_size, self.dim, self.window_frames = int(hidden_size), int(dim), int(window_frames)
        self.carrier_proj = nn.Linear(hidden_size, dim, bias=False)
        self.user_proj = nn.Linear(hidden_size, dim, bias=False)
        self.window_pad = nn.Parameter(torch.zeros(dim))
        lookback = self.window_frames - 1
        self.window_transformer = nn.ModuleList(
            _WindowLayer(dim, num_heads, ffn_mult * dim, lookback // num_layers + int(i < lookback % num_layers))
            for i in range(num_layers))
        self.norm = nn.LayerNorm(dim)
        self.up_proj = nn.Linear(dim, hidden_size, bias=False)
        self.residual_scale = nn.Parameter(torch.zeros(()))
        self.open_user_scale = nn.Parameter(torch.zeros(()))
        self.open_user_norm = bool(open_user_norm)
        if self.open_user_norm:
            self.register_buffer('text_rms', torch.zeros(()))

    def window(self, z: torch.Tensor) -> torch.Tensor:
        pad = self.window_pad.to(z.dtype).expand(z.shape[0], self.window_frames - 1, -1)
        x = torch.cat([pad, z], dim=1)
        for layer in self.window_transformer:
            x = layer(x)
        return x[:, self.window_frames - 1:]

    def forward(self, text: torch.Tensor, user: torch.Tensor, closed: torch.Tensor,
                history: Optional[torch.Tensor] = None):
        """text, user [B, T, H]; closed [B, T]. ``history`` [B, W, dim]: earlier ``z`` (incremental decode).
        Returns the Thinker input [B, T, H] and this call's ``z``."""
        closed = closed.unsqueeze(-1)
        carrier = torch.where(closed, user, text)
        z = self.carrier_proj(carrier) + self.user_proj(user)
        if history is None:
            window = self.window(z)
        else:
            window = self.window(torch.cat([history, z], dim=1))[:, history.shape[1]:]
        open_user = torch.where(closed, torch.zeros_like(user), user)
        if self.open_user_norm:
            rms = open_user.float().pow(2).mean(-1, keepdim=True).add(1e-6).sqrt()
            open_user = (open_user.float() * (self.text_rms / rms)).to(user.dtype)
        return carrier + self.open_user_scale * open_user + self.residual_scale * self.up_proj(self.norm(window)), z


def checkpoint_open_user_norm(heads: dict) -> bool:
    return 'text_rms' in heads.get('fusion', {})


class ThinkerTalkerBridge(nn.Module):
    """``text_scale * W(LN(h))``: what the Thinker state ``h`` adds to a dots text-token embedding."""

    def __init__(self, thinker_dim: int = 4096, talker_dim: int = 1536):
        super().__init__()
        self.norm = nn.LayerNorm(thinker_dim)
        self.proj = nn.Linear(thinker_dim, talker_dim, bias=False)
        self.text_scale = nn.Parameter(torch.tensor(0.0))

    def condition(self, hidden: torch.Tensor) -> torch.Tensor:
        return self.text_scale * self.proj(self.norm(hidden))


class AmphionLiveDuplex(nn.Module):
    """Thinker, fusion, yield head and (optionally) dots with its bridge, plus the MiMo token ids the loop needs."""

    def __init__(self, thinker: Thinker, dots, tokenizer, *, fusion_dim: int = 1024, fusion_window: int = 38,
                 yield_audio_config: Optional[dict] = None, yield_audio_banded: bool = False,
                 open_user_norm: bool = False, interleave: Optional[dict] = None):
        super().__init__()
        self.thinker, self.dots = thinker, dots
        hidden = int(thinker.lm.config.hidden_size)
        self.interleave = interleave_config(interleave)
        if self.interleave and (open_user_norm or yield_audio_config is not None):
            raise ValueError('interleaved checkpoints cannot contain fusion/direct-audio yield branches')
        self.fusion = None if self.interleave else UserChannelFusion(hidden, dim=fusion_dim, window_frames=fusion_window,
                                        open_user_norm=open_user_norm)
        self.control_embedding = nn.Embedding(CONTROL_SLOTS, hidden)
        self.control_head = nn.Linear(hidden, CONTROL_SLOTS)
        self.audio_yield_head = None
        if yield_audio_config is not None:
            options = dict(yield_audio_config)
            audio_dim = int(thinker.encoder.dim)
            if options.pop('audio_dim', audio_dim) != audio_dim:
                raise ValueError('yield audio_dim must match the frozen encoder')
            self.audio_yield_head = CausalAudioYieldHead(hidden, audio_dim,
                                                        window_layer=_WindowLayer if yield_audio_banded else None,
                                                        **options)
        self.bridge = None if dots is None else ThinkerTalkerBridge(hidden, int(dots.core.llm.config.hidden_size))
        self.mimo_tokenizer = tokenizer
        self.pad_id = int(tokenizer.pad_token_id)
        self.im_start = int(tokenizer.convert_tokens_to_ids('<|im_start|>'))
        self.im_end = int(tokenizer.convert_tokens_to_ids('<|im_end|>'))
        self.tool_call_ids = (int(tokenizer.convert_tokens_to_ids('<tool_call>')),
                              int(tokenizer.convert_tokens_to_ids('</tool_call>')))
        self.user_lag = USER_FRAME_LAG

    def _causal(self):
        return self.thinker._causal()

    def project_user(self, frames: torch.Tensor) -> torch.Tensor:
        proj = self.thinker.audio_proj
        return proj(frames.to(dtype=next(proj.parameters()).dtype))


# Older callers and serialized models can still resolve the original class name.
FlexiSLMDuplex = AmphionLiveDuplex


def load_dots_tokenizer(dots_path: str):
    """dots' tokenizer plus the duplex yield token."""
    from transformers import AddedToken, AutoTokenizer
    tok = AutoTokenizer.from_pretrained(dots_path, local_files_only=True)
    if DOTS_YIELD_TOKEN not in tok.get_vocab():
        tok.add_tokens([AddedToken(DOTS_YIELD_TOKEN, special=True, normalized=False)], special_tokens=True)
    return tok


def grow_embeddings(llm, size: int) -> None:
    """Grow ``llm``'s vocabulary to ``size``; each new row is the mean of the old rows, the same at every load.
    (``resize_token_embeddings`` draws new rows at random; the torch RNG it uses is left as it was.)"""
    old = llm.get_input_embeddings().weight.shape[0]
    with torch.random.fork_rng(devices=[]):
        llm.resize_token_embeddings(size, mean_resizing=False)
    with torch.no_grad():
        for table in {id(t): t for t in (llm.get_input_embeddings(), llm.get_output_embeddings())
                      if t is not None}.values():
            weight = table.weight
            weight[old:] = weight[:old].float().mean(0).to(weight.dtype)
            bias = getattr(table, 'bias', None)
            if bias is not None and bias.shape[0] == weight.shape[0]:
                bias[old:] = 0


def load_dots(dots_path: str, device):
    """dots.tts from its release, its vocabulary grown by ``<|audio_gen_yield|>`` (a checkpoint's ``dots_core.pt``
    then replaces every weight; without one, e.g. a text-only talker, the yield row is ``grow_embeddings``'s mean
    row: the yield step's output is thrown away, but the same weights load every time)."""
    dots_on_path()
    from dots_tts.models.dots_tts.model import DotsTtsModel
    if os.environ.get("AMPHIONLIVE_LOW_RAM") == "1":
        from accelerate import init_empty_weights
        from safetensors.torch import load_file

        class MappedDots(DotsTtsModel):
            def __init__(self, *args, **kwargs):
                # Keep real rotary and filter buffers. Parameters take their storage
                # directly from the mapped release files after construction.
                with init_empty_weights(include_buffers=False):
                    super().__init__(*args, **kwargs)

            @classmethod
            def _load_artifact_module(cls, module, path):
                state = cls._restore_artifact_state_dict(load_file(path), module)
                module.load_state_dict(state, assign=True)
                return module

        dots = MappedDots.from_pretrained(dots_path)
    else:
        dots = DotsTtsModel.from_pretrained(dots_path)
    tok = load_dots_tokenizer(dots_path)
    if len(tok) != len(dots.tokenizer):
        grow_embeddings(dots.core.llm, len(tok))
        dots.tokenizer = tok
        dots.core.tokenizer = tok
    return dots.to(device)


def prepare_talker_llm_nf4(core):
    """Replace decoder-block linears on CPU. Linear4bit packs them on transfer to CUDA."""
    from bitsandbytes.nn import Linear4bit

    for block in core._llm_base_model().layers:
        for parent in (block.self_attn, block.mlp):
            for name, linear in list(parent.named_children()):
                if isinstance(linear, nn.Linear):
                    quant = Linear4bit(linear.in_features, linear.out_features, bias=linear.bias is not None,
                                       compute_dtype=torch.bfloat16, quant_type='nf4', compress_statistics=True)
                    quant.load_state_dict(linear.state_dict())
                    setattr(parent, name, quant.eval())


def checkpoint_fusion_window(heads: dict) -> int:
    # Each fusion layer learns one relative-bias column per accessible frame, including the current one.
    return 1 + sum(tensor.shape[-1] - 1 for name, tensor in heads['fusion'].items()
                   if name.startswith('window_transformer.') and name.endswith('.relative_bias'))


def thinker_lora_base(meta: dict, cfg: dict) -> Optional[Path]:
    """The ``lm.pt`` a LoRA checkpoint's adapters were trained on, or None for ``mimo_path`` as released.

    ``thinker_base`` in the model config overrides it (``pretrained``, or an ``lm.pt`` path): a copied checkpoint
    whose training-time base path does not exist here. Otherwise the checkpoint's ``init_from``: a Stage-3
    checkpoint (its ``lm.pt``), or an ASR LoRA checkpoint (``asr_lora_config.json``), whose own base is a Stage-3
    ``lm.pt`` or the released MiMo."""
    override = cfg.get('thinker_base')
    if override:
        return None if override == 'pretrained' else Path(override)
    init = Path(meta.get('init_from') or '')
    if (init / 'asr_lora_config.json').is_file():
        asr = json.loads((init / 'asr_lora_config.json').read_text())
        if asr.get('base_lm_checkpoint'):
            return Path(asr['base_lm_checkpoint']) / 'lm.pt'
        if Path(asr['base_lm_pretrained']).name != Path(cfg['mimo_path']).name:
            raise ValueError(f'{init} adapts {asr["base_lm_pretrained"]}, not mimo_path {cfg["mimo_path"]}')
        return None
    if (init / 'lm.pt').is_file():
        return init / 'lm.pt'
    raise FileNotFoundError(f'LoRA checkpoint base {init} not found; set thinker_base in the model config')


@torch.no_grad()
def merge_lora(lm: nn.Module, adapters: dict, scale: float) -> int:
    """``W += scale * B @ A`` for every adapted linear of ``lm`` (peft's ``base_model.model.<module>.lora_{A,B}.weight``
    keys), summed in fp32. Returns the number of merged weights."""
    pairs: dict[str, dict] = {}
    for key, value in adapters.items():
        stem, which = key.removeprefix('base_model.model.').rsplit('.lora_', 1)
        if which not in ('A.weight', 'B.weight'):
            raise ValueError(f'unexpected LoRA tensor {key}')
        pairs.setdefault(stem, {})[which[0]] = value
    params = dict(lm.named_parameters())
    missing = [stem for stem in pairs if stem + '.weight' not in params]
    if missing or any(len(ab) != 2 for ab in pairs.values()):
        raise ValueError(f'LoRA adapters do not match the Thinker: {missing[:3] or "unpaired A/B"}')
    for stem, ab in pairs.items():
        weight = params[stem + '.weight']
        a, b = ab['A'].to(weight.device, torch.float32), ab['B'].to(weight.device, torch.float32)
        weight.copy_((weight.float() + scale * (b @ a)).to(weight.dtype))
    return len(pairs)


def thinker_model_path(cfg: dict, checkpoint=None) -> str:
    if checkpoint is not None and is_merged_hf_checkpoint(checkpoint):
        return str(checkpoint)
    return cfg['mimo_path']


def load_thinker_weights(thinker: 'Thinker', ckpt: Path, cfg: dict, device) -> None:
    """Load the projector and any weights beyond the Thinker's pretrained model."""
    # State dicts go through host memory: a second copy of the 18 GB Thinker does not fit beside it on a 40 GB card.
    thinker_file, projector_file, _ = checkpoint_files(ckpt)
    hf_export = projector_file == HF_FILES[1]
    if hf_export:
        from safetensors.torch import load_file

        projector = load_file(ckpt / projector_file)
    else:
        projector = torch.load(ckpt / projector_file, map_location='cpu')
    if projector['fc2.weight'].shape != thinker.audio_proj.fc2.weight.shape:
        raise ValueError(f'{ckpt}: audio projector does not match the Thinker at {thinker_model_path(cfg, ckpt)}')
    thinker.audio_proj.load_state_dict(projector)
    if is_merged_hf_checkpoint(ckpt):
        thinker.to(device)
    elif thinker_file == 'lm.pt':
        thinker.lm.load_state_dict(torch.load(ckpt / thinker_file, map_location='cpu'))
        thinker.to(device)
    else:
        meta = checkpoint_metadata(ckpt)
        settings = meta.get('thinker_lora')
        if not settings:
            raise ValueError(f'{ckpt}: missing thinker_lora settings in duplex_config.json')
        base = None
        if not hf_export or cfg.get('thinker_base') or meta.get('init_from'):
            base = thinker_lora_base(meta, cfg)
        if base is not None:
            thinker.lm.load_state_dict(torch.load(base, map_location='cpu'))
        adapters = (load_file(ckpt / thinker_file) if hf_export
                    else torch.load(ckpt / thinker_file, map_location='cpu'))
        if hf_export and any(t.shape[0] != int(settings['rank'])
                             for name, t in adapters.items() if name.endswith('.lora_A.weight')):
            raise ValueError(f'{ckpt}: LoRA tensors do not match the configured rank {settings["rank"]}')
        thinker.to(device)
        merged = merge_lora(thinker.lm, adapters, float(settings['alpha']) / float(settings['rank']))
        print(f'[model] merged {merged} LoRA weights (rank {settings["rank"]}, alpha {settings["alpha"]}) into '
              f'{base or cfg["mimo_path"]}', flush=True)


def talker_bridge_enabled(cfg: dict) -> bool:
    """``talker_bridge: false`` in the model config: the talker gets the reply text only, no Thinker states.
    Required for a dots.tts that was not trained with the bridge (e.g. a post-trained release used as ``dots_path``)."""
    return cfg.get('talker_bridge', True) is not False


def talker_weights(ckpt: Path, talker_from: Optional[str] = None) -> Optional[Path]:
    """Where the talker's ``bridge.pt`` and ``dots_core.pt`` come from: ``talker_from`` (another checkpoint's
    talker), else the checkpoint. None when it has none (trained without speech): dots.tts as released, with the
    bridge at its zero init, so the talker reads the reply text alone."""
    for source in ([Path(talker_from)] if talker_from else []) + [Path(ckpt)]:
        if (source / 'dots_core.pt').is_file() and (source / 'bridge.pt').is_file():
            return source
        if talker_from and source == Path(talker_from):
            raise FileNotFoundError(f'talker_from {talker_from} has no bridge.pt and dots_core.pt')
    return None


def load_thinker_tokenizer(cfg: dict, checkpoint=None):
    from transformers import AutoTokenizer

    merged = checkpoint is not None and is_merged_hf_checkpoint(checkpoint)
    tokenizer = AutoTokenizer.from_pretrained(thinker_model_path(cfg, checkpoint), local_files_only=merged)
    # Dense Qwen3 was trained with these tokens in its unused vocabulary rows and MiMo's chat template.
    audio_tokens = ['<|audio_start|>', '<|audio_end|>', '<|audio_pad|>']
    if any(tokenizer.convert_tokens_to_ids(token) in (None, tokenizer.unk_token_id) for token in audio_tokens):
        if merged:
            raise ValueError(f'{checkpoint}: merged Thinker tokenizer is missing the audio tokens')
        tokenizer.add_tokens(audio_tokens, special_tokens=True)
        template_source = cfg.get('mimo_template_tokenizer', 'XiaomiMiMo/MiMo-V2.6-Distill-Qwen-9B')
        tokenizer.chat_template = AutoTokenizer.from_pretrained(template_source).get_chat_template()
    if merged:
        tokenizer.get_chat_template()  # Fail at startup if the bundled template is missing.
    return tokenizer


def load_model(cfg: dict, checkpoint: str, device, *, with_dots: bool = True):
    """The model on ``device`` with ``checkpoint``'s weights, in eval mode, and the MiMo tokenizer.
    ``with_dots=False`` leaves the talker out (it runs in its own process, ``talker.ProcessTalker``)."""
    ckpt = Path(checkpoint)
    _, _, heads_file = validate_checkpoint(ckpt)
    tokenizer = load_thinker_tokenizer(cfg, ckpt)
    encoder = NemotronStreamingEncoder(cfg['encoder_path'], cfg['att_context_size'])
    thinker_path = thinker_model_path(cfg, ckpt)
    quantized = os.environ.get('AMPHIONLIVE_THINKER_NF4') == '1'
    if quantized and (not is_merged_hf_checkpoint(ckpt) or torch.device(device).type != 'cuda'):
        raise ValueError("4-bit Thinker loading requires a merged Hugging Face checkpoint on CUDA")
    thinker = Thinker(thinker_path, encoder, attn_implementation=cfg.get('attn_implementation', 'sdpa'),
                      nf4_device=device if quantized else None)
    load_thinker_weights(thinker, ckpt, cfg, device)
    thinker.audio_proj.float()
    dots = load_dots(cfg['dots_path'], device) if with_dots else None
    heads = (read_hf_heads(ckpt / heads_file) if heads_file == HF_FILES[2]
             else torch.load(ckpt / heads_file, map_location='cpu'))
    layout = interleave_config(heads.get('interleave_config'))
    if 'duplex_interleave' in cfg and interleave_config(cfg['duplex_interleave']) != layout:
        raise ValueError('checkpoint/config interleave mismatch')
    if layout and 'fusion' in heads:
        raise ValueError('interleaved checkpoint contains obsolete fusion weights')
    fusion_window = (checkpoint_fusion_window(heads) if heads.get('yield_audio_config') is not None
                     else int(cfg.get('fusion_window_frames', 38)))
    model = AmphionLiveDuplex(thinker, dots, tokenizer, fusion_dim=int(cfg.get('fusion_dim', 1024)),
                           fusion_window=fusion_window,
                           yield_audio_config=cfg.get('yield_audio_head', heads.get('yield_audio_config')),
                           yield_audio_banded=audio_yield_is_banded(heads),
                           open_user_norm=checkpoint_open_user_norm(heads), interleave=layout)
    metadata = checkpoint_metadata(ckpt)
    model.delay = int(metadata.get('speech_delay_frames', cfg.get('speech_delay_frames', 2)))
    validate_audio_yield_checkpoint(model, heads)
    if model.fusion is not None:
        model.fusion.load_state_dict(heads['fusion'])
    model.control_embedding.load_state_dict(heads['control_embedding'])
    model.control_head.load_state_dict(heads['control_head'])
    if model.fusion is not None:
        model.fusion.to(device)
    model.control_embedding.to(device)
    model.control_head.to(device)
    if model.audio_yield_head is not None:
        model.audio_yield_head.load_state_dict(heads['audio_yield_head'])
        model.audio_yield_head.to(device)
    if dots is not None:
        source = talker_weights(ckpt, cfg.get('talker_from'))
        if not talker_bridge_enabled(cfg):
            model.bridge = None
        if source is not None:
            if model.bridge is not None:
                model.bridge.load_state_dict(torch.load(source / 'bridge.pt', map_location='cpu'))
            dots.core.load_state_dict(torch.load(source / 'dots_core.pt', map_location='cpu'))
        if model.bridge is not None:
            model.bridge.to(device)
    model.eval()
    from amphionlive1.live_encoder import build_silence_prime
    prime_frames = cfg.get('encoder_prime_frames', 76)
    encoder.silence_prime = build_silence_prime(encoder, prime_frames)
    print(f'[model] speech encoder prime: {prime_frames} frames', flush=True)
    if dots is not None:
        dots.set_optimize(False)
    # Speak first (V4.2 on, Duplex fused_call_after_reply): a reply's tool call follows its words as a tool-only
    # message; the frame loops write it without cutting the reply that is still being spoken.
    model.call_after_reply = bool(metadata.get('fused_call_after_reply'))
    # Optional decode optimisation, off unless AMPHION_FUSED_NORM=1: one Triton kernel per RMSNorm
    # instead of the eager upcast/pow/mean/rsqrt/downcast chain (105 norms per step). Measured on
    # H20: 10.773 -> 8.882 ms/step with an identical token trace; see benchmarks/h20-v41-fused-norm-20261117.md.
    if fused_norm.install_from_env(model):
        print('[norm] fused Triton RMSNorm enabled (AMPHION_FUSED_NORM)', flush=True)
    return model, tokenizer
