"""What the Thinker reads besides audio: the system prompt per mode, and messages inserted between frames.

Verify the checkpoint's training frontend contract before applying session-context overrides.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Optional

from amphionlive1.checkpoint import checkpoint_metadata

REPO_ROOT = Path(__file__).resolve().parents[1]
CONTRACT_PATH = REPO_ROOT / 'config/frontend_contract.json'
SR = 16000          # microphone / encoder rate
DOTS_SR = 48000     # dots speech rate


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
    return contract, path


CONTRACT = load_contract()
FRONTEND_TOOLS = _frontend_tools(CONTRACT)
QA_SYSTEM_PROMPT = CONTRACT['qa_system_prompt']
CHINESE_SYSTEM_PROMPTS = json.loads((REPO_ROOT / 'config/system_prompts_zh.json').read_text(encoding='utf-8'))
V5_1_DELEGATION_PROMPTS = json.loads(
    (REPO_ROOT / 'config/serving_delegation_prompts_v5_1.json').read_text(encoding='utf-8'))
SERVING_IDENTITY = {
    'en': 'You are AmphionLive, a full-duplex voice agent developed by Amphion Team.',
    'zh': '你是 AmphionLive，一个由安菲翁科技开发的全双工语音智能体。',
}
# Q&A mode's whole prompt, in place of the bundled qa_system_prompt.
# The name and submitted-text notes used with the frontend tool rules.
SERVING_QA_MEMORIES = {
    'en': (
        'Whenever the caller asks your name or who you are, including after an interruption, introduce yourself with “My name is AmphionLive” in English or “我叫AmphionLive” in Chinese.',
        'Treat submitted text as a new user turn. Use the preceding request and give the full result. Translate, summarize or rewrite directly. Read app help only for a question about using this app. If the task is unclear, ask what to do with the text.',
    ),
    'zh': (
        '对方问你叫什么名字或你是谁时，即使是中途打断，也用第一人称报出名字，中文回答“我叫AmphionLive”，英文回答“My name is AmphionLive”。',
        '用户发来的文字是新的对话输入。结合之前说好的任务，直接给出完整结果。翻译、总结和改写由你直接完成。只有用户询问本应用如何使用时才查帮助。如果任务不明确，简短询问要怎么处理。',
    ),
}


# What a delegation call without delegate (session.start without_tools ["delegate"]: page tools, no computer) drops
# from the serving delegation prompt: the delegate sentence of the tool rule, and the paste rule, which names delegate.
WITHOUT_DELEGATE_DROPS = {
    'en': [' Use delegate for workspace tasks, and for looking things up (the web, live or recent information, specific '
           'facts, or anything the user asks to search), when the available frontend tools cannot fully handle them.',
           '\nWhen the user says they will send you something, reply briefly and wait for it; call delegate only after '
           'it has arrived, and write [paste #n] for typed or pasted text #n.'],
    'zh': ['可用的前端工具无法完整处理的工作区任务，以及需要查找的信息（网上、实时或最新的信息、具体事实，或用户要求搜索的内容），使用 delegate。',
           '\n用户说要发给你东西时，简短回应并等待；东西到了再调用 delegate，用 [paste #n] 指代第 n 段输入或粘贴的文字。'],
}


def without_delegate_prompt(prompt: str, language: str) -> str:
    """The V5.1 serving delegation prompt with its delegate lines dropped (each must be there once)."""
    for text in WITHOUT_DELEGATE_DROPS[language]:
        if prompt.count(text) != 1:
            raise ValueError(f'serving delegation prompt ({language}) has changed: {text[:40]!r}')
        prompt = prompt.replace(text, '')
    return prompt


def saved_memories_block(notes: list[str]) -> str:
    """The notes saved before the session, as the prompt lists them; empty when there are none."""
    return 'Saved memories:\n' + '\n'.join(f'- {note}' for note in notes) if notes else ''


def _with_serving_identity(prompt: str, language: str) -> str:
    """Use the AmphionLive identity in place of the bundled opening role sentence."""
    _, _, remainder = prompt.partition('。' if language == 'zh' else '.')
    return SERVING_IDENTITY[language] + remainder


SERVING_QA_PROMPT = {
    language: (_with_serving_identity(without_delegate_prompt(prompt, language), language)
               + '\n\n' + saved_memories_block(SERVING_QA_MEMORIES[language]))
    for language, prompt in V5_1_DELEGATION_PROMPTS.items()
}


def frontend_system_text(memories=(), contract: Optional[dict] = None) -> str:
    """Delegation mode's system message: the contract's prompt, then the saved memories when there are any."""
    block = saved_memories_block([' '.join(str(m).split()) for m in memories if str(m).strip()])
    return (contract or CONTRACT)['system_prompt'] + (f'\n\n{block}' if block else '')


class SessionTools(list):
    """A session's own tools, and the contract tools its tools block leaves out (``without``: session.start
    ``without_tools``, e.g. a service call without memory). It rides along wherever the block is rebuilt."""

    def __init__(self, tools=(), without=()):
        super().__init__(tools)
        self.without = frozenset(without)


def session_tools(tools, contract: Optional[dict] = None) -> list[dict]:
    """A delegation client's own tools (``session.start`` ``session_tools``) as training renders them after the
    enabled contract tools: ``{name, description, parameters}`` each, with ``tool_text_rewrites`` applied (v3: the
    client's livecode_* / dsh_* controls keep their names, their descriptions lose the LiveCode name)."""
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
    if instructions:
        memories = []
    tools = tools_context(layout, frame)
    system = layout.system_text(mode, memories, language=language, account_instructions=account_instructions,
                                instructions=instructions, base_prompt=base_prompt,
                                without_delegate='delegate' in tools.without)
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
                 qa_assistant_prompt: bool = False, memory_tool: bool = False, training_prompts: bool = False):
        if not isinstance(assistant_instructions, str) or len(assistant_instructions) > 4000:
            raise ValueError('assistant instructions must be at most 4000 characters')
        self.tokenizer = tokenizer
        self.contract = contract or CONTRACT
        self.assistant_instructions = assistant_instructions.strip()
        self.qa_assistant_prompt = bool(qa_assistant_prompt)
        self.training_prompts = training_prompts
        self.frontend_tools = [
            tool for tool in _frontend_tools(self.contract)
            if memory_tool or tool['function']['name'] != 'memory'
        ]
        self.delegate_mode = 'steer' if self.contract.get('delegate_tool_override') else None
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
        return self.tokenizer(text, add_special_tokens=False).input_ids

    def _training_system_text(self, mode: str, memories, without_delegate: bool) -> str:
        qa = self.contract['qa_system_prompt']
        tool_qa = self.contract.get('qa_unified_system_prompt', qa)
        if mode == 'qa':
            return qa
        base = frontend_system_text(memories, self.contract)
        # Frontend-only calls use the direct-answer prompt with their own scene notes.
        return tool_qa + base[len(self.contract['system_prompt']):] if without_delegate else base

    def system_text(self, mode: str, memories=(), *, language: str = 'en', account_instructions: str = '',
                    instructions: str = '', base_prompt: bool = True, without_delegate: bool = False) -> str:
        """``instructions``: a session's own operator rules (a service-call store's role, menu and policy). Training
        writes a V1 timeline's ``instructions`` after the English prompt and a blank line, with nothing else, so such
        a session gets exactly that; with ``base_prompt`` False, the instructions alone (the 1123v4 recipe: a store's
        line is not a coding assistant). ``without_delegate``: delegate is left out of the tools block, so the V5.1
        delegation prompt drops its delegate lines (WITHOUT_DELEGATE_DROPS)."""
        if instructions:
            return f'{frontend_system_text(memories, self.contract)}\n\n{instructions}' if base_prompt else instructions
        if language not in ('en', 'zh'):
            raise ValueError('prompt_language must be en or zh')
        if self.training_prompts and (mode == 'delegation' or not self.qa_assistant_prompt):
            base = self._training_system_text(mode, memories, without_delegate)
        elif mode == 'qa' and not self.qa_assistant_prompt:
            base = SERVING_QA_PROMPT[language]
        else:
            base = frontend_system_text(memories, self.contract)
            if mode == 'delegation' and self.contract['protocol'] == 'duplex_v5_1':
                prompt = V5_1_DELEGATION_PROMPTS[language]
                if without_delegate:
                    prompt = without_delegate_prompt(prompt, language)
                base = prompt + base[len(self.contract['system_prompt']):]
            elif language == 'zh':
                original = self.contract['system_prompt']
                if original not in CHINESE_SYSTEM_PROMPTS:
                    raise ValueError('no Chinese translation for this checkpoint system prompt')
                base = CHINESE_SYSTEM_PROMPTS[original] + base[len(original):]
            base = _with_serving_identity(base, language)
        guidelines = '\n\n'.join(text for text in (self.assistant_instructions, account_instructions) if text)
        return base + ('\n\nConversation guidelines:\n' + guidelines if guidelines else '')

    def tool_block(self, tools: bool | list = True) -> list | None:
        """The tools passed to MiMo's chat template."""
        if isinstance(tools, list):
            without = getattr(tools, 'without', ())
            block = [tool for tool in self.frontend_tools if tool['function']['name'] not in without] + [
                {'type': 'function', 'function': tool} for tool in tools]
        elif tools:
            block = self.frontend_tools
        elif self.qa_assistant_prompt:
            block = [tool for tool in self.frontend_tools if tool['function']['name'] == 'memory'] or None
        else:
            block = None
        return block

    def system_ids(self, text: str, tools: bool | list = True) -> list[int]:
        rendered = self.tokenizer.apply_chat_template(
            [{'role': 'system', 'content': text}], tools=self.tool_block(tools), tokenize=False, enable_thinking=False)
        return self.ids(rendered)

    def message_ids(self, role: str, text: str) -> list[int]:
        return self.ids(f'<|im_start|>{role}\n{text}<|im_end|>')
