<div align="center">

<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/amphionlive-wordmark-white.svg">
    <img src="docs/assets/amphionlive-wordmark-ink.svg" width="380" alt="AmphionLive">
  </picture>
</h1>

面向自然对话与实时交互的全双工语音框架。

[English](./README.md) · **简体中文** · [模型][hf-link]

[![][license-shield]][license-link]
[![][hf-shield]][hf-link]
[![][platform-shield]][platform-link]
[![][node-shield]][node-link]

</div>

AmphionLive 是一套开源的全双工语音方案：一个边听边说的语音模型、训练它的数据，以及把它接入你常用编程智能体的交互框架。Claude
Code、Codex CLI、Pi 或 DSH 干活时，你可以和它们语音对话、随时插话，并用一句话听到结果。

> [!NOTE]
> **AmphionLive-1.0 已在 Hugging Face 发布**，共四个尺寸：[9B][model-9b]、[4B][model-4b]、[1.7B][model-1.7b]、[0.6B][model-0.6b]。技术报告和
> EmiliaDuplex 数据集即将发布。

<p align="center">
  <img width="90%" alt="AmphionLive 网页客户端，可以开始对话：音频前端是 AmphionLive-1.0，Agent 后端是本机 Pi，委派能力已开启" src="docs/assets/workspace.zh-CN.png">
</p>

## 亮点

- **通用的全双工模型**：AmphionLive-1.0 以 80 ms 为一帧，边听边说：说到一半直接插话，它会停下来听你说完，再接着往下聊。它原生支持工具调用，耗时的工作交给后端智能体完成。在我们的演示里，它可以当商家客服接电话、带你逛网站、陪你日常聊天，也可以作为编程智能体常驻在线的语音入口。
- **训练轻量、数据开放、即可部署**：每个模型都从公开的文本大模型出发，只需投影层对齐、ASR 训练和 LoRA 微调三个轻量阶段即可具备全双工能力。训练数据 EmiliaDuplex（5.58 万小时、十种语言的双声道对话，涵盖日常对话、委派、工具调用、插话和真实声学环境）将完整开源。模型可以用我们的批处理服务或 SGLang-Omni 部署在 NVIDIA GPU 上，也可以在 Apple Silicon Mac 上离线运行。
- **接入你的编程智能体和工作流**：为 Claude Code、Codex CLI、Pi 和 DSH 加上全双工语音。需求用你的原话交给智能体，过程中简短播报进度，可以随时改需求或取消，结果用一句话讲清楚，代码和 diff 留在屏幕上。一个配置页统一设置所有智能体和语音模型；浏览器客户端不接智能体也能在手机或电脑上使用。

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

