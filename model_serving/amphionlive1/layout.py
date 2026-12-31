"""What the Thinker reads besides audio: the system prompt per mode, and messages inserted between frames.

Verify the checkpoint's training frontend contract before applying session-context overrides.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Optional

from amphionlive1.checkpoint import PREVIEW_PROFILE, PROMPT_PROFILES, checkpoint_metadata

REPO_ROOT = Path(__file__).resolve().parents[1]
CONTRACT_PATH = REPO_ROOT / 'config/frontend_contract.json'
SR = 16000          # microphone / encoder rate
DOTS_SR = 48000     # dots speech rate
INVALID_TOOL_RESULT = (
    'result failed\nThe generated tool call was invalid and was not executed. '
    'Continue helping the user. If a tool is needed, generate a complete valid call.'
)


def _frontend_tools(contract: dict, *, for_context: bool = True) -> list[dict]:
    """The tool list in MiMo's chat-template form, with the current delegation schema in context."""
    override = contract.get('delegate_tool_override') if for_context else None
    tools = []
    for schema in contract['tool_schemas']:
        if override and schema['name'] == 'delegate':
            schema = {
                **schema,
                'description': override['description'],
                'parameters': {**schema['parameters'], 'required': override['required']},
            }
        tools.append({'type': 'function', 'function': schema})
    return tools


def load_contract(path: Path = CONTRACT_PATH) -> dict:
    contract = json.loads(Path(path).read_text(encoding='utf-8'))
    tools = json.dumps(_frontend_tools(contract, for_context=False), separators=(',', ':'), ensure_ascii=False)
    got = hashlib.sha256(f"{contract['system_prompt']}\n{tools}".encode('utf-8')).hexdigest()
    if got != contract['sha256']:
        raise ValueError(f'{path}: the prompt and tools hash to {got}, the file says {contract["sha256"]}')
    qa = hashlib.sha256(contract['qa_system_prompt'].encode('utf-8')).hexdigest()
    if qa != contract['qa_sha256']:
        raise ValueError(f'{path}: qa_system_prompt hashes to {qa}, the file says {contract["qa_sha256"]}')
    return contract


def checkpoint_contract(checkpoint) -> tuple[dict, Path]:
    """The contract a checkpoint was trained on: its ``duplex_config.json`` names the training repo's contract file
    (``frontend_contract``, v3 on; none before) and records its ``frontend_contract_sha256``. The file of the same
    name in ``config/`` is used, and must hash to what the checkpoint recorded."""
    cfg_path = Path(checkpoint) / 'duplex_config.json'
    cfg = checkpoint_metadata(checkpoint)
    path = REPO_ROOT / 'config' / Path(cfg.get('frontend_contract') or CONTRACT_PATH.name).name
    if not path.is_file():
        raise ValueError(f'{cfg_path} names the frontend contract {cfg["frontend_contract"]}, '
                         f'which this package does not have ({path})')
    contract = load_contract(path)
    recorded = cfg.get('frontend_contract_sha256')
    if recorded and recorded != contract['sha256']:
        raise ValueError(f'{cfg_path}: trained on frontend contract {recorded}, {path} is {contract["sha256"]}')
    if cfg.get('amphionlive_version') == PREVIEW_PROFILE:
        contract = dict(contract, amphionlive_version=PREVIEW_PROFILE, thinker_size=cfg['thinker_size'])
    return contract, path


CONTRACT = load_contract()
FRONTEND_TOOLS = _frontend_tools(CONTRACT)
QA_SYSTEM_PROMPT = CONTRACT['qa_system_prompt']
PROMPTS_PATH = REPO_ROOT / 'config/prompts'
REPRODUCTION_PROMPT_FIELDS = json.loads((PROMPTS_PATH / 'reproduction.json').read_text(encoding='utf-8'))
REPRODUCTION_9B_PROMPTS = json.loads((PROMPTS_PATH / '9b_reproduction.json').read_text(encoding='utf-8'))
SERVING_9B_DEPLOYMENT_PROMPTS = json.loads((PROMPTS_PATH / '9b_deployment.json').read_text(encoding='utf-8'))
TRAINING_ZH = json.loads((PROMPTS_PATH / 'mlx/system_prompts_zh.json').read_text(encoding='utf-8'))
LEGACY_ASSISTANT = json.loads((PROMPTS_PATH / 'legacy_assistant.json').read_text(encoding='utf-8'))
SERVING_QA_PROMPT = SERVING_9B_DEPLOYMENT_PROMPTS['qa']
NINE_B_PROFILES = ('9b_reproduction', '9b_deployment', '9b_override')


