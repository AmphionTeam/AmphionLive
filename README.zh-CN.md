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
> AmphionLive-V1 权重（9B、4B、1.7B、0.6B）即将在 [Hugging Face][hf-link] 发布，技术报告将发布在 arXiv。训练代码和数据集随后发布。

AmphionLive 将语音模型、流式音频和可扩展的交互层结合起来，让助手能够边听边说、响应插话，并保持对话连贯。

你可以用它进行语音对话、连接工具与智能体工作流，或构建新的语音应用。它也能无缝集成到你已有的编程智能体中，让你通过语音讨论任务、调整方向和了解进度。

## 功能

**全双工语音：边说边听**

- 说到一半直接插话，它会停下来听你说完，再接着往下聊
- AmphionLive-V1 在每个 80 ms 音频帧上决定开口还是让出话轮

<!-- TODO(readme): 被插话打断的截图或短视频。 -->

**编程智能体：用语音指挥它干活**

- 开始、补充、改方向、取消任务：“给上传功能加上重试。”“每次重试也记一条日志。”“不对，我说的是下载功能。”“算了，别做了。”
- 随时问进度：“你现在在做什么？”
- [Claude Code](docs/get-started/hosts/claude-code.md)、[Codex CLI](docs/get-started/hosts/codex-cli.md)、[Pi](docs/get-started/hosts/pi.md)、[DSH](docs/get-started/hosts/dsh.md) 保留各自的模型、工具、权限和插件

<!-- TODO(readme): Claude Code 或 Codex CLI 里语音会话的截图。 -->

**一键配置**：一个页面把插件装进所有智能体，检查模型服务状态，所有智能体共用一份语音设置；页面右上角可切换中文和 English。

**浏览器客户端**：在手机或电脑上与 AmphionLive-V1 语音问答，不接智能体。[指南](docs/get-started/hosts/web.md)。

**可扩展**：语音模型、宿主和交互逻辑都可替换，也可以在同一套核心上构建新的语音应用。按键说话、文字输入等选项见[交互开关](docs/user-guide/switches.md)。

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## 模型

- **AmphionLive-V1**（我们的模型）：运行在你自己 GPU 服务器上的全双工语音模型，支持任务委派和语音问答。需要 Linux 和一张 40 GB 以上显存的 NVIDIA GPU，见[模型服务指南](model_serving/README.md)。
- **云端**：OpenAI Realtime、通义千问 Qwen Audio Realtime；Azure OpenAI Realtime 已实现，尚未经真实服务验证。未配置语音时，默认通过 ChatGPT 语音登录使用 `gpt-live-1-codex`。
- **你自己的模型**：注册一个前端 provider 即可接入其他语音模型，见[接入模型](docs/models/README.md)。

你的电脑不需要 GPU：它通过 [SSH 隧道](model_serving/README.md#5-the-ssh-tunnel)连到模型服务，或直接连云端接口。

```mermaid
flowchart LR
  you(["你"]) <--> harness
  subgraph pc["你的电脑"]
    harness["AmphionLive 交互框架"] <--> agent["你的编程智能体"]
  end
  subgraph gpu["GPU 服务器"]
    model["AmphionLive-V1"]
  end
  harness <==>|"全双工音频"| model
```

更多细节见[架构总览](docs/architecture/overview.md)。

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## 安装

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive
./scripts/install.sh                      # 国内网络加 --mirror cn
node harness/hosts/web/serve.mjs --open   # 打开本机配置页
```

在本机配置页一键把插件装进你的编程智能体，选好音色，然后在智能体里输入 `/live` 就可以开始说话。

需要 Linux x64 或 macOS arm64（Windows 通过 WSL 2），以及 Node.js 22.19+ 或 24+。各智能体的安装、配置和检查步骤见：[Claude Code](docs/get-started/hosts/claude-code.md) · [Codex CLI](docs/get-started/hosts/codex-cli.md) · [Pi](docs/get-started/hosts/pi.md) · [DSH](docs/get-started/hosts/dsh.md) · [浏览器](docs/get-started/hosts/web.md)。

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

## 基于 AmphionLive 的研究

AmphionLive 是全双工语音智能体研究的基础平台。基于它做了研究？在合入你工作的 PR 里把论文加到这一节；具体方式见[研究指南](docs/research/README.md)。

```bibtex
@misc{amphionlive2026,
  title        = {AmphionLive: Full-Duplex Voice for Natural Conversation and Real-Time Interaction},
  author       = {{AmphionLive Team}},
  year         = {2026},
  howpublished = {\url{https://github.com/AmphionTeam/AmphionLive}}
}
```

## 开发

[贡献指南](.github/CONTRIBUTING.md) · [文档地图](docs/README.md) · [架构](docs/architecture/overview.md) · [开发](docs/contributing/development.md) · [测试](docs/contributing/testing.md) · [故障排查](docs/get-started/troubleshooting.md)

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
