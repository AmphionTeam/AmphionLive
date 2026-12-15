"""session.start ``instructions``: a service call's store rules after the system prompt, as training writes a V1
timeline's ``instructions`` (duplex_data.DuplexSessionBuilder.system_text)."""
from pathlib import Path
from types import SimpleNamespace

from amphionlive1.checkpoint import resolve_prompt_profile, use_release_training_prompts
from amphionlive1.layout import CONTRACT, SERVING_QA_PROMPT, MimoSessionLayout, frontend_system_text, load_contract, session_context


def layout(assistant_instructions=''):
    s = MimoSessionLayout.__new__(MimoSessionLayout)
    s.contract, s.qa_assistant_prompt, s.assistant_instructions = CONTRACT, False, assistant_instructions
    s.training_prompts = False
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



def training_layout(**kwargs):
    path = Path(__file__).resolve().parents[1] / 'config/frontend_contract_v5_1.json'
    return MimoSessionLayout(Template(), load_contract(path), training_prompts=True, **kwargs)


def test_training_prompts_match_qa_tool_context():
    qa = training_layout()
    assert qa.system_text('qa') == qa.contract['qa_system_prompt']
    assert qa.tool_block(False) is None

    remembered = training_layout(qa_assistant_prompt=True, memory_tool=True)
    existing = training_layout(qa_assistant_prompt=True, memory_tool=True)
    existing.training_prompts = False
    assert remembered.system_text('qa') == existing.system_text('qa')
    assert [item['function']['name'] for item in remembered.tool_block(False)] == ['memory']


def test_training_delegation_and_frontend_tools_use_their_base_prompt_and_scene_notes():
    scene = 'The user is playing Robot Yard.'
    s = training_layout()
    assert s.system_text('delegation', [scene]) == frontend_system_text([scene], s.contract)
    tool = {'name': 'move_robot', 'description': 'Move the robot.', 'parameters': {'type': 'object'}}
    frame = {'session_tools': [tool], 'without_tools': ['delegate']}
    prompt, tools, _ = session_context(s, frame, 'delegation', 'en', [scene])
    assert prompt == s.contract['qa_unified_system_prompt'] + '\n\nSaved memories:\n- ' + scene
    assert [item['function']['name'] for item in s.tool_block(tools)] == ['move_robot']


def test_training_service_scene_uses_store_rules():
    s = training_layout()
    frame = {'instructions': RULES, 'base_prompt': False, 'session_tools': ORDER, 'without_tools': ['delegate']}
    prompt, tools, _ = session_context(s, frame, 'delegation', 'zh', ['outside the scene'])
    assert prompt == RULES
    assert [item['function']['name'] for item in s.tool_block(tools)] == ['place_order']



def test_released_prompt_defaults_use_checkpoint_shape_and_contract():
    v51 = training_layout().contract
    size_configs = [
        (SimpleNamespace(model_type='qwen3', hidden_size=1024, num_hidden_layers=28,
                         intermediate_size=3072, vocab_size=151936), True),
        (SimpleNamespace(model_type='qwen3', hidden_size=2048, num_hidden_layers=28,
                         intermediate_size=6144, vocab_size=151936), True),
        (SimpleNamespace(model_type='qwen3', hidden_size=2560, num_hidden_layers=36,
                         intermediate_size=9728, vocab_size=151936), True),
        (SimpleNamespace(model_type='qwen3_5_text', hidden_size=4096, num_hidden_layers=32,
                         intermediate_size=12288, vocab_size=248320), True),
        (SimpleNamespace(model_type='qwen3_5_text', hidden_size=4096, num_hidden_layers=48,
                         intermediate_size=12288, vocab_size=248320), False),
    ]
    for config, matches in size_configs:
        selected = use_release_training_prompts(config, v51)
        assert selected == matches
        assert not use_release_training_prompts(config, CONTRACT)
        assert not use_release_training_prompts(config, v51, profile='9b_override')
        serving = MimoSessionLayout(Template(), v51, training_prompts=selected)
        assert serving.system_text('qa') == (v51['qa_system_prompt'] if matches else SERVING_QA_PROMPT['en'])
        assert serving.tool_block(False) is None


