<!-- TODO(readme): replace the text title with a logo once we have one:
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
    <img alt="AmphionLive" src="docs/assets/logo-light.svg" height="96">
  </picture>
</p>
-->

<h1 align="center">AmphionLive</h1>

<p align="center"><strong>Full-duplex voice for natural conversation and real-time interaction.</strong></p>

<p align="center"><a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-blue.svg"></a>&nbsp;<a href="https://huggingface.co/AmphionLive"><img alt="Hugging Face" src="https://img.shields.io/badge/%F0%9F%A4%97%20Hugging%20Face-AmphionLive-yellow"></a></p>

<p align="center"><a href="#quick-start">Quick start</a> • <a href="docs/README.md">Docs</a> • <a href="https://huggingface.co/AmphionLive">Models</a> • <a href="docs/research/README.md">Research</a></p>

<p align="center"><b>English</b> | <a href="README.zh-CN.md">简体中文</a></p>

<p align="center">
  <img src="docs/assets/one-click-setup.gif" alt="One-click setup on the Local setup page: set up the plugin for Claude Code, confirm, configured" width="85%">
  <br>
  <sub>Local setup: one click installs the voice plugin into a host. Switch the page between English and 中文 at the top right.</sub>
</p>

AmphionLive is a framework for building full-duplex voice experiences. It brings together
speech models, streaming audio and an extensible interaction layer so an assistant can
listen while speaking, respond to interruptions and keep a conversation flowing.

Use it for voice conversations, connect it to tools and agent workflows, or build new
voice applications. It integrates seamlessly with coding agents you already use, letting
you discuss, steer and follow their work through voice. For example:

<!-- TODO(readme): hero demo video (15–30 s): you talk, the agent edits code, you interrupt it
mid-sentence and it changes course. Drop the .mp4 into a GitHub comment to get a
user-attachments URL and paste it here on its own line. -->

```text
You:          The deploy keeps failing on staging. Find out why and fix it.
AmphionLive:  On it.
              (the agent reads logs, traces the error, edits a file, runs the tests)
AmphionLive:  A stale lock file from a cancelled run was blocking it.
              I cleared it, and the deploy is green again.
```

## Highlights

- **Listens while it speaks.** Interrupt it mid-sentence; it stops, hears you out and keeps the conversation flowing.
- **An extensible interaction layer.** Speech models, streaming audio and interaction logic in one framework, for voice conversations, tool and agent workflows, or new voice applications.
- **Works with the coding agents you already use.** Discuss, steer and follow the work of Claude Code, Codex CLI, Pi and DSH by voice; they keep their own models, tools, permissions and plugins.
- **Your own model, or a cloud one.** Run AmphionLive-V1 on your own GPU, or use the OpenAI, Azure or Qwen realtime APIs.
- **One-click setup.** A local setup page installs the plugin into each agent and shares one voice config across all of them.

## Quick start

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive
./scripts/install.sh                      # add --mirror cn on networks in mainland China
node harness/hosts/web/serve.mjs --open   # opens the setup page
```

On the setup page, install the plugin into your agent with one click and pick a voice. Then type
`/live` in your agent and start talking.

<p align="center">
  <img src="docs/assets/control-center.png" alt="The setup page: agent plugins, model server status and the shared voice settings" width="85%">
</p>

<details>
<summary><b>Install by hand instead</b></summary>

<br>

Requires Node.js 22.19+ (or 24+), pnpm 9+ and Rust.

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive
pnpm install && pnpm build
pnpm audio:package          # builds the audio engine for this machine
```

