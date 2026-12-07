"""session.start ``instructions``: a service call's store rules after the system prompt, as training writes a V1
timeline's ``instructions`` (duplex_data.DuplexSessionBuilder.system_text)."""
from types import SimpleNamespace

from amphionlive1.layout import CONTRACT, MimoSessionLayout, frontend_system_text


def layout(assistant_instructions=''):
    s = MimoSessionLayout.__new__(MimoSessionLayout)
    s.contract, s.qa_assistant_prompt, s.assistant_instructions = CONTRACT, False, assistant_instructions
    return s


RULES = 'You are answering the phone for Sunrise Greens, taking orders.\nMenu:\n- cobb salad  $12.50'


def test_rules_follow_the_prompt_after_a_blank_line():
    assert layout().system_text('delegation', instructions=RULES) == f"{CONTRACT['system_prompt']}\n\n{RULES}"


def test_nothing_else_is_added():
    # trained on the English prompt with no guidelines: the server's own and an account's stay out of a store's call
    text = layout('Be brief.').system_text('delegation', language='zh', account_instructions='Call me Sam.',
                                           instructions=RULES)
    assert text == f'{frontend_system_text((), CONTRACT)}\n\n{RULES}'


def test_default_prompt_keeps_delegation_rules_and_optional_guidelines():
    prompt = layout().system_text('delegation')
    assert prompt == ('You are AmphionLive, a full-duplex voice agent developed by Amphion Team.'
                      + CONTRACT['system_prompt'].partition('.')[2])
    assert layout('Be brief.').system_text('delegation') == prompt + '\n\nConversation guidelines:\nBe brief.'


class Template:
    """Stands in for the tokenizer: system_ids's tools block is what reaches apply_chat_template."""

    def apply_chat_template(self, messages, tools=None, **_):
        if len(messages) == 2:
            return '<|im_start|>user\nU<|im_end|><|im_start|>assistant\nA<|im_end|>'
        self.block = [tool['function']['name'] for tool in tools or []]
        return ''

    def __call__(self, text, **_):
        return SimpleNamespace(input_ids=[])

    def convert_tokens_to_ids(self, token):
        return 0


def block(tools=True, **settings):
    s = MimoSessionLayout(Template(), **settings)
    s.system_ids('prompt', tools=tools)
    return s.tokenizer.block


ORDER = [{'name': 'place_order', 'description': 'Submit the order.', 'parameters': {'type': 'object'}}]


def test_memory_tool_is_absent_by_default():
    assert block() == ['delegate']
    assert block(ORDER) == ['delegate', 'place_order']
    assert block(False, qa_assistant_prompt=True) == []


def test_explicit_memory_tool_can_still_be_filtered_per_call():
    from amphionlive1.layout import SessionTools
    assert block(ORDER, memory_tool=True) == ['delegate', 'memory', 'place_order']
    assert block(False, memory_tool=True, qa_assistant_prompt=True) == ['memory']
    assert block(SessionTools(ORDER, ['memory']), memory_tool=True) == ['delegate', 'place_order']


def test_base_prompt_false_leaves_the_instructions_alone():
    assert layout('Be brief.').system_text('delegation', memories=['x'], instructions=RULES, base_prompt=False) == RULES


def test_service_context_uses_store_prompt_and_drops_session_memories():
    from amphionlive1.layout import session_context

    s = MimoSessionLayout(Template())
    tool = {'name': 'place_order', 'description': 'Place an order', 'parameters': {}}
    frame = {'instructions': 'You answer for the shop.', 'base_prompt': False,
             'session_tools': [tool]}
    prompt, tools, memories = session_context(s, frame, 'delegation', 'en', ['private memory'])
    assert prompt == frame['instructions']
    assert memories == []
    assert [t['function']['name'] for t in s.tool_block(tools)] == ['delegate', 'place_order']


def test_without_delegate_drops_the_delegate_lines_of_the_v5_1_prompt():
    # a call with page tools and no computer (without_tools ["delegate"]): no line of the base prompt names delegate
    from pathlib import Path

    from amphionlive1.layout import load_contract, session_context
    s = layout()
    s.contract = load_contract(Path(__file__).resolve().parents[1] / 'config/frontend_contract_v5_1.json')
    s.tokenizer = None
    tools = [{'name': 'move_robot', 'description': 'Move the robot.', 'parameters': {'type': 'object'}}]
    for language, kept in (('en', "Use an available frontend tool when it directly and fully satisfies the user's "
                                  "request. Follow each tool's description and input schema."),
                           ('zh', '当某个可用的前端工具能直接、完整地满足用户的请求时，使用该工具。按照每个工具的描述和输入 schema 调用。')):
        frame = {'session_tools': tools, 'without_tools': ['delegate']}
        system, _, _ = session_context(s, frame, 'delegation', language, ['The user is playing Robot Yard.'])
        assert 'delegate' not in system and kept in system and 'Robot Yard' in system
        with_delegate, _, _ = session_context(s, {'session_tools': tools}, 'delegation', language, [])
        assert 'delegate' in with_delegate