def add_prompt_profile_argument(parser):
    parser.add_argument('--prompt-profile', choices=PROMPT_PROFILES, default='auto',
                        help='auto selects training for released 0.6B/1.7B/4B and 9b_reproduction for 1.0-9B, or 1.1 for marked previews')


def saved_memories_block(notes: list[str]) -> str:
    """The notes saved before the session, as the prompt lists them; empty when there are none."""
    return 'Saved memories:\n' + '\n'.join(f'- {note}' for note in notes) if notes else ''


def _assistant_system_text(contract: dict, language: str, memories) -> str:
    original = contract['system_prompt']
    if original in LEGACY_ASSISTANT['prompts']:
        return _with_memories(LEGACY_ASSISTANT['prompts'][original][language], memories)
    if language == 'zh':
        raise ValueError('no Chinese translation for this checkpoint system prompt')
    # Preserve the serving identity for custom contracts supplied outside the bundled profiles.
    return LEGACY_ASSISTANT['english_identity'] + _with_memories(original, memories).partition('.')[2]


def _with_memories(prompt: str, memories) -> str:
    block = saved_memories_block([' '.join(str(m).split()) for m in memories if str(m).strip()])
    return prompt + (f'\n\n{block}' if block else '')


def frontend_system_text(memories=(), contract: Optional[dict] = None) -> str:
    """Delegation mode's system message: the contract's prompt, then the saved memories when there are any."""
    return _with_memories((contract or CONTRACT)['system_prompt'], memories)


class SessionTools(list):
    """A session's own tools, and the contract tools its tools block leaves out (``without``: session.start
    ``without_tools``, e.g. a service call without memory). It rides along wherever the block is rebuilt."""

    def __init__(self, tools=(), without=()):
        super().__init__(tools)
        self.without = frozenset(without)

    def __bool__(self):
        # An instruction-only session can exclude memory even without custom tools.
        return bool(len(self) or self.without)


def session_tools(tools, contract: Optional[dict] = None) -> list[dict]:
    """A delegation client's own tools (``session.start`` ``session_tools``) as training renders them after the
    enabled contract tools: ``{name, description, parameters}`` each. The rewrite table normalizes descriptions
    from older clients while preserving their tool names."""
    tools = tools or []
    if not isinstance(tools, list) or not all(
            isinstance(tool, dict) and isinstance(tool.get('name'), str) and isinstance(tool.get('description'), str)
            and isinstance(tool.get('parameters'), dict) for tool in tools):
        raise ValueError('session_tools must be a list of {name, description, parameters}')
    tools = [{'name': tool['name'], 'description': tool['description'], 'parameters': tool['parameters']}
             for tool in tools]
    taken = {schema['name'] for schema in (contract or CONTRACT)['tool_schemas']}
    names = [tool['name'] for tool in tools]
    if len(set(names)) != len(names) or taken & set(names):
        raise ValueError(f'session_tools names must be unique and not {sorted(taken)}')
    rewrites = (contract or CONTRACT).get('tool_text_rewrites')
    if tools and rewrites:
        text = json.dumps(tools, ensure_ascii=False)
        for old, new in rewrites:
            text = text.replace(old, new)
        tools = json.loads(text)
    return tools


def tools_context(layout, frame) -> SessionTools:
    """A session.start's or session.update's ``session_tools`` and ``without_tools``, checked."""
    tools = session_tools(frame.get('session_tools'), layout.contract)
    without = frame.get('without_tools', [])
    names = {tool['name'] for tool in layout.contract['tool_schemas']}
    if not isinstance(without, list) or any(not isinstance(name, str) or name not in names for name in without) \
            or (without and not tools):
        raise ValueError('without_tools must name contract tools and accompany session_tools')
    return SessionTools(tools, without)


def session_context(layout, frame, mode, language, memories, account_instructions=''):
    instructions = frame.get('instructions', '')
    if not isinstance(instructions, str) or len(instructions) > 12000:
        raise ValueError('instructions must be text of at most 12000 characters')
    instructions = instructions.strip()
    base_prompt = frame.get('base_prompt', True)
    if not isinstance(base_prompt, bool) or (not base_prompt and not instructions):
        raise ValueError('base_prompt false needs instructions')
    if instructions or getattr(layout, 'memory_disabled', False):
        memories = []
    scene = ''
    if mode == 'delegation' and not instructions and getattr(layout, 'memory_disabled', False):
        scene = frame.get('scene_instructions', '')
    if not isinstance(scene, str) or len(scene) > 12000:
        raise ValueError('scene_instructions must be text of at most 12000 characters')
    tools = tools_context(layout, frame)
    if instructions and getattr(layout, 'default_training_memory', False):
        tools = SessionTools(tools, tools.without | {'memory'})
    system = layout.system_text(mode, memories, language=language, account_instructions=account_instructions,
                                instructions=instructions, base_prompt=base_prompt,
                                without_delegate='delegate' in tools.without, scene_instructions=scene)
    return system, tools, memories


