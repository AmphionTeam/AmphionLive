<div align="center">

# <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/amphionlive-wordmark-white.svg"><img src="docs/assets/amphionlive-wordmark-ink.svg" width="380" alt="AmphionLive"></picture>

**Talk to your coding agent while it works, and cut in any time.**

Open full-duplex speech models, training data and a voice harness for Claude Code, Codex CLI, Pi and DSH.

**English** · [简体中文](./README.zh-CN.md) · [Models][hf-link] · [Discord][discord-link]

[![][license-shield]][license-link]
[![][hf-shield]][hf-link]
[![][platform-shield]][platform-link]
[![][node-shield]][node-link]

Part of [Amphion][amphion-link], the open-source toolkit for audio, music and speech generation.

</div>

AmphionLive is an open stack for full-duplex voice agents:

- **Researchers** get AmphionLive-1.0, full-duplex speech models from 0.6B to 9B, and EmiliaDuplex, the 55.8k-hour
  dataset they were trained on (coming soon).
- **Developers** get voice for the coding agents they already use: Claude Code, Codex CLI, [Pi][pi-link] (a terminal
  coding agent) and [DSH](docs/get-started/hosts/dsh.md) (DeepSeek Harness, a desktop one). Keep talking while the
  agent works, interrupt any time, and hear a one-sentence summary when it is done.

## News

- **2026-12** AmphionLive-1.0 is out on Hugging Face in four sizes: [9B][model-9b], [4B][model-4b], [1.7B][model-1.7b]
  and [0.6B][model-0.6b]. The technical report and the EmiliaDuplex dataset are coming soon.

## Highlights

- **A general-purpose full-duplex model.** AmphionLive-1.0 listens while it speaks, in 80 ms frames: interrupt it
  mid-sentence and it stops, hears you out and carries on. It calls tools natively and hands longer work to a backend
  agent. In our demos it takes a store's customer calls, guides visitors around a website, chats about everyday
  things, and stays on as the voice of your coding agent.
