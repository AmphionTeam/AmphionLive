"""Server-owned routing selection, frozen for the lifetime of an attached session."""
from dataclasses import dataclass, field
import json
import math
import os
from pathlib import Path

MODES = frozenset(("legacy", "model_native", "shadow"))
POLICY_VERSION = "conversation-v1"


@dataclass(frozen=True)
class RoutingConfig:
    mode: str = "legacy"
    reply_timeout: float = 4.0
    users: dict = field(default_factory=dict)
    # model_native only: drop delegate calls that repeat the assistant's own words or the agent's result, and answer
    # a status question about the running task instead of steering it (runtime.native_guard).
    native_guards: bool = True
    # model_native only, off by default: seconds after a delegate call from which a reply the model starts on its
    # own (no user input, no tool input since the call) is held back from the user until the next prompted reply.
    unprompted_gate: float = 0.0

    def __post_init__(self):
        if not isinstance(self.mode, str) or self.mode not in MODES:
            raise ValueError("Invalid conversation mode")
        if isinstance(self.reply_timeout, bool) or not math.isfinite(self.reply_timeout) or not .5 <= self.reply_timeout <= 10:
            raise ValueError("Conversation reply timeout must be between 0.5 and 10 seconds")
        if not isinstance(self.users, dict) or any(not isinstance(uid, str) or not uid or not isinstance(mode, str) or mode not in MODES
                                                  for uid, mode in self.users.items()):
            raise ValueError("Invalid conversation user overrides")
        if not isinstance(self.native_guards, bool):
            raise ValueError("Native delegate guards must be on or off")
        if isinstance(self.unprompted_gate, bool) or not math.isfinite(self.unprompted_gate) \
                or not (self.unprompted_gate == 0 or 2 <= self.unprompted_gate <= 60):
            raise ValueError("Unprompted reply gate must be 0 (off) or between 2 and 60 seconds")

    @classmethod
    def from_env(cls):
        users = {}
        path = os.environ.get("DUPLEX_CONVERSATION_USERS_FILE")
        if path:
            source = Path(path)
            if source.stat().st_size > 1024 * 1024:
                raise ValueError("Conversation override file is too large")
            users = json.loads(source.read_text())
        return cls(os.environ.get("DUPLEX_CONVERSATION_MODE", "legacy"),
                   float(os.environ.get("DUPLEX_DIRECT_REPLY_TIMEOUT", "4")), users,
                   os.environ.get("DUPLEX_NATIVE_DELEGATE_GUARDS", "1") != "0",
                   float(os.environ.get("DUPLEX_NATIVE_UNPROMPTED_GATE_S", "0")))

    def for_user(self, user):
        return self.users.get(user, self.mode)
