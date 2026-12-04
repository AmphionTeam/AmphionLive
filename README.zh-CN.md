<div align="center"><a name="readme-top"></a>

<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/amphionlive-wordmark-white.svg">
    <img src="docs/assets/amphionlive-wordmark-ink.svg" width="380" alt="AmphionLive">
  </picture>
</h1>

面向自然对话与实时交互的全双工语音框架。

[English](./README.md) · **简体中文** · [模型][model-link] · [反馈问题][github-issues-link]

[![][license-shield]][license-link]
[![][hf-shield]][hf-link]
[![][platform-shield]][platform-link]
[![][node-shield]][node-link]

</div>

AmphionLive 让你在编程智能体干活的同时和它语音对话。你可以自然地说、随时插话：语音模型边听边说，把活交给 Claude
Code、Codex CLI、Pi 或 DSH，过程中简短播报进度，最后用一句话告诉你结果。同一个语音模型也能在浏览器里做纯语音问答；整个框架是开放的，可以用来构建新的语音应用、开展研究。

> [!NOTE]
> **AmphionLive-1.0 9B 已在 Hugging Face 发布：**[AmphionLive/AmphionLive-1.0-9B-14ksteps][model-link]。4B、1.7B、0.6B
> 模型、技术报告、训练代码和数据集随后发布。

<p align="center">
  <img width="90%" alt="AmphionLive 网页客户端，可以开始对话：音频前端是 AmphionLive-1.0，Agent 后端是本机 Pi，委派能力已开启" src="docs/assets/workspace.zh-CN.png">
</p>

## 亮点

- **全双工**：AmphionLive-1.0 以 80 ms 为一帧，同时听和说。说到一半直接插话，它会停下来听你说完，再接着往下聊。
- **智能体负责干活**：凡是需要动工作区的事，都用你的原话委派给智能体，不做转述。智能体干活时你会听到简短的进度播报，也可以随时改需求（“每次重试也记一条日志。”“不对，我说的是下载功能。”“算了，别做了。”）；结果用一两句话讲清楚，代码、diff 和路径留在屏幕上。
- **双向沟通**：可以用语音回答审批（Pi 和 DSH，使用云端语音模型时），智能体有事也能主动开口（Pi、Claude Code、Codex CLI）。
- **一个页面完成配置**：`amphionlive` 打开本机配置页，把插件装进所有智能体，检查模型服务状态，所有智能体共用一份语音设置；支持中文和 English。
- **浏览器客户端**：在手机或电脑上语音问答，不需要接智能体；还有演示场景：产品官网、语音游戏、声音克隆，以及边聊边让智能体搭建的空白项目。
- **开放、可扩展**：模型可以跑在你自己的 GPU 或 Apple Silicon Mac 上，也可以使用云端 Realtime 模型；语音模型、宿主和交互逻辑都可替换，也可以在同一套核心上构建新的语音应用。

## 快速开始

