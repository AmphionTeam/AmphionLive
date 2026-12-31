# Serving configuration

Prompt profiles, frontend contracts, and tool-list rules shared across AmphionLive-1.0
native GPU serving and Apple Silicon MLX bundles.

All four released checkpoints name the same [training frontend contract](frontend_contract_v5_1.json).
For 1.0, both native servers select a profile from the Thinker architecture and verified contract.

For [private 1.1 checkpoints](../README.md#amphionlive-11-preview-checkpoints),
the batched server selects the [1.1 defaults](prompts/1.1.json) only when
`duplex_config.json` marks the checkpoint as 1.1 and the size matches.
Delegation and tool-only sessions use separate English and Mandarin instructions.
Standalone Q&A keeps the corresponding size's original default. The client can
append instructions or replace the entire prompt with `base_prompt: false`.
MLX shares the tool policy for verified release bundles and keeps the 9B bundle's localized system text.

| Native serving | Prompt config |
| --- | --- |
| `training` | Default for released 0.6B, 1.7B, and 4B. Uses the [training fields](prompts/reproduction.json) and original schemas. Ordinary delegation includes `delegate(text, kind)` followed by `memory`. |
| `reproduction` | Same prompt fields, with the shorter serving override for `delegate` and memory off by default. |
| `9b_reproduction` | [Archived benchmark Delegation prompt](prompts/9b_reproduction.json) layered over shared reproduction. This is the default for the released 9B checkpoint. |
| `9b_deployment` | [9B deployment prompts](prompts/9b_deployment.json) in English and Chinese (`9b_override` is an accepted `--prompt-profile` alias). |

`9b_deployment` defines custom system text for `qa`, `tool_call`, and `delegation`, while
`9b_reproduction` overrides `delegation` only and falls back to the contract's `qa` and
`tool_call` prompts. Across all profiles, the server marks generated `delegate` calls with
`delegate_mode: steer`. The frontend ignores the generated `kind` for routing.

Selecting either reproduction profile explicitly disables [ASR delegation text](../README.md#qwen-asr-for-spoken-delegation-text).
This optional post-processing step changes only the outgoing task body. It leaves the trained
tool schema, prompt and model history intact.

| Case | Session | Tools |
| --- | --- | --- |
| `qa` | Plain Q&A | Empty tool block |
| `tool_call` | Delegation session with `delegate` excluded through `without_tools` | Available frontend tools |
| `delegation` | Delegation session with backend assistance | Enabled contract tools and any session tools |

In `training` and both 9B profiles, ordinary delegation lists `delegate(text, kind)`, then `memory`,
then any session tools. By default the server discards saved notes and silently consumes memory calls.
Use `--memory-tool` to enable saved notes and edits or `--no-memory-tool` to omit the definition.
Sessions with custom `instructions` always omit saved notes and show `memory` only with `--memory-tool`.
For `zh`, training uses the [archived Chinese templates](prompts/mlx/system_prompts_zh.json).

The server adds session notes and guidelines where applicable. Explicit instructions and prompt
overrides take precedence. For exact benchmark conditions, see the
[serving README](../README.md#training-prompts-and-benchmark-reproduction).

[`frontend_contract.json`](frontend_contract.json) is the fallback for checkpoints without contract
metadata. Older checkpoints can also name [v3](frontend_contract_v3.json) or [v5](frontend_contract_v5.json).
[`prompts/legacy_assistant.json`](prompts/legacy_assistant.json) contains the localized assistant
prompts for those contracts and for the batched server's `--qa-assistant-prompt` option.
The [MLX bundle templates](prompts/mlx/) supply the prompt files installed by the Mac exporter.
