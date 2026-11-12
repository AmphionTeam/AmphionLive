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

    def __post_init__(self):
        if not isinstance(self.mode, str) or self.mode not in MODES:
            raise ValueError("Invalid conversation mode")
        if isinstance(self.reply_timeout, bool) or not math.isfinite(self.reply_timeout) or not .5 <= self.reply_timeout <= 10:
            raise ValueError("Conversation reply timeout must be between 0.5 and 10 seconds")
        if not isinstance(self.users, dict) or any(not isinstance(uid, str) or not uid or not isinstance(mode, str) or mode not in MODES
                                                  for uid, mode in self.users.items()):
            raise ValueError("Invalid conversation user overrides")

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
                   float(os.environ.get("DUPLEX_DIRECT_REPLY_TIMEOUT", "4")), users)

    def for_user(self, user):
        return self.users.get(user, self.mode)
