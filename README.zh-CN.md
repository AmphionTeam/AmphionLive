<div align="center">

# <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/amphionlive-wordmark-white.svg"><img src="docs/assets/amphionlive-wordmark-ink.svg" width="380" alt="AmphionLive"></picture>

[English](./README.md) · **中文**

[![AmphionLive 技术报告（arXiv）][report-shield]][report-link]
[![EmiliaDuplex 数据集][dataset-shield]][dataset-link]
[![][hf-shield]][hf-link]
<!-- [![Discord | Amphion][discord-shield]][discord-link] -->

[<img src="https://img.shields.io/badge/Experience%20it%20Live-Fourhz.ai-2563eb?style=flat-square&amp;labelColor=000000" width="193" height="23" alt="Experience it Live | Fourhz.ai">][live-link]

**Open Source, Open Mic. Talk Freely, Run Locally.**

一款开源的全双工语音交互智能体。它边说边听，你可以随时打断、调整方向或打字补充。它可以聊天、调用工具，像 [SkyDive](https://openai.com/zh-Hans-CN/index/meet-skydive/) 一样操作图形界面，也能把任务交给 DeepSeek Harness、Claude Code、Pi 和 Codex CLI。模型、数据和 Harness 全部开源。

<!--
[![在 Colab 打开 0.6B 演示](https://img.shields.io/badge/Colab-0.6B-F9AB00?style=flat-square&labelColor=000000&logo=googlecolab&logoColor=F9AB00)](https://colab.research.google.com/drive/1Ctn2kKpNwNw8SevvAV_IpPmnAfleW3Nd)
[![在 Colab 打开 1.7B 演示](https://img.shields.io/badge/Colab-1.7B-F9AB00?style=flat-square&labelColor=000000&logo=googlecolab&logoColor=F9AB00)](https://colab.research.google.com/drive/12WR3Sp4XUrDkDps-bx4hMyFxkatzjX2B)
[![在 Colab 打开 4B 演示](https://img.shields.io/badge/Colab-4B-F9AB00?style=flat-square&labelColor=000000&logo=googlecolab&logoColor=F9AB00)](https://colab.research.google.com/drive/1fzNZduHP3t6Z640t57lbKBrcDPOoqgi_)
[![在 Colab 打开 9B 演示](https://img.shields.io/badge/Colab-9B-F9AB00?style=flat-square&labelColor=000000&logo=googlecolab&logoColor=F9AB00)](https://colab.research.google.com/drive/1Ihn_uanQWoD81HnuVD_qUwmzSpUUW55_)

AmphionLive 是 [Amphion][amphion-link]（开源音频、音乐与语音生成工具包）的一部分。
-->

</div>

<!--
AmphionLive 是一套开源的全双工语音智能体方案：

- **研究者**可以拿到 AmphionLive-1.0：0.6B 到 9B 的全双工语音模型，以及训练它们的 5.58 万小时数据集 EmiliaDuplex。
- **开发者**可以给已经在用的编程智能体加上语音：Claude Code、Codex CLI、[Pi][pi-link]（终端编程智能体）和 [DSH](docs/get-started/hosts/dsh.md)（DeepSeek Harness，桌面编程智能体）。智能体干活时你可以一直说话、随时打断，做完后听到一句话的总结。

-->

## 动态

- **2026-12-16** 受 [SkyDive](https://openai.com/zh-Hans-CN/index/meet-skydive/) 和 OpenSkydive 等开源项目启发，我们推出了 **[AmphionLive-VoiceControl-9B][voicecontrol-9b]** 和 [macOS 桌面端研究演示](docs/get-started/hosts/desktop.md)。
  试着说“打开 GitHub”。从说完指令到模型发出完整的工具调用，实测约 [**0.7 秒**](harness/hosts/desktop/Tests/README.md#replay-the-desktop-comparison)。[图解工作原理](docs/architecture/desktop.md)

请打开下方视频的声音，听听演示中的语音指令。

https://github.com/user-attachments/assets/a4d69598-b428-4d7f-ab30-f1c5948c143d

> [!WARNING]
> 这是用于展示低延迟语音操控的研究预览版。我们仅在 Chrome 中测试了完整的演示流程。
> 模型可能听错指令，建议保留**手动审批**，执行前逐项确认。
> 在其他应用或场景中使用时，可能需要自行[调整提示词](docs/get-started/hosts/desktop.md#customize-the-prompt)。

- **2026-12-09** 我们的 [AmphionLive 技术报告][report-link]已在 arXiv 发布。报告介绍了 EmiliaDuplex 数据集、全双工模型的训练与评测，以及语音智能体如何在对话过程中将任务交给后端智能体。
  我们也改进了[在线演示][live-link]的体验。编程智能体在构建时，你会听到模型更频繁地汇报进度，现在也可以在**普通通话**中查看编程界面。
- **2026-12** AmphionLive-1.0 在 Hugging Face 发布，共四个尺寸：[9B][model-9b]、[4B][model-4b]、[1.7B][model-1.7b]、[0.6B][model-0.6b]。请打开下方视频的声音，听听演示中的对话。

https://github.com/user-attachments/assets/874987d0-acb4-4946-89c9-64e7b83bfd75

## 亮点

- **通用的全双工模型**：AmphionLive-1.0 以 80 ms 为一帧，边听边说：说到一半直接插话，它会停下来听你说完，再接着往下聊。它原生支持工具调用，耗时的工作交给后端智能体完成。在我们的演示里，它可以当商家客服接电话、带你逛网站、陪你日常聊天，也可以作为编程智能体常驻在线的语音入口。
- **训练轻量、数据开放、即可部署**：每个模型都从公开的文本大模型出发（Qwen3 或 MiMo，见[模型](#模型)），只需投影层对齐、ASR 训练和 LoRA 微调三个轻量阶段即可具备全双工能力。训练数据 [EmiliaDuplex][dataset-link] 包含 5.58 万小时的十种语言双声道对话，涵盖日常对话、委派、工具调用、插话和真实声学环境。模型可以用我们的批处理服务或 SGLang-Omni 部署在 NVIDIA GPU 上，也可以在 Apple Silicon Mac 上离线运行。
- **接入你的编程智能体和工作流**：需求用你的原话交给智能体，过程中简短播报进度，可以随时改需求或取消；说话时代码和 diff 留在屏幕上。一个配置页统一设置所有智能体和语音模型；浏览器客户端不接智能体也能在手机或电脑上使用。

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="harness/hosts/web/info-assets/web_chat.png" alt="已开启委派功能的 AmphionLive 网页工作台" width="100%"><br>
      网页端 · 语音对话与委派
    </td>
    <td width="50%" valign="top">
      <img src="harness/hosts/web/info-assets/web_scenes.png" alt="AmphionLive 网页工作台中的场景列表" width="100%"><br>
      网页端 · 预设场景
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="harness/hosts/web/info-assets/dsh.png" alt="DeepSeek Harness 会话中的 AmphionLive 语音控件" width="100%"><br>
      DeepSeek Harness · 会话内语音
    </td>
    <td width="50%" valign="top">
      <img src="harness/hosts/web/info-assets/pi.png" alt="Pi 终端中正在进行的 AmphionLive 语音会话" width="100%"><br>
      Pi · 终端内语音
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/assets/amphionlive-benchmark-results.png" alt="AmphionLive-1.0-9B 与其他系统在接话延迟与过早插话率、附和后恢复率与打断成功率、独立工具调用及 τ-Voice 2.0 上的对比。" />
  <br>
  <sub>AmphionLive 技术报告图 1。† 表示已发表的数值。</sub>
</p>

## 快速开始

用语音操控 Chrome，请先看 [macOS 桌面端图文指南](docs/get-started/hosts/desktop.md)。网页端和智能体插件的安装步骤如下。

**1. 安装**：Linux x64 或 macOS arm64（Windows 用户可在启用 WSLg 的 WSL 2 中使用终端智能体），Node.js 22.19+ 或 24+。

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive
./scripts/install.sh                    # 安装依赖并构建；加 --dry-run 先看会执行哪些步骤
export PATH="$HOME/.local/bin:$PATH"     # 让当前 shell 找到 amphionlive 命令
```

- **只装一个智能体：** `./scripts/install.sh --host pi|claude|codex|dsh|web`
- **国内网络：** `./scripts/install.sh --mirror cn`，镜像说明见 [mirrors.md](docs/get-started/mirrors.md)
- **各客户端指南：** [Claude Code](docs/get-started/hosts/claude-code.md) · [Codex CLI](docs/get-started/hosts/codex-cli.md) · [Pi](docs/get-started/hosts/pi.md) · [DSH](docs/get-started/hosts/dsh.md) · [浏览器](docs/get-started/hosts/web.md) · [桌面端](docs/get-started/hosts/desktop.md) · [功能对照](docs/user-guide/features.md)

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
{"frontend": {"provider": "amphionlive-1", "websocketUrl": "ws://127.0.0.1:8765"}}
```

[源码安装指南](docs/get-started/from-source.md)包含各客户端的配置和验证步骤。

</details>

**2. 选择语音模型**：

| 方式 | 需要 | 指南 |
| --- | --- | --- |
| AmphionLive-1.0，部署在你的 GPU 服务器 | 可通过 SSH 连接的 Linux 服务器，配一张 NVIDIA GPU。单路通话，空闲 16 GiB 可从 1.7B + NF4 Talker 起步，32 GiB 可选 9B BF16。空闲 24 GiB 时，使用 AmphionLive 的 SGLang-Omni 集成可选预量化的 9B FP8 Thinker（A100 实测峰值 22.83 GiB）。使用原生服务可选 4B BF16（19.9 GiB）。 | [按显存选配置，含 9B FP8](model_serving/README.md#choose-settings-for-your-gpu) · [部署指南](model_serving/README.md#quick-start) |
| AmphionLive-1.0，跑在你的 Mac 上 | Apple Silicon、macOS 14+、至少 16 GB 统一内存。推荐使用 9B 搭配 Kokoro。 | [Mac](mac/README.md) |
| 托管的 AmphionLive 服务 | 服务地址和个人密钥（SK），在该服务的 **设置 → 账号 → API / SK** 中创建 | [使用托管前端](docs/get-started/hosts/web.md#use-a-hosted-front-end-from-your-own-computer) |
| 云端 Realtime 模型（仅限智能体插件） | OpenAI 或 DashScope 的 API Key，或 ChatGPT 语音登录 | [语音前端](docs/user-guide/voice-frontends.md) |

**3. 接入编程智能体（可选）**：如果你的智能体已经能回答文字提问，就可以直接用它接收语音委派的任务。AmphionLive 会沿用它当前的模型和账号。
Claude Code 可以用你的 Claude 订阅或 Anthropic API key，Codex CLI 可以用你的 ChatGPT 套餐或 OpenAI API key。
Pi 在 `/login` 中选择支持的订阅或填写服务商的 API key，DSH 在「设置 → 模型」中配置服务商。委派任务的用量计入所选套餐或 API 账户。
只在浏览器里做语音问答可以跳过这一步。[各客户端的后端配置步骤](docs/get-started/install.md#configure-your-coding-agent)

**4. 开始对话**，可使用编程智能体、浏览器或桌面端。

| 集成方式 | 一次性设置（在仓库目录中） | 开始 / 结束语音 |
| --- | --- | --- |
| [macOS 桌面端](docs/get-started/hosts/desktop.md) | 构建应用并[配置语音连接](docs/get-started/hosts/desktop.md#start-a-voice-session) | 点击「开始语音」，结束时点击「断开连接」 |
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

## 模型

| 模型 | 快速体验 | 基座文本模型 | NVIDIA GPU 显存 | Mac 权重包 | 适合 |
| --- | --- | --- | --- | --- | --- |
| [AmphionLive-VoiceControl-9B][voicecontrol-9b] | [原生服务](model_serving/voice_control/README.md) | MiMo-V2.6-Distill-Qwen-9B | BF16，约 22.5 GiB，无 Talker | [MLX 4-bit][vc-mlx] | [桌面语音操控](docs/get-started/hosts/desktop.md)，输出文字和工具调用 |
| [AmphionLive-1.0-9B][model-9b] | [Colab](https://colab.research.google.com/drive/1Ihn_uanQWoD81HnuVD_qUwmzSpUUW55_) | MiMo-V2.6-Distill-Qwen-9B | 28.4 / 26.5 GiB | [MLX 4-bit][mlx-9b]，约 7.1 GiB。**Mac 推荐使用 9B。** | 工具调用和编程智能体效果最好 |
| [AmphionLive-1.0-4B][model-4b] | [Colab](https://colab.research.google.com/drive/1fzNZduHP3t6Z640t57lbKBrcDPOoqgi_) | Qwen3-4B | 19.9 / 18.0 GiB | [MLX 4-bit][mlx-4b]，约 4.4 GiB | 对话能力接近 9B，更轻 |
| [AmphionLive-1.0-1.7B][model-1.7b] | [Colab](https://colab.research.google.com/drive/12WR3Sp4XUrDkDps-bx4hMyFxkatzjX2B) | Qwen3-1.7B | 15.2 / 13.3 GiB | [MLX 4-bit][mlx-1.7b]，约 3.2 GiB | 在小显卡和 Mac 上做语音聊天 |
| [AmphionLive-1.0-0.6B][model-0.6b] | [Colab](https://colab.research.google.com/drive/1Ctn2kKpNwNw8SevvAV_IpPmnAfleW3Nd) | Qwen3-0.6B | 尚未验证 | 仅 GPU | 模型规模与消融研究 |

- **VoiceControl** 演示使用 BF16 权重。显存取自单卡 A100 [语音回放测试](harness/hosts/desktop/Tests/README.md#replay-the-desktop-comparison)的最高采样值，每 0.5 秒采样一次。另有 [FP8 权重][vc-fp8]。
- **AmphionLive-1.0** 的两项显存数值分别对应 BF16 和 NF4 Talker。我们在一张 80 GB A100 上记录了从启动服务到完成一次流式语音回复的显存峰值。两组都使用 BF16 Thinker，后一组将 Talker 的注意力层和 MLP 权重量化为 4-bit NF4。[9B FP8 的 22.83 GiB 峰值](docs/models/amphionlive1/sglang-omni.md#single-gpu-9b-fp8) 来自单独的 SGLang-Omni 单路通话测试。表中未列出原生服务的 FP16 或 FP8 数据。[按空闲显存选配置，含 FP8 选项](model_serving/README.md#choose-settings-for-your-gpu)
- **Mac** 上的三个 AmphionLive-1.0 MLX 版本均默认使用 Kokoro 合成语音。表中为 24 GB M4 上短回复的 MLX 峰值内存。使用 9B 生成一段 84 秒的长回复时，整个进程的内存占用峰值约为 11.1 GiB。安装及离线下载步骤见 [Mac 快速上手](mac/README.md#quick-start)。
- **AmphionLive-1.0 的四个尺寸**共用 [AmphionLive-1.0-Talker][talker-link]。编程插件通过 `amphionlive-1` 将任务委派给你的智能体。只想语音问答时，请使用[网页端](docs/get-started/hosts/web.md#run-it)。

智能体插件也支持云端语音模型：OpenAI Realtime（WebRTC 或 WebSocket）和通义千问 Qwen Audio Realtime（DashScope）。Azure OpenAI
Realtime 已实现，尚未经真实服务验证；其他兼容 Realtime 协议的服务需要先做兼容性验证。未配置语音时，插件默认通过 ChatGPT 语音登录使用
`gpt-live-1-codex`。接入你自己的语音模型，见[接入模型](docs/models/README.md)和[语音前端](docs/user-guide/voice-frontends.md)。

## 架构

仓库包含两个部分：

- **交互框架**（[`harness/`](harness/)）包含编程智能体插件、Rust 音频引擎、浏览器客户端、本机配置页和 macOS 应用。
- **模型服务**（[`model_serving/`](model_serving/)）支持 AmphionLive-1.0 和 [AmphionLive-VoiceControl-9B](model_serving/voice_control/README.md)。可以通过 [SSH 隧道](model_serving/README.md#5-the-ssh-tunnel)连接远程 GPU 进行推理。

| 组件 | 运行位置 | 需要 |
| --- | --- | --- |
| 编程智能体（Claude Code、Codex CLI、Pi 或 DSH） | 你的电脑 | 智能体本身，以及它自己的模型和账号 |
| AmphionLive 插件和音频引擎 | 你的电脑：Linux x64 或 macOS arm64（Windows 用 WSL 2） | Node.js 22.19+、pnpm；构建音频引擎需要 Rust |
| 浏览器客户端和本机配置页 | 你的电脑 | Node.js 和浏览器 |
| [桌面端语音控制](docs/architecture/desktop.md) | 你的 Mac | macOS 14+，网页控制台需要 Node.js 22.19+，实时对话需要 VoiceControl 服务或[托管模型适配器](model_serving/voice_control/HOSTED.md) |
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

## 许可证

AmphionLive 的代码和模型权重采用 [Apache License 2.0](LICENSE)。各模型卡列出了上游组件的许可条款。[DSH 宠物动画](harness/hosts/dsh/assets/pet/LICENSE.dsh-pet) 保留原许可证。标志使用的 Google Sans 和 Barlow 字体均采用 SIL Open Font License。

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
[vc-mlx]: https://huggingface.co/AmphionLive/AmphionLive-VoiceControl-9B-MLX-4bit
[vc-fp8]: https://huggingface.co/AmphionLive/AmphionLive-VoiceControl-9B-FP8
[voicecontrol-9b]: https://huggingface.co/AmphionLive/AmphionLive-VoiceControl-9B
[model-4b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-4B
[model-1.7b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-1.7B
[model-0.6b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-0.6B
[mlx-9b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-9B-MLX-4bit
[mlx-4b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-4B-MLX-4bit
[mlx-1.7b]: https://huggingface.co/AmphionLive/AmphionLive-1.0-1.7B-MLX-4bit
[talker-link]: https://huggingface.co/AmphionLive/AmphionLive-1.0-Talker
