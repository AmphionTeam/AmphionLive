"""Standalone model manifest specs and chat-template prompt layouts for AmphionLive-1.0 MLX."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

INPUT_SAMPLE_RATE_HZ = 16000
OUTPUT_SAMPLE_RATE_HZ = 48000
FRAME_DURATION_MS = 80
FRAME_SAMPLES = 1280
PCM16_BYTES_PER_SAMPLE = 2
PCM16_AMPLITUDE_SCALE = 32768.0
MAX_ASSISTANT_INSTRUCTIONS_CHARS = 4000
MAX_SESSION_INSTRUCTIONS_CHARS = 12000

AMPHIONLIVE_MANIFEST_FILENAME = "amphionlive.json"
FRONTEND_CONTRACT_FILENAME = "frontend_contract.json"
DUPLEX_HEADS_FILENAME = "duplex_heads.safetensors"
CHINESE_PROMPTS_FILENAME = "system_prompts_zh.json"
DELEGATION_PROMPTS_V5_1_FILENAME = "serving_delegation_prompts_v5_1.json"

ModelArchitectureType = Literal["qwen3_5_text", "qwen3_5", "qwen3"]
YieldReadoutMode = Literal["real", "null", "either"]
SessionMode = Literal["qa", "delegation"]
PromptLanguage = Literal["en", "zh"]

SUPPORTED_BACKBONE_MODEL_TYPES: tuple[ModelArchitectureType, ...] = ("qwen3_5_text", "qwen3_5", "qwen3")
SUPPORTED_YIELD_READOUT_MODES: tuple[YieldReadoutMode, ...] = ("real", "null", "either")
SUPPORTED_SESSION_MODES: tuple[SessionMode, ...] = ("qa", "delegation")
SUPPORTED_PROMPT_LANGUAGES: tuple[PromptLanguage, ...] = ("en", "zh")

DEFAULT_MLX_AUDIO_MODEL = "mlx-community/Kokoro-82M-bf16"
DEFAULT_VOICE = "ryan"
DEFAULT_PACKAGED_VOICES: tuple[str, ...] = ("ono_anna", "ryan", "serena", "sohee", "vivian")
VOICE_FILENAME_SUFFIXES: tuple[str, ...] = ("_en_ref_16k", "_zh_ref_16k", "_ref_16k", "_ref")


def kokoro_model(value: str) -> str:
    """Accept the published Kokoro ID or its local weights before invoking the generic loader."""
    path = Path(value).expanduser()
    if value == DEFAULT_MLX_AUDIO_MODEL and not path.exists():
        return value
    try:
        config = json.loads((path / "config.json").read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ValueError(f"Use {DEFAULT_MLX_AUDIO_MODEL} or a local Kokoro directory") from exc
    # The published Kokoro config has no model_type. Check both architecture sections.
    if not isinstance(config, dict) or not {"plbert", "istftnet"} <= config.keys():
        raise ValueError(f"Expected a Kokoro configuration in {path}")
    return str(path)


DEFAULT_V5_1_DELEGATION_PROMPTS: dict[PromptLanguage, str] = {
    "en": (
        "You are a voice agent. You talk with the user; a background coding agent "
        "does the work in their workspace.\n"
        "Use an available frontend tool when it directly and fully satisfies the "
        "user's request. Use delegate for workspace tasks, and for looking things "
        "up (the web, live or recent information, specific facts, or anything the "
        "user asks to search), when the available frontend tools cannot fully "
        "handle them. Follow each tool's description and input schema."
    ),
    "zh": (
        "你是一个语音智能体。你负责和用户对话，后台的编程智能体在用户的工作区里完成实际工作。\n"
        "当某个可用的前端工具能直接、完整地满足用户的请求时，使用该工具。"
        "可用的前端工具无法完整处理的工作区任务，以及需要查找的信息（网上、实时或最新的信息、"
        "具体事实，或用户要求搜索的内容），使用 delegate。按照每个工具的描述和输入 schema 调用。"
    ),
}

DEFAULT_CHINESE_SYSTEM_PROMPTS: dict[str, str] = {
    (
        "You are a helpful voice assistant. You talk with the user by voice "
        "and answer their questions directly."
    ): "你是一名乐于助人的语音助手。你通过语音与用户交谈，直接回答用户的问题。",
    (
        "You are the voice of a coding assistant. You talk with the user; a "
        "background coding agent does the work in their workspace.\n"
        "Inputs: the user's voice; [USER TEXT #n] for typed or pasted text "
        "and [USER TEXT #n SUMMARY] for a long paste; [USER IMAGE #n] for "
        "images; [USER TYPING]; and <tool_response> events from the agent: "
        "progress, or result with done, failed or stopped.\n"
        "Use an available frontend tool when it directly and fully satisfies "
        "the user's request. Use delegate for workspace tasks, and for looking "
        "things up (the web, live or recent information, specific facts, or "
        "anything the user asks to search), when the available frontend tools "
        "cannot fully handle them. Follow each tool's description and input "
        "schema."
    ): (
        "你是一个编程助手的语音。你负责和用户对话，后台的编程智能体在用户的工作区里完成实际工作。\n"
        "输入包括：用户的语音；[USER TEXT #n] 表示用户输入或粘贴的文字，[USER TEXT #n SUMMARY] 表示长粘贴的摘要；"
        "[USER IMAGE #n] 表示图片；[USER TYPING]；以及智能体发来的 <tool_response> 事件：进度，或结果（done、failed 或 stopped）。\n"
        "当某个可用的前端工具能直接、完整地满足用户的请求时，使用该工具。"
        "可用的前端工具无法完整处理的工作区任务，以及需要查找的信息（网上、实时或最新的信息、"
        "具体事实，或用户要求搜索的内容），使用 delegate。按照每个工具的描述和输入 schema 调用。"
    ),
}


def _require_int(m: Mapping[str, Any], k: str) -> int:
    v = m.get(k)
    if isinstance(v, bool) or not isinstance(v, int):
        raise ValueError(f"Expected int for {k!r}, got {v!r}")
    return v


def _require_float(m: Mapping[str, Any], k: str) -> float:
    v = m.get(k)
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        raise ValueError(f"Expected float for {k!r}, got {v!r}")
    return float(v)


def _require_bool(m: Mapping[str, Any], k: str) -> bool:
    v = m.get(k)
    if not isinstance(v, bool):
        raise ValueError(f"Expected bool for {k!r}, got {v!r}")
    return v


def _require_str(m: Mapping[str, Any], k: str) -> str:
    v = m.get(k)
    if not isinstance(v, str):
        raise ValueError(f"Expected str for {k!r}, got {v!r}")
    return v


def _opt_int(m: Mapping[str, Any], k: str, default: int) -> int:
    return default if m.get(k) is None else _require_int(m, k)


def _opt_float(m: Mapping[str, Any], k: str, default: float) -> float:
    return default if m.get(k) is None else _require_float(m, k)


def _opt_bool(m: Mapping[str, Any], k: str, default: bool) -> bool:
    return default if m.get(k) is None else _require_bool(m, k)


def _opt_str(m: Mapping[str, Any], k: str, default: str) -> str:
    return default if m.get(k) is None else _require_str(m, k)


@dataclass(frozen=True, kw_only=True)
class YieldAudioSpec:
    audio_dim: int = 1024
    dim: int = 1024
    window_frames: int = 37
    num_layers: int = 4
    num_heads: int = 8
    ffn_mult: int = 4
    null_hidden: bool = True
    banded: bool = True

    @classmethod
    def from_mapping(cls, raw: Mapping[str, Any], *, banded: bool = True) -> YieldAudioSpec:
        return cls(
            audio_dim=_opt_int(raw, "audio_dim", 1024),
            dim=_opt_int(raw, "dim", 1024),
            window_frames=_opt_int(raw, "window_frames", 37),
            num_layers=_opt_int(raw, "num_layers", 4),
            num_heads=_opt_int(raw, "num_heads", 8),
            ffn_mult=_opt_int(raw, "ffn_mult", 4),
            null_hidden=_opt_bool(raw, "null_hidden", True),
            banded=banded,
        )


@dataclass(frozen=True, kw_only=True)
class DecodePresetSpec:
    yield_readout: YieldReadoutMode = "null"
    yield_threshold: float = 0.005
    yield_window: int = 3
    min_user_speech_frames: int = 3
    yield_speech_grace_frames: int = 3
    start_pad_bias: float = -1.5
    bias_window_start_frames: int = 10
    bias_window_end_frames: int = 38
    eos_threshold: float = 0.8

    @property
    def bias_window(self) -> tuple[int, int]:
        return (self.bias_window_start_frames, self.bias_window_end_frames)

    def with_overrides(self, overrides: Mapping[str, Any]) -> DecodePresetSpec:
        readout = self.yield_readout
        if overrides.get("yield_readout") is not None:
            raw_r = _require_str(overrides, "yield_readout")
            if raw_r not in SUPPORTED_YIELD_READOUT_MODES:
                raise ValueError(f"Unsupported yield_readout {raw_r!r}")
            readout = raw_r  # type: ignore[assignment]

        bias_start = self.bias_window_start_frames
        bias_end = self.bias_window_end_frames
        if overrides.get("bias_window") is not None:
            bw = overrides["bias_window"]
            if not isinstance(bw, (list, tuple)) or len(bw) != 2:
                raise ValueError("bias_window must be a 2-element sequence of ints")
            bias_start, bias_end = int(bw[0]), int(bw[1])

        return DecodePresetSpec(
            yield_readout=readout,
            yield_threshold=_opt_float(overrides, "yield_threshold", self.yield_threshold),
            yield_window=_opt_int(overrides, "yield_window", self.yield_window),
            min_user_speech_frames=_opt_int(
                overrides, "min_user_speech_frames", self.min_user_speech_frames
            ),
            yield_speech_grace_frames=_opt_int(
                overrides, "yield_speech_grace_frames", self.yield_speech_grace_frames
            ),
            start_pad_bias=_opt_float(overrides, "start_pad_bias", self.start_pad_bias),
            bias_window_start_frames=bias_start,
            bias_window_end_frames=bias_end,
            eos_threshold=_opt_float(overrides, "eos_threshold", self.eos_threshold),
        )


DECODE_PRESET_V3 = DecodePresetSpec(
    yield_readout="real",
    yield_threshold=0.25,
    yield_window=3,
    min_user_speech_frames=0,
    yield_speech_grace_frames=0,
    start_pad_bias=-1.5,
    bias_window_start_frames=6,
    bias_window_end_frames=38,
)

DECODE_PRESET_V4_1 = DecodePresetSpec(
    yield_readout="null",
    yield_threshold=0.005,
    yield_window=3,
    min_user_speech_frames=3,
    yield_speech_grace_frames=3,
    start_pad_bias=-1.5,
    bias_window_start_frames=10,
    bias_window_end_frames=38,
)


@dataclass(frozen=True, kw_only=True)
class AmphionLiveSpec:
    model_dir: Path
    format_version: str = "amphionlive_export_v1"
    model_type: ModelArchitectureType = "qwen3"
    hidden_size: int = 2048
    vocab_size: int = 151936
    pad_token_id: int = 151643
    im_start_token_id: int = 151644
    im_end_token_id: int = 151645
    tool_open_token_id: int = 151657
    tool_close_token_id: int = 151658
    speech_delay_frames: int = 1
    user_frame_lag: int = 1
    encoder_prime_frames: int = 76
    att_context_size: tuple[int, int] = (56, 1)
    encoder_dim: int = 1024
    fusion_dim: int = 1024
    fusion_window_frames: int = 37
    open_user_norm: bool = False
    yield_audio: YieldAudioSpec | None = None
    fused_call_after_reply: bool = True
    header_frames: int = 0
    talker_number_words: bool = True
    dots_yield_token: str = "<|audio_gen_yield|>"
    talker_has_trained_weights: bool = False
    decode_preset: DecodePresetSpec = field(default_factory=DecodePresetSpec)
    frontend_contract_sha256: str | None = None

    @property
    def left_context_frames(self) -> int:
        return self.att_context_size[0]

    @property
    def num_lookahead_tokens(self) -> int:
        return self.att_context_size[1]

    @property
    def thinker_dir(self) -> Path:
        mlx_dir = self.model_dir / "thinker_mlx"
        return mlx_dir if mlx_dir.is_dir() else self.model_dir

    @property
    def encoder_dir(self) -> Path:
        return self.model_dir / "encoder"

    @property
    def duplex_heads_path(self) -> Path:
        return self.model_dir / DUPLEX_HEADS_FILENAME

    @property
    def frontend_contract_path(self) -> Path:
        return self.model_dir / FRONTEND_CONTRACT_FILENAME

    @property
    def talker_dir(self) -> Path:
        return self.model_dir / "talker"

    @property
    def voices_dir(self) -> Path:
        return self.model_dir / "voices"

    @classmethod
    def from_model_dir(cls, model_dir: str | Path) -> AmphionLiveSpec:
        resolved = Path(model_dir).expanduser().resolve()
        manifest_path = resolved / AMPHIONLIVE_MANIFEST_FILENAME
        if not manifest_path.is_file():
            raise FileNotFoundError(f"AmphionLive manifest not found at {manifest_path}")
        raw = json.loads(manifest_path.read_text(encoding="utf-8"))

        raw_model_type = _require_str(raw, "model_type")
        if raw_model_type not in SUPPORTED_BACKBONE_MODEL_TYPES:
            raise ValueError(f"Unsupported model_type {raw_model_type!r}")

        raw_att = raw.get("att_context_size", [56, 1])
        att_context_size = (int(raw_att[0]), int(raw_att[1]))

        raw_yield = raw.get("yield_audio_config")
        yield_banded = _opt_bool(raw, "yield_audio_banded", True)
        yield_audio = (
            YieldAudioSpec.from_mapping(raw_yield, banded=yield_banded)
            if isinstance(raw_yield, Mapping)
            else None
        )

        default_preset = (
            DECODE_PRESET_V4_1
            if yield_audio is not None and yield_audio.null_hidden
            else DECODE_PRESET_V3
        )
        raw_decode = raw.get("decode_preset")
        decode_preset = (
            default_preset.with_overrides(raw_decode)
            if isinstance(raw_decode, Mapping)
            else default_preset
        )

        return cls(
            model_dir=resolved,
            format_version=_opt_str(raw, "format", "amphionlive_export_v1"),
            model_type=raw_model_type,  # type: ignore[arg-type]
            hidden_size=_require_int(raw, "hidden_size"),
            vocab_size=_require_int(raw, "vocab_size"),
            pad_token_id=_require_int(raw, "pad_id"),
            im_start_token_id=_require_int(raw, "im_start_id"),
            im_end_token_id=_require_int(raw, "im_end_id"),
            tool_open_token_id=_require_int(raw, "tool_open_id"),
            tool_close_token_id=_require_int(raw, "tool_close_id"),
            speech_delay_frames=_opt_int(raw, "speech_delay_frames", 1),
            user_frame_lag=_opt_int(raw, "user_frame_lag", 1),
            encoder_prime_frames=_opt_int(raw, "encoder_prime_frames", 76),
            att_context_size=att_context_size,
            encoder_dim=_opt_int(raw, "encoder_dim", 1024),
            fusion_dim=_opt_int(raw, "fusion_dim", 1024),
            fusion_window_frames=_opt_int(raw, "fusion_window_frames", 37),
            open_user_norm=_opt_bool(raw, "open_user_norm", False),
            yield_audio=yield_audio,
            fused_call_after_reply=_opt_bool(raw, "fused_call_after_reply", True),
            header_frames=_opt_int(raw, "header_frames", 0),
            talker_number_words=_opt_bool(raw, "talker_number_words", True),
            dots_yield_token=_opt_str(raw, "dots_yield_token", "<|audio_gen_yield|>"),
            talker_has_trained_weights=_opt_bool(raw, "talker_has_trained_weights", False),
            decode_preset=decode_preset,
            frontend_contract_sha256=raw.get("frontend_contract_sha256"),
        )


@dataclass(frozen=True, kw_only=True)
class ToolSchemaSpec:
    name: str
    description: str
    parameters: dict[str, Any]

    def to_function_schema(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "description": self.description,
            "parameters": self.parameters,
        }

    def to_chat_tool(self) -> dict[str, Any]:
        return {"type": "function", "function": self.to_function_schema()}

    @classmethod
    def from_mapping(cls, raw: Mapping[str, Any]) -> ToolSchemaSpec:
        return cls(
            name=_require_str(raw, "name"),
            description=_require_str(raw, "description"),
            parameters=dict(raw.get("parameters") or {}),
        )


@dataclass(frozen=True, kw_only=True)
class DelegateToolOverride:
    description: str
    required: tuple[str, ...]

    @classmethod
    def from_mapping(cls, raw: Mapping[str, Any]) -> DelegateToolOverride:
        return cls(
            description=_require_str(raw, "description"),
            required=tuple(str(x) for x in raw.get("required", [])),
        )


@dataclass(frozen=True, kw_only=True)
class FrontendContract:
    protocol: str
    system_prompt: str
    qa_system_prompt: str
    tool_schemas: tuple[ToolSchemaSpec, ...]
    sha256: str
    qa_sha256: str
    delegate_tool_override: DelegateToolOverride | None = None
    tool_text_rewrites: tuple[tuple[str, str], ...] = ()

    def frontend_tools(self, *, for_context: bool = True) -> list[dict[str, Any]]:
        override = self.delegate_tool_override if for_context else None
        rendered: list[dict[str, Any]] = []
        for schema in self.tool_schemas:
            if override is not None and schema.name == "delegate":
                updated_params = dict(schema.parameters)
                updated_params["required"] = list(override.required)
                overridden = ToolSchemaSpec(
                    name=schema.name,
                    description=override.description,
                    parameters=updated_params,
                )
                rendered.append(overridden.to_chat_tool())
            else:
                rendered.append(schema.to_chat_tool())
        return rendered

    @classmethod
    def from_file(
        cls,
        contract_path: str | Path,
        *,
        expected_sha256: str | None = None,
    ) -> FrontendContract:
        p = Path(contract_path)
        if not p.is_file():
            raise FileNotFoundError(f"Frontend contract not found at {p}")
        raw = json.loads(p.read_text(encoding="utf-8"))
        tool_schemas = tuple(
            ToolSchemaSpec.from_mapping(s) for s in raw.get("tool_schemas", [])
        )
        raw_override = raw.get("delegate_tool_override")
        delegate_override = (
            DelegateToolOverride.from_mapping(raw_override)
            if isinstance(raw_override, Mapping)
            else None
        )
        rewrites = tuple((str(a), str(b)) for a, b in raw.get("tool_text_rewrites", []))
        contract = cls(
            protocol=_opt_str(raw, "protocol", "duplex_v5"),
            system_prompt=_require_str(raw, "system_prompt"),
            qa_system_prompt=_require_str(raw, "qa_system_prompt"),
            tool_schemas=tool_schemas,
            sha256=_require_str(raw, "sha256"),
            qa_sha256=_require_str(raw, "qa_sha256"),
            delegate_tool_override=delegate_override,
            tool_text_rewrites=rewrites,
        )
        serialized_tools = json.dumps(
            contract.frontend_tools(for_context=False),
            separators=(",", ":"),
            ensure_ascii=False,
        )
        computed = hashlib.sha256(
            f"{contract.system_prompt}\n{serialized_tools}".encode("utf-8")
        ).hexdigest()
        if computed != contract.sha256:
            raise ValueError(f"{p}: prompt/tools hash mismatch ({computed} != {contract.sha256})")
        # The Q&A prompt is its own hash in the contract and is served as-is in qa mode, so a
        # contract edited after export must fail here too, as it does in the model server.
        computed_qa = hashlib.sha256(contract.qa_system_prompt.encode("utf-8")).hexdigest()
        if computed_qa != contract.qa_sha256:
            raise ValueError(
                f"{p}: qa_system_prompt hash mismatch ({computed_qa} != {contract.qa_sha256})"
            )
        if expected_sha256 is not None and contract.sha256 != expected_sha256:
            raise ValueError(f"{p}: contract hash {contract.sha256} != {expected_sha256}")
        return contract


def format_saved_memories(notes: Sequence[str]) -> str:
    cleaned = [" ".join(n.split()) for n in notes if n.strip()]
    if not cleaned:
        return ""
    return "Saved memories:\n" + "\n".join(f"- {n}" for n in cleaned)


def format_frontend_system_text(contract: FrontendContract, memories: Sequence[str] = ()) -> str:
    mem = format_saved_memories(memories)
    return f"{contract.system_prompt}\n\n{mem}" if mem else contract.system_prompt


def discover_packaged_voices(model_dir: str | Path) -> tuple[str, ...]:
    voices_dir = Path(model_dir).expanduser() / "voices"
    if not voices_dir.is_dir():
        return DEFAULT_PACKAGED_VOICES
    names: set[str] = set()
    for p in list(voices_dir.glob("*.wav")) + list(voices_dir.glob("*.npy")):
        stem = p.stem
        for suf in VOICE_FILENAME_SUFFIXES:
            if stem.endswith(suf):
                stem = stem[: -len(suf)]
                break
        if stem:
            names.add(stem)
    return tuple(sorted(names)) if names else DEFAULT_PACKAGED_VOICES


def _load_optional_str_map(path: Path) -> dict[str, str]:
    if not path.is_file():
        return {}
    raw = json.loads(path.read_text(encoding="utf-8"))
    return {str(k): str(v) for k, v in raw.items()} if isinstance(raw, dict) else {}


class SessionPromptLayout:
    """Chat-template prompt builder matching AmphionLive V4.3 training layout."""

    def __init__(
        self,
        tokenizer: Any,
        contract: FrontendContract,
        *,
        assistant_instructions: str = "",
        qa_assistant_prompt: bool = False,
        memory_tool: bool = False,
        trained_delegate: bool = False,
        native_layout: Any = None,
        chinese_system_prompts: Mapping[str, str] | None = None,
        delegation_prompts_v5_1: Mapping[PromptLanguage, str] | None = None,
    ) -> None:
        self.tokenizer = tokenizer
        self.contract = contract
        self.assistant_instructions = assistant_instructions.strip()
        self.qa_assistant_prompt = bool(qa_assistant_prompt)
        self.native_layout = native_layout
        if native_layout is not None:
            self.frontend_tools = native_layout.frontend_tools
            self.header_ids = native_layout.header_ids
            self.im_end_token_id = native_layout.im_end
            return

        self.frontend_tools: list[dict[str, Any]] = [
            tool
            for tool in contract.frontend_tools(for_context=not trained_delegate)
            if memory_tool or tool.get("function", {}).get("name") != "memory"
        ]
        self.chinese_system_prompts = {
            **DEFAULT_CHINESE_SYSTEM_PROMPTS,
            **(dict(chinese_system_prompts) if chinese_system_prompts else {}),
        }
        self.delegation_prompts_v5_1 = {
            **DEFAULT_V5_1_DELEGATION_PROMPTS,
            **(dict(delegation_prompts_v5_1) if delegation_prompts_v5_1 else {}),
        }

        probe = tokenizer.apply_chat_template(
            [{"role": "user", "content": "U"}, {"role": "assistant", "content": "A"}],
            tokenize=False,
            enable_thinking=False,
        )
        assistant_section = probe.split("<|im_end|>", 1)[1]
        reply_header, reply_tail = assistant_section.split("A", 1)
        if not reply_header.startswith("<|im_start|>assistant") or not reply_tail.startswith(
            "<|im_end|>"
        ):
            raise ValueError(f"Unexpected chat template layout: {probe!r}")
        self.header_ids: list[int] = self.encode_text(reply_header)
        self.im_end_token_id: int = int(tokenizer.convert_tokens_to_ids("<|im_end|>"))

    @classmethod
    def from_spec(
        cls,
        tokenizer: Any,
        spec: AmphionLiveSpec,
        *,
        assistant_instructions: str = "",
        qa_assistant_prompt: bool = False,
        memory_tool: bool | None = None,
    ) -> SessionPromptLayout:
        contract = FrontendContract.from_file(
            spec.frontend_contract_path,
            expected_sha256=spec.frontend_contract_sha256,
        )
        # Match the verified Thinker config, never the directory name or the precision.
        config_path = spec.thinker_dir / "config.json"
        if config_path.is_file():
            from types import SimpleNamespace
            from .native_prompts import MLX9BSessionLayout, MimoSessionLayout, load_contract, resolve_prompt_profile

            config = SimpleNamespace(**json.loads(config_path.read_text(encoding="utf-8")))
            # MLX exports the text-only 9B backbone under mlx-lm's qwen3_5 name.
            family = "qwen3_5_text" if spec.model_type == "qwen3_5" else spec.model_type
            if getattr(config, "model_type", None) == "qwen3_5":
                config.model_type = "qwen3_5_text"
            profile = resolve_prompt_profile(config, {"sha256": contract.sha256})
            matches = (getattr(config, "model_type", None) == family
                       and getattr(config, "hidden_size", None) == spec.hidden_size
                       and getattr(config, "vocab_size", None) == spec.vocab_size)
            if matches and profile in ("training", "9b_reproduction"):
                options = dict(
                    tokenizer=tokenizer, contract=load_contract(spec.frontend_contract_path), prompt_profile=profile,
                    assistant_instructions=assistant_instructions, qa_assistant_prompt=qa_assistant_prompt,
                    memory_tool=memory_tool,
                )
                if profile == "9b_reproduction":
                    native = MLX9BSessionLayout(
                        **options,
                        delegation_prompts=_load_optional_str_map(spec.model_dir / DELEGATION_PROMPTS_V5_1_FILENAME),
                        chinese_prompts={**DEFAULT_CHINESE_SYSTEM_PROMPTS,
                                         **_load_optional_str_map(spec.model_dir / CHINESE_PROMPTS_FILENAME)},
                    )
                else:
                    native = MimoSessionLayout(**options)
                return cls(tokenizer=tokenizer, contract=contract, native_layout=native,
                           assistant_instructions=assistant_instructions, qa_assistant_prompt=qa_assistant_prompt)
        zh = _load_optional_str_map(spec.model_dir / CHINESE_PROMPTS_FILENAME)
        raw_del = _load_optional_str_map(spec.model_dir / DELEGATION_PROMPTS_V5_1_FILENAME)
        del_over: dict[PromptLanguage, str] = {}
        if "en" in raw_del:
            del_over["en"] = raw_del["en"]
        if "zh" in raw_del:
            del_over["zh"] = raw_del["zh"]
        return cls(
            tokenizer=tokenizer,
            contract=contract,
            assistant_instructions=assistant_instructions,
            qa_assistant_prompt=qa_assistant_prompt,
            memory_tool=bool(memory_tool),
            chinese_system_prompts=zh,
            delegation_prompts_v5_1=del_over,
        )

    def session_prompt(self, mode: SessionMode, language: PromptLanguage, memories: Sequence[str],
                       instructions: str, base_prompt: bool, session_tools=None, without_tools=None,
                       scene_instructions: str = ""):
        """Resolve the prompt and the actual tool block together for a fresh session."""
        if self.native_layout is not None:
            from .native_prompts import session_context

            frame = dict(instructions=instructions, base_prompt=base_prompt, scene_instructions=scene_instructions,
                         session_tools=session_tools, without_tools=[] if without_tools is None else without_tools)
            text, tools, _ = session_context(self.native_layout, frame, mode, language, memories)
            return text, self.native_layout.tool_block((tools or True) if mode == "delegation" else False)
        text = self.system_text(mode, memories, language=language, instructions=instructions, base_prompt=base_prompt)
        return text, self.frontend_tools if mode == "delegation" else None

    def encode_text(self, text: str) -> list[int]:
        enc = self.tokenizer(text, add_special_tokens=False)
        return list(enc["input_ids"] if isinstance(enc, Mapping) else enc.input_ids)

    def system_text(
        self,
        mode: SessionMode = "qa",
        memories: Sequence[str] = (),
        *,
        language: PromptLanguage = "en",
        account_instructions: str = "",
        instructions: str = "",
        base_prompt: bool = True,
    ) -> str:
        if self.native_layout is not None:
            return self.native_layout.system_text(
                mode, memories, language=language,
                account_instructions=account_instructions, instructions=instructions, base_prompt=base_prompt,
            )
        if instructions:
            return (
                f"{format_frontend_system_text(self.contract, memories)}\n\n{instructions}"
                if base_prompt
                else instructions
            )
        use_qa = mode == "qa" and not self.qa_assistant_prompt
        base_text = (
            self.contract.qa_system_prompt
            if use_qa
            else format_frontend_system_text(self.contract, memories)
        )
        if mode == "delegation" and self.contract.protocol == "duplex_v5_1":
            base_text = self.delegation_prompts_v5_1[language] + base_text[len(self.contract.system_prompt) :]
        elif language == "zh":
            orig = self.contract.qa_system_prompt if use_qa else self.contract.system_prompt
            if orig in self.chinese_system_prompts:
                base_text = self.chinese_system_prompts[orig] + base_text[len(orig) :]
        parts = [p for p in (self.assistant_instructions, account_instructions) if p]
        if parts:
            return f"{base_text}\n\nConversation guidelines:\n" + "\n\n".join(parts)
        return base_text

    def system_token_ids(
        self,
        text: str,
        *,
        tools: bool | list[dict[str, Any]] = False,
    ) -> list[int]:
        tool_list: list[dict[str, Any]] | None
        if isinstance(tools, list):
            tool_list = tools
        elif tools:
            tool_list = list(self.frontend_tools)
        else:
            tool_list = None
        if self.native_layout is not None:
            return self.native_layout.render_system_ids(text, tool_list)
        rendered = self.tokenizer.apply_chat_template(
            [{"role": "system", "content": text}],
            tools=tool_list,
            tokenize=False,
            enable_thinking=False,
        )
        return self.encode_text(rendered)

    def message_token_ids(self, role: str, text: str) -> list[int]:
        if self.native_layout is not None:
            return self.native_layout.message_ids(role, text)
        return self.encode_text(f"<|im_start|>{role}\n{text}<|im_end|>")
