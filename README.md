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
> report on arXiv. Training code (on a dedicated branch of this repository) and datasets will follow.

AmphionLive is a framework for building full-duplex voice experiences. It brings together
speech models, streaming audio and an extensible interaction layer so an assistant can
listen while speaking, respond to interruptions and keep a conversation flowing.

Use it for voice conversations, connect it to tools and agent workflows, or build new
voice applications. It integrates seamlessly with coding agents you already use, letting
you discuss, steer and follow their work through voice.

## What it does

**Voice model and coding agent, working together**

The voice model talks with you; your coding agent does the work. They run side by side, so the conversation
never stops while the agent works.

- **Delegates**: anything that needs the workspace goes to the agent as a delegation, in your own words, not a paraphrase
- **Keeps you posted**: short progress notes while the agent works, paced so a busy agent never takes over the conversation
- **Takes changes mid-task**: add to the running task ("Also log each retry."), replace it ("No, I meant the download function.") or stop it ("Cancel."); a steer is picked up after the current step
- **Reports in a sentence**: the result comes back in a sentence or two; code, diffs and paths stay on screen in the host
- **Two-way**: answer approvals by voice (Pi and DSH, with a cloud voice model), and let the agent speak up on its own when it has something to say (Pi, Claude Code, Codex CLI)

**Full-duplex voice — listens while it speaks**

- Interrupt it mid-sentence; it stops, hears you out and carries on
- AmphionLive-V1 listens and speaks at once, in 80 ms frames