def session_update(layout, frame, mode) -> Optional[SessionTools]:
    """A session.update's new tools (None: the call keeps its own), after checking the frame: it changes
    ``session_tools`` (with ``without_tools``), the voice (``voice`` or ``voice_sample``, not both), or both. The
    new tools replace the call's own; ``session_tools: []`` leaves the contract's alone. QA calls have no tools block."""
    if all(frame.get(key) is None for key in ('session_tools', 'voice', 'voice_sample')):
        raise ValueError('session.update needs session_tools, voice or voice_sample')
    if frame.get('voice') is not None and frame.get('voice_sample') is not None:
        raise ValueError('session.update takes voice or voice_sample, not both')
    if frame.get('session_tools') is None:
        if frame.get('without_tools') is not None:
            raise ValueError('without_tools must name contract tools and accompany session_tools')
        return None
    if mode != 'delegation':
        raise ValueError('session_tools can change on delegation calls only')
    return tools_context(layout, frame)


class MimoSessionLayout:
    """MiMo chat pieces as the model reads them (thinking disabled), for one frontend contract."""

    def __init__(self, tokenizer, contract: Optional[dict] = None, *, assistant_instructions: str = '',
                 qa_assistant_prompt: bool = False, memory_tool: Optional[bool] = None, training_prompts: bool = False,
                 prompt_profile: Optional[str] = None):
        if not isinstance(assistant_instructions, str) or len(assistant_instructions) > 4000:
            raise ValueError('assistant instructions must be at most 4000 characters')
        self.tokenizer = tokenizer
        self.contract = contract or CONTRACT
        self.assistant_instructions = assistant_instructions.strip()
        self.qa_assistant_prompt = bool(qa_assistant_prompt)
        self.training_prompts = (training_prompts if prompt_profile is None
                                 else prompt_profile in ('training', 'reproduction', '9b_reproduction', PREVIEW_PROFILE))
        self.prompt_profile = prompt_profile
        self.preview_prompts = {}
        if prompt_profile == PREVIEW_PROFILE:
            if self.contract.get('amphionlive_version') != PREVIEW_PROFILE:
                raise ValueError('The 1.1 profile requires a matching checkpoint')
            options = json.loads((PROMPTS_PATH / '1.1.json').read_text(encoding='utf-8'))
            self.preview_prompts = options['profiles'][options['sizes'][self.contract['thinker_size']]]
        trained_schema = prompt_profile in ('training', *NINE_B_PROFILES, PREVIEW_PROFILE)
        # The default training block includes the definition for format parity only.
        # Saved notes and memory operations require an explicit opt-in.
        self.memory_disabled = trained_schema and memory_tool is not True
        self.default_training_memory = trained_schema and memory_tool is None
        self.frontend_tools = [
            tool for tool in _frontend_tools(self.contract, for_context=not trained_schema)
            if memory_tool or self.default_training_memory or tool['function']['name'] != 'memory'
        ]
        rendered = tokenizer.apply_chat_template(
            [{'role': 'user', 'content': 'U'}, {'role': 'assistant', 'content': 'A'}],
            tokenize=False, enable_thinking=False)
        head = rendered.split('<|im_end|>', 1)[1]
        header, tail = head.split('A', 1)
        if not header.startswith('<|im_start|>assistant') or not tail.startswith('<|im_end|>'):
            raise ValueError(f'unexpected MiMo chat template {rendered!r}')
        self.header_ids = self.ids(header)        # the reply header the Thinker writes before a reply
        self.im_end = tokenizer.convert_tokens_to_ids('<|im_end|>')

    def ids(self, text: str) -> list[int]:
        encoded = self.tokenizer(text, add_special_tokens=False)
        return encoded['input_ids'] if isinstance(encoded, dict) else encoded.input_ids

    def _assistant_prompt(self, language: str, memories) -> str:
        return _assistant_system_text(self.contract, language, memories)

    def _training_prompt(self, case: str, language: str) -> str:
        if self.prompt_profile == PREVIEW_PROFILE and case in self.preview_prompts:
            return self.preview_prompts[case][language]
        localized = REPRODUCTION_9B_PROMPTS.get(case) if self.prompt_profile == '9b_reproduction' else None
        field = REPRODUCTION_PROMPT_FIELDS[case]
        prompt = localized[language] if localized else self.contract.get(
            field, self.contract[REPRODUCTION_PROMPT_FIELDS['qa']])
        # Keep each size's standalone QA behavior when the preview has no override for this case.
        dense_preview = self.prompt_profile == PREVIEW_PROFILE and self.contract['thinker_size'] != '9b'
        if language == 'zh' and (self.prompt_profile == 'training' or dense_preview):
            prompt = TRAINING_ZH.get(prompt, prompt)
        return prompt

    def system_text(self, mode: str, memories=(), *, language: str = 'en', account_instructions: str = '',
                    instructions: str = '', base_prompt: bool = True, without_delegate: bool = False,
                    scene_instructions: str = '') -> str:
        """``instructions``: a session's own operator rules (a service-call store's role, menu and policy). Training
        writes a V1 timeline's ``instructions`` after the English prompt and a blank line, with nothing else, so such
        a session gets exactly that; with ``base_prompt`` False, the instructions alone (the 1123v4 recipe: a store's
        line is not a coding assistant). ``without_delegate`` selects the frontend-only tool prompt for V5.1 calls."""
        if getattr(self, 'memory_disabled', False):
            memories = ()
        else:
            # Older clients transmit their scene rules in the legacy notes field.
            scene_instructions = ''
        if instructions:
            if getattr(self, 'prompt_profile', None) == PREVIEW_PROFILE:
                if not base_prompt:
                    return instructions
                case = 'tool_call' if without_delegate else 'delegation'
                if mode == 'qa' and not self.qa_assistant_prompt:
                    case = 'qa'
                return self._training_prompt(case, language) + '\n\n' + instructions
            if getattr(self, 'prompt_profile', None) in ('training', *NINE_B_PROFILES):
                memories = ()
            return f'{frontend_system_text(memories, self.contract)}\n\n{instructions}' if base_prompt else instructions
        if language not in ('en', 'zh'):
            raise ValueError('prompt_language must be en or zh')
        plain_qa = mode == 'qa' and not self.qa_assistant_prompt
        tool_mode = 'tool_call' if without_delegate else 'delegation'
        if self.training_prompts and (mode == 'delegation' or not self.qa_assistant_prompt):
            case = 'qa' if plain_qa else tool_mode
            prompt = self._training_prompt(case, language)
            base = prompt if plain_qa else _with_memories(prompt, memories)
        elif plain_qa:
            base = SERVING_QA_PROMPT[language]
        elif mode == 'delegation' and self.contract['protocol'] == 'duplex_v5_1':
            base = _with_memories(SERVING_9B_DEPLOYMENT_PROMPTS[tool_mode][language], memories)
        else:
            base = self._assistant_prompt(language, memories)
        guidelines = '\n\n'.join(text for text in (self.assistant_instructions, account_instructions, scene_instructions) if text)
        return base + ('\n\nConversation guidelines:\n' + guidelines if guidelines else '')

    def tool_block(self, tools: bool | list = True) -> list | None:
        """The tools passed to MiMo's chat template."""
        if isinstance(tools, list):
            without = getattr(tools, 'without', ())
            block = [tool for tool in self.frontend_tools if tool['function']['name'] not in without] + [
                {'type': 'function', 'function': tool} for tool in tools]
        elif tools:
            block = self.frontend_tools
        elif self.qa_assistant_prompt and not self.default_training_memory:
            block = [tool for tool in self.frontend_tools if tool['function']['name'] == 'memory'] or None
        else:
            block = None
        return block

    def system_ids(self, text: str, tools: bool | list = True) -> list[int]:
        return self.render_system_ids(text, self.tool_block(tools))

    def render_system_ids(self, text: str, block: Optional[list]) -> list[int]:
        """Render the exact tool block reported to the client, already filtered for this call."""
        rendered = self.tokenizer.apply_chat_template(
            [{'role': 'system', 'content': text}], tools=block, tokenize=False, enable_thinking=False)
        return self.ids(rendered)

    def message_ids(self, role: str, text: str) -> list[int]:
        return self.ids(f'<|im_start|>{role}\n{text}<|im_end|>')
