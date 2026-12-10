# Serving configuration

All four released checkpoints name the same [training frontend contract](frontend_contract_v5_1.json).
Both native servers use the checkpoint's Thinker architecture and verified contract to choose defaults.

| Native serving | Prompt config |
| --- | --- |
| `reproduction` | [Shared training contract fields](prompts/reproduction.json) for plain Q&A, frontend tools, and delegation. This is the default for the released 0.6B, 1.7B, and 4B checkpoints. |
| `9b_reproduction` | [Archived benchmark Delegation prompt](prompts/9b_reproduction.json) layered over shared reproduction. This is the default for the released 9B checkpoint. |
| `9b_deployment` | [9B deployment prompts](prompts/9b_deployment.json) in English and Chinese. The previous `9b_override` flag remains an alias. |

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
