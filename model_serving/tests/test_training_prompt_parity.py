"""The Mac prompt adapter has no MLX, Torch or model dependency. Check it in native CI too."""
import json
from pathlib import Path
import sys
from types import SimpleNamespace

import pytest

from amphionlive1.checkpoint import resolve_prompt_profile
from amphionlive1.layout import MimoSessionLayout, load_contract, session_context

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'mac'))
from amphionlive_mlx.spec import AmphionLiveSpec, SessionPromptLayout

V51 = load_contract(ROOT / "model_serving/config/frontend_contract_v5_1.json")
CUSTOM = dict(name="lookup", description="Look up a record", parameters={"type": "object"})
SHAPES = {
    "0.6b": ("qwen3", 1024, 28, 3072, 151936),
    "1.7b": ("qwen3", 2048, 28, 6144, 151936),
    "4b": ("qwen3", 2560, 36, 9728, 151936),
    "9b": ("qwen3_5_text", 4096, 32, 12288, 248320),
}


class Tokenizer:
    def apply_chat_template(self, messages, tools=None, **kwargs):
        if len(messages) == 2:
            return '<|im_start|>user\nU<|im_end|><|im_start|>assistant\nA<|im_end|>'
        return json.dumps([messages, tools], ensure_ascii=False)

    def __call__(self, text, **kwargs):
        return SimpleNamespace(input_ids=list(text.encode()))

    def convert_tokens_to_ids(self, token):
        return 1


def configs(tmp_path, size, memory=None, *, mlx_type=None, manifest_type=None, layers=None, contract=V51):
    family, width, depth, inter, vocab = SHAPES[size]
    cfg = dict(model_type=family, hidden_size=width, num_hidden_layers=layers or depth,
               intermediate_size=inter, vocab_size=vocab)
    (tmp_path / 'config.json').write_text(json.dumps(dict(cfg, model_type=mlx_type or family)))
    (tmp_path / 'frontend_contract.json').write_text(json.dumps(contract))
    (tmp_path / 'serving_delegation_prompts_v5_1.json').write_text('{"en":"legacy", "zh":"legacy-zh"}')
    spec = AmphionLiveSpec(model_dir=tmp_path, model_type=manifest_type or family, hidden_size=width,
                           vocab_size=vocab, frontend_contract_sha256=contract["sha256"])
    profile = resolve_prompt_profile(SimpleNamespace(**cfg), contract)
    native = MimoSessionLayout(Tokenizer(), contract, prompt_profile=profile, memory_tool=memory)
    mac = SessionPromptLayout.from_spec(Tokenizer(), spec, memory_tool=memory)
    return native, mac


@pytest.mark.parametrize("size", ["0.6b", "1.7b", "4b"])
@pytest.mark.parametrize("language", ["en", "zh"])
def test_training_sessions_share_prompts_and_ordered_tool_definitions(tmp_path, size, language):
    native, mac = configs(tmp_path, size)
    assert native.prompt_profile == mac.native_layout.prompt_profile == "training"
    raw = [{"type": "function", "function": tool} for tool in V51["tool_schemas"]]
    assert native.frontend_tools == mac.frontend_tools == raw
    assert native.delegate_mode is mac.delegate_mode is None
    assert raw[0]["function"]["parameters"]["required"] == ["text", "kind"]
    zh = json.loads((ROOT / 'model_serving/config/prompts/mlx/system_prompts_zh.json').read_text())

    def expected(field):
        return zh[V51[field]] if language == 'zh' else V51[field]

    assert mac.system_text('delegation', language=language) == expected('system_prompt')
    assert mac.system_text('qa', language=language) == expected('qa_system_prompt')
    assert mac.message_token_ids('tool', 'result done\nOK') == native.message_ids('tool', 'result done\nOK')
    for layout in (native, mac):
        assert layout.system_text('delegation', ['private'], instructions='service') == (
            V51['system_prompt'] + '\n\nservice')
    # Reuse the layout to ensure a restricted session doesn't change the next call.
    for mode, frame, names in [
        ("qa", {}, []),
        ("delegation", {"instructions": "Take orders", "base_prompt": False}, ["delegate"]),
        ("delegation", {"instructions": "Take orders", "base_prompt": False,
                        "session_tools": [CUSTOM], "without_tools": ["delegate", "memory"]}, ["lookup"]),
        ("delegation", {"session_tools": [CUSTOM], "without_tools": ["delegate"],
                        "scene_instructions": "Use lookup."}, ["memory", "lookup"]),
        ("delegation", {"instructions": "Take orders", "session_tools": [CUSTOM]}, ["delegate", "lookup"]),
        ("delegation", {"session_tools": [CUSTOM], "without_tools": ["delegate"]}, ["memory", "lookup"]),
        ("delegation", {"session_tools": [CUSTOM], "without_tools": ["memory"]}, ["delegate", "lookup"]),
        ("delegation", {}, ["delegate", "memory"]),
    ]:
        memories = ['  test  note ']
        system, tools, retained = session_context(native, frame, mode, language, memories)
        assert retained == []
        selected = (tools or True) if mode == 'delegation' else False
        text, block = mac.session_prompt(mode, language, memories, frame.get('instructions', ''),
                                         frame.get('base_prompt', True), frame.get('session_tools'),
                                         frame.get('without_tools'), frame.get('scene_instructions', ''))
        assert text == system
        assert "test note" not in text and "Saved memories:" not in text
        if frame.get("instructions"):
            prefix = V51['system_prompt'] + '\n\n' if frame.get('base_prompt', True) else ''
            assert text == prefix + 'Take orders'
        elif mode == "qa":
            assert text == expected('qa_system_prompt')
        elif frame.get("without_tools") == ["delegate"]:
            suffix = '\n\nConversation guidelines:\nUse lookup.' if frame.get("scene_instructions") else ''
            assert text == expected('qa_unified_system_prompt') + suffix
        else:
            assert text == expected('system_prompt')
        assert [t['function']['name'] for t in block or []] == names
        assert native.system_ids(system, selected) == mac.system_token_ids(text, tools=block or False)


