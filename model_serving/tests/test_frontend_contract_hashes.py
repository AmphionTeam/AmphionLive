"""A contract's two hashes, as the model server and the Mac client check them."""
import hashlib
import json
from pathlib import Path
import sys

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'model_serving'))
sys.path.insert(0, str(ROOT / 'mac'))

from amphionlive1.layout import load_contract
from amphionlive_mlx.spec import FrontendContract

SYSTEM_PROMPT = "You are the voice of a coding assistant."
QA_SYSTEM_PROMPT = "You are a helpful voice assistant."


def contract_document(*, system_prompt=SYSTEM_PROMPT, qa_system_prompt=QA_SYSTEM_PROMPT) -> dict:
    """A contract whose hashes match the prompts it ships, the way an export writes it."""
    tools = json.dumps([], separators=(",", ":"), ensure_ascii=False)
    return {
        "protocol": "duplex_v5",
        "system_prompt": system_prompt,
        "qa_system_prompt": qa_system_prompt,
        "tool_schemas": [],
        "sha256": hashlib.sha256(f"{SYSTEM_PROMPT}\n{tools}".encode("utf-8")).hexdigest(),
        "qa_sha256": hashlib.sha256(QA_SYSTEM_PROMPT.encode("utf-8")).hexdigest(),
    }


def write(tmp_path: Path, document: dict) -> Path:
    path = tmp_path / "frontend_contract.json"
    path.write_text(json.dumps(document), encoding="utf-8")
    return path


def test_matching_hashes_load_in_both_clients(tmp_path):
    path = write(tmp_path, contract_document())

    assert load_contract(path)["qa_system_prompt"] == QA_SYSTEM_PROMPT
    assert FrontendContract.from_file(path).qa_system_prompt == QA_SYSTEM_PROMPT


def test_edited_qa_prompt_is_rejected_by_both_clients(tmp_path):
    document = contract_document()
    document["qa_system_prompt"] = "Answer in one word."
    path = write(tmp_path, document)

    with pytest.raises(ValueError):
        load_contract(path)
    with pytest.raises(ValueError, match="qa_system_prompt"):
        FrontendContract.from_file(path)


def test_edited_system_prompt_is_rejected_by_both_clients(tmp_path):
    document = contract_document()
    document["system_prompt"] = "You are a different assistant."
    path = write(tmp_path, document)

    with pytest.raises(ValueError):
        load_contract(path)
    with pytest.raises(ValueError):
        FrontendContract.from_file(path)
