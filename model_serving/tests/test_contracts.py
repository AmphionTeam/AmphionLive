"""The frontend contracts in config/: what the server builds each session's prompt and tools from."""
import json

import pytest

from amphionlive1 import layout

CONTRACTS = sorted((layout.REPO_ROOT / 'config').glob('frontend_contract*.json'))


def test_v5_1_delegate_description_and_optional_kind():
    contract = layout.load_contract(layout.REPO_ROOT / 'config/frontend_contract_v5_1.json')
    original, memory = contract['tool_schemas']
    delegate, contextual_memory = (tool['function'] for tool in layout._frontend_tools(contract))
    assert original['parameters']['required'] == ['text', 'kind']
    assert delegate['parameters']['required'] == ['text']
    assert delegate['parameters']['properties'] == original['parameters']['properties']
    assert delegate['description'] == (
        "Hand the user's request to the background coding agent, which works in the user's workspace and can search the web."
    )
    assert contextual_memory == memory


def test_there_is_one_contract_per_protocol():
    protocols = [json.loads(path.read_text())['protocol'] for path in CONTRACTS]
    assert len(CONTRACTS) >= 3 and len(set(protocols)) == len(protocols)


@pytest.mark.parametrize('path', CONTRACTS, ids=lambda path: path.name)
def test_each_contract_matches_its_recorded_hashes(path):
    contract = layout.load_contract(path)
    assert [tool['name'] for tool in contract['tool_schemas']][:2] == ['delegate', 'memory']


def test_a_contract_edited_without_its_hash_is_refused(tmp_path):
    contract = json.loads(CONTRACTS[0].read_text())
    contract['system_prompt'] += ' '
    path = tmp_path / 'frontend_contract.json'
    path.write_text(json.dumps(contract))
    with pytest.raises(ValueError, match='hash'):
        layout.load_contract(path)


def test_a_checkpoint_gets_the_contract_it_names(tmp_path):
    v3 = layout.load_contract(layout.REPO_ROOT / 'config/frontend_contract_v3.json')
    (tmp_path / 'duplex_config.json').write_text(json.dumps(
        {'frontend_contract': 'configs/frontend_contract_v3.json', 'frontend_contract_sha256': v3['sha256']}))
    contract, path = layout.checkpoint_contract(tmp_path)
    assert path.name == 'frontend_contract_v3.json' and contract['sha256'] == v3['sha256']


def test_a_checkpoint_trained_on_another_contract_is_refused(tmp_path):
    (tmp_path / 'duplex_config.json').write_text(json.dumps(
        {'frontend_contract': 'frontend_contract_v3.json', 'frontend_contract_sha256': '0' * 64}))
    with pytest.raises(ValueError, match='trained on frontend contract'):
        layout.checkpoint_contract(tmp_path)


def test_a_checkpoint_without_a_contract_gets_the_first_one(tmp_path):
    _, path = layout.checkpoint_contract(tmp_path)
    assert path.name == 'frontend_contract.json'


def test_memories_follow_the_prompt():
    text = layout.frontend_system_text(['  prefers   pnpm ', '', 'answers in Chinese'])
    assert text.endswith('\n\nSaved memories:\n- prefers pnpm\n- answers in Chinese')
    assert layout.frontend_system_text([]) == layout.CONTRACT['system_prompt']


def test_client_tools_cannot_take_the_model_tools_names():
    tool = {'name': 'delegate', 'description': 'mine', 'parameters': {'type': 'object'}}
    with pytest.raises(ValueError, match='unique'):
        layout.session_tools([tool])


def test_v3_rewrites_the_client_tool_wording():
    v3 = layout.load_contract(layout.REPO_ROOT / 'config/frontend_contract_v3.json')
    old, new = v3['tool_text_rewrites'][0]
    tool = {'name': 'livecode_voice', 'description': old, 'parameters': {'type': 'object'}}
    assert layout.session_tools([tool], v3)[0]['description'] == new


@pytest.mark.parametrize('path', CONTRACTS, ids=lambda path: path.name)
def test_prompt_language_is_per_call_and_keeps_the_contract(path):
    session = object.__new__(layout.MimoSessionLayout)
    session.training_prompts = False
    session.contract = layout.load_contract(path)
    session.assistant_instructions = 'Keep ticket #42.'
    session.qa_assistant_prompt = False
    for mode in ('qa', 'delegation'):
        en = session.system_text(mode, ['the saved entry'])
        zh = session.system_text(mode, ['the saved entry'], language='zh')
        assert en.startswith('You are AmphionLive, a full-duplex voice agent developed by Amphion Team. ')
        assert zh.startswith('你是 AmphionLive，一个由安菲翁科技开发的全双工语音智能体。')
        if mode == 'qa':
            assert '“My name is AmphionLive” in English or “我叫AmphionLive” in Chinese' in en
            assert '中文回答“我叫AmphionLive”，英文回答“My name is AmphionLive”' in zh
            assert '\n- Treat submitted text as a new user turn.' in en
            assert '\n- 用户发来的文字是新的对话输入。' in zh
            for text in (en, zh):
                assert 'delegate' not in text and '[paste #n]' not in text
                assert '\n\nSaved memories:\n- ' in text and 'the saved entry' not in text
        assert zh.endswith(session.assistant_instructions)
        assert session.system_text(mode, ['the saved entry'], language='en') == en
        if mode == 'delegation':
            for text in (en, zh):
                assert 'delegate' in text
                assert '\n\nSaved memories:\n- the saved entry\n\n' in text
            if session.contract['protocol'] == 'duplex_v5_1':
                # The trained tool rules followed by the serving prompt's paste guidance.
                for text in (en, zh):
                    assert len(text.split('\n\n', 1)[0].splitlines()) == 3
                    assert '<tool_response>' not in text
                    assert '[paste #n]' in text.splitlines()[2]
                assert en.splitlines()[1] == session.contract['system_prompt'].splitlines()[-1]
                localized = layout.LEGACY_ASSISTANT['prompts'][session.contract['system_prompt']]['zh']
                assert zh.splitlines()[1] == localized.splitlines()[-1]
            else:
                assert '<tool_response>' in en and '<tool_response>' in zh
    session.qa_assistant_prompt = True
    assert 'delegate' in session.system_text('qa', language='zh')
    with pytest.raises(ValueError, match='prompt_language'):
        session.system_text('qa', language='fr')
