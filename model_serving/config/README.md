# Serving configuration

All four released checkpoints name the same [training frontend contract](frontend_contract_v5_1.json).
Both native servers use the checkpoint's Thinker architecture and verified contract to choose defaults.

| Native checkpoints | Prompt config |
| --- | --- |
| 0.6B, 1.7B, 4B | [`prompts/reproduction.json`](prompts/reproduction.json) maps each case to the exact field in the checkpoint's training contract. |
| 9B | [`prompts/9b_override.json`](prompts/9b_override.json) contains the complete English and Chinese serving prompts for each case. |

| Case | Session | Tools |
| --- | --- | --- |
| `qa` | Plain Q&A | Empty tool block |
| `tool_call` | Delegation session with `delegate` excluded through `without_tools` | Available frontend tools |
| `delegation` | Delegation session with backend assistance | Enabled contract tools and any session tools |

The server adds session notes and guidelines where applicable. Explicit instructions and prompt
overrides take precedence. For exact benchmark conditions, see the
[serving README](../README.md#training-prompts-and-benchmark-reproduction).

[`frontend_contract.json`](frontend_contract.json) is the fallback for checkpoints without contract
metadata. Older checkpoints can also name [v3](frontend_contract_v3.json) or [v5](frontend_contract_v5.json).
[`prompts/legacy_assistant.json`](prompts/legacy_assistant.json) contains the localized assistant
prompts for those contracts and for the native `--qa-assistant-prompt` option.
The [MLX bundle templates](prompts/mlx/) supply the prompt files installed by the Mac exporter.