**1. 安装**：Linux x64 或 macOS arm64（Windows 用户可在启用 WSLg 的 WSL 2 中使用终端智能体），Node.js 22.19+ 或 24+。

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive
./scripts/install.sh                    # 安装依赖并构建；加 --dry-run 先看会执行哪些步骤
export PATH="$HOME/.local/bin:$PATH"     # 让当前 shell 找到 amphionlive 命令
```

**2. 选择语音模型**：

| 方式 | 需要 | 指南 |
| --- | --- | --- |
| AmphionLive-1.0，部署在你的 GPU 服务器 | Linux，一张 40 GB 以上显存的 NVIDIA GPU；你的电脑通过 SSH 隧道连接 | [模型服务](model_serving/README.md#quick-start) |
| AmphionLive-1.0，跑在你的 Mac 上 | Apple Silicon、macOS 14+、16 GB 以上内存；可离线运行 | [Mac](mac/README.md) |
| 托管的 AmphionLive 服务 | 服务地址和个人密钥（SK） | [使用托管前端](docs/get-started/hosts/web.md#use-a-hosted-front-end-from-your-own-computer) |
| 云端 Realtime 模型（仅限智能体插件） | OpenAI 或 DashScope 的 API Key，或 ChatGPT 语音登录 | [语音前端](docs/user-guide/voice-frontends.md) |

**3. 开始对话**：

```bash
amphionlive                              # 在浏览器中打开本机配置
```

在页面上为你的智能体安装插件，并选好语音模型。然后在 Pi、Claude Code 或 DSH 里输入 `/live`（Codex CLI 用
`$live`）开始说话，再次输入相同命令即可挂断。不接智能体时，直接在页面上开始对话即可语音问答。

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## 安装

### 让编程智能体安装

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

### 安装选项

- **只装一个智能体：** `./scripts/install.sh --host pi|claude|codex|dsh|web`
- **国内网络：** `./scripts/install.sh --mirror cn`，镜像说明见 [mirrors.md](docs/get-started/mirrors.md)
- **只打印链接：** `amphionlive --no-open`；运行期间再次执行 `amphionlive` 会重新打开页面
- **各智能体指南：** [Claude Code](docs/get-started/hosts/claude-code.md) · [Codex CLI](docs/get-started/hosts/codex-cli.md) · [Pi](docs/get-started/hosts/pi.md) · [DSH](docs/get-started/hosts/dsh.md) · [浏览器](docs/get-started/hosts/web.md) · [功能对照](docs/user-guide/features.md)

<details>
<summary><b>手动从源码安装</b></summary>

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

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## 模型

| 模型 | 运行位置 | 链接 |
| --- | --- | --- |
| **AmphionLive-1.0 9B**（我们的模型） | 你的 GPU 服务器，或 Apple Silicon Mac | [权重][model-link] · [Talker][talker-link] · [模型服务指南](model_serving/README.md) · [Mac 指南](mac/README.md) |
| AmphionLive-1.0 4B、1.7B、0.6B（我们的模型） | 同上 | 即将发布 |
| OpenAI Realtime、通义千问 Qwen Audio Realtime | 服务商的云端 | [语音前端](docs/user-guide/voice-frontends.md) |
| 其他兼容 Realtime 协议的服务 | 服务商的服务器 | 配置服务地址、模型和鉴权；具体服务仍需兼容性验证 |
| 你自己的语音模型 | 任意位置 | 注册一个前端 provider：[接入模型](docs/models/README.md) |

AmphionLive-1.0 有两种模式：`amphionlive-1` 把任务委派给你的智能体，`amphionlive-1-qa` 只做语音问答。OpenAI Realtime 支持
WebRTC 或 WebSocket，Qwen Audio Realtime 通过 DashScope 的 WebSocket 接入；Azure OpenAI Realtime 已实现，尚未经真实服务验证。未配置语音时，智能体插件默认通过 ChatGPT 语音登录使用 `gpt-live-1-codex`。

<div align="right">

[![][back-to-top]](#readme-top)

</div>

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

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## 文档

- **使用：** [安装](docs/get-started/install.md) · [语音使用](docs/user-guide/voice.md) · [交互开关](docs/user-guide/switches.md)（按键说话、文字输入等） · [故障排查](docs/get-started/troubleshooting.md)
- **配置：** [语音前端](docs/user-guide/voice-frontends.md) · [配置参考](docs/reference/configuration.md)
- **基于它开发：** [架构总览](docs/architecture/overview.md) · [宿主](docs/architecture/hosts.md) · [前端](docs/architecture/frontends.md) · [研究指南](docs/research/README.md)
- **贡献：** [贡献指南](.github/CONTRIBUTING.md) · [开发指南](docs/contributing/development.md) · [测试](docs/contributing/testing.md)
- **查找文档和术语：** [文档地图](docs/README.md) · [术语表](docs/glossary.md)

## 基于 AmphionLive 的研究

AmphionLive 是全双工语音智能体研究的基础平台。基于它做了研究？在合入你工作的 PR 里把论文加到这一节；具体方式见[研究指南](docs/research/README.md)。

## 引用

```bibtex
@misc{amphionlive2026,
  title        = {AmphionLive: Full-Duplex Voice for Natural Conversation and Real-Time Interaction},
  author       = {{AmphionLive Team}},
  year         = {2026},
  howpublished = {\url{https://github.com/AmphionTeam/AmphionLive}}
}
```

## 许可证

MIT，见 [LICENSE](LICENSE)。第三方组件保留各自的许可证，例如 DSH 宠物动画（`harness/hosts/dsh/assets/pet/LICENSE.dsh-pet`）。标志字体为 Google Sans 和 Barlow，均采用 SIL Open Font License。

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
