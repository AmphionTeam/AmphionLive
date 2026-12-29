


<div align="center">

# <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/amphionlive-wordmark-white.svg"><img src="docs/assets/amphionlive-wordmark-ink.svg" width="380" alt="AmphionLive"></picture>

**English** · [中文](./README.zh-CN.md)

[![AmphionLive Tech Report on arXiv][report-shield]][report-link]
[![EmiliaDuplex dataset][dataset-shield]][dataset-link]
[![][hf-shield]][hf-link]
[![AmphionTeam on X][x-shield]][x-link]
<!-- [![Discord | Amphion][discord-shield]][discord-link] -->

[<img src="https://img.shields.io/badge/Experience%20it%20Live-Fourhz.ai-2563eb?style=flat-square&amp;labelColor=000000" width="193" height="23" alt="Experience it Live | Fourhz.ai">][live-link]

**Open Source, Open Mic. Talk Freely, Run Locally.**

An open-source full-duplex voice interaction agent—it listens while it speaks, so you can interrupt, steer, or type mid-sentence while it chats, calls tools, controls the GUI, or delegates tasks to DeepSeek Harness, Claude Code, Pi, and Codex CLI. Open models, data, and harness.

<!--
Part of [Amphion][amphion-link], the open-source toolkit for audio, music and speech generation. 
-->

Unmute the video below to hear the demo.

https://github.com/user-attachments/assets/015eff0a-51cc-449b-afa2-a86dda7dd1e7

**AmphionLive × Unitree Go2** · “Turn right.” → “Actually, turn left.”

