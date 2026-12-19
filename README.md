<div align="center">

# <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/amphionlive-wordmark-white.svg"><img src="docs/assets/amphionlive-wordmark-ink.svg" width="380" alt="AmphionLive"></picture>

**English** · [中文](./README.zh-CN.md)

[![AmphionLive Tech Report on arXiv][report-shield]][report-link]
[![EmiliaDuplex dataset][dataset-shield]][dataset-link]
[![][hf-shield]][hf-link]
<!-- [![Discord | Amphion][discord-shield]][discord-link] -->

[<img src="https://img.shields.io/badge/Experience%20it%20Live-Fourhz.ai-2563eb?style=flat-square&amp;labelColor=000000" width="193" height="23" alt="Experience it Live | Fourhz.ai">][live-link]

**Open Source, Open Mic. Talk Freely, Run Locally.**

An open-source full-duplex voice interaction agent—it listens while it speaks, so you can interrupt, steer, or type mid-sentence while it chats, calls tools, controls the GUI like [SkyDive](https://openai.com/index/meet-skydive/), or delegates tasks to DeepSeek Harness, Claude Code, Pi, and Codex CLI. Open models, data, and harness.

<!--
Part of [Amphion][amphion-link], the open-source toolkit for audio, music and speech generation. 
-->

Unmute the video below to hear the demo.

https://github.com/user-attachments/assets/015eff0a-51cc-449b-afa2-a86dda7dd1e7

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

- **2026-12-16** Inspired by [SkyDive](https://openai.com/index/meet-skydive/) and open-source projects like OpenSkydive, we built **[AmphionLive-VoiceControl-9B][voicecontrol-9b]** and [AmphionLive for macOS Desktop](docs/get-started/hosts/desktop.md).
  Latency from the end of a request to a complete tool call was as low as **0.7s**. [Setup guide](docs/get-started/hosts/desktop.md) · [How it works](docs/architecture/desktop.md)

https://github.com/user-attachments/assets/a4d69598-b428-4d7f-ab30-f1c5948c143d

- **2026-12-09** Our [AmphionLive technical report][report-link] is now on arXiv. It describes the EmiliaDuplex dataset,
  how we train and evaluate the full-duplex models, and how the voice agent delegates tasks while you speak.
  We also improved the experience of our [live demo][live-link]. You’ll hear more progress updates from the
  model while the coding agent builds, and you can now view the coding UI in **General call**.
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

To control Chrome by voice, follow the [illustrated macOS guide](docs/get-started/hosts/desktop.md).
For the browser and coding agents, start here.

**1. Install.** Linux x64, macOS arm64, or Windows x64 for DSH (for terminal agents on Windows, use WSL 2 with WSLg), Node.js 22.19+ or 24+.

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive
./scripts/install.sh                    # dependencies and build; --dry-run shows the steps first
export PATH="$HOME/.local/bin:$PATH"     # makes amphionlive available in this shell
```

- **One agent only:** `./scripts/install.sh --host pi|claude|codex|dsh|web`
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
/live model; if using the default ChatGPT voice login, check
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

Then load the plugin into your agent as its guide says. To use AmphionLive-1.0, [start its server](model_serving/README.md#quick-start)
and point `~/.config/amphionlive/config.json` at it:

```json
{"frontend": {"provider": "amphionlive-1", "websocketUrl": "ws://127.0.0.1:8765"}}
```

The [full install guide](docs/get-started/from-source.md) has per-host setup and verification steps.

</details>

**2. Choose a voice model.**

| Option | What you need | Guide |
| --- | --- | --- |
| AmphionLive-1.0 on your GPU server | Linux, one NVIDIA GPU and SSH access. For one call, start with 1.7B + NF4 Talker at 16 GiB free or 9B BF16 at 32 GiB. At 24 GiB, use the prequantized 9B FP8 Thinker with the AmphionLive SGLang-Omni integration (22.83 GiB peak on A100), or 4B BF16 on the native server (19.9 GiB). | [Settings by free VRAM, including 9B FP8](model_serving/README.md#choose-settings-for-your-gpu) · [Server setup](model_serving/README.md#quick-start) |
| AmphionLive-1.0 on your Mac | Apple Silicon, macOS 14+, 16 GB or more. We recommend 9B with Kokoro. | [Mac](mac/README.md) |
| A hosted AmphionLive server | A free API key (SK) and WebSocket address from the [live demo][live-link] (**API** tab, no sign-in required), or from a private server under **Settings → Account → API / SK** | [Hosted front end](docs/get-started/hosts/web.md#use-a-hosted-front-end-from-your-own-computer) |
| A cloud realtime model (agent plugins only) | An OpenAI or DashScope API key, or the ChatGPT voice login | [Voice frontends](docs/user-guide/voice-frontends.md) |

**3. Connect your coding agent (optional).** If your agent already answers typed questions, AmphionLive can
delegate tasks to it using its current model and account. Claude Code can use your
Claude subscription or an Anthropic API key, and Codex CLI can use your ChatGPT plan or an OpenAI API key.
In Pi, choose a supported subscription or provider key with `/login`. In DSH, configure your provider under
**Settings → Models**. Usage follows the plan or API account you select in the agent. For browser-only voice
Q&A, skip this step. [Backend setup by host](docs/get-started/install.md#configure-your-coding-agent)

**4. Start talking** in your coding agent, browser or desktop app.

| Integration | Set up once (in the checkout) | Start and stop voice |
| --- | --- | --- |
| [Desktop for macOS](docs/get-started/hosts/desktop.md) | Build the app and [configure a voice connection](docs/get-started/hosts/desktop.md#start-a-voice-session) | **Start voice**, then **Disconnect** |
| [Web](docs/get-started/hosts/web.md) | none | `amphionlive`, then start a conversation on the page |
| [Pi](docs/get-started/hosts/pi.md) | `./scripts/install.sh --host pi`, then restart Pi | `/live` or **Ctrl+Shift+L** |
| [Claude Code](docs/get-started/hosts/claude-code.md) | `./scripts/install.sh --host claude`, then start `claude` | `/live` |
| [Codex CLI](docs/get-started/hosts/codex-cli.md) | `./scripts/install.sh --host codex`, then `amphionlive-codex doctor --test` and trust the hooks it lists | `$live` |
| [DeepSeek Harness (DSH)](docs/get-started/hosts/dsh.md) | `./scripts/install.sh --host dsh`, then quit and reopen DSH | click the pet, the microphone button, or `/live` |

In an agent, speak once voice is on: the voice model answers, and real work becomes a task for that agent in the same
conversation. The plugins use the ChatGPT voice login until you choose another voice model: add `--voice amphionlive-1` when
installing, or pick AmphionLive-1.0 in `/live setup` or on the `amphionlive` page (**Local setup**), which also sets up
the plugins if you skipped step 1's host option. Each agent's guide lists its commands and troubleshooting.

```bash
amphionlive                              # opens Local setup in your browser (--no-open only prints the links)
```

## Models

| Model | Get started | Base text LLM | NVIDIA GPU memory | Mac weights | Best for |
| --- | --- | --- | --- | --- | --- |
| [AmphionLive-VoiceControl-9B][voicecontrol-9b] | [Native server](model_serving/voice_control/README.md) | MiMo-V2.6-Distill-Qwen-9B | ~22.5 GiB BF16, no Talker | [MLX 4-bit](mac/README.md#amphionlive-voicecontrol-9b-mlx-4bit) | [Desktop voice control](docs/get-started/hosts/desktop.md) with on-screen text and tool calls |
| [AmphionLive-1.0-9B][model-9b] | [Open in Colab](https://colab.research.google.com/drive/1Ihn_uanQWoD81HnuVD_qUwmzSpUUW55_) | MiMo-V2.6-Distill-Qwen-9B | 28.4 / 26.5 GiB | [MLX 4-bit][mlx-9b], about 7.1 GiB. **Recommended for Mac.** | Strongest for tool calls and coding agents |
| [AmphionLive-1.0-4B][model-4b] | [Open in Colab](https://colab.research.google.com/drive/1fzNZduHP3t6Z640t57lbKBrcDPOoqgi_) | Qwen3-4B | 19.9 / 18.0 GiB | [MLX 4-bit][mlx-4b], about 4.4 GiB | Close to 9B in conversation, lighter |
| [AmphionLive-1.0-1.7B][model-1.7b] | [Open in Colab](https://colab.research.google.com/drive/12WR3Sp4XUrDkDps-bx4hMyFxkatzjX2B) | Qwen3-1.7B | 15.2 / 13.3 GiB | [MLX 4-bit][mlx-1.7b], about 3.2 GiB | Voice chat on small GPUs and Macs |
| [AmphionLive-1.0-0.6B][model-0.6b] | [Open in Colab](https://colab.research.google.com/drive/1Ctn2kKpNwNw8SevvAV_IpPmnAfleW3Nd) | Qwen3-0.6B | Unverified | GPU only | Scaling and ablation research |

- **VoiceControl** used BF16 weights in the demo. We sampled GPU memory every 0.5 s during the [spoken replay](harness/hosts/desktop/Tests/README.md#replay-the-desktop-comparison) on one A100. [FP8 weights][vc-fp8] are also available.
- **AmphionLive-1.0** figures show peak GPU memory with a BF16 or NF4 Talker, respectively. We measured from server startup through one streamed reply on an 80 GB A100. Both configurations use a BF16 Thinker. The second figure uses 4-bit NF4 weights for the Talker's attention and MLP layers. The [9B FP8 result](docs/models/amphionlive1/sglang-omni.md#single-gpu-9b-fp8) of 22.83 GiB comes from a separate single-call SGLang-Omni run. The native server table has no FP16 or FP8 measurements. [Settings by free VRAM, including FP8](model_serving/README.md#choose-settings-for-your-gpu)
- **Mac** uses Kokoro for speech by default on the three AmphionLive-1.0 MLX bundles. The table shows peak MLX allocations for short replies on a 24 GB M4. For an 84-second 9B reply, the whole process peaked at about 11.1 GiB. See the [Mac quick start](mac/README.md#quick-start) for setup and offline downloads.
- **All four AmphionLive-1.0 sizes** on the native server share [AmphionLive-1.0-Talker][talker-link]. The coding plugins use
  `amphionlive-1` to delegate tasks to your agent. For voice-only Q&A, use the
  [browser client](docs/get-started/hosts/web.md#run-it).

The agent plugins also work with cloud voice models: OpenAI Realtime (WebRTC or WebSocket) and Qwen Audio Realtime
(DashScope). Azure OpenAI Realtime is implemented but not yet validated live, and other Realtime-compatible services
need a compatibility check. With no voice config, the plugins use `gpt-live-1-codex` through the ChatGPT voice login. To
add your own speech model, see [adding a model](docs/models/README.md) and [voice frontends](docs/user-guide/voice-frontends.md).

## Architecture

The repository holds both halves:

- **The harness** ([`harness/`](harness/)) includes the coding agent plugins, Rust audio engine, browser client, setup page and macOS app.
- **Model serving** ([`model_serving/`](model_serving/)) includes servers for AmphionLive-1.0 and [AmphionLive-VoiceControl-9B](model_serving/voice_control/README.md). You can run inference on a remote GPU over an [SSH tunnel](model_serving/README.md#5-the-ssh-tunnel).

| Part | Runs on | Needs |
| --- | --- | --- |
| Your coding agent (Claude Code, Codex CLI, Pi or DSH) | Your computer | The agent, with its own model and account |
| AmphionLive plugin and audio engine | Your computer: Linux x64, macOS arm64, or Windows x64 for DSH (terminal agents on Windows: WSL 2) | Node.js 22.19+ and pnpm; Rust to build the audio engine |
| Browser client and setup page | Your computer | Node.js and a browser |
| [Desktop voice control](docs/architecture/desktop.md) | Your Mac | macOS 14+, Node.js 22.19+ for Web controls, and a VoiceControl server or [hosted adapter](model_serving/voice_control/HOSTED.md) for live sessions |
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

- **[Embodied Full-Duplex Voice Bridge (`Fast-RUA`)](examples/embodied_fast_rua/README.md)**: Interruptible open-mic 3D robot manipulation pairing AmphionLive-1.0 (`80 ms` delegation and streaming partial-ASR safety stop) with [Fast-RUA](https://github.com/roboterax/Fast-RUA) (`Qwen3.8-27B` + `DFlash2` + `SAM3`) in `LIBERO-PRO`.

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
[hf-link]: https://huggingface.co/AmphionLive
[hf-shield]: https://img.shields.io/badge/Hugging_Face-AmphionLive-ffcc4d?style=flat-square&labelColor=000000&logo=huggingface&logoColor=white
[dataset-link]: https://huggingface.co/datasets/AmphionLive/EmiliaDuplex
[dataset-shield]: https://img.shields.io/badge/Data-EmiliaDuplex-ffcc4d?style=flat-square&labelColor=000000&logo=huggingface&logoColor=white
[report-link]: https://arxiv.org/abs/2612.13684
[report-shield]: https://img.shields.io/badge/arXiv-Tech%20Report-B31B1B?style=flat-square&labelColor=000000&logo=arxiv&logoColor=white
[model-9b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-9B
[vc-fp8]: https://huggingface.co/AmphionLive/AmphionLive-VoiceControl-9B-FP8
[voicecontrol-9b]: https://huggingface.co/AmphionLive/AmphionLive-VoiceControl-9B
[model-4b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-4B
[model-1.7b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-1.7B
[model-0.6b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-0.6B
[mlx-9b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-9B-MLX-4bit
[mlx-4b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-4B-MLX-4bit
[mlx-1.7b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-1.7B-MLX-4bit
[talker-link]: https://huggingface.co/AmphionLive/AmphionLive-1.0-Talker
