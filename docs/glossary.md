# Glossary

Every doc uses these terms in these senses; (internal) marks lab terms. The other writing
rules are in [docs-style.md](contributing/docs-style.md).

## Terms

| Term | Meaning | Code name |
| --- | --- | --- |
| backend | The coding agent's side of LiveCode. Architecture docs only, paired with frontend; user docs say coding agent. | `BackendEvent`, `HarnessAdapter.onBackendEvent`; the `[BACKEND]` prefix on context sent to cloud voice models |
| coding agent | The agent inside the host that does the work, with its own model, tools and permissions. | Called the harness or the backend in code (`HarnessAdapter`, `BackendEvent`) |
| HaaS (Harness as a Service) | The product line that makes any agent harness reachable and drivable by voice as a service: a hosted voice model in front, the team's own agent behind, LiveCode's core in between, in an executor beside the agent. Prototyped on branches; see [design/voice-platform.md](design/voice-platform.md). | Remote executor on the `amphion-liveCode` branch; `HarnessAdapter` |
| host | The coding-agent app a Voice Coding plugin loads into: Pi, Claude Code, Codex CLI or DSH; the harness of Voice Coding. | Called the harness in code (`HarnessAdapter`, `HarnessUi`) |

## Words to avoid

| Instead of | Write |
| --- | --- |
| harness, when the app a plugin loads into is meant; backend app | host |
| backend (in user docs), worker | coding agent |
| voice assistant, the voice AI | voice model |
| provider (outside the code name `RealtimeProvider`) | frontend |
| orchestration layer | core |
| job | task |
| event, when a `FrontendNotice` is meant | notice |
| native module | sidecar |
| Dsh, dsh (outside package and command names) | DSH |
| Codex, when the host is meant | Codex CLI |
| Codex voice | ChatGPT voice login |
| ToC, ToB (outside planning notes) | Voice Coding, HaaS |
| LiveCode-V1 (outside the decision log) | FlexiSLM |