def test_released_9b_uses_the_paper_delegation_prompt_by_default():
    import hashlib

    v51 = training_layout().contract
    config = SimpleNamespace(model_type='qwen3_5_text', hidden_size=4096, num_hidden_layers=32,
                             intermediate_size=12288, vocab_size=248320)
    for profile in ('auto', '9b_reproduction'):
        selected = resolve_prompt_profile(config, v51, profile=profile)
        assert selected == '9b_reproduction'
        layout = MimoSessionLayout(Template(), v51, prompt_profile=selected)
        assert layout.delegate_mode == 'steer'
        assert layout.tool_block() == [{'type': 'function', 'function': t} for t in v51['tool_schemas']]
        prompt = layout.system_text('delegation', language='en')
        assert hashlib.sha256(prompt.encode()).hexdigest() == (
            '746ecd38da726eaa2b78d60dc72e27e9d347fec8b85e364fbeb1f3432ecebdaf')
        assert layout.system_text('delegation', language='zh').startswith('你是一个语音智能体。')
        assert layout.system_text('qa') == v51['qa_system_prompt']
        assert layout.system_text('delegation', without_delegate=True) == v51['qa_unified_system_prompt']
    shared = MimoSessionLayout(Template(), v51, prompt_profile=resolve_prompt_profile(config, v51, profile='reproduction'))
    assert shared.system_text('delegation') == v51['system_prompt']
    assert shared.tool_block()[0]['function']['parameters']['required'] == ['text']
    for profile in ('9b_deployment', '9b_override'):
        selected = resolve_prompt_profile(config, v51, profile=profile)
        assert selected == '9b_deployment'
        deployment = MimoSessionLayout(Template(), v51, prompt_profile=selected)
        assert deployment.delegate_mode == 'steer'
        assert deployment.tool_block() == layout.tool_block()
        assert deployment.system_text('delegation', language='en').startswith('You are AmphionLive,')


def test_9b_and_training_share_memory_policy_but_keep_their_own_prompts_and_routing():
    contract = training_layout().contract
    training = MimoSessionLayout(Template(), contract, prompt_profile='training')
    for profile in ('9b_reproduction', '9b_deployment', '9b_override'):
        s = MimoSessionLayout(Template(), contract, prompt_profile=profile)
        assert s.frontend_tools == training.frontend_tools
        assert s.delegate_mode == 'steer' and training.delegate_mode is None
        assert s.memory_disabled and s.default_training_memory
        assert s.tool_block(False) is None
        for frame, names in [
            ({}, ['delegate', 'memory']),
            ({'instructions': RULES}, ['delegate']),
            ({'session_tools': ORDER, 'without_tools': ['memory']}, ['delegate', 'place_order']),
            ({'session_tools': ORDER, 'without_tools': ['delegate']}, ['memory', 'place_order']),
            ({'session_tools': ORDER, 'scene_instructions': 'Take orders.'}, ['delegate', 'memory', 'place_order']),
        ]:
            text, tools, notes = session_context(s, frame, 'delegation', 'en', ['private note'])
            assert not notes and 'private note' not in text
            assert [t['function']['name'] for t in s.tool_block(tools)] == names
            if 'scene_instructions' in frame:
                assert text.endswith('Take orders.')
        for enabled in (False, True):
            explicit = MimoSessionLayout(Template(), contract, prompt_profile=profile, memory_tool=enabled)
            assert explicit.memory_disabled is not enabled
            assert not explicit.default_training_memory
            assert ('private note' in explicit.system_text('delegation', ['private note'])) == enabled
            assert 'private note' not in explicit.system_text('delegation', ['private note'], instructions=RULES)
            assert explicit.tool_block() == (training.frontend_tools if enabled else training.frontend_tools[:1])
