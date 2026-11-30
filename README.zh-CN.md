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

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/task-flow-dark.zh-CN.svg">
    <img width="100%" alt="一个任务的时间线：你提出任务，语音模型把它作为新任务委派给编程智能体；智能体干活时语音模型播报进度，你中途补充的要求作为补充委派过去，最后用一两句话讲结果" src="docs/assets/task-flow-light.zh-CN.svg">
  </picture>
</p>

- **委派**：凡是需要动工作区的事，都用你的原话委派给智能体，不做转述
- **播报进度**：智能体干活时简短播报进度，并控制节奏，忙碌的智能体不会占满对话
- **中途改需求**：补充正在做的任务（“每次重试也记一条日志。”）、换成新任务（“不对，我说的是下载功能。”）或停止（“算了，别做了。”）；补充的要求在当前步骤做完后生效
- **一两句话讲结果**：结果用一两句话说清楚，代码、diff 和路径留在宿主的屏幕上
- **双向沟通**：可以用语音回答审批（Pi 和 DSH，使用云端语音模型时），智能体有事也能主动开口（Pi、Claude Code、Codex CLI）
- 支持 [Claude Code](docs/get-started/hosts/claude-code.md)、[Codex CLI](docs/get-started/hosts/codex-cli.md)、[Pi](docs/get-started/hosts/pi.md)、[DSH](docs/get-started/hosts/dsh.md)，它们保留各自的模型、工具、权限和插件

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

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive
./scripts/install.sh                      # 安装依赖并构建；加 --dry-run 先看会执行哪些步骤
node harness/hosts/web/serve.mjs --open   # 打开本机配置页
```

在本机配置页一键把插件装进你的编程智能体，选好音色，然后在智能体里输入 `/live` 就可以开始说话。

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

[源码安装指南](docs/get-started/from-source.md)包含完整步骤，还附有一段可以让编程智能体替你完成安装的提示词。

</details>

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## 工作原理

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-dark.zh-CN.svg">
    <img width="100%" alt="AmphionLive 架构：你和电脑上的交互框架对话，交互框架把任务交给编程智能体，并与 GPU 服务器上的 AmphionLive-V1（或可选的云端 Realtime 接口）传输全双工音频" src="docs/assets/architecture-light.zh-CN.svg">
  </picture>
</p>

仓库包含两个部分：

- **交互框架**（[`harness/`](harness/)）：交互层、Rust 音频引擎和宿主集成，包括浏览器客户端与编程智能体插件。会话核心独立于宿主和语音模型。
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