**One-click setup** — one page installs the plugin into every agent, checks the model server and keeps one voice config for all of them; switch it between English and 中文 at the top right. [About the page](docs/get-started/hosts/web.md#本机配置-set-up-every-host-from-the-page).

<p align="center">
  <img width="420" alt="Local setup: host plugins, model server status and the shared voice settings" src="docs/assets/control-center.png" />
</p>

**Browser client** — voice Q&A with AmphionLive-V1 on a phone or laptop, with no agent attached. [Guide](docs/get-started/hosts/web.md).

<p align="center">
  <img width="640" alt="The browser client before a voice session; no model server is connected, so the status reads Model under maintenance" src="docs/assets/web-client.png" />
  <br>
  <sub>The browser client, shown without a model server connected.</sub>
</p>

**Extensible** — swap speech models, hosts and interaction logic, or build a new voice app on the same core. Push-to-talk, typed input and other options are in the [switches guide](docs/user-guide/switches.md).

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## Install

### Install with a coding agent

Paste this into a coding agent that can run terminal commands.

```text
Install AmphionLive on this computer from
https://github.com/AmphionTeam/AmphionLive

Set it up for the host I’m using. If the host is unclear,
ask me to choose Pi, Claude Code, Codex CLI, DSH, or Browser.
Reuse an existing checkout or clone the repository. Follow
docs/get-started/from-source.md, run the installer’s dry run
for my host, then carry out the setup. Ask before using sudo
or editing my shell profile.

Verify that the plugin loads or the browser client opens.
Walk me through sign-in, hook approval, or microphone permissions
as needed, then show me how to start my first voice call.
```

If you already have a model server, add “Connect to my AmphionLive server at
`<WebSocket URL>`” to the prompt. To set up the model as well, specify
[Apple Silicon](mac/README.md) or [an NVIDIA GPU server](model_serving/README.md#quick-start).

### Install from your terminal

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive
./scripts/install.sh                      # dependencies and build; --dry-run shows the steps first
export PATH="$HOME/.local/bin:$PATH"       # makes amphionlive available in this shell
amphionlive                                # prints the web and Local setup links, then opens setup
```

Run `amphionlive` whenever you want to start the web client. It opens Local setup in your browser, where you
can configure your agent plugin and voice (`--no-open` only prints the links).
Start voice with `/live` in Pi, Claude Code or DSH, or `$live` in Codex CLI. Enter the same command again to hang up.

- **One agent only:** `./scripts/install.sh --host pi|claude|codex|dsh|web`
- **Mainland China:** `./scripts/install.sh --mirror cn`; see [mirrors](docs/get-started/mirrors.md)
- **Requirements:** Linux x64 or macOS arm64 (on Windows, a terminal agent in WSL 2 with WSLg), Node.js 22.19+ or 24+
- **Per-agent guides:** [Claude Code](docs/get-started/hosts/claude-code.md) · [Codex CLI](docs/get-started/hosts/codex-cli.md) · [Pi](docs/get-started/hosts/pi.md) · [DSH](docs/get-started/hosts/dsh.md) · [Browser](docs/get-started/hosts/web.md) · [feature comparison](docs/user-guide/features.md)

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

The [full install guide](docs/get-started/from-source.md) has per-host setup and verification steps.

</details>

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## Architecture

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-dark.svg">
    <img width="100%" alt="AmphionLive architecture: the harness runs on your computer inside your coding agent and streams full-duplex audio to AmphionLive-V1 on a GPU server, or to an optional cloud realtime API" src="docs/assets/architecture-light.svg">
  </picture>
</p>

The repository holds both halves:

- **The harness** ([`harness/`](harness/)): the plugin that loads into your coding agent, the Rust audio engine, the browser client and the setup page. Its core is independent of the agent and the voice model.
- **Model serving** ([`model_serving/`](model_serving/)): the server for AmphionLive-V1, which you run on your own GPU. Your computer needs no GPU; it reaches the server through an [SSH tunnel](model_serving/README.md#5-the-ssh-tunnel).

<details>
<summary><b>What runs where</b></summary>

<br>

| Part | Runs on | Needs |
| --- | --- | --- |
| Your coding agent (Claude Code, Codex CLI, Pi or DSH) | Your computer | The agent, with its own model and account |
| AmphionLive plugin and audio engine | Your computer: Linux x64 or macOS arm64 (Windows: WSL 2) | Node.js 22.19+ and pnpm; Rust to build the audio engine |
| Browser client and setup page | Your computer | Node.js and a browser |
| AmphionLive-V1 server | GPU server, reached over an [SSH tunnel](model_serving/README.md#5-the-ssh-tunnel) | Linux, one NVIDIA GPU with 40 GB or more, CUDA 12.8 driver |
| Cloud realtime API (optional) | The provider's servers | An account and API key with that provider |

</details>

Details: [architecture overview](docs/architecture/overview.md).

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## Models

- **AmphionLive-V1** (ours): a full-duplex speech model on your own GPU server, over a custom full-duplex WebSocket. `amphionlive-1` delegates tasks to your agent; `amphionlive-1-qa` is voice-only Q&A. See the [model server guide](model_serving/README.md) and [the checkpoints it loads](model_serving/README.md#3-models).
- **Cloud**: OpenAI Realtime (WebRTC or WebSocket) and Qwen Audio Realtime (DashScope, WebSocket); Azure OpenAI Realtime is implemented but not yet validated live. With no voice config, AmphionLive uses `gpt-live-1-codex` through the ChatGPT voice login.
- **Other Realtime-compatible services**: set the endpoint, model and authentication; each service still needs a compatibility check.
- **Your own**: register a frontend provider for any other speech model; see [adding a model](docs/models/README.md) and [voice frontends](docs/user-guide/voice-frontends.md).

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## Research built on AmphionLive

AmphionLive is a base for research on full-duplex voice agents. Built something on it? Add your paper to this
section in the pull request that brings your work in; the [research guide](docs/research/README.md) explains how.

## Citation

```bibtex
@misc{amphionlive2026,
  title        = {AmphionLive: Full-Duplex Voice for Natural Conversation and Real-Time Interaction},
  author       = {{AmphionLive Team}},
  year         = {2026},
  howpublished = {\url{https://github.com/AmphionTeam/AmphionLive}}
}
```

## Documentation

- **Use it:** [install](docs/get-started/install.md) · [talking to AmphionLive](docs/user-guide/voice.md) · [switches](docs/user-guide/switches.md) · [troubleshooting](docs/get-started/troubleshooting.md)
- **Configure it:** [voice frontends](docs/user-guide/voice-frontends.md) · [configuration reference](docs/reference/configuration.md)
- **Build on it:** [architecture](docs/architecture/overview.md) · [hosts](docs/architecture/hosts.md) · [frontends](docs/architecture/frontends.md) · [research](docs/research/README.md)
- **Contribute:** [contributing guide](.github/CONTRIBUTING.md) · [development](docs/contributing/development.md) · [testing](docs/contributing/testing.md)
- **Find anything:** [documentation map](docs/README.md) · [glossary](docs/glossary.md)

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
