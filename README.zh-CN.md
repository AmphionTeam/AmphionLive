<div align="center">

# <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/amphionlive-wordmark-white.svg"><img src="docs/assets/amphionlive-wordmark-ink.svg" width="380" alt="AmphionLive"></picture>

**编程智能体干活时，你可以一直和它说话，随时打断。**

开源的全双工语音模型、训练数据，以及接入 Claude Code、Codex CLI、Pi 和 DSH 的语音交互框架。

[English](./README.md) · **简体中文** · [模型][hf-link] · [Discord][discord-link]

[![][license-shield]][license-link]
[![][hf-shield]][hf-link]
[![][platform-shield]][platform-link]
[![][node-shield]][node-link]

AmphionLive 是 [Amphion][amphion-link]（开源音频、音乐与语音生成工具包）的一部分。

请打开下方视频的声音，听听演示中的对话。

https://github.com/user-attachments/assets/0229d50a-ab77-467c-add4-a8d557fffc3c

</div>

AmphionLive 是一套开源的全双工语音智能体方案：

- **研究者**可以拿到 AmphionLive-1.0：0.6B 到 9B 的全双工语音模型，以及训练它们的 5.58 万小时数据集 EmiliaDuplex（即将发布）。
- **开发者**可以给已经在用的编程智能体加上语音：Claude Code、Codex CLI、[Pi][pi-link]（终端编程智能体）和 [DSH](docs/get-started/hosts/dsh.md)（DeepSeek Harness，桌面编程智能体）。智能体干活时你可以一直说话、随时打断，做完后听到一句话的总结。

## 在 Colab 里实时通话

选择一个笔记本，运行所有单元格，再点击 **Start call** 开始对话。AmphionLive 说话时，你可以随时打断。模型在 Colab 分配的 GPU 上进行推理。要在免费 T4 上体验工具调用，打开 **4B** 笔记本，取消可选单元格中模拟工具设置的注释并运行该单元格，再运行最后一个单元格，试着问“For Tokyo, please use the weather tool to check today’s forecast.”或“What’s on my calendar today?”，就能看到模拟工具调用并听到结果。

在最后一个单元格选择 **Robot Yard**，试着说“让机器人向右走一步”。也可以在 **Voice Cloning** 里切换预设声音，给中文或英文模拟商店打电话点餐，或通过语音浏览 4Hz 的网页快照。每个场景都有示例说法，无需配置编程后端或服务密钥。挂断后即可切换场景。

