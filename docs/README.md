# AmphionLive documentation

Every AmphionLive doc, grouped by what you came to do. The [project README](../README.md)
is the short introduction, plans live in the issues, and what changed lives in the commit
history. A new doc goes where
[docs-style.md](contributing/docs-style.md#where-a-new-doc-goes) says and joins this map in
the same pull request.

## Use AmphionLive

| Read | For |
| --- | --- |
| [Free FourHz API](get-started/fourhz.md) | Set up FourHz with your agent or in AmphionLive Web |
| [get-started/install.md](get-started/install.md) | Installing published packages for Pi, Claude Code, Codex CLI and DSH, signing in, checking audio, updating, removing |
| [get-started/from-source.md](get-started/from-source.md) | Building from source for any host, with a prompt that lets a coding agent do the setup |
| [get-started/mirrors.md](get-started/mirrors.md) | Package, toolchain, model, and GitHub mirrors for restricted networks |
| [get-started/troubleshooting.md](get-started/troubleshooting.md) | Symptoms and fixes, and the diagnostic log |
| [Connect your coding agent](get-started/coding-agents.md) | Connect Pi, Claude Code, Codex CLI or DSH and try a task |
| [get-started/hosts/pi.md](get-started/hosts/pi.md) | Pi: install, commands, the status line, files, limitations |
| [get-started/hosts/claude-code.md](get-started/hosts/claude-code.md) | Claude Code: the plugin, `/live`, the status line above the prompt, files, limitations |
| [get-started/hosts/codex-cli.md](get-started/hosts/codex-cli.md) | Codex CLI: the plugin, its hooks and the `$live` skill, files, limitations |
| [get-started/hosts/dsh.md](get-started/hosts/dsh.md) | DSH: the desktop pet and voice window, push-to-talk, files, limitations |
| [get-started/hosts/web.md](get-started/hosts/web.md) | Open the local Web client, connect a voice model, and make your first call |
| [get-started/hosts/desktop.md](get-started/hosts/desktop.md) | Desktop for macOS, Web controls, app permissions and voice commands |
| [user-guide/voice.md](user-guide/voice.md) | Talking to AmphionLive: delegation, steering, stopping, approvals, progress notes, barge-in, typed input, memories, privacy and cost |
| [user-guide/switches.md](user-guide/switches.md) | Push-to-talk, draft mode, agent notices and every other switch, with per-host differences |
| [user-guide/features.md](user-guide/features.md) | What each host supports, feature by feature |
| [user-guide/voice-frontends.md](user-guide/voice-frontends.md) | Choosing the voice model: ChatGPT voice login, OpenAI, Azure OpenAI, Qwen, AmphionLive-1.0 |
| [models/README.md](models/README.md) | The voice models side by side: AmphionLive-1.0 and the open realtime APIs, adding a model |
| [reference/configuration.md](reference/configuration.md) | Config files and lookup order, every key, variable and default, and where each host stores data |

## Serve AmphionLive-1.0

| Read | For |
| --- | --- |
| [../model_serving/README.md](../model_serving/README.md) | The model server: GPU node, environment, checkpoint, settings, tunnel, recordings, troubleshooting |
| [../mac/README.md](../mac/README.md) | Running AmphionLive-1.0 offline on Apple Silicon with MLX |
| [../model_serving/voice_control/README.md](../model_serving/voice_control/README.md) | AmphionLive-VoiceControl-9B for Desktop, checkpoint requirements and tool protocol |
| [models/amphionlive1/batched-engine.md](models/amphionlive1/batched-engine.md) | Several calls on one GPU: the batched engine, hot swap, draining |
| [SGLang-Omni cookbook](https://sgl-project.github.io/sglang-omni/cookbook/amphionlive.html) | Serve AmphionLive-1.0 over `/v1/realtime` |
| [models/amphionlive1/long-session.md](models/amphionlive1/long-session.md) | Calls longer than the context: captions and continuation |
| [models/amphionlive1/conversation-runtime.md](models/amphionlive1/conversation-runtime.md) | Server-side conversation handling |

## Build on AmphionLive

| Read | For |
| --- | --- |
| [architecture/overview.md](architecture/overview.md) | Start here as a developer: layers, packages, seams, public surfaces, the state machine, the code map |
| [architecture/desktop.md](architecture/desktop.md) | How Desktop routes speech to native Mac tools, when it uses a vision model and what leaves the Mac |
| [architecture/controller.md](architecture/controller.md) | What `/live` does in Pi, Claude Code and Codex CLI, `HostShell`, adding an action |
| [architecture/hosts.md](architecture/hosts.md) | The `HarnessAdapter` contract, how each host meets it, adding a host |
| [architecture/voice-interaction.md](architecture/voice-interaction.md) | How the voice model and the coding agent hand work to each other |
| [architecture/frontends.md](architecture/frontends.md) | Frontend contracts, the cloud frontends, the AmphionLive-1.0 runtime, writing a frontend |
| [research/README.md](research/README.md) | Doing research on AmphionLive: where harness and model work goes, seams to start from, sending it back |
| [architecture/audio-engine.md](architecture/audio-engine.md) | The Rust audio sidecar: IPC, the audio pipeline, echo cancellation, transports |
| [reference/dsh-pet-api.md](reference/dsh-pet-api.md) | The experimental DSH pet API (version 1) for your own desktop pet |
| [../harness/hosts/claude-code/README.md](../harness/hosts/claude-code/README.md) | The Claude Code package: contents, build and verify |
| [../harness/hosts/codex-cli/README.md](../harness/hosts/codex-cli/README.md) | The Codex CLI package: contents, build and verify |
| [../harness/hosts/dsh/README.md](../harness/hosts/dsh/README.md) | The DSH package: contents, build and verify |

## Contributing

| Read | For |
| --- | --- |
| [../.github/CONTRIBUTING.md](../.github/CONTRIBUTING.md) | Start here: setup, checks, commits, pull requests, review |
| [contributing/development.md](contributing/development.md) | The day-to-day loop: layout, building, linking into a host, logs, toolchain versions |
| [contributing/coding-style.md](contributing/coding-style.md) | TypeScript, Rust and Python standards |
| [contributing/code-review.md](contributing/code-review.md) | What a reviewer checks, and where a change belongs |
| [contributing/testing.md](contributing/testing.md) | Every check, where tests go, what CI runs and does not check |
| [contributing/docs-style.md](contributing/docs-style.md) | How docs are written, where a doc goes, when to update docs |
| [contributing/releasing.md](contributing/releasing.md) | The published packages, the package check, publishing |
| [contributing/maintaining-dsh.md](contributing/maintaining-dsh.md) | Maintaining the DSH plugin: recording versions, local builds versus releases, checks, releasing, rolling back |

## Design

| Read | For |
| --- | --- |
| [design/README.md](design/README.md) | When a change needs a design doc, the template, statuses, the index |
| [design/interface-language.md](design/interface-language.md) | Interface language rules and localization coverage across hosts |
| [design/voice-platform.md](design/voice-platform.md) | Proposed: one core for Voice Coding and HaaS, a local voice API, the hosted-service boundary |

## Recording

Recording sessions and exporting them as data.

| Read | For |
| --- | --- |
| [recording/README.md](recording/README.md) | What recording covers, data governance, access to the model |
| [recording/datasets.md](recording/datasets.md) | `/live record`, session exports, dataset formats |
| Full-Duplex-Coding-Bench | The voice benchmark, in its own private repository; it drives AmphionLive sessions and picks the commit to measure |