Then load the plugin into your agent as its guide says. To use AmphionLive-V1, [start its server](model_serving/README.md#quick-start)
and point the voice config at it:

```json
{"frontend": {"provider": "amphionlive-1", "websocketUrl": "ws://127.0.0.1:8765", "voice": "serena"}}
```

The [full install guide](docs/get-started/from-source.md) has every step, including a prompt that lets a coding agent
do the setup for you.

</details>

### Works with

| Agent | Setup guide |
| --- | --- |
| Claude Code | [Guide](docs/get-started/hosts/claude-code.md) |
| Codex CLI | [Guide](docs/get-started/hosts/codex-cli.md) |
| Pi | [Guide](docs/get-started/hosts/pi.md) |
| DSH (DeepSeek Harness) | [Guide](docs/get-started/hosts/dsh.md) |
| Your browser, no agent (voice Q&A with AmphionLive-V1) | [Guide](docs/get-started/hosts/web.md) |

Runs on Linux x64 and macOS arm64; on Windows, use WSL 2. Your computer needs no GPU.

## Talking to it

| Say | What happens |
| --- | --- |
| "Add a retry to the upload function." | Starts a task |
| "Also log each retry." | Adds to the running task |
| "No, I meant the download function." | Changes course |
| "Cancel." | Stops the task |
| "What are you doing right now?" | Reports progress |
| *(just start talking)* | It stops speaking and listens |

Push-to-talk, typed input and other options are in the [switches guide](docs/user-guide/switches.md).

## How it works

<!-- TODO(readme): replace the mermaid chart with a hand-drawn SVG (light and dark versions). -->

```mermaid
flowchart LR
  you(["You"]) <--> harness
  subgraph pc["Your computer"]
    harness["AmphionLive harness"] <--> agent["Your coding agent"]
  end
  subgraph gpu["GPU server"]
    model["AmphionLive-V1"]
  end
  harness <==>|"full-duplex audio"| model
```

AmphionLive has two halves, both in this repository:

- **The harness** ([`harness/`](harness/)) runs on your computer, as a plugin inside your coding agent. It handles
  audio, decides which things you say become work for the agent, steers or cancels that work, and tells the voice
  model what to say about progress.
- **The model** ([`model_serving/`](model_serving/)) runs on a GPU server. AmphionLive-V1 listens and speaks at the
  same time over one WebSocket, in 80 ms frames. A cloud realtime API can stand in for it.

The [architecture overview](docs/architecture/overview.md) goes deeper.

## Voice models

| Model | Status |
| --- | --- |
| **AmphionLive-V1** (self-hosted) | ✅ Task delegation and voice Q&A |
| OpenAI Realtime | ✅ Supported |
| Qwen Audio Realtime | ✅ Supported |
| Azure OpenAI Realtime | 🧪 Implemented, not yet validated live |
| Other speech models | 🔌 [Add your own](docs/models/README.md) |

AmphionLive-V1 needs Linux and one NVIDIA GPU with 40 GB or more. See the [model server guide](model_serving/README.md).

## Roadmap

- [ ] AmphionLive-V1 weights on [Hugging Face](https://huggingface.co/AmphionLive) (9B, 4B, 1.7B, 0.6B)
- [ ] Technical report on arXiv
- [ ] Training code, on a dedicated branch
- [ ] Datasets

## Research built on AmphionLive

AmphionLive is a base for research on full-duplex voice agents. Built something on it? Add your paper to this
section in the pull request that brings your work in; the [research guide](docs/research/README.md) explains how.

## Documentation

- **Use it:** [install](docs/get-started/install.md) · [talking to AmphionLive](docs/user-guide/voice.md) · [troubleshooting](docs/get-started/troubleshooting.md)
- **Configure it:** [switches](docs/user-guide/switches.md) · [voice models](docs/user-guide/voice-frontends.md) · [configuration reference](docs/reference/configuration.md)
- **Build on it:** [architecture](docs/architecture/overview.md) · [documentation map](docs/README.md) · [glossary](docs/glossary.md)
- **Contribute:** [contributing guide](.github/CONTRIBUTING.md) · [development](docs/contributing/development.md) · [testing](docs/contributing/testing.md)

## Citation

```bibtex
@misc{amphionlive2026,
  title        = {AmphionLive: Full-Duplex Voice for Natural Conversation and Real-Time Interaction},
  author       = {{AmphionLive Team}},
  year         = {2026},
  howpublished = {\url{https://github.com/AmphionTeam/AmphionLive}}
}
```

## License

[MIT](LICENSE). Third-party components keep their own licenses, such as the DSH pet animations
(`harness/hosts/dsh/assets/pet/LICENSE.dsh-pet`).
