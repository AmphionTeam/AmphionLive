<div align="center"><a name="readme-top"></a>

<!-- TODO(readme): logo, e.g. <img src="docs/assets/logo.svg" width="118" alt="AmphionLive Logo"> -->

# AmphionLive

Full-duplex voice for natural conversation and real-time interaction.

**English** · [简体中文](./README.zh-CN.md) · [Report Issues][github-issues-link]

[![][license-shield]][license-link]
[![][hf-shield]][hf-link]
[![][platform-shield]][platform-link]
[![][node-shield]][node-link]

<img width="85%" alt="One-click setup on the Local setup page: set up the plugin for Claude Code, confirm, configured" src="docs/assets/one-click-setup.gif" />

</div>

> [!NOTE]
> AmphionLive-V1 weights (9B, 4B, 1.7B and 0.6B) are coming soon on [Hugging Face][hf-link], with the technical
> report on arXiv. Training code and datasets will follow.

AmphionLive is a framework for building full-duplex voice experiences. It brings together
speech models, streaming audio and an extensible interaction layer so an assistant can
listen while speaking, respond to interruptions and keep a conversation flowing.

Use it for voice conversations, connect it to tools and agent workflows, or build new
voice applications. It integrates seamlessly with coding agents you already use, letting
you discuss, steer and follow their work through voice.

## What it does

**Full-duplex voice — listens while it speaks**

- Interrupt it mid-sentence; it stops, hears you out and carries on
- AmphionLive-V1 decides to speak or yield on every 80 ms audio frame

<!-- TODO(readme): screenshot or short clip of an interrupted reply. -->

**Coding agents — steer their work by voice**

- Start a task, add to it, change course or cancel it: "Add a retry to the upload function." "Also log each retry." "No, I meant the download function." "Cancel."
- Ask how it is going: "What are you doing right now?"
- [Claude Code](docs/get-started/hosts/claude-code.md), [Codex CLI](docs/get-started/hosts/codex-cli.md), [Pi](docs/get-started/hosts/pi.md) and [DSH](docs/get-started/hosts/dsh.md) keep their own models, tools, permissions and plugins

<!-- TODO(readme): screenshot of a voice session in Claude Code or Codex CLI. -->

**One-click setup** — one page installs the plugin into every agent, checks the model server and keeps one voice config for all of them; switch it between English and 中文 at the top right.

**Browser client** — voice Q&A with AmphionLive-V1 on a phone or laptop, with no agent attached. [Guide](docs/get-started/hosts/web.md).

**Extensible** — swap speech models, hosts and interaction logic, or build a new voice app on the same core. Push-to-talk, typed input and other options are in the [switches guide](docs/user-guide/switches.md).

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## Models

- **AmphionLive-V1** (ours): a full-duplex speech model you run on your own GPU server, for task delegation and voice Q&A. Needs Linux and one NVIDIA GPU with 40 GB or more; see the [model server guide](model_serving/README.md).
- **Cloud**: OpenAI Realtime and Qwen Audio Realtime; Azure OpenAI Realtime is implemented but not yet validated live. With no voice config, AmphionLive uses `gpt-live-1-codex` through the ChatGPT voice login.
- **Your own**: register a frontend provider for any other speech model; see [adding a model](docs/models/README.md).

Your computer needs no GPU: it reaches the model server through an [SSH tunnel](model_serving/README.md#5-the-ssh-tunnel), or talks to a cloud API.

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

Details: [architecture overview](docs/architecture/overview.md).

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## Install

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive
./scripts/install.sh                      # add --mirror cn on networks in mainland China
node harness/hosts/web/serve.mjs --open   # opens the setup page
```

On the setup page, install the plugin into your agent with one click and pick a voice. Then type `/live` in your
agent and start talking.

Needs Linux x64 or macOS arm64 (Windows through WSL 2) and Node.js 22.19+ or 24+. Each agent's guide covers
install, setup and checks: [Claude Code](docs/get-started/hosts/claude-code.md) · [Codex CLI](docs/get-started/hosts/codex-cli.md) · [Pi](docs/get-started/hosts/pi.md) · [DSH](docs/get-started/hosts/dsh.md) · [Browser](docs/get-started/hosts/web.md).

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

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## Research built on AmphionLive

AmphionLive is a base for research on full-duplex voice agents. Built something on it? Add your paper to this
section in the pull request that brings your work in; the [research guide](docs/research/README.md) explains how.

```bibtex
@misc{amphionlive2026,
  title        = {AmphionLive: Full-Duplex Voice for Natural Conversation and Real-Time Interaction},
  author       = {{AmphionLive Team}},
  year         = {2026},
  howpublished = {\url{https://github.com/AmphionTeam/AmphionLive}}
}
```

## Development

[Contributing](.github/CONTRIBUTING.md) · [Documentation](docs/README.md) · [Architecture](docs/architecture/overview.md) · [Development](docs/contributing/development.md) · [Testing](docs/contributing/testing.md) · [Troubleshooting](docs/get-started/troubleshooting.md)

## License

MIT. See [LICENSE](LICENSE). Third-party components keep their own licenses, such as the DSH pet animations
(`harness/hosts/dsh/assets/pet/LICENSE.dsh-pet`).

[back-to-top]: https://img.shields.io/badge/-BACK_TO_TOP-151515?style=flat-square
[github-issues-link]: https://github.com/AmphionTeam/AmphionLive/issues/new/choose
[license-link]: ./LICENSE
[license-shield]: https://img.shields.io/badge/License-MIT-58a6ff?style=flat-square&labelColor=000000
[hf-link]: https://huggingface.co/AmphionLive
[hf-shield]: https://img.shields.io/badge/Hugging_Face-AmphionLive-ffcc4d?style=flat-square&labelColor=000000&logo=huggingface&logoColor=white
[platform-link]: docs/get-started/install.md
[platform-shield]: https://img.shields.io/badge/platform-Linux_%7C_macOS-3fb950?style=flat-square&labelColor=000000&logo=linux&logoColor=white
[node-link]: https://nodejs.org/
[node-shield]: https://img.shields.io/badge/Node.js-22.19%2B-3fb950?style=flat-square&labelColor=000000&logo=nodedotjs&logoColor=white