检查插件是否已加载，或浏览器页面能否打开。需要我登录、批准 hook
或允许麦克风权限时，请说明怎么操作，然后告诉我如何开始第一次通话。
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
| AmphionLive-1.0，部署在你的 GPU 服务器 | Linux，一张 40 GB 以上显存的 NVIDIA GPU；你的电脑通过 SSH 隧道连接 | [模型服务](model_serving/README.md#quick-start) |
| AmphionLive-1.0，跑在你的 Mac 上 | Apple Silicon、macOS 14+、16 GB 以上内存；可离线运行 | [Mac](mac/README.md) |
| 托管的 AmphionLive 服务 | 服务地址和个人密钥（SK） | [使用托管前端](docs/get-started/hosts/web.md#use-a-hosted-front-end-from-your-own-computer) |
| 云端 Realtime 模型（仅限智能体插件） | OpenAI 或 DashScope 的 API Key，或 ChatGPT 语音登录 | [语音前端](docs/user-guide/voice-frontends.md) |

**3. 开始对话**：

```bash
amphionlive                              # 在浏览器中打开本机配置（加 --no-open 只打印链接）
```

在页面上为你的智能体安装插件，并选好语音模型。然后在 Pi、Claude Code 或 DSH 里输入 `/live`（Codex CLI 用
`$live`）开始说话，再次输入相同命令即可挂断。不接智能体时，直接在页面上开始对话即可语音问答。

## 模型

| 模型 | NVIDIA GPU | Apple Silicon Mac |
| --- | --- | --- |
| AmphionLive-1.0 9B | [AmphionLive-1.0-9B-14ksteps][model-9b] | [MLX 4-bit][mlx-9b] |
| AmphionLive-1.0 4B | [AmphionLive-1.0-4B-14ksteps][model-4b] | [MLX 4-bit][mlx-4b] |
| AmphionLive-1.0 1.7B | [AmphionLive-1.0-1.7B-16ksteps][model-1.7b] | [MLX 4-bit][mlx-1.7b] |
| AmphionLive-1.0 0.6B | [AmphionLive-1.0-0.6B-14ksteps][model-0.6b] | — |

Mac 权重包通过 Hugging Face 私有仓库提供。登录、下载和离线运行步骤见 [Mac 快速上手](mac/README.md#quick-start)。

四个尺寸共用一个 Talker：[AmphionLive-1.0-Talker][talker-link]。部署指南：[GPU 服务器](model_serving/README.md) ·
[SGLang-Omni](docs/models/amphionlive1/sglang-omni.md) · [Apple Silicon Mac](mac/README.md)。每个模型都有两种模式：`amphionlive-1`
把任务委派给你的智能体，`amphionlive-1-qa` 只做语音问答。

智能体插件也支持云端语音模型：OpenAI Realtime（WebRTC 或 WebSocket）和通义千问 Qwen Audio Realtime（DashScope）。Azure OpenAI
Realtime 已实现，尚未经真实服务验证；其他兼容 Realtime 协议的服务需要先做兼容性验证。未配置语音时，插件默认通过 ChatGPT 语音登录使用
`gpt-live-1-codex`。接入你自己的语音模型，见[接入模型](docs/models/README.md)和[语音前端](docs/user-guide/voice-frontends.md)。

## 架构

仓库包含两个部分：

- **交互框架**（[`harness/`](harness/)）：加载到编程智能体里的插件、Rust 音频引擎、浏览器客户端和本机配置页。会话核心独立于智能体和语音模型。
- **模型服务**（[`model_serving/`](model_serving/)）：AmphionLive-1.0 的服务端，运行在你自己的 GPU 上。你的电脑不需要 GPU，通过 [SSH 隧道](model_serving/README.md#5-the-ssh-tunnel)连到模型服务。

<details>
<summary><b>各部分运行在哪里</b></summary>

<br>

| 组件 | 运行位置 | 需要 |
| --- | --- | --- |
| 编程智能体（Claude Code、Codex CLI、Pi 或 DSH） | 你的电脑 | 智能体本身，以及它自己的模型和账号 |
| AmphionLive 插件和音频引擎 | 你的电脑：Linux x64 或 macOS arm64（Windows 用 WSL 2） | Node.js 22.19+、pnpm；构建音频引擎需要 Rust |
| 浏览器客户端和本机配置页 | 你的电脑 | Node.js 和浏览器 |
| AmphionLive-1.0 服务 | GPU 服务器，通过 [SSH 隧道](model_serving/README.md#5-the-ssh-tunnel)连接 | Linux，一张 40 GB 以上显存的 NVIDIA GPU，驱动支持 CUDA 12.8 |
| 云端 Realtime 接口（可选） | 服务商的服务器 | 该服务商的账号和 API Key |

</details>

更多细节见[架构总览](docs/architecture/overview.md)。

## 文档

- **使用：** [安装](docs/get-started/install.md) · [语音使用](docs/user-guide/voice.md) · [交互开关](docs/user-guide/switches.md)（按键说话、文字输入等） · [故障排查](docs/get-started/troubleshooting.md)
- **配置：** [语音前端](docs/user-guide/voice-frontends.md) · [配置参考](docs/reference/configuration.md)
- **基于它开发：** [架构总览](docs/architecture/overview.md) · [宿主](docs/architecture/hosts.md) · [前端](docs/architecture/frontends.md) · [研究指南](docs/research/README.md)
- **贡献：** [贡献指南](.github/CONTRIBUTING.md) · [开发指南](docs/contributing/development.md) · [测试](docs/contributing/testing.md)
- **查找文档和术语：** [文档地图](docs/README.md) · [术语表](docs/glossary.md)

## 基于 AmphionLive 的研究

AmphionLive 是全双工语音智能体研究的基础平台。基于它做了研究？在合入你工作的 PR 里把论文加到这一节；具体方式见[研究指南](docs/research/README.md)。

## 引用

即将发布。

## 许可证

MIT，见 [LICENSE](LICENSE)。第三方组件保留各自的许可证，例如 DSH 宠物动画（`harness/hosts/dsh/assets/pet/LICENSE.dsh-pet`）。标志字体为 Google Sans 和 Barlow，均采用 SIL Open Font License。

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
