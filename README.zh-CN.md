<!-- TODO(readme): 有 logo 后，用 logo 替换文字标题：
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
    <img alt="AmphionLive" src="docs/assets/logo-light.svg" height="96">
  </picture>
</p>
-->

<h1 align="center">AmphionLive</h1>

<p align="center"><strong>面向自然对话与实时交互的全双工语音框架。</strong></p>

<p align="center"><a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-blue.svg"></a>&nbsp;<a href="https://huggingface.co/AmphionLive"><img alt="Hugging Face" src="https://img.shields.io/badge/%F0%9F%A4%97%20Hugging%20Face-AmphionLive-yellow"></a></p>

<p align="center"><a href="#快速开始">快速开始</a> • <a href="docs/README.md">文档</a> • <a href="https://huggingface.co/AmphionLive">模型</a> • <a href="docs/research/README.md">研究</a></p>

<p align="center"><a href="README.md">English</a> | <b>简体中文</b></p>

<p align="center">
  <img src="docs/assets/one-click-setup.zh-CN.gif" alt="本机配置一键配置：为 Claude Code 安装插件，确认后显示已配置" width="85%">
  <br>
  <sub>本机配置页：一键把语音插件装进宿主。页面右上角可切换中文和 English。</sub>
</p>

AmphionLive 将语音模型、流式音频和可扩展的交互层结合起来，让助手能够边听边说、响应插话，并保持对话连贯。

你可以用它进行语音对话、连接工具与智能体工作流，或构建新的语音应用。它也能无缝集成到你已有的编程智能体中，让你通过语音讨论任务、调整方向和了解进度。例如：

<!-- TODO(readme): 首屏 demo 视频（15–30 秒），与英文版共用同一段。 -->

```text
你：          staging 上的部署一直失败，查一下原因并修好。
AmphionLive： 好的，我来处理。
              （智能体读日志、追踪错误、改了一个文件、跑了测试）
AmphionLive： 是之前取消的一次运行留下的锁文件卡住了部署。
              我已经清掉了，部署恢复正常。
```

## 亮点

- **边听边说。** 说到一半可以直接插话，它会停下来听你说完，对话不断档。
- **可扩展的交互层。** 语音模型、流式音频和交互逻辑在同一个框架里，可用于语音对话、工具与智能体工作流，或构建新的语音应用。
- **接入你已有的编程智能体。** 用语音和 Claude Code、Codex CLI、Pi、DSH 讨论任务、调整方向、了解进度；它们保留自己的模型、工具、权限和插件。
- **自部署模型或云端模型。** 在自己的 GPU 上运行 AmphionLive-V1，或使用 OpenAI、Azure、通义千问的 Realtime 接口。
- **一键配置。** 本机配置页一键把插件装进各个编程智能体，所有智能体共用一份语音设置。

## 快速开始

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive
./scripts/install.sh                      # 国内网络加 --mirror cn
node harness/hosts/web/serve.mjs --open   # 打开本机配置页
```

在本机配置页一键把插件装进你的编程智能体，选好音色，然后在智能体里输入 `/live` 就可以开始说话。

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

### 支持的智能体

| 智能体 | 安装指南 |
| --- | --- |
| Claude Code | [指南](docs/get-started/hosts/claude-code.md) |
| Codex CLI | [指南](docs/get-started/hosts/codex-cli.md) |
| Pi | [指南](docs/get-started/hosts/pi.md) |
| DSH（DeepSeek Harness） | [指南](docs/get-started/hosts/dsh.md) |
| 浏览器，不接智能体（与 AmphionLive-V1 语音问答） | [指南](docs/get-started/hosts/web.md) |

支持 Linux x64 和 macOS arm64；Windows 请使用 WSL 2。你的电脑不需要 GPU。

## 如何交互

| 你说 | 会发生什么 |
| --- | --- |
| “给上传功能加上重试。” | 开始一个任务 |
| “每次重试也记一条日志。” | 补充正在做的任务 |
| “不对，我说的是下载功能。” | 调整方向 |
| “算了，别做了。” | 取消任务 |
| “你现在在做什么？” | 汇报进度 |
| *（直接开口说话）* | 它停止播放，开始听你说 |

按键说话、文字输入等其他选项见[交互开关](docs/user-guide/switches.md)。

## 工作原理

<!-- TODO(readme): 用手绘 SVG（深浅两版）替换 mermaid 图。 -->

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

AmphionLive 由两部分组成，都在本仓库里：

- **交互框架**（[`harness/`](harness/)）运行在你的电脑上，作为插件加载在编程智能体里。它负责音频，判断哪些话要交给智能体去做，调整或取消正在做的任务，并告诉语音模型该怎么讲进度。
- **模型**（[`model_serving/`](model_serving/)）运行在 GPU 服务器上。AmphionLive-V1 在一条 WebSocket 上以 80 ms 为一帧同时听和说。也可以用云端 Realtime 接口代替。

更多细节见[架构总览](docs/architecture/overview.md)。

## 语音模型

| 模型 | 状态 |
| --- | --- |
| **AmphionLive-V1**（自部署） | ✅ 任务委派和语音问答 |
| OpenAI Realtime | ✅ 已支持 |
| 通义千问 Qwen Audio Realtime | ✅ 已支持 |
| Azure OpenAI Realtime | 🧪 已实现，尚未经真实服务验证 |
| 其他语音模型 | 🔌 [接入你自己的模型](docs/models/README.md) |

AmphionLive-V1 需要 Linux 和一张 40 GB 以上显存的 NVIDIA GPU，见[模型服务指南](model_serving/README.md)。

## 路线图

- [ ] 在 [Hugging Face](https://huggingface.co/AmphionLive) 发布 AmphionLive-V1 权重（9B、4B、1.7B、0.6B）
- [ ] 在 arXiv 发布技术报告
- [ ] 在独立分支发布训练代码
- [ ] 发布数据集

## 基于 AmphionLive 的研究

AmphionLive 是全双工语音智能体研究的基础平台。基于它做了研究？在合入你工作的 PR 里把论文加到这一节；具体方式见[研究指南](docs/research/README.md)。

## 文档

- **使用：** [安装](docs/get-started/install.md) · [语音使用](docs/user-guide/voice.md) · [故障排查](docs/get-started/troubleshooting.md)
- **配置：** [交互开关](docs/user-guide/switches.md) · [语音模型](docs/user-guide/voice-frontends.md) · [配置参考](docs/reference/configuration.md)
- **开发：** [架构总览](docs/architecture/overview.md) · [文档地图](docs/README.md) · [术语表](docs/glossary.md)
- **贡献：** [贡献指南](.github/CONTRIBUTING.md) · [开发指南](docs/contributing/development.md) · [测试](docs/contributing/testing.md)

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

[MIT](LICENSE)。第三方组件保留各自的许可证，例如 DSH 宠物动画（`harness/hosts/dsh/assets/pet/LICENSE.dsh-pet`）。
