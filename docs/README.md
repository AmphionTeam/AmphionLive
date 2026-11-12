
[docs-style.md](contributing/docs-style.md#where-a-new-doc-goes) says and joins this map in
the same pull request.


| Read | For |
| --- | --- |
| [get-started/install.md](get-started/install.md) | Installing the published 0.1.0 for Pi, Claude Code and DSH, what 0.1.0 lacks, signing in, checking audio, updating, removing |
| [get-started/from-source.md](get-started/from-source.md) | Building from source for any host (the only route for Codex CLI), with a prompt that lets a coding agent do the setup |
| [get-started/troubleshooting.md](get-started/troubleshooting.md) | Symptoms and fixes, and the diagnostic log |
| [user-guide/switches.md](user-guide/switches.md) | Push-to-talk, draft mode, agent notices and every other switch, with per-host differences |
| [user-guide/features.md](user-guide/features.md) | What each host supports, feature by feature |
| [reference/configuration.md](reference/configuration.md) | Config files and lookup order, every key, variable and default, and where each host stores data |
| [glossary.md](glossary.md) | Every term these docs use, with its name in the code |


| Read | For |
| --- | --- |
| [architecture/overview.md](architecture/overview.md) | Start here as a developer: layers, packages, seams, public surfaces, the state machine, the code map |
| [architecture/controller.md](architecture/controller.md) | What `/live` does in Pi, Claude Code and Codex CLI, `HostShell`, adding an action |
| [architecture/hosts.md](architecture/hosts.md) | The `HarnessAdapter` contract, how each host meets it, adding a host |
| [architecture/voice-interaction.md](architecture/voice-interaction.md) | How the voice model and the coding agent hand work to each other |
| [architecture/audio-engine.md](architecture/audio-engine.md) | The Rust audio sidecar: IPC, the audio pipeline, echo cancellation, transports |
| [reference/dsh-pet-api.md](reference/dsh-pet-api.md) | The experimental DSH pet API (version 1) for your own desktop pet |

## Contributing

| Read | For |
| --- | --- |
| [../CONTRIBUTING.md](../CONTRIBUTING.md) | Start here: setup, checks, commits, pull requests, review |
| [contributing/development.md](contributing/development.md) | The day-to-day loop: layout, building, linking into a host, logs, toolchain versions |
| [contributing/coding-style.md](contributing/coding-style.md) | TypeScript, Rust and Python standards |
| [contributing/code-review.md](contributing/code-review.md) | What a reviewer checks, and where a change belongs |
| [contributing/docs-style.md](contributing/docs-style.md) | How docs are written, where a doc goes, when to update docs |
| [contributing/releasing.md](contributing/releasing.md) | The published packages, the package check, publishing |

## Project and design

| Read | For |
| --- | --- |
| [project/decisions.md](project/decisions.md) | The dated decision log: what was decided, why, and the evidence |
| [design/README.md](design/README.md) | When a change needs a design doc, the template, statuses, the index |
| [design/voice-platform.md](design/voice-platform.md) | Proposed: one core for Voice Coding and HaaS, a local voice API, the hosted-service boundary |



| Read | For |
| --- | --- |
| [Full-Duplex-Coding-Bench](https://github.com/petrichor20211/Full-Duplex-Coding-Bench) | The voice benchmark, in its own repository; it drives LiveCode sessions and picks the commit to measure |
