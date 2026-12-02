<div align="center"><a name="readme-top"></a>

<!-- TODO(readme): logo，例如 <img src="docs/assets/logo.svg" width="118" alt="AmphionLive Logo"> -->

# AmphionLive

面向自然对话与实时交互的全双工语音框架。

[English](./README.md) · **简体中文** · [反馈问题][github-issues-link]

[![][license-shield]][license-link]
[![][hf-shield]][hf-link]
[![][platform-shield]][platform-link]
[![][node-shield]][node-link]

<img width="85%" alt="本机配置一键配置：为 Claude Code 安装插件，确认后显示已配置" src="docs/assets/one-click-setup.zh-CN.gif" />

</div>

> [!NOTE]
> AmphionLive-V1 权重（9B、4B、1.7B、0.6B）即将在 [Hugging Face][hf-link] 发布，技术报告将发布在 arXiv。训练代码（发布在本仓库的独立训练分支）和数据集随后发布。

AmphionLive 将语音模型、流式音频和可扩展的交互层结合起来，让助手能够边听边说、响应插话，并保持对话连贯。

你可以用它进行语音对话、连接工具与智能体工作流，或构建新的语音应用。它也能无缝集成到你已有的编程智能体中，让你通过语音讨论任务、调整方向和了解进度。

## 功能

**语音模型与编程智能体协同工作**

语音模型负责和你对话，编程智能体负责干活。两者同时运行，智能体干活的时候，对话不会停。

- **委派**：凡是需要动工作区的事，都用你的原话委派给智能体，不做转述
- **播报进度**：智能体干活时简短播报进度，并控制节奏，忙碌的智能体不会占满对话
- **中途改需求**：补充正在做的任务（“每次重试也记一条日志。”）、换成新任务（“不对，我说的是下载功能。”）或停止（“算了，别做了。”）；补充的要求在当前步骤做完后生效
- **一两句话讲结果**：结果用一两句话说清楚，代码、diff 和路径留在宿主的屏幕上
- **双向沟通**：可以用语音回答审批（Pi 和 DSH，使用云端语音模型时），智能体有事也能主动开口（Pi、Claude Code、Codex CLI）

**全双工语音：边说边听**

- 说到一半直接插话，它会停下来听你说完，再接着往下聊
- AmphionLive-V1 以 80 ms 为一帧，同时听和说

