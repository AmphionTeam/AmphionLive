<div align="center"><a name="readme-top"></a>

<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/amphionlive-wordmark-white.svg">
    <img src="docs/assets/amphionlive-wordmark-ink.svg" width="380" alt="AmphionLive">
  </picture>
</h1>

Full-duplex voice for natural conversation and real-time interaction.

**English** · [简体中文](./README.zh-CN.md) · [Model][model-link] · [Report Issues][github-issues-link]

[![][license-shield]][license-link]
[![][hf-shield]][hf-link]
[![][platform-shield]][platform-link]
[![][node-shield]][node-link]

</div>

AmphionLive lets you talk with your coding agent while it works. Speak naturally and cut in whenever you like: the
voice model listens while it speaks, hands the work to Claude Code, Codex CLI, Pi or DSH, keeps you posted and sums up
the result in a sentence. The same voice runs in a browser for plain voice Q&A, and the framework is open for new voice
apps and research.

> [!NOTE]
> **AmphionLive-1.0 9B is out** on Hugging Face: [AmphionLive/AmphionLive-1.0-9B-14ksteps][model-link]. The 4B, 1.7B
> and 0.6B models, the technical report, training code and datasets will follow.

<p align="center">
  <img width="90%" alt="The AmphionLive web client, ready to talk: AmphionLive-1.0 is the audio front end and Pi on this computer the agent backend, with delegation on" src="docs/assets/workspace.png">
</p>

## Highlights

- **Full duplex.** AmphionLive-1.0 listens and speaks at the same time, in 80 ms frames. Interrupt it mid-sentence: it
  stops, hears you out and carries on.