[<img src="examples/embodied_go2/go2-web.webp" width="640" alt="Go2 in House 186 with AmphionLive voice controls and a MuJoCo motion panel">](examples/embodied_go2/README.md#deploy-the-web-simulator)

[Deploy your own Go2 simulator](examples/embodied_go2/README.md#deploy-the-web-simulator)

</div>

<!--
AmphionLive is an open stack for full-duplex voice agents:

- **Researchers** get AmphionLive-1.0, full-duplex speech models from 0.6B to 9B, and EmiliaDuplex, the 55.8k-hour
  dataset they were trained on.
- **Developers** get voice for the coding agents they already use: Claude Code, Codex CLI, [Pi][pi-link] (a terminal
  coding agent) and [DSH](docs/get-started/hosts/dsh.md) (DeepSeek Harness, a desktop one). Keep talking while the
  agent works, interrupt any time, and hear a one-sentence summary when it is done.
-->

## News

- **2026-12-26** Welcome to try out our [AmphionLive-1.1-9B live demo](https://amphionlive.github.io/v1.1/). The headline feature is **personality customization**. You can describe how you want the voice agent to respond. We're still optimizing 1.1 before open-sourcing it, and we'd love to hear your feedback!

  <details>
  <summary><b>Click to reveal the AmphionLive-1.1 personality customization demo</b></summary>

  https://github.com/user-attachments/assets/3d60ca6c-ff9b-4d57-869a-0a17636d7c83



  </details>

- **2026-12-24** 🚀 [SGLang-Omni](https://sgl-project.github.io/sglang-omni/cookbook/amphionlive.html) (1.7B, 4B, 9B) and [Trio Engine](https://github.com/triody-ai/trio-engine/blob/main/docs/cookbook/amphionlive.md) (9B, high concurrency) now offer **first-party support** for AmphionLive-1.0!

  <details>
  <summary><b>Click to reveal the AmphionLive–Trio Engine multiplexing demo</b>. Credit: Trio Engine author</summary>

  https://github.com/user-attachments/assets/1b49b021-888f-4062-ba9c-09c6aa925a33

  </details>

- **2026-12-16** Inspired by SkyDive and open-source projects like OpenSkydive, we built **AmphionLive-VoiceControl-9B** and AmphionLive for macOS Desktop.
  Latency from the end of a request to a complete tool call was as low as **0.7s**. [Setup guide](docs/get-started/hosts/desktop.md) · [How it works](docs/architecture/desktop.md)

  <details>
  <summary><b>Click to reveal the AmphionLive-VoiceControl demo video</b></summary>

  https://github.com/user-attachments/assets/a4d69598-b428-4d7f-ab30-f1c5948c143d

  </details>

- **2026-12-09** Our [AmphionLive technical report][report-link] is now on arXiv. It describes the EmiliaDuplex dataset,
  how we train and evaluate the full-duplex models, and how the voice agent delegates tasks while you speak.
  We also improved the experience of our [live demo][live-link].
- **2026-12** AmphionLive-1.0 is out on Hugging Face in four sizes: [9B][model-9b], [4B][model-4b], [1.7B][model-1.7b]
  and [0.6B][model-0.6b].

## Highlights

- **A general-purpose full-duplex model.** AmphionLive-1.0 listens while it speaks, in 80 ms frames: interrupt it
  mid-sentence and it stops, hears you out and carries on. It calls tools natively and hands longer work to a coding
  agent. In our demos it takes a store's customer calls, guides visitors around a website, chats about everyday
  things, and stays on as the voice of your coding agent.
- **Light to train, open data, ready to deploy.** Each model starts from a public text LLM (Qwen3 or MiMo; see
  [Models](#models)) and becomes full-duplex in three light stages: projector alignment, ASR training and LoRA
  fine-tuning. The [EmiliaDuplex training dataset][dataset-link] contains 55.8k hours of two-channel dialogue in ten
  languages, covering daily conversation, delegation, tool use, interruptions and real-world acoustics. Serve the model
  with our batched server or SGLang-Omni on an NVIDIA GPU, or run it offline on an Apple Silicon Mac.
- **Plugs into your coding agents and workflows.** Requests go to the agent in your own words, short progress notes
  keep you posted, you can change or cancel a task mid-way, and code and diffs stay on screen while you talk. One setup
  page configures every agent and the voice model at once, and the browser client works on a phone or laptop with no
  agent at all.

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="harness/hosts/web/info-assets/web_chat.png" alt="AmphionLive browser workspace with delegation enabled" width="100%"><br>
      Web · Voice chat and delegation
    </td>
    <td width="50%" valign="top">
      <img src="harness/hosts/web/info-assets/web_scenes.png" alt="AmphionLive Scenes panel showing available presets" width="100%"><br>
      Web · Prebuilt scenes
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="harness/hosts/web/info-assets/dsh.png" alt="AmphionLive voice controls in a DeepSeek Harness session" width="100%"><br>
      DeepSeek Harness · In-session voice
    </td>
    <td width="50%" valign="top">
      <img src="harness/hosts/web/info-assets/pi.png" alt="An active AmphionLive voice session in the Pi terminal" width="100%"><br>
      Pi · In-session terminal voice
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/assets/amphionlive-benchmark-results.png" alt="AmphionLive-1.0-9B compared with other systems on turn-taking latency and early cut-in rate, backchannel resume and interruption success, standalone tool use, and τ-Voice 2.0." />
  <br>
  <sub>Figure 1 from the AmphionLive technical report. † indicates a published value.</sub>
</p>

## Get started

**1. Install.** Use Node.js 22.19+ or 24+ on Linux x64, macOS arm64 or WSL 2 with WSLg. For native Windows x64, follow the [DSH manual setup](docs/get-started/from-source.md#1-system-packages).

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive
./scripts/install.sh                    # dependencies and build; --dry-run shows the steps first
export PATH="$HOME/.local/bin:$PATH"     # makes amphionlive available in this shell
```

- **One host only** — run `./scripts/install.sh --host pi` or replace `pi` with `claude`, `codex`, `dsh` or `web`.
- **Mainland China:** `./scripts/install.sh --mirror cn`; see [mirrors](docs/get-started/mirrors.md)
- **Client guides:** [Claude Code](docs/get-started/hosts/claude-code.md) · [Codex CLI](docs/get-started/hosts/codex-cli.md) · [Pi](docs/get-started/hosts/pi.md) · [DSH](docs/get-started/hosts/dsh.md) · [Browser](docs/get-started/hosts/web.md) · [Desktop](docs/get-started/hosts/desktop.md) · [feature comparison](docs/user-guide/features.md)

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
For DSH voice setup, let me know I can switch voice models in
DSH Settings -> AmphionLive, the pet's Voice model menu, or
/live model; if using ChatGPT voice login, check
whether the codex CLI is installed first (install @openai/codex
if needed).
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

The [full install guide](docs/get-started/from-source.md) has per-host setup and verification steps.

</details>

**2. Choose a voice model.** The plugins default to AmphionLive-1.0.

| Option | What you need | Guide |
| --- | --- | --- |
| AmphionLive-1.0 via the free FourHz API | A free key from the [live demo][live-link]. No GPU required. | [Set up the free API step by step](docs/get-started/fourhz.md) |
| AmphionLive-1.0 on your GPU server | Linux, one NVIDIA GPU and SSH access. For one call, start with 1.7B + NF4 Talker at 16 GiB free, 4B BF16 at 24 GiB or 9B BF16 at 32 GiB. | [Settings by free VRAM](model_serving/README.md#choose-settings-for-your-gpu) · [Server setup](model_serving/README.md#quick-start) |
| AmphionLive-1.0 on your Mac | Apple Silicon, macOS 14+, 16 GB or more. We recommend 9B with Kokoro. | [Mac](mac/README.md) |
| A private AmphionLive server | Ask your server administrator for the WebSocket address and any required key. | [Connect in AmphionLive Web](docs/get-started/hosts/web.md#connect-a-model) |
| A cloud realtime model (agent plugins only) | An OpenAI or DashScope API key, or the ChatGPT voice login | [Voice frontends](docs/user-guide/voice-frontends.md) |

- [Trio Engine cookbook](https://github.com/triody-ai/trio-engine/blob/main/docs/cookbook/amphionlive.md) — Run concurrent 9B BF16 calls on one NVIDIA GPU. [Single-A100 results](https://github.com/triody-ai/trio-engine/tree/main/bench/results/amphionlive-9b/stream)
- [SGLang-Omni cookbook](https://sgl-project.github.io/sglang-omni/cookbook/amphionlive.html) — Serve 1.7B, 4B, 9B or 9B FP8 over `/v1/realtime`.

**3. Start talking.**

| Integration | Set up once | Start and stop voice |
| --- | --- | --- |
| [Web](docs/get-started/hosts/web.md) | [Connect a model](docs/get-started/hosts/web.md#connect-a-model) | `amphionlive` → **Start conversation** → **End** |
| [Desktop for macOS](docs/get-started/hosts/desktop.md) | Build the app and [configure a voice connection](docs/get-started/hosts/desktop.md#start-a-voice-session) | **Start voice**, then **Disconnect** |
| [Pi](docs/get-started/hosts/pi.md) | [Connect Pi](docs/get-started/coding-agents.md#pi) | `/live` or **Ctrl+Shift+L** |
| [Claude Code](docs/get-started/hosts/claude-code.md) | [Connect Claude Code](docs/get-started/coding-agents.md#claude-code) | `/live` |
| [Codex CLI](docs/get-started/hosts/codex-cli.md) | [Connect Codex CLI and review hooks](docs/get-started/coding-agents.md#codex-cli) | `$live` |
| [DeepSeek Harness (DSH)](docs/get-started/hosts/dsh.md) | [Connect DSH](docs/get-started/coding-agents.md#dsh) | click the pet, the microphone button, or `/live` |

> [!NOTE]
> Desktop for macOS is part of the **Voice Control research preview**. To control Chrome by voice, follow the [illustrated macOS guide](docs/get-started/hosts/desktop.md).

## Models

| Model | Get started | Base text LLM | NVIDIA GPU memory | Mac weights | Best for |
| --- | --- | --- | --- | --- | --- |
| [AmphionLive-VoiceControl-9B][voicecontrol-9b] | [Native server](model_serving/voice_control/README.md) | MiMo-V2.6-Distill-Qwen-9B | ~22.5 GiB BF16, no Talker | [MLX 4-bit](mac/README.md#amphionlive-voicecontrol-9b-mlx-4bit) | [Desktop voice control](docs/get-started/hosts/desktop.md) with on-screen text and tool calls |
| [AmphionLive-1.0-9B][model-9b] | [Open in Colab](https://colab.research.google.com/drive/1Ihn_uanQWoD81HnuVD_qUwmzSpUUW55_) | MiMo-V2.6-Distill-Qwen-9B | 28.4 / 26.5 GiB | [MLX 4-bit][mlx-9b], about 7.1 GiB. **Recommended for Mac.** | Strongest for tool calls and coding agents |
| [AmphionLive-1.0-4B][model-4b] | [Open in Colab](https://colab.research.google.com/drive/1fzNZduHP3t6Z640t57lbKBrcDPOoqgi_) | Qwen3-4B | 19.9 / 18.0 GiB | [MLX 4-bit][mlx-4b], about 4.4 GiB | Close to 9B in conversation, lighter |
| [AmphionLive-1.0-1.7B][model-1.7b] | [Open in Colab](https://colab.research.google.com/drive/12WR3Sp4XUrDkDps-bx4hMyFxkatzjX2B) | Qwen3-1.7B | 15.2 / 13.3 GiB | [MLX 4-bit][mlx-1.7b], about 3.2 GiB | Voice chat on small GPUs and Macs |
| [AmphionLive-1.0-0.6B][model-0.6b] | [Open in Colab](https://colab.research.google.com/drive/1Ctn2kKpNwNw8SevvAV_IpPmnAfleW3Nd) | Qwen3-0.6B | Unverified | GPU only | Scaling and ablation research |

## Architecture

The repository holds both halves:

- **The harness** ([`harness/`](harness/)) includes the coding agent plugins, Rust audio engine, browser client, setup page and macOS app.
- **Model serving** ([`model_serving/`](model_serving/)) includes servers for AmphionLive-1.0 and [AmphionLive-VoiceControl-9B](model_serving/voice_control/README.md). You can run inference on a remote GPU over an [SSH tunnel](model_serving/README.md#5-the-ssh-tunnel).

Details: [architecture overview](docs/architecture/overview.md).

## Documentation

- **Use it:** [install](docs/get-started/install.md) · [talking to AmphionLive](docs/user-guide/voice.md) · [switches](docs/user-guide/switches.md) (push-to-talk, typed input and more) · [troubleshooting](docs/get-started/troubleshooting.md)
- **Configure it:** [voice frontends](docs/user-guide/voice-frontends.md) · [configuration reference](docs/reference/configuration.md)
- **Build on it:** [architecture](docs/architecture/overview.md) · [hosts](docs/architecture/hosts.md) · [frontends](docs/architecture/frontends.md) · [research](docs/research/README.md)
- **Contribute:** [contributing guide](.github/CONTRIBUTING.md) · [development](docs/contributing/development.md) · [testing](docs/contributing/testing.md)
- **Find anything:** [documentation map](docs/README.md)

## Research built on AmphionLive

- **[Trio Engine](https://github.com/triody-ai/trio-engine/blob/main/docs/cookbook/amphionlive.md)** — Serve multiple concurrent AmphionLive 1.0 9B voice calls on a single NVIDIA GPU.
- **[AmphionLive Browser](https://github.com/AmphionTeam/amphionLive-browser)** — A Chrome extension that uses AmphionLive for full-duplex voice conversations and lets you operate the current page by voice.
- **[Embodied Full-Duplex Voice Bridge (`Fast-RUA`)](examples/embodied_fast_rua/README.md)**: Interruptible open-mic 3D robot manipulation pairing AmphionLive-1.0 (`80 ms` delegation and streaming partial-ASR safety stop) with [Fast-RUA](https://github.com/roboterax/Fast-RUA) (`Qwen3.8-27B` + `DFlash2` + `SAM3`) in `LIBERO-PRO`.
- **[AmphionLive × Unitree Go2](examples/embodied_go2/README.md#deploy-the-web-simulator)** — Run MuJoCo and the voice gateway locally. Connect your own AmphionLive server to interrupt a turn, change direction or adjust speed by voice.

Built a research project or integration on AmphionLive? Share it as a standalone example in
`examples/<project>/`. In the same pull request, add a short entry here linking to your example and,
if available, your paper. The [research guide](docs/research/README.md) also covers changes to the
harness and model.

## Citation

```bibtex
@misc{li2026amphionliveopensourcefullduplexvoice,
  title = {AmphionLive: An Open-Source Full-Duplex Voice Interaction Agent},
  author = {Jiaqi Li and Yutong Bian and Yanglin Zhang and Zihao Wang and Wancheng Niu
            and Luoyuan Zhang and Junjie Ma and Yingda Shen and Yuxiang Wang and Zhizheng Wu},
  year = {2026},
  eprint = {2612.13684},
  archivePrefix = {arXiv},
  primaryClass = {cs.CL},
  url = {https://arxiv.org/abs/2612.13684}
}
```

## License

AmphionLive code and model weights are released under the [Apache License 2.0](LICENSE). Each model card lists the
terms for its upstream components. The [DSH pet animations](harness/hosts/dsh/assets/pet/LICENSE.dsh-pet) carry their
own license. The Google Sans and Barlow wordmark fonts use the SIL Open Font License.

[amphion-link]: https://github.com/open-mmlab/Amphion
[discord-link]: https://discord.com/invite/drhW7ajqAG
[discord-shield]: https://img.shields.io/badge/Discord-Amphion-5865F2?style=flat-square&labelColor=000000&logo=discord&logoColor=white
[pi-link]: https://www.npmjs.com/package/@earendil-works/pi-coding-agent
[live-link]: https://amphionlive.github.io/
[x-link]: https://x.com/realamphion
[x-shield]: https://img.shields.io/badge/AmphionTeam-000000?style=flat-square&logo=x&logoColor=white
[hf-link]: https://huggingface.co/AmphionLive
[hf-shield]: https://img.shields.io/badge/Hugging_Face-AmphionLive-ffcc4d?style=flat-square&labelColor=000000&logo=huggingface&logoColor=white
[dataset-link]: https://huggingface.co/datasets/AmphionLive/EmiliaDuplex
[dataset-shield]: https://img.shields.io/badge/Data-EmiliaDuplex-ffcc4d?style=flat-square&labelColor=000000&logo=huggingface&logoColor=white
[report-link]: https://arxiv.org/abs/2612.13684
[report-shield]: https://img.shields.io/badge/arXiv-Tech%20Report-B31B1B?style=flat-square&labelColor=000000&logo=arxiv&logoColor=white
[model-9b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-9B
[voicecontrol-9b]: https://huggingface.co/AmphionLive/AmphionLive-VoiceControl-9B
[model-4b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-4B
[model-1.7b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-1.7B
[model-0.6b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-0.6B
[mlx-9b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-9B-MLX-4bit
[mlx-4b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-4B-MLX-4bit
[mlx-1.7b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-1.7B-MLX-4bit
