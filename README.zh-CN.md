# AmphionLive

[English](README.md) | [简体中文](README.zh-CN.md)

**面向自然对话与实时交互的全双工语音框架。**

AmphionLive 将语音模型、流式音频和可扩展的交互层结合起来，让助手能够边听边说、响应插话，并保持对话连贯。

你可以用它进行语音对话、连接工具与智能体工作流，或构建新的语音应用。它也能无缝集成到你已有的编程智能体中，让你通过语音讨论任务、调整方向和了解进度。

仓库包含两个部分：

- **交互框架**（`harness/`）：可扩展的交互层、音频引擎和宿主集成，包括浏览器客户端与编程智能体插件。会话核心独立于宿主和语音模型；接入的智能体保留自己的模型、工具、权限和插件。
- **模型服务**（`model_serving/`）：在自己的 GPU 上运行 AmphionLive-V1（前端标识为 `amphionlive-1`）全双工语音模型。

训练代码计划发布在本仓库的独立训练分支，目前正在准备中。

## 模型

支持范围按服务和通信协议划分，同一接入层可通过配置选择不同模型，下面并非固定的模型 ID 清单。

| 支持对象 | 接入方式 | 代码支持情况 |
| --- | --- | --- |
| OpenAI Realtime API | WebRTC / WebSocket | 已实现，支持实时语音、打断及工具委派 |
| Azure OpenAI Realtime API | 共用 Realtime 接入层 | 已实现 Azure 协议选项、deployment 路由及 API Key 鉴权；仍需真实 Azure 服务验证 |
| 通义千问 Qwen Audio Realtime（DashScope） | WebSocket | 已实现独立协议适配，包含音频流、服务端 VAD 及工具委派 |
| 自部署 `amphionlive-1` | 自定义全双工 WebSocket | 已实现，支持任务委派和纯语音问答（`amphionlive-1-qa`）两种模式 |
| 其他兼容 Realtime 协议的模型服务 | 自定义服务地址、模型和鉴权 | 可配置接入；具体服务仍需兼容性验证 |
| 其他自定义语音模型 | 注册新的 Frontend Provider | 已提供扩展接口，需要实现对应协议适配 |

未配置前端时，默认通过 ChatGPT 语音登录使用 `gpt-live-1-codex`。
自部署模型通过自身的 yield 机制处理打断，不包含独立 Silero VAD；表中的服务端 VAD 指云端 Qwen 协议功能。
接入和扩展方式见[模型说明](docs/models/README.md)。

## 宿主

| 宿主 | 安装与配置 |
| --- | --- |
| Pi | [Pi 指南](docs/get-started/hosts/pi.md) |
| Claude Code | [Claude Code 指南](docs/get-started/hosts/claude-code.md) |
| Codex CLI | [Codex CLI 指南](docs/get-started/hosts/codex-cli.md) |
| DSH（DeepSeek Harness 桌面应用） | [DSH 指南](docs/get-started/hosts/dsh.md) |
| 浏览器（手机或电脑，通过模型问答） | [浏览器指南](docs/get-started/hosts/web.md) |

音频辅助进程支持 Linux x64 和 macOS arm64。Windows 用户可在启用 WSLg 的 WSL 2 中使用终端宿主。[功能对照](docs/user-guide/features.md) 列出了各宿主的支持情况。

## 快速开始

源码安装需要 Node.js 22.19+（或 24+）、pnpm 9+ 和 Rust：

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git
cd AmphionLive
pnpm install
pnpm build
pnpm audio:package
```

按对应宿主指南加载插件，然后运行 `/live` 开始语音交互。[源码安装指南](docs/get-started/from-source.md) 包含完整步骤。

使用自部署模型时，先按[模型服务快速开始](model_serving/README.md#quick-start) 启动服务，再配置前端：

```json
{"frontend": {"provider": "amphionlive-1", "websocketUrl": "ws://127.0.0.1:8765", "voice": "serena"}}
```

`amphionlive-1` 用于委派编程任务；`amphionlive-1-qa` 用于普通语音问答。

## 如何交互

| 需求 | 示例 |
| --- | --- |
| 开始任务 | “给上传功能加上重试。” |
| 补充要求 | “每次重试也记一条日志。” |
| 修改方向 | “不对，我说的是下载功能。” |
| 取消任务 | “算了，别做了。” |
| 查看进度 | “你现在在做什么？” |
| 打断语音 | 直接开始说话，助手收到打断后停止播放。 |

按键说话、文字输入和智能体通知等功能见[交互开关](docs/user-guide/switches.md)。

## 仓库结构

```text
harness/
  core/            会话核心：任务委派、任务调整、通知和记忆
  controller/      终端宿主的 /live 命令
  hosts/           pi/、claude-code/、codex-cli/、dsh/、web/
  provider/        realtime/、amphionlive1/、codex/
  audio-io/        Rust 音频引擎：采集、回声消除、播放和设备管理
  recording/       会话录制、语音日志和数据集导出
model_serving/
  amphionlive1/    流式推理和批处理模型服务
  conversation/    服务端会话管理
  config/          训练使用的前端协议与基础模型路径
docs/              安装、使用、模型、架构、研究和贡献文档
tests/             交互框架测试；模型测试位于 model_serving/tests/
```

## 研究与文档

AmphionLive 支持全双工语音智能体研究，包括跨模型适用的交互框架改进，以及让对话更自然、更可靠的模型改进。数据和基准由配套项目 EmiliaDuplex 维护。研究定位和贡献方式见[研究指南](docs/research/README.md)。

| 目标 | 文档 |
| --- | --- |
| 安装和使用 | [安装](docs/get-started/install.md)、[语音使用](docs/user-guide/voice.md)、[故障排查](docs/get-started/troubleshooting.md) |
| 配置 | [语音前端](docs/user-guide/voice-frontends.md)、[配置参考](docs/reference/configuration.md) |
| 部署模型 | [模型服务](model_serving/README.md)、[模型说明](docs/models/README.md) |
| 开发 | [架构总览](docs/architecture/overview.md)、[开发指南](docs/contributing/development.md)、[测试](docs/contributing/testing.md) |
| 查找文档和术语 | [文档地图](docs/README.md)、[术语表](docs/glossary.md) |

## 贡献

请先阅读[贡献指南](.github/CONTRIBUTING.md)。

## 许可证

AmphionLive 使用 [MIT 许可证](LICENSE)。第三方组件保留各自的许可证，包括
`harness/hosts/dsh/assets/pet/` 中动画资源的 `LICENSE.dsh-pet`。
