"""The browser client shows a workspace's system prompt before a call (harness/hosts/web/prompt-template.js, the
Configuration tab). tests/fixtures/web-prompt-cases.json pins what this package builds for a set of sessions, and the
page's copy is held to the same file (tests/web-prompt-template.test.mjs), so the two cannot drift apart.

After changing the prompt or its files, rewrite the fixture from model_serving/:
    python tests/test_web_prompt_template.py
"""
import json
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # run as a script too, like conftest.py does

from amphionlive1.layout import MimoSessionLayout, load_contract, session_context

CONFIG = Path(__file__).resolve().parents[1] / 'config'
FIXTURE = Path(__file__).resolve().parents[2] / 'tests/fixtures/web-prompt-cases.json'

PAGE_TOOL = {'name': 'open_view', 'description': 'Open a part of the AmphionLive app.',
             'parameters': {'type': 'object', 'additionalProperties': False, 'required': ['view'],
                            'properties': {'view': {'type': 'string', 'enum': ['chat', 'settings']}}}}
ORDER_TOOL = {'name': 'place_order', 'description': 'Submit the confirmed order.',
              'parameters': {'type': 'object', 'properties': {'items': {'type': 'string'}}, 'required': ['items']}}
VOICE_TOOL = {'name': 'livecode_voice', 'description': 'Turn LiveCode voice off, or Switch LiveCode\'s speaking voice.',
              'parameters': {'type': 'object', 'properties': {}}}
STORE = 'You are answering the phone for Sunrise Greens, taking orders.\nMenu:\n- cobb salad  $12.50'
LINES = ['The user is playing Robot Yard, a grid puzzle shown next to this conversation.',
         '  Make   one call\tfor each request.  ', '']

# Each case: the session.start fields that shape the prompt, and the server's settings.
CASES = [
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'delegation', 'language': 'en'},
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'delegation', 'language': 'zh', 'memories': LINES,
     'session_tools': [PAGE_TOOL]},
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'qa', 'language': 'en'},
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'qa', 'language': 'zh'},
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'delegation', 'language': 'en', 'instructions': STORE,
     'base_prompt': False, 'session_tools': [ORDER_TOOL], 'without_tools': ['memory']},
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'delegation', 'language': 'zh', 'instructions': STORE,
     'memories': LINES},
    {'contract': 'frontend_contract.json', 'mode': 'delegation', 'language': 'zh', 'memories': LINES},
    {'contract': 'frontend_contract.json', 'mode': 'qa', 'language': 'zh'},
    {'contract': 'frontend_contract_v5.json', 'mode': 'delegation', 'language': 'en', 'memory_tool': True,
     'assistant_instructions': 'Keep replies short.', 'account_instructions': 'Call me Sam.'},
    {'contract': 'frontend_contract_v3.json', 'mode': 'delegation', 'language': 'en', 'session_tools': [VOICE_TOOL]},
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'qa', 'language': 'en', 'qa_assistant_prompt': True,
     'memory_tool': True},
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'delegation', 'language': 'en', 'memories': LINES,
     'session_tools': [PAGE_TOOL], 'without_tools': ['delegate']},
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'delegation', 'language': 'zh', 'memories': LINES,
     'session_tools': [PAGE_TOOL], 'without_tools': ['delegate']},
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'qa', 'language': 'zh', 'training_prompts': True},
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'delegation', 'language': 'en', 'training_prompts': True,
     'memories': LINES, 'session_tools': [PAGE_TOOL], 'without_tools': ['delegate']},
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'delegation', 'language': 'zh', 'training_prompts': True,
     'memories': LINES, 'session_tools': [PAGE_TOOL]},
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'delegation', 'language': 'en',
     'prompt_profile': '9b_reproduction'},
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'delegation', 'language': 'zh',
     'prompt_profile': '9b_reproduction', 'memories': LINES, 'scene_instructions': 'Use the page tools.'},
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'delegation', 'language': 'zh',
     'prompt_profile': '9b_reproduction', 'memory_tool': True, 'memories': LINES},
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'delegation', 'language': 'en',
     'prompt_profile': '9b_reproduction', 'session_tools': [PAGE_TOOL], 'without_tools': ['delegate']},
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'delegation', 'language': 'en',
     'prompt_profile': '9b_deployment'},
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'delegation', 'language': 'en',
     'prompt_profile': '9b_override', 'memory_tool': False, 'memories': LINES, 'scene_instructions': 'Use the page tools.'},
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'delegation', 'language': 'zh',
     'prompt_profile': 'training', 'memories': LINES},
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'delegation', 'language': 'en',
     'prompt_profile': 'training', 'instructions': STORE, 'base_prompt': False, 'memories': LINES},
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'delegation', 'language': 'en',
     'prompt_profile': 'training', 'memory_tool': False, 'memories': LINES},
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'qa', 'language': 'zh', 'prompt_profile': 'training'},
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'delegation', 'language': 'zh',
     'prompt_profile': 'training', 'memories': LINES, 'scene_instructions': 'Use the page tools.',
     'session_tools': [PAGE_TOOL], 'without_tools': ['delegate']},
    {'contract': 'frontend_contract_v5_1.json', 'mode': 'delegation', 'language': 'en',
     'prompt_profile': 'training', 'memory_tool': True, 'memories': LINES},
]


class Template:
    """Stands in for the MiMo tokenizer: only the chat template's reply header is read when a layout is built."""

    def apply_chat_template(self, messages, tools=None, **_):
        return '<|im_start|>user\nU<|im_end|><|im_start|>assistant\nA<|im_end|>'

    def __call__(self, text, **_):
        return SimpleNamespace(input_ids=[])

    def convert_tokens_to_ids(self, token):
        return 0


def render(case: dict) -> dict:
    # Match the legacy profile choices in tests/web-prompt-template.test.mjs.
    profile = case.get('prompt_profile', 'reproduction' if case.get('training_prompts') else '9b_deployment')
    layout = MimoSessionLayout(Template(), load_contract(CONFIG / case['contract']),
                               assistant_instructions=case.get('assistant_instructions', ''),
                               qa_assistant_prompt=case.get('qa_assistant_prompt', False),
                               memory_tool=case.get('memory_tool'),
                               prompt_profile=profile)
    frame = {key: case[key] for key in ('instructions', 'base_prompt', 'session_tools', 'without_tools', 'scene_instructions') if key in case}
    system, tools, _ = session_context(layout, frame, case['mode'], case['language'], case.get('memories', []),
                                       case.get('account_instructions', ''))
    # batched_engine.Session: a delegation session reads the contract's tools and its own; a Q&A session none.
    block = layout.tool_block((tools or True) if case['mode'] == 'delegation' else False)
    return {'system_prompt': system, 'tools': [tool['function'] for tool in block or []]}


def cases() -> list[dict]:
    return [{'case': case, 'expected': render(case)} for case in CASES]


def test_fixture_matches_the_serving_prompt():
    assert json.loads(FIXTURE.read_text(encoding='utf-8')) == cases(), \
        'tests/fixtures/web-prompt-cases.json is stale: run python tests/test_web_prompt_template.py from model_serving/'


if __name__ == '__main__':
    FIXTURE.parent.mkdir(parents=True, exist_ok=True)
    FIXTURE.write_text(json.dumps(cases(), ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'wrote {FIXTURE}')