- **Your agent does the work.** Anything that needs your workspace goes to the agent in your own words, not a
  paraphrase. While it works you hear short progress notes and can change the task ("Also log each retry.", "No, I
  meant the download function.", "Cancel."); the result comes back in a sentence or two, and code, diffs and paths
  stay on screen.
- **Two-way.** Answer approvals by voice (Pi and DSH, with a cloud voice model), and let the agent speak up when it has
  something to say (Pi, Claude Code, Codex CLI).
- **One setup page.** `amphionlive` opens a local page that installs the plugin into every agent, checks the model
  server and keeps one voice config for all of them, in English or 中文.
- **Browser client.** Voice Q&A on a phone or laptop with no agent attached, plus demo scenes: a product website, a
  voice game, voice cloning and a blank project the agent builds while you talk.
- **Open and extensible.** Run the model on your own GPU or an Apple Silicon Mac, or use a cloud realtime model. Swap
  speech models, hosts and interaction logic, or build a new voice app on the same core.

## Quick start

**1. Install.** Linux x64 or macOS arm64 (on Windows, a terminal agent in WSL 2 with WSLg), Node.js 22.19+ or 24+.

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive
./scripts/install.sh                    # dependencies and build; --dry-run shows the steps first
export PATH="$HOME/.local/bin:$PATH"     # makes amphionlive available in this shell
```

**2. Choose a voice model.**

| Option | What you need | Guide |
| --- | --- | --- |
| AmphionLive-1.0 on your GPU server | Linux and one NVIDIA GPU with 40 GB or more; your computer reaches it over an SSH tunnel | [Model server](model_serving/README.md#quick-start) |
| AmphionLive-1.0 on your Mac | Apple Silicon, macOS 14+ and 16 GB of memory or more; runs offline | [Mac](mac/README.md) |
| A hosted AmphionLive server | Its address and a personal key (SK) | [Hosted front end](docs/get-started/hosts/web.md#use-a-hosted-front-end-from-your-own-computer) |
| A cloud realtime model (agent plugins only) | An OpenAI or DashScope API key, or the ChatGPT voice login | [Voice frontends](docs/user-guide/voice-frontends.md) |

**3. Start talking.**

```bash
amphionlive                              # opens Local setup in your browser
```

On the page, set up the plugin for your agent and choose the voice model. Then type `/live` in Pi, Claude Code or DSH,
or `$live` in Codex CLI, and talk; the same command hangs up. For voice Q&A without an agent, start a conversation on
the page itself.

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## Install

### Let your coding agent do it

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

If you already have a model server, add “Connect to my AmphionLive server at `<WebSocket URL>`” to the prompt. To set
up the model as well, name [Apple Silicon](mac/README.md) or [an NVIDIA GPU server](model_serving/README.md#quick-start).

### Installer options

- **One agent only:** `./scripts/install.sh --host pi|claude|codex|dsh|web`
- **Mainland China:** `./scripts/install.sh --mirror cn`; see [mirrors](docs/get-started/mirrors.md)
- **Only print the links:** `amphionlive --no-open`; running `amphionlive` again while it runs reopens the page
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

Then load the plugin into your agent as its guide says. To use AmphionLive-1.0, [start its server](model_serving/README.md#quick-start)
and point the voice config at it:

```json
{"frontend": {"provider": "amphionlive-1", "websocketUrl": "ws://127.0.0.1:8765", "voice": "serena"}}
```

The [full install guide](docs/get-started/from-source.md) has per-host setup and verification steps.

</details>

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## Models

| Model | Runs on | Links |
| --- | --- | --- |
| **AmphionLive-1.0 9B** (ours) | Your GPU server, or an Apple Silicon Mac | [Weights][model-link] · [Talker][talker-link] · [server guide](model_serving/README.md) · [Mac guide](mac/README.md) |
| AmphionLive-1.0 4B, 1.7B and 0.6B (ours) | The same | Coming soon |
| OpenAI Realtime, Qwen Audio Realtime | The provider's cloud | [Voice frontends](docs/user-guide/voice-frontends.md) |
| Other Realtime-compatible services | The provider's servers | Set the endpoint, model and authentication; each needs a compatibility check |
| Your own speech model | Anywhere | Register a frontend provider: [adding a model](docs/models/README.md) |

AmphionLive-1.0 serves two modes: `amphionlive-1` hands tasks to your agent, and `amphionlive-1-qa` is voice-only Q&A.
OpenAI Realtime runs over WebRTC or WebSocket and Qwen Audio Realtime over DashScope's WebSocket; Azure OpenAI Realtime
is implemented but not yet validated live. With no voice config, the agent plugins use `gpt-live-1-codex` through the
ChatGPT voice login.

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## Architecture

The repository holds both halves:

- **The harness** ([`harness/`](harness/)): the plugin that loads into your coding agent, the Rust audio engine, the browser client and the setup page. Its core is independent of the agent and the voice model.
- **Model serving** ([`model_serving/`](model_serving/)): the server for AmphionLive-1.0, which you run on your own GPU. Your computer needs no GPU; it reaches the server through an [SSH tunnel](model_serving/README.md#5-the-ssh-tunnel).

<details>
<summary><b>What runs where</b></summary>

<br>

| Part | Runs on | Needs |
| --- | --- | --- |
| Your coding agent (Claude Code, Codex CLI, Pi or DSH) | Your computer | The agent, with its own model and account |
| AmphionLive plugin and audio engine | Your computer: Linux x64 or macOS arm64 (Windows: WSL 2) | Node.js 22.19+ and pnpm; Rust to build the audio engine |
| Browser client and setup page | Your computer | Node.js and a browser |
| AmphionLive-1.0 server | GPU server, reached over an [SSH tunnel](model_serving/README.md#5-the-ssh-tunnel) | Linux, one NVIDIA GPU with 40 GB or more, CUDA 12.8 driver |
| Cloud realtime API (optional) | The provider's servers | An account and API key with that provider |

</details>

Details: [architecture overview](docs/architecture/overview.md).

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## Documentation

- **Use it:** [install](docs/get-started/install.md) · [talking to AmphionLive](docs/user-guide/voice.md) · [switches](docs/user-guide/switches.md) (push-to-talk, typed input and more) · [troubleshooting](docs/get-started/troubleshooting.md)
- **Configure it:** [voice frontends](docs/user-guide/voice-frontends.md) · [configuration reference](docs/reference/configuration.md)
- **Build on it:** [architecture](docs/architecture/overview.md) · [hosts](docs/architecture/hosts.md) · [frontends](docs/architecture/frontends.md) · [research](docs/research/README.md)
- **Contribute:** [contributing guide](.github/CONTRIBUTING.md) · [development](docs/contributing/development.md) · [testing](docs/contributing/testing.md)
- **Find anything:** [documentation map](docs/README.md) · [glossary](docs/glossary.md)

## Research built on AmphionLive

AmphionLive is a base for research on full-duplex voice agents. Built something on it? Add your paper to this section
in the pull request that brings your work in; the [research guide](docs/research/README.md) explains how.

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

MIT. See [LICENSE](LICENSE). Third-party components keep their own licenses, such as the DSH pet animations
(`harness/hosts/dsh/assets/pet/LICENSE.dsh-pet`). The wordmark is set in Google Sans and Barlow, both under the SIL
Open Font License.

[back-to-top]: https://img.shields.io/badge/-BACK_TO_TOP-151515?style=flat-square
[github-issues-link]: https://github.com/AmphionTeam/AmphionLive/issues/new/choose
[license-link]: ./LICENSE
[license-shield]: https://img.shields.io/badge/License-MIT-58a6ff?style=flat-square&labelColor=000000
[hf-link]: https://huggingface.co/AmphionLive
[hf-shield]: https://img.shields.io/badge/Hugging_Face-AmphionLive-ffcc4d?style=flat-square&labelColor=000000&logo=huggingface&logoColor=white
[model-link]: https://huggingface.co/AmphionLive/AmphionLive-1.0-9B-14ksteps
[talker-link]: https://huggingface.co/AmphionLive/AmphionLive-1.0-Talker
[platform-link]: docs/get-started/install.md
[platform-shield]: https://img.shields.io/badge/platform-Linux_%7C_macOS-3fb950?style=flat-square&labelColor=000000&logo=linux&logoColor=white
[node-link]: https://nodejs.org/
[node-shield]: https://img.shields.io/badge/Node.js-22.19%2B-3fb950?style=flat-square&labelColor=000000&logo=nodedotjs&logoColor=white
