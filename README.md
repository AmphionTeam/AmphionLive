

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

Unmute the video below to hear the demo.

https://github.com/user-attachments/assets/0229d50a-ab77-467c-add4-a8d557fffc3c

</div>

AmphionLive is an open stack for full-duplex voice agents:

- **Researchers** get AmphionLive-1.0, full-duplex speech models from 0.6B to 9B, and EmiliaDuplex, the 55.8k-hour
  dataset they were trained on (coming soon).
- **Developers** get voice for the coding agents they already use: Claude Code, Codex CLI, [Pi][pi-link] (a terminal
  coding agent) and [DSH](docs/get-started/hosts/dsh.md) (DeepSeek Harness, a desktop one). Keep talking while the
  agent works, interrupt any time, and hear a one-sentence summary when it is done.

## Try a live voice call in Colab

Choose a notebook, run the cells, and press **Start call**. You can interrupt AmphionLive while it speaks. Each notebook runs its model on your assigned GPU. For a tool demo on a free T4, open **4B**, uncomment and run the optional mock-tools cell, then run the final cell and say “For Tokyo, please use the weather tool to check today’s forecast.” or “What’s on my calendar today?” to see a mock tool call and hear its result.

In the last cell, choose **Robot Yard** and say “Move the robot one step to the right,” try a preset in **Voice Cloning**, or order from an English or Chinese mock store. You can also browse the saved 4Hz website by voice. Each scene shows a suggested phrase and runs without a coding backend or service credentials. Hang up to switch scenes.