| Colab 运行时 | 模型 | 笔记本 |
| --- | --- | --- |
| 免费版 · T4 | 0.6B | [![在 Colab 打开 0.6B 演示](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/drive/1Ctn2kKpNwNw8SevvAV_IpPmnAfleW3Nd) |
| 免费版 · T4 | 1.7B | [![在 Colab 打开 1.7B 演示](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/drive/12WR3Sp4XUrDkDps-bx4hMyFxkatzjX2B) |
| 免费版 · T4（NF4）或付费版 · L4（非量化） | 4B | [![在 Colab 打开 4B 演示](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/drive/1fzNZduHP3t6Z640t57lbKBrcDPOoqgi_) |
| 付费版 · A100（至少 31 GiB 可用显存） | 9B | [![在 Colab 打开 9B 演示](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/drive/1Ihn_uanQWoD81HnuVD_qUwmzSpUUW55_) |

## 动态

- **2026-12** AmphionLive-1.0 在 Hugging Face 发布，共四个尺寸：[9B][model-9b]、[4B][model-4b]、[1.7B][model-1.7b]、[0.6B][model-0.6b]。技术报告和 EmiliaDuplex 数据集即将发布。

## 亮点

- **通用的全双工模型**：AmphionLive-1.0 以 80 ms 为一帧，边听边说：说到一半直接插话，它会停下来听你说完，再接着往下聊。它原生支持工具调用，耗时的工作交给后端智能体完成。在我们的演示里，它可以当商家客服接电话、带你逛网站、陪你日常聊天，也可以作为编程智能体常驻在线的语音入口。
- **训练轻量、数据开放、即可部署**：每个模型都从公开的文本大模型出发（Qwen3 或 MiMo，见[模型](#模型)），只需投影层对齐、ASR 训练和 LoRA 微调三个轻量阶段即可具备全双工能力。训练数据 EmiliaDuplex（5.58 万小时、十种语言的双声道对话，涵盖日常对话、委派、工具调用、插话和真实声学环境）将完整开源。模型可以用我们的批处理服务或 SGLang-Omni 部署在 NVIDIA GPU 上，也可以在 Apple Silicon Mac 上离线运行。
- **接入你的编程智能体和工作流**：需求用你的原话交给智能体，过程中简短播报进度，可以随时改需求或取消；说话时代码和 diff 留在屏幕上。一个配置页统一设置所有智能体和语音模型；浏览器客户端不接智能体也能在手机或电脑上使用。

## 评测结果

所有数字都是我们自己测的。我们的模型采用实时回放：评测音频像真实通话一样实时送入，延迟按播放端计时，也就是来电者实际听到的时间。各系统的完整设置见技术报告（即将发布）。

**轮次切换与打断**（Full-Duplex-Bench v1.0 和 v1.5）：

| 系统 | 接话 (%) ↑ | 接话延迟 (s) ↓ | 停顿处抢话 (%) ↓ | 回应打断 (%) ↑ | 停止延迟 (s) ↓ | 附和声中继续说 (%) ↑ |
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
| StepAudio 3 Realtime（API） | 99.2 | 1.88 | 16.7 | 78.0 | 1.53 | 81.6 |
| Qwen-Audio-3.1 Realtime Plus（API） | 100.0 | 1.10 | 8.3 | 96.0 | 0.36 | 32.7 |

停顿取自真实 CANDOR 对话中的 216 处句中停顿。在真实录音上，首次回复的中位延迟为 1.60 s（9B）和 1.64 s（4B）。

**工具调用**（Full-Duplex-Bench v3）：100 条语音请求，所有系统使用同一个评判模型；需要调用全部预期工具、没有多余调用且参数正确才算通过。

| 系统 | 设置 | Pass@1（共 100）↑ |
| --- | --- | ---: |
| **AmphionLive-1.0-9B** | 实时 | 60 |
| **AmphionLive-1.0-4B** | 实时 | 39 |
| **AmphionLive-1.0-1.7B** | 实时 | 30 |
| **AmphionLive-1.0-0.6B** | 实时 | 0 |
| StepAudio 3 Realtime（API） | 实时 | 66 |
| Fun-Audio-Chat-8B | 离线，轮流对话 | 64 |
| Qwen-Audio-3.1 Realtime Plus（API） | 实时 | 31 |
| Gander | 离线 | 24 |
| Realtime-Venus-Audio | 离线 | 22 |

## 快速开始

**1. 安装**：Linux x64 或 macOS arm64（Windows 用户可在启用 WSLg 的 WSL 2 中使用终端智能体），Node.js 22.19+ 或 24+。

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive
./scripts/install.sh                    # 安装依赖并构建；加 --dry-run 先看会执行哪些步骤
export PATH="$HOME/.local/bin:$PATH"     # 让当前 shell 找到 amphionlive 命令
```

- **只装一个智能体：** `./scripts/install.sh --host pi|claude|codex|dsh|web`
- **国内网络：** `./scripts/install.sh --mirror cn`，镜像说明见 [mirrors.md](docs/get-started/mirrors.md)
- **各智能体指南：** [Claude Code](docs/get-started/hosts/claude-code.md) · [Codex CLI](docs/get-started/hosts/codex-cli.md) · [Pi](docs/get-started/hosts/pi.md) · [DSH](docs/get-started/hosts/dsh.md) · [浏览器](docs/get-started/hosts/web.md) · [功能对照](docs/user-guide/features.md)

<details>
<summary><b>或者让编程智能体安装</b></summary>

<br>

把下面的提示词粘贴到可以执行终端命令的编程智能体中。

```text
请在这台电脑上安装 AmphionLive，仓库地址是
https://github.com/AmphionTeam/AmphionLive

为我正在用的客户端安装。如果无法判断，请让我从 Pi、Claude Code、
Codex CLI、DSH 或浏览器中选择。优先使用已有的仓库副本，否则克隆仓库。
按 docs/get-started/from-source.md 操作，先对所选客户端运行
安装脚本的 --dry-run，再完成安装。需要 sudo 或修改 shell
启动配置时，先问我。

如果要委派任务，请沿用我的编程智能体当前的模型和账号。如果还没配置，
告诉我在哪里登录或填写服务商的 API key。如果我只用浏览器语音问答，跳过这一步。

检查插件是否已加载，或浏览器页面能否打开。DSH 是桌面程序：请让我
完全退出并重新打开 DSH，在它的插件页确认，不要去操作它的窗口。
需要我登录、批准 hook 或允许麦克风权限时，请说明怎么操作，然后告诉我
如何开始第一次通话。
```

如果已有模型服务，可以在提示词里加一句“连接到我的 AmphionLive 服务 `<WebSocket URL>`”。如果也要安装模型，请指定
[Apple Silicon](mac/README.md) 或 [NVIDIA GPU 服务器](model_serving/README.md#quick-start)。

</details>

<details>
<summary><b>或者手动从源码安装</b></summary>

<br>

需要 Node.js 22.19+（或 24+）、pnpm 9+ 和 Rust。

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive
pnpm install && pnpm build
pnpm audio:package          # 为本机构建音频引擎
```

然后按对应智能体的指南加载插件。使用 AmphionLive-1.0 时，先[启动模型服务](model_serving/README.md#quick-start)，再把语音配置指向它：

```json
{"frontend": {"provider": "amphionlive-1", "websocketUrl": "ws://127.0.0.1:8765", "voice": "serena"}}
```

[源码安装指南](docs/get-started/from-source.md)包含各客户端的配置和验证步骤。

</details>

**2. 选择语音模型**：

| 方式 | 需要 | 指南 |
| --- | --- | --- |
| AmphionLive-1.0，部署在你的 GPU 服务器 | 可通过 SSH 连接的 Linux 服务器，配一张 NVIDIA GPU。单路通话，空闲 16 GiB 可从 1.7B + NF4 Talker 起步，32 GiB 可选 9B BF16。空闲 24 GiB 时，使用 AmphionLive 的 SGLang-Omni 集成可选预量化的 9B FP8 Thinker（A100 实测峰值 22.83 GiB）。使用原生服务可选 4B BF16（19.9 GiB）。 | [按显存选配置，含 9B FP8](model_serving/README.md#choose-settings-for-your-gpu) · [部署指南](model_serving/README.md#quick-start) |
| AmphionLive-1.0，跑在你的 Mac 上 | Apple Silicon、macOS 14+、16 GB 以上内存；可离线运行（1.7B、4B、9B） | [Mac](mac/README.md) |
| 托管的 AmphionLive 服务 | 服务地址和个人密钥（SK），在该服务的 **设置 → 账号 → API / SK** 中创建 | [使用托管前端](docs/get-started/hosts/web.md#use-a-hosted-front-end-from-your-own-computer) |
| 云端 Realtime 模型（仅限智能体插件） | OpenAI 或 DashScope 的 API Key，或 ChatGPT 语音登录 | [语音前端](docs/user-guide/voice-frontends.md) |

**3. 接入编程智能体（可选）** 如果你的智能体已经能回答文字提问，就可以直接用它接收语音委派的任务。AmphionLive 会沿用它当前的模型和账号。
Claude Code 可以用你的 Claude 订阅或 Anthropic API key，Codex CLI 可以用你的 ChatGPT 套餐或 OpenAI API key。
Pi 在 `/login` 中选择支持的订阅或填写服务商的 API key，DSH 在「设置 → 模型」中配置服务商。委派任务的用量计入所选套餐或 API 账户。
只在浏览器里做语音问答可以跳过这一步。[各客户端的后端配置步骤](docs/get-started/install.md#configure-your-coding-agent)

**4. 开始对话**：直接在编程智能体里，或在浏览器中。

| 在哪里 | 一次性设置（在仓库目录中） | 开始 / 结束语音 |
| --- | --- | --- |
| [Pi](docs/get-started/hosts/pi.md) | `./scripts/install.sh --host pi`，然后重启 Pi | `/live` 或 **Ctrl+Shift+L** |
| [Claude Code](docs/get-started/hosts/claude-code.md) | `./scripts/install.sh --host claude`，然后启动 `claude` | `/live` |
| [Codex CLI](docs/get-started/hosts/codex-cli.md) | `./scripts/install.sh --host codex`，然后运行 `amphionlive-codex doctor --test` 并信任它列出的 hooks | `$live` |
| [DeepSeek Harness (DSH)](docs/get-started/hosts/dsh.md) | `./scripts/install.sh --host dsh`，然后完全退出并重新打开 DSH | 点击桌宠、麦克风按钮，或 `/live` |
| [浏览器](docs/get-started/hosts/web.md) | 无需设置 | 运行 `amphionlive`，在页面上开始对话 |

在智能体里打开语音后直接说话：语音模型负责回答，真正的工作会作为任务交给同一对话里的智能体。插件默认使用 ChatGPT
语音登录；要换成其他语音模型，可在安装时加 `--voice amphionlive-1`，或在 `/live setup`、`amphionlive` 页面（**本机配置**）
中选择 AmphionLive-1.0。若第 1 步没有指定智能体，也可在该页面安装插件。各智能体的指南列出了全部命令和排障方法。

```bash
amphionlive                              # 在浏览器中打开本机配置（加 --no-open 只打印链接）
```

<p align="center">
  <img width="85%" alt="AmphionLive 网页客户端，可以开始对话：音频前端是 AmphionLive-1.0，Agent 后端是本机 Pi，委派能力已开启" src="docs/assets/workspace.zh-CN.png">
</p>

## 模型

四个尺寸均支持多语言。

| 模型 | 基座文本模型 | NVIDIA GPU 峰值显存（BF16 / NF4 Talker） | Mac 权重包与峰值内存 | 适合 |
| --- | --- | --- | --- | --- |
| [AmphionLive-1.0-9B][model-9b] | MiMo-V2.6-Distill-Qwen-9B | 28.4 / 26.5 GiB | [MLX 4-bit][mlx-9b]，约 8.1 GB | 工具调用和编程智能体效果最好 |
| [AmphionLive-1.0-4B][model-4b] | Qwen3-4B | 19.9 / 18.0 GiB | [MLX 4-bit][mlx-4b]，约 5.5 GB。**配备 16 GB 统一内存的 Mac 推荐选 4B。** | 对话能力接近 9B，更轻 |
| [AmphionLive-1.0-1.7B][model-1.7b] | Qwen3-1.7B | 15.2 / 13.3 GiB | [MLX 4-bit][mlx-1.7b]，约 4.2 GB | 在小显卡和 Mac 上做语音聊天 |
| [AmphionLive-1.0-0.6B][model-0.6b] | Qwen3-0.6B | 尚未验证 | 仅 GPU | 模型规模与消融研究 |

- **GPU 显存**是在一张 80 GB A100 上，从启动服务到完成一次流式语音回复测得的峰值。两组都使用 BF16 Thinker，后一组将 Talker 的注意力层和 MLP 权重量化为 4-bit NF4。SGLang-Omni 也支持在兼容 GPU 上使用 8-bit FP8 Thinker。FP16 和 FP8 在相同条件下的整套服务峰值仍待实测。[按空闲显存选配置，含 FP8 选项](model_serving/README.md#choose-settings-for-your-gpu)
- **Mac 内存**是在 M3 Pro 上使用 Qwen3-TTS 后端测得的峰值。公开 MLX 权重包的下载和运行步骤见 [Mac 快速上手](mac/README.md#quick-start)。
- **四个尺寸**共用一个 Talker：[AmphionLive-1.0-Talker][talker-link]，并都有两种模式：`amphionlive-1` 把任务委派给你的智能体，`amphionlive-1-qa` 只做语音问答。

智能体插件也支持云端语音模型：OpenAI Realtime（WebRTC 或 WebSocket）和通义千问 Qwen Audio Realtime（DashScope）。Azure OpenAI
Realtime 已实现，尚未经真实服务验证；其他兼容 Realtime 协议的服务需要先做兼容性验证。未配置语音时，插件默认通过 ChatGPT 语音登录使用
`gpt-live-1-codex`。接入你自己的语音模型，见[接入模型](docs/models/README.md)和[语音前端](docs/user-guide/voice-frontends.md)。

## 架构

仓库包含两个部分：

- **交互框架**（[`harness/`](harness/)）：加载到编程智能体里的插件、Rust 音频引擎、浏览器客户端和本机配置页。会话核心独立于智能体和语音模型。
- **模型服务**（[`model_serving/`](model_serving/)）：AmphionLive-1.0 的服务端，运行在你自己的 GPU 上。你的电脑不需要 GPU，通过 [SSH 隧道](model_serving/README.md#5-the-ssh-tunnel)连到模型服务。

| 组件 | 运行位置 | 需要 |
| --- | --- | --- |
| 编程智能体（Claude Code、Codex CLI、Pi 或 DSH） | 你的电脑 | 智能体本身，以及它自己的模型和账号 |
| AmphionLive 插件和音频引擎 | 你的电脑：Linux x64 或 macOS arm64（Windows 用 WSL 2） | Node.js 22.19+、pnpm；构建音频引擎需要 Rust |
| 浏览器客户端和本机配置页 | 你的电脑 | Node.js 和浏览器 |
| AmphionLive-1.0 服务 | GPU 服务器，通过 [SSH 隧道](model_serving/README.md#5-the-ssh-tunnel)连接 | Linux，一张 PyTorch 能识别的 NVIDIA GPU，按[所选配置](model_serving/README.md#choose-settings-for-your-gpu)预留空闲显存 |
| 云端 Realtime 接口（可选） | 服务商的服务器 | 该服务商的账号和 API Key |

更多细节见[架构总览](docs/architecture/overview.md)。

## 文档

- **使用：** [安装](docs/get-started/install.md) · [语音使用](docs/user-guide/voice.md) · [交互开关](docs/user-guide/switches.md)（按键说话、文字输入等） · [故障排查](docs/get-started/troubleshooting.md)
- **配置：** [语音前端](docs/user-guide/voice-frontends.md) · [配置参考](docs/reference/configuration.md)
- **基于它开发：** [架构总览](docs/architecture/overview.md) · [宿主](docs/architecture/hosts.md) · [前端](docs/architecture/frontends.md) · [研究指南](docs/research/README.md)
- **贡献：** [贡献指南](.github/CONTRIBUTING.md) · [开发指南](docs/contributing/development.md) · [测试](docs/contributing/testing.md)
- **查找文档和术语：** [文档地图](docs/README.md) · [术语表](docs/glossary.md)

## 基于 AmphionLive 的研究

AmphionLive 是全双工语音智能体研究的基础平台。基于它做了研究？在合入你工作的 PR 里把论文加到这一节；具体方式见[研究指南](docs/research/README.md)。

## 社区

AmphionLive 是 [Amphion][amphion-link] 的一部分。欢迎来 [Amphion Discord][discord-link] 和我们交流。

## 引用

即将发布。

## 许可证

AmphionLive 的代码和模型权重采用 [Apache License 2.0](LICENSE)。各模型卡列出了上游组件的许可条款。[DSH 宠物动画](harness/hosts/dsh/assets/pet/LICENSE.dsh-pet) 保留原许可证。标志使用的 Google Sans 和 Barlow 字体均采用 SIL Open Font License。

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
