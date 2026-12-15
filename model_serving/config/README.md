# Serving configuration

All four released checkpoints name the same [training frontend contract](frontend_contract_v5_1.json).
Both native servers select a profile from the Thinker architecture and verified contract. MLX uses the same layout for released small-model configurations.

| Native serving | Prompt config |
| --- | --- |
| `training` | Default for released 0.6B, 1.7B, and 4B. Uses the [training fields](prompts/reproduction.json) and original schemas. Ordinary delegation includes `delegate(text, kind)` followed by `memory`. |
| `reproduction` | Same prompt fields, with the shorter serving override for `delegate` and memory off by default. |
| `9b_reproduction` | [Archived benchmark Delegation prompt](prompts/9b_reproduction.json) layered over shared reproduction. This is the default for the released 9B checkpoint. |
| `9b_deployment` | [9B deployment prompts](prompts/9b_deployment.json) in English and Chinese. The previous `9b_override` flag remains an alias. |

Both 9B profiles keep their own system text and use the training definition of `delegate(text, kind)`.
The server retains `delegate_mode: steer` on the wire. The frontend ignores the generated kind for routing.
The 9B memory tool stays off by default.

Selecting either reproduction profile explicitly disables [ASR delegation text](../README.md#qwen-asr-for-spoken-delegation-text).
This optional post-processing step changes only the outgoing task body. It leaves the trained
tool schema, prompt and model history intact.

| Case | Session | Tools |
| --- | --- | --- |
| `qa` | Plain Q&A | Empty tool block |
| `tool_call` | Delegation session with `delegate` excluded through `without_tools` | Available frontend tools |
| `delegation` | Delegation session with backend assistance | Enabled contract tools and any session tools |

In the training profile, per-session `instructions` suppress saved notes and the default memory tool.
Ordinary delegation retains the definition and ignores saved notes and memory operations by default.
Use `--memory-tool` to enable them or `--no-memory-tool` to also omit the definition.
For `zh`, training uses the [archived Chinese templates](prompts/mlx/system_prompts_zh.json).

The server adds session notes and guidelines where applicable. Explicit instructions and prompt
overrides take precedence. For exact benchmark conditions, see the
[serving README](../README.md#training-prompts-and-benchmark-reproduction).

[`frontend_contract.json`](frontend_contract.json) is the fallback for checkpoints without contract
metadata. Older checkpoints can also name [v3](frontend_contract_v3.json) or [v5](frontend_contract_v5.json).
[`prompts/legacy_assistant.json`](prompts/legacy_assistant.json) contains the localized assistant
prompts for those contracts and for the native `--qa-assistant-prompt` option.
The [MLX bundle templates](prompts/mlx/) supply the prompt files installed by the Mac exporter.
