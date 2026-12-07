"""Load the enterprise server runtime from the release or a sibling development checkout."""
import os
from pathlib import Path
import sys

_root = os.environ.get("DUPLEX_CONVERSATION_ROOT")
if _root:
    sys.path.insert(0, str(Path(_root).expanduser().resolve()))
elif not (Path(__file__).resolve().parent / "livecode_conversation").is_dir():
    _sibling = Path(__file__).resolve().parents[3] / "flexislm-serve"
    if (_sibling / "livecode_conversation").is_dir():
        sys.path.insert(0, str(_sibling))

try:
    from livecode_conversation import API_VERSION
    from livecode_conversation.runtime import ConversationRuntime, ConversationState
except ModuleNotFoundError as error:
    raise RuntimeError("Install livecode_conversation from the enterprise server release or set DUPLEX_CONVERSATION_ROOT") from error

if API_VERSION != 1:
    raise RuntimeError("Unsupported enterprise conversation runtime API")