**一键配置**：一个页面把插件装进所有智能体，检查模型服务状态，所有智能体共用一份语音设置；页面右上角可切换中文和 English。[本机配置说明](docs/get-started/hosts/web.md#本机配置-set-up-every-host-from-the-page)。

<p align="center">
  <img width="420" alt="本机配置：各端插件、模型服务状态和各端共用的语音设置" src="docs/assets/control-center.zh-CN.png" />
</p>

**浏览器客户端**：在手机或电脑上与 AmphionLive-V1 语音问答，不接智能体。[指南](docs/get-started/hosts/web.md)。

<p align="center">
  <img width="640" alt="浏览器客户端开始对话前的界面；没有连接模型服务，所以状态显示模型维护中" src="docs/assets/web-client.zh-CN.png" />
  <br>
  <sub>浏览器客户端，截图时没有连接模型服务。</sub>
</p>

**可扩展**：语音模型、宿主和交互逻辑都可替换，也可以在同一套核心上构建新的语音应用。按键说话、文字输入等选项见[交互开关](docs/user-guide/switches.md)。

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

如果已有模型服务，可以在提示词里加一句“连接到我的 AmphionLive 服务
`<WebSocket URL>`”。如果也要安装模型，请指定
[Apple Silicon](mac/README.md) 或 [NVIDIA GPU 服务器](model_serving/README.md#quick-start)。

### 在终端安装

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive
./scripts/install.sh                      # 安装依赖并构建；加 --dry-run 先看会执行哪些步骤
export PATH="$HOME/.local/bin:$PATH"       # 让当前 shell 找到 amphionlive 命令
amphionlive --open                         # 打印网页和本机配置链接，并打开本机配置
```

之后运行 `amphionlive` 就能启动网页客户端。打开终端打印的网页链接，或加上
`--open` 打开本机配置并选择插件和音色。在 Pi、Claude Code 或 DSH 里输入
`/live` 开始通话，Codex CLI 使用 `$live`。再次输入相同命令即可挂断。

- **只装一个智能体：** `./scripts/install.sh --host pi|claude|codex|dsh|web`
- **国内网络：** `./scripts/install.sh --mirror cn`，镜像说明见 [mirrors.md](docs/get-started/mirrors.md)
- **系统要求：** Linux x64 或 macOS arm64（Windows 用户可在启用 WSLg 的 WSL 2 中使用终端智能体），Node.js 22.19+ 或 24+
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

然后按对应智能体的指南加载插件。使用 AmphionLive-V1 时，先[启动模型服务](model_serving/README.md#quick-start)，再把语音配置指向它：

```json
{"frontend": {"provider": "amphionlive-1", "websocketUrl": "ws://127.0.0.1:8765", "voice": "serena"}}
```

[源码安装指南](docs/get-started/from-source.md)包含各客户端的配置和验证步骤。

</details>

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## 架构

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-dark.zh-CN.svg">
    <img width="100%" alt="AmphionLive 架构：交互框架运行在你电脑上的编程智能体里，与 GPU 服务器上的 AmphionLive-V1（或可选的云端 Realtime 接口）传输全双工音频" src="docs/assets/architecture-light.zh-CN.svg">
  </picture>
</p>

仓库包含两个部分：

- **交互框架**（[`harness/`](harness/)）：加载到编程智能体里的插件、Rust 音频引擎、浏览器客户端和本机配置页。会话核心独立于智能体和语音模型。
- **模型服务**（[`model_serving/`](model_serving/)）：AmphionLive-V1 的服务端，运行在你自己的 GPU 上。你的电脑不需要 GPU，通过 [SSH 隧道](model_serving/README.md#5-the-ssh-tunnel)连到模型服务。

<details>
<summary><b>各部分运行在哪里</b></summary>

<br>

| 组件 | 运行位置 | 需要 |
| --- | --- | --- |
| 编程智能体（Claude Code、Codex CLI、Pi 或 DSH） | 你的电脑 | 智能体本身，以及它自己的模型和账号 |
| AmphionLive 插件和音频引擎 | 你的电脑：Linux x64 或 macOS arm64（Windows 用 WSL 2） | Node.js 22.19+、pnpm；构建音频引擎需要 Rust |
| 浏览器客户端和本机配置页 | 你的电脑 | Node.js 和浏览器 |
| AmphionLive-V1 服务 | GPU 服务器，通过 [SSH 隧道](model_serving/README.md#5-the-ssh-tunnel)连接 | Linux，一张 40 GB 以上显存的 NVIDIA GPU，驱动支持 CUDA 12.8 |
| 云端 Realtime 接口（可选） | 服务商的服务器 | 该服务商的账号和 API Key |

</details>

更多细节见[架构总览](docs/architecture/overview.md)。

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## 模型

- **AmphionLive-V1**（我们的模型）：运行在你自己 GPU 服务器上的全双工语音模型，通过自定义全双工 WebSocket 接入。`amphionlive-1` 用于委派编程任务；`amphionlive-1-qa` 用于普通语音问答。见[模型服务指南](model_serving/README.md)和[服务加载的模型](model_serving/README.md#3-models)。
- **云端**：OpenAI Realtime（WebRTC 或 WebSocket）、通义千问 Qwen Audio Realtime（DashScope，WebSocket）；Azure OpenAI Realtime 已实现，尚未经真实服务验证。未配置语音时，默认通过 ChatGPT 语音登录使用 `gpt-live-1-codex`。
- **其他兼容 Realtime 协议的服务**：配置服务地址、模型和鉴权即可接入；具体服务仍需兼容性验证。
- **你自己的模型**：注册一个前端 provider 即可接入其他语音模型，见[接入模型](docs/models/README.md)和[语音前端](docs/user-guide/voice-frontends.md)。

自部署模型通过自身的 yield 机制处理打断，不包含独立 Silero VAD；Qwen 的服务端 VAD 是云端协议功能。

<div align="right">

[![][back-to-top]](#readme-top)

</div>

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

## 文档

- **使用：** [安装](docs/get-started/install.md) · [语音使用](docs/user-guide/voice.md) · [交互开关](docs/user-guide/switches.md) · [故障排查](docs/get-started/troubleshooting.md)
- **配置：** [语音前端](docs/user-guide/voice-frontends.md) · [配置参考](docs/reference/configuration.md)
- **基于它开发：** [架构总览](docs/architecture/overview.md) · [宿主](docs/architecture/hosts.md) · [前端](docs/architecture/frontends.md) · [研究指南](docs/research/README.md)
- **贡献：** [贡献指南](.github/CONTRIBUTING.md) · [开发指南](docs/contributing/development.md) · [测试](docs/contributing/testing.md)
- **查找文档和术语：** [文档地图](docs/README.md) · [术语表](docs/glossary.md)

## 许可证

MIT，见 [LICENSE](LICENSE)。第三方组件保留各自的许可证，例如 DSH 宠物动画（`harness/hosts/dsh/assets/pet/LICENSE.dsh-pet`）。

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