| Colab runtime | Model | Notebook |
| --- | --- | --- |
| Free · T4 | 0.6B | [![Open the 0.6B demo in Colab](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/drive/1Ctn2kKpNwNw8SevvAV_IpPmnAfleW3Nd) |
| Free · T4 | 1.7B | [![Open the 1.7B demo in Colab](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/drive/12WR3Sp4XUrDkDps-bx4hMyFxkatzjX2B) |
| Free · T4 (NF4) or paid · L4 (dense) | 4B | [![Open the 4B demo in Colab](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/drive/1fzNZduHP3t6Z640t57lbKBrcDPOoqgi_) |
| Paid · A100 (at least 31 GiB free) | 9B | [![Open the 9B demo in Colab](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/drive/1Ihn_uanQWoD81HnuVD_qUwmzSpUUW55_) |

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

For delegated tasks, reuse my coding agent's current model and account.
If it needs setup, show me where to sign in or enter my provider's API key.
Skip the coding agent setup for browser-only voice Q&A.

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
| AmphionLive-1.0 on your GPU server | Linux, one NVIDIA GPU and SSH access. For one call, start with 1.7B + NF4 Talker at 16 GiB free or 9B BF16 at 32 GiB. At 24 GiB, use the prequantized 9B FP8 Thinker with the AmphionLive SGLang-Omni integration (22.83 GiB peak on A100), or 4B BF16 on the native server (19.9 GiB). | [Settings by free VRAM, including 9B FP8](model_serving/README.md#choose-settings-for-your-gpu) · [Server setup](model_serving/README.md#quick-start) |
| AmphionLive-1.0 on your Mac | Apple Silicon, macOS 14+ and 16 GB of memory or more; runs offline (1.7B, 4B and 9B) | [Mac](mac/README.md) |
| A hosted AmphionLive server | Its address and a personal key (SK), made on that server under **Settings → Account → API / SK** | [Hosted front end](docs/get-started/hosts/web.md#use-a-hosted-front-end-from-your-own-computer) |
| A cloud realtime model (agent plugins only) | An OpenAI or DashScope API key, or the ChatGPT voice login | [Voice frontends](docs/user-guide/voice-frontends.md) |

**3. Connect your coding agent (optional).** If your agent already answers typed questions, AmphionLive can
delegate tasks to it using its current model and account. Claude Code can use your
Claude subscription or an Anthropic API key, and Codex CLI can use your ChatGPT plan or an OpenAI API key.
In Pi, choose a supported subscription or provider key with `/login`. In DSH, configure your provider under
**Settings → Models**. Usage follows the plan or API account you select in the agent. For browser-only voice
Q&A, skip this step. [Backend setup by host](docs/get-started/install.md#configure-your-coding-agent)

**4. Start talking**, inside your coding agent or in the browser.

| Where | Set up once (in the checkout) | Start and stop voice |
| --- | --- | --- |
| [Pi](docs/get-started/hosts/pi.md) | `./scripts/install.sh --host pi`, then restart Pi | `/live` or **Ctrl+Shift+L** |
| [Claude Code](docs/get-started/hosts/claude-code.md) | `./scripts/install.sh --host claude`, then start `claude` | `/live` |
| [Codex CLI](docs/get-started/hosts/codex-cli.md) | `./scripts/install.sh --host codex`, then `amphionlive-codex doctor --test` and trust the hooks it lists | `$live` |
| [DeepSeek Harness (DSH)](docs/get-started/hosts/dsh.md) | `./scripts/install.sh --host dsh`, then quit and reopen DSH | click the pet, the microphone button, or `/live` |
| [Browser](docs/get-started/hosts/web.md) | none | `amphionlive`, then start a conversation on the page |

In an agent, speak once voice is on: the voice model answers, and real work becomes a task for that agent in the same
conversation. The plugins use the ChatGPT voice login until you choose another voice model: add `--voice amphionlive-1` when
installing, or pick AmphionLive-1.0 in `/live setup` or on the `amphionlive` page (**Local setup**), which also sets up
the plugins if you skipped step 1's host option. Each agent's guide lists its commands and troubleshooting.

```bash
amphionlive                              # opens Local setup in your browser (--no-open only prints the links)
```

<p align="center">
  <img width="85%" alt="The AmphionLive web client, ready to talk: AmphionLive-1.0 is the audio front end and Pi on this computer the agent backend, with delegation on" src="docs/assets/workspace.png">
</p>

## Models

All four models are multilingual.

| Model | Base text LLM | NVIDIA GPU peak VRAM (BF16 / NF4 Talker) | Mac bundle and peak memory | Best for |
| --- | --- | --- | --- | --- |
| [AmphionLive-1.0-9B][model-9b] | MiMo-V2.6-Distill-Qwen-9B | 28.4 / 26.5 GiB | [MLX 4-bit][mlx-9b], about 8.1 GB | Strongest for tool calls and coding agents |
| [AmphionLive-1.0-4B][model-4b] | Qwen3-4B | 19.9 / 18.0 GiB | [MLX 4-bit][mlx-4b], about 5.5 GB. **Recommended for 16 GB Macs.** | Close to 9B in conversation, lighter |
| [AmphionLive-1.0-1.7B][model-1.7b] | Qwen3-1.7B | 15.2 / 13.3 GiB | [MLX 4-bit][mlx-1.7b], about 4.2 GB | Voice chat on small GPUs and Macs |
| [AmphionLive-1.0-0.6B][model-0.6b] | Qwen3-0.6B | Unverified | GPU only | Scaling and ablation research |

- **GPU VRAM** was measured from server startup through one streamed reply on an 80 GB A100. Both configurations use a BF16 Thinker. The second figure uses 4-bit NF4 weights for the Talker's attention and MLP layers. SGLang-Omni also offers an 8-bit FP8 Thinker on compatible GPUs. Comparable full-server FP16 and FP8 peaks are still unmeasured. [Settings by free VRAM, including FP8](model_serving/README.md#choose-settings-for-your-gpu)
- **Mac memory** was measured on an M3 Pro using the Qwen3-TTS backend. To download and run a public MLX bundle, follow the
  [Mac quick start](mac/README.md#quick-start).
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
| AmphionLive-1.0 server | GPU server, reached over an [SSH tunnel](model_serving/README.md#5-the-ssh-tunnel) | Linux, an NVIDIA GPU accessible to PyTorch, and [enough free VRAM for the chosen settings](model_serving/README.md#choose-settings-for-your-gpu) |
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

AmphionLive code and model weights are released under the [Apache License 2.0](LICENSE). Each model card lists the
terms for its upstream components. The [DSH pet animations](harness/hosts/dsh/assets/pet/LICENSE.dsh-pet) carry their
own license. The Google Sans and Barlow wordmark fonts use the SIL Open Font License.

[amphion-link]: https://github.com/open-mmlab/Amphion
[discord-link]: https://discord.com/invite/drhW7ajqAG
[pi-link]: https://www.npmjs.com/package/@earendil-works/pi-coding-agent
[license-link]: ./LICENSE
[license-shield]: https://img.shields.io/badge/License-Apache_2.0-58a6ff?style=flat-square&labelColor=000000
[hf-link]: https://huggingface.co/AmphionLive
[hf-shield]: https://img.shields.io/badge/Hugging_Face-AmphionLive-ffcc4d?style=flat-square&labelColor=000000&logo=huggingface&logoColor=white
[model-9b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-9B
[model-4b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-4B
[model-1.7b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-1.7B
[model-0.6b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-0.6B
[mlx-9b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-9B-MLX-4bit
[mlx-4b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-4B-MLX-4bit
[mlx-1.7b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-1.7B-MLX-4bit
[talker-link]: https://huggingface.co/AmphionLive/AmphionLive-1.0-Talker
[platform-link]: docs/get-started/install.md
[platform-shield]: https://img.shields.io/badge/platform-Linux_%7C_macOS-3fb950?style=flat-square&labelColor=000000&logo=linux&logoColor=white
[node-link]: https://nodejs.org/
[node-shield]: https://img.shields.io/badge/Node.js-22.19%2B-3fb950?style=flat-square&labelColor=000000&logo=nodedotjs&logoColor=white