- **Light to train, open data, ready to deploy.** Each model starts from a public text LLM (Qwen3 or MiMo; see
  [Models](#models)) and becomes full-duplex in three light stages: projector alignment, ASR training and LoRA
  fine-tuning. Its training data, EmiliaDuplex (55.8k hours of two-channel dialogue in ten languages, covering daily
  conversation, delegation, tool use, interruptions and real-world acoustics), will be released in full. Serve the model
  with our batched server or SGLang-Omni on an NVIDIA GPU, or run it offline on an Apple Silicon Mac.
- **Plugs into your coding agents and workflows.** Requests go to the agent in your own words, short progress notes
  keep you posted, you can change or cancel a task mid-way, and code and diffs stay on screen while you talk. One setup
  page configures every agent and the voice model at once, and the browser client works on a phone or laptop with no
  agent at all.

## Results

All numbers are our own measurements. Our models run in realtime replay: the benchmark audio streams in as a live call
would, and latency is timed at playback, the way a caller hears it. The technical report (coming soon) gives the full
setup for every system.

**Turn-taking and interruptions** on Full-Duplex-Bench v1.0 and v1.5:

| System | Takes its turn (%) ↑ | Turn latency (s) ↓ | Jumps in at pauses (%) ↓ | Responds to interruptions (%) ↑ | Stop latency (s) ↓ | Talks on through backchannels (%) ↑ |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **AmphionLive-1.0-9B** | 99.2 | 1.00 | 37.5 | 87.5 | 1.18 | 99.0 |
| **AmphionLive-1.0-4B** | 100.0 | 1.02 | 30.6 | 86.0 | 0.99 | 92.9 |
| **AmphionLive-1.0-1.7B** | 99.2 | 1.00 | 40.3 | 86.5 | 1.09 | 94.9 |
| **AmphionLive-1.0-0.6B** | 100.0 | 0.96 | 37.5 | 63.0 | 0.97 | 77.6 |
| Moshi | 59.7 | 0.27 | 100.0 | 60.0 | 1.76 | 8.2 |
| PersonaPlex-7B | 86.6 | 0.63 | 38.9 | 93.0 | 0.75 | 69.4 |
| Freeze-Omni | 32.8 | 1.13 | 45.4 | 88.5 | 0.37 | 57.1 |
| MiniCPM-o 4.5 | 87.4 | 2.44 | 42.6 | 73.5 | 2.60 | 87.8 |
| Fun-Audio-Chat-8B + VAD | 99.2 | 2.40 | 17.6 | 90.0 | 0.42 | 25.5 |
| Gander | 67.2 | 3.74 | 3.7 | 53.0 | 2.72 | 92.9 |
| StepAudio 3 Realtime (API) | 99.2 | 1.88 | 16.7 | 78.0 | 1.53 | 81.6 |
| Qwen-Audio-3.1 Realtime Plus (API) | 100.0 | 1.10 | 8.3 | 96.0 | 0.36 | 32.7 |

Pauses are the 216 mid-turn pauses of real CANDOR conversations. On real-world recordings, the median first reply
arrives after 1.60 s (9B) and 1.64 s (4B).

**Tool calling** on Full-Duplex-Bench v3: 100 spoken requests, the same judge for every row, and a pass needs every
expected call, no extra call and correct arguments.

| System | Setting | Pass@1 (of 100) ↑ |
| --- | --- | ---: |
| **AmphionLive-1.0-9B** | Realtime | 60 |
| **AmphionLive-1.0-4B** | Realtime | 39 |
| **AmphionLive-1.0-1.7B** | Realtime | 30 |
| **AmphionLive-1.0-0.6B** | Realtime | 0 |
| StepAudio 3 Realtime (API) | Realtime | 66 |
| Fun-Audio-Chat-8B | Offline, turn-based | 64 |
| Qwen-Audio-3.1 Realtime Plus (API) | Realtime | 31 |
| Gander | Offline | 24 |
| Realtime-Venus-Audio | Offline | 22 |

## Get started

**1. Install.** Linux x64 or macOS arm64 (on Windows, a terminal agent in WSL 2 with WSLg), Node.js 22.19+ or 24+.

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive
./scripts/install.sh                    # dependencies and build; --dry-run shows the steps first
export PATH="$HOME/.local/bin:$PATH"     # makes amphionlive available in this shell
```

- **One agent only:** `./scripts/install.sh --host pi|claude|codex|dsh|web`
- **Mainland China:** `./scripts/install.sh --mirror cn`; see [mirrors](docs/get-started/mirrors.md)
- **Per-agent guides:** [Claude Code](docs/get-started/hosts/claude-code.md) · [Codex CLI](docs/get-started/hosts/codex-cli.md) · [Pi](docs/get-started/hosts/pi.md) · [DSH](docs/get-started/hosts/dsh.md) · [Browser](docs/get-started/hosts/web.md) · [feature comparison](docs/user-guide/features.md)

<details>
<summary><b>Or let your coding agent install it</b></summary>

<br>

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

Verify that the plugin loads or the browser client opens. DSH
is a desktop app: ask me to quit and reopen it and check its
Plugins page, rather than operating its window.
Walk me through sign-in, hook approval, or microphone permissions
as needed, then show me how to start my first voice call.
```

If you already have a model server, add “Connect to my AmphionLive server at `<WebSocket URL>`” to the prompt. To set
up the model as well, name [Apple Silicon](mac/README.md) or [an NVIDIA GPU server](model_serving/README.md#quick-start).

</details>

<details>
<summary><b>Or install by hand</b></summary>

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

**2. Choose a voice model.**

| Option | What you need | Guide |
| --- | --- | --- |
| AmphionLive-1.0 on your GPU server | Linux and one NVIDIA GPU with 40 GB or more; your computer reaches it over an SSH tunnel | [Model server](model_serving/README.md#quick-start) |
| AmphionLive-1.0 on your Mac | Apple Silicon, macOS 14+ and 16 GB of memory or more; runs offline (1.7B, 4B and 9B) | [Mac](mac/README.md) |
| A hosted AmphionLive server | Its address and a personal key (SK), made on that server under **Settings → Account → API / SK** | [Hosted front end](docs/get-started/hosts/web.md#use-a-hosted-front-end-from-your-own-computer) |
| A cloud realtime model (agent plugins only) | An OpenAI or DashScope API key, or the ChatGPT voice login | [Voice frontends](docs/user-guide/voice-frontends.md) |

**3. Start talking.**

```bash
amphionlive                              # opens Local setup in your browser (--no-open only prints the links)
```

On the page, set up the plugin for your agent and choose the voice model. Then type `/live` in Pi, Claude Code or DSH,
or `$live` in Codex CLI, and talk; the same command hangs up. For voice Q&A without an agent, start a conversation on
the page itself.

<p align="center">
  <img width="85%" alt="The AmphionLive web client, ready to talk: AmphionLive-1.0 is the audio front end and Pi on this computer the agent backend, with delegation on" src="docs/assets/workspace.png">
</p>

## Models

| Model | Base text LLM | Speaks | Mac bundle and memory | Best for |
| --- | --- | --- | --- | --- |
| [AmphionLive-1.0-9B][model-9b] | MiMo-V2.6-Distill-Qwen-9B | English, Chinese | [MLX 4-bit][mlx-9b], about 8.1 GB | The strongest: tool calls and coding agents |
| [AmphionLive-1.0-4B][model-4b] | Qwen3-4B | English, Chinese | [MLX 4-bit][mlx-4b], about 5.5 GB | Close to 9B in conversation, lighter |
| [AmphionLive-1.0-1.7B][model-1.7b] | Qwen3-1.7B | English, Chinese | [MLX 4-bit][mlx-1.7b], about 4.2 GB | Voice chat on small GPUs and Macs |
| [AmphionLive-1.0-0.6B][model-0.6b] | Qwen3-0.6B | English, Chinese | GPU only | Research: the report's scaling and ablation variant |

- **On a GPU server**, plan one NVIDIA GPU with 40 GB or more for any size; the 9B Thinker takes about 25 GB and the
  Talker about 10 GB. Guides: [our server](model_serving/README.md) · [SGLang-Omni](docs/models/amphionlive1/sglang-omni.md).
- **On a Mac**, the MLX 4-bit bundles cover 1.7B, 4B and 9B; 0.6B has no Mac build. The bundles are private for now:
  the [Mac quick start](mac/README.md#quick-start) covers sign-in, download and offline use.
- **All four sizes** share one Talker, [AmphionLive-1.0-Talker][talker-link], and serve two modes: `amphionlive-1`
  hands tasks to your agent, and `amphionlive-1-qa` is voice-only Q&A.

The agent plugins also work with cloud voice models: OpenAI Realtime (WebRTC or WebSocket) and Qwen Audio Realtime
(DashScope). Azure OpenAI Realtime is implemented but not yet validated live, and other Realtime-compatible services
need a compatibility check. With no voice config, the plugins use `gpt-live-1-codex` through the ChatGPT voice login. To
add your own speech model, see [adding a model](docs/models/README.md) and [voice frontends](docs/user-guide/voice-frontends.md).

## Architecture

The repository holds both halves:

- **The harness** ([`harness/`](harness/)): the plugin that loads into your coding agent, the Rust audio engine, the browser client and the setup page. Its core is independent of the agent and the voice model.
- **Model serving** ([`model_serving/`](model_serving/)): the server for AmphionLive-1.0, which you run on your own GPU. Your computer needs no GPU; it reaches the server through an [SSH tunnel](model_serving/README.md#5-the-ssh-tunnel).

| Part | Runs on | Needs |
| --- | --- | --- |
| Your coding agent (Claude Code, Codex CLI, Pi or DSH) | Your computer | The agent, with its own model and account |
| AmphionLive plugin and audio engine | Your computer: Linux x64 or macOS arm64 (Windows: WSL 2) | Node.js 22.19+ and pnpm; Rust to build the audio engine |
| Browser client and setup page | Your computer | Node.js and a browser |
| AmphionLive-1.0 server | GPU server, reached over an [SSH tunnel](model_serving/README.md#5-the-ssh-tunnel) | Linux, one NVIDIA GPU with 40 GB or more, CUDA 12.8 driver |
| Cloud realtime API (optional) | The provider's servers | An account and API key with that provider |

Details: [architecture overview](docs/architecture/overview.md).

## Documentation

- **Use it:** [install](docs/get-started/install.md) · [talking to AmphionLive](docs/user-guide/voice.md) · [switches](docs/user-guide/switches.md) (push-to-talk, typed input and more) · [troubleshooting](docs/get-started/troubleshooting.md)
- **Configure it:** [voice frontends](docs/user-guide/voice-frontends.md) · [configuration reference](docs/reference/configuration.md)
- **Build on it:** [architecture](docs/architecture/overview.md) · [hosts](docs/architecture/hosts.md) · [frontends](docs/architecture/frontends.md) · [research](docs/research/README.md)
- **Contribute:** [contributing guide](.github/CONTRIBUTING.md) · [development](docs/contributing/development.md) · [testing](docs/contributing/testing.md)
- **Find anything:** [documentation map](docs/README.md) · [glossary](docs/glossary.md)

## Research built on AmphionLive

AmphionLive is a base for research on full-duplex voice agents. Built something on it? Add your paper to this section
in the pull request that brings your work in; the [research guide](docs/research/README.md) explains how.

## Community

AmphionLive is part of [Amphion][amphion-link]. Come and talk with us on the [Amphion Discord][discord-link].

## Citation

Coming soon.

## License

The code is under the MIT license; see [LICENSE](LICENSE). Third-party components keep their own licenses, such as the
DSH pet animations (`harness/hosts/dsh/assets/pet/LICENSE.dsh-pet`). The model weights on Hugging Face carry the
license in each model card. The wordmark is set in Google Sans and Barlow, both under the SIL Open Font License.

[amphion-link]: https://github.com/open-mmlab/Amphion
[discord-link]: https://discord.com/invite/drhW7ajqAG
[pi-link]: https://www.npmjs.com/package/@earendil-works/pi-coding-agent
[license-link]: ./LICENSE
[license-shield]: https://img.shields.io/badge/License-MIT-58a6ff?style=flat-square&labelColor=000000
[hf-link]: https://huggingface.co/AmphionLive
[hf-shield]: https://img.shields.io/badge/Hugging_Face-AmphionLive-ffcc4d?style=flat-square&labelColor=000000&logo=huggingface&logoColor=white
[model-9b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-9B-14ksteps
[model-4b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-4B-14ksteps
[model-1.7b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-1.7B-16ksteps
[model-0.6b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-0.6B-14ksteps
[mlx-9b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-9B-MLX-4bit
[mlx-4b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-4B-MLX-4bit
[mlx-1.7b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-1.7B-MLX-4bit
[talker-link]: https://huggingface.co/AmphionLive/AmphionLive-1.0-Talker
[platform-link]: docs/get-started/install.md
[platform-shield]: https://img.shields.io/badge/platform-Linux_%7C_macOS-3fb950?style=flat-square&labelColor=000000&logo=linux&logoColor=white
[node-link]: https://nodejs.org/
[node-shield]: https://img.shields.io/badge/Node.js-22.19%2B-3fb950?style=flat-square&labelColor=000000&logo=nodedotjs&logoColor=white

### Public web experience

The public browser client deployed at [live.fourhz.cn/app](https://live.fourhz.cn/app/) lives in [`harness/hosts/public-web`](harness/hosts/public-web). See the [public web setup guide](docs/public-web.md) for local launch and production bundle instructions. The authenticated workspace client lives separately in `harness/hosts/web`.