@pytest.mark.parametrize("memory", [False, True])
def test_explicit_memory_flag_and_training_schema_are_independent(tmp_path, memory):
    native, mac = configs(tmp_path, '1.7b', memory)
    for instructions in ('', 'Take orders'):
        text, block = mac.session_prompt('delegation', 'en', ['private note'], instructions, True)
        assert ('private note' in text) == (memory and not instructions)
        assert len(block) == 1 + int(memory)
        assert block[0]['function'] == V51['tool_schemas'][0]
        assert native.tool_block(True) == block
    assert mac.session_prompt('qa', 'en', [], '', True)[1] is None


@pytest.mark.parametrize("mlx_type", ["qwen3_5_text", "qwen3_5"])
@pytest.mark.parametrize("memory", [None, False, True])
def test_9b_keeps_localized_text_and_steer_with_trained_delegate(tmp_path, mlx_type, memory):
    (tmp_path / "system_prompts_zh.json").write_text(json.dumps({
        V51["qa_system_prompt"]: "qa-zh", V51["qa_unified_system_prompt"]: "tools-zh",
    }))
    native, mac = configs(tmp_path, "9b", memory, mlx_type=mlx_type)
    assert native.prompt_profile == mac.native_layout.prompt_profile == "9b_reproduction"
    assert native.delegate_mode == mac.delegate_mode == "steer"
    assert mac.native_layout.memory_disabled is (memory is not True)
    assert mac.system_text("delegation", language="zh") == "legacy-zh"
    assert mac.system_text("delegation") == "legacy"
    tools = V51["tool_schemas"] if memory is not False else V51["tool_schemas"][:1]
    assert mac.frontend_tools == native.frontend_tools == [
        {"type": "function", "function": tool} for tool in tools]
    assert native.tool_block(False) is None
    notes = ["private note"]
    assert mac.session_prompt("qa", "zh", notes, "", True) == ("qa-zh", None)
    for frame, base in [
        ({"instructions": "Take orders", "base_prompt": False}, "Take orders"),
        ({"instructions": "Take orders"}, V51["system_prompt"] + "\n\nTake orders"),
        ({"session_tools": [CUSTOM], "without_tools": ["delegate"]}, "tools-zh"),
        ({"session_tools": [CUSTOM], "without_tools": ["memory"]}, "legacy-zh"),
        ({}, "legacy-zh"),
    ]:
        frame["scene_instructions"] = "Use lookup."
        text, block = mac.session_prompt("delegation", "zh", notes, **{
            "instructions": "", "base_prompt": True, **frame})
        if "instructions" not in frame:
            base += "\n\nSaved memories:\n- private note" if memory else "\n\nConversation guidelines:\nUse lookup."
        assert text == base
        _, selected, _ = session_context(native, frame, "delegation", "zh", notes)
        assert block == native.tool_block(selected or True)
        assert mac.system_token_ids(text, tools=block) == native.system_ids(text, selected or True)


@pytest.mark.parametrize("memory", [None, True])
def test_9b_mlx_qa_assistant_keeps_localized_bundle_text_without_tools(tmp_path, memory):
    configs(tmp_path, "9b")
    (tmp_path / "system_prompts_zh.json").write_text(json.dumps({V51["system_prompt"]: "assistant-zh"}))
    spec = AmphionLiveSpec(model_dir=tmp_path, model_type="qwen3_5", hidden_size=4096, vocab_size=248320)
    mac = SessionPromptLayout.from_spec(Tokenizer(), spec, qa_assistant_prompt=True, memory_tool=memory)
    text, tools = mac.session_prompt("qa", "zh", ["private note"], "", True)
    assert tools is None
    assert text == "assistant-zh" + ("\n\nSaved memories:\n- private note" if memory else "")


def test_9b_steers_without_optional_override_and_accepts_mlx_manifest_alias(tmp_path):
    contract = {key: value for key, value in V51.items() if key != 'delegate_tool_override'}
    native, mac = configs(tmp_path, "9b", mlx_type="qwen3_5", manifest_type="qwen3_5", contract=contract)
    deployment = MimoSessionLayout(Tokenizer(), contract, prompt_profile='9b_deployment')
    assert native.delegate_mode == mac.delegate_mode == deployment.delegate_mode == "steer"
    assert native.frontend_tools == mac.frontend_tools == deployment.frontend_tools


def test_unknown_shape_keeps_short_schema(tmp_path):
    native, mac = configs(tmp_path, "9b", layers=48)
    assert mac.native_layout is None
    assert mac.frontend_tools == native.frontend_tools
    assert native.frontend_tools[0]["function"]["parameters"]["required"] == ["text"]
    assert native.system_text("delegation").startswith("You are AmphionLive,")


def test_unverified_shape_or_hash_does_not_opt_in(tmp_path):
    cfg = SimpleNamespace(model_type="qwen3", hidden_size=2560, num_hidden_layers=36,
                          intermediate_size=9728, vocab_size=151936)
    assert resolve_prompt_profile(cfg, dict(V51, sha256='other')) != 'training'
    assert resolve_prompt_profile(cfg, V51, profile='9b_deployment') == '9b_deployment'
    cfg.num_hidden_layers = 35
    assert resolve_prompt_profile(cfg, V51) != 'training'
