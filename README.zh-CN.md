<div align="center">

# <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/amphionlive-wordmark-white.svg"><img src="docs/assets/amphionlive-wordmark-ink.svg" width="380" alt="AmphionLive"></picture>

[English](./README.md) · **中文**

[![AmphionLive 技术报告（arXiv）][report-shield]][report-link]
[![EmiliaDuplex 数据集][dataset-shield]][dataset-link]
[![][hf-shield]][hf-link]
[![在 X 上关注 AmphionTeam][x-shield]][x-link]
<!-- [![Discord | Amphion][discord-shield]][discord-link] -->

[<img src="https://img.shields.io/badge/Experience%20it%20Live-Fourhz.ai-2563eb?style=flat-square&amp;labelColor=000000" width="193" height="23" alt="Experience it Live | Fourhz.ai">][live-link]

**Open Source, Open Mic. Talk Freely, Run Locally.**

一款开源的全双工语音交互智能体。它边说边听，你可以随时打断、调整方向或打字补充。它可以聊天、调用工具、操作图形界面，也能把任务交给 DeepSeek Harness、Claude Code、Pi 和 Codex CLI。模型、数据和 Harness 全部开源。

<!--
AmphionLive 是 [Amphion][amphion-link]（开源音频、音乐与语音生成工具包）的一部分。
-->

**AmphionLive × 宇树 Go2** · “向右转。” → “不对，改成向左转。”

[<img src="examples/embodied_go2/go2-web.webp" width="640" alt="住宅 186 中的宇树 Go2，左侧为 Amphion Live 语音面板，右侧为仿真运动控制面板">](examples/embodied_go2/README.md#deploy-the-web-simulator)

[在自己的电脑上部署 Go2 仿真器](examples/embodied_go2/README.md#deploy-the-web-simulator)

</div>

<!--
AmphionLive 是一套开源的全双工语音智能体方案：

- **研究者**可以拿到 AmphionLive-1.0：0.6B 到 9B 的全双工语音模型，以及训练它们的 5.58 万小时数据集 EmiliaDuplex。
- **开发者**可以给已经在用的编程智能体加上语音：Claude Code、Codex CLI、[Pi][pi-link]（终端编程智能体）和 [DSH](docs/get-started/hosts/dsh.md)（DeepSeek Harness，桌面编程智能体）。智能体干活时你可以一直说话、随时打断，做完后听到一句话的总结。

-->

## 动态

- **2026-12-26** 欢迎体验 [AmphionLive-1.1-9B 在线演示](https://amphionlive.github.io/v1.1/)。1.1 的主要新功能是**自定义个性**。你可以用自己的话描述希望语音智能体怎样回应。我们会在开源前继续优化，期待听到你的想法！

  <details>
  <summary><b>点击展开 AmphionLive-1.1 个性自定义演示</b></summary>

  https://github.com/user-attachments/assets/3d60ca6c-ff9b-4d57-869a-0a17636d7c83

  </details>

- **2026-12-24** 🚀 [SGLang-Omni](https://sgl-project.github.io/sglang-omni/cookbook/amphionlive.html)（1.7B、4B、9B）和 [Trio Engine](https://github.com/triody-ai/trio-engine/blob/main/docs/cookbook/amphionlive.md)（9B，高并发）现已**原生支持** AmphionLive-1.0！

  <details>
  <summary><b>点击展开 AmphionLive 在 Trio Engine 上的多路并发演示</b></summary>

  https://github.com/user-attachments/assets/1b49b021-888f-4062-ba9c-09c6aa925a33

  </details>

- **2026-12-16** 受 SkyDive 和 OpenSkydive 等开源项目启发，我们推出了 **AmphionLive-VoiceControl-9B** 和 macOS 桌面端研究演示。
  在一次“打开 GitHub”的测试中，从说完指令到收到完整的工具调用只用了约 [**0.7 秒**](harness/hosts/desktop/Tests/README.md#replay-the-desktop-comparison)。[图解工作原理](docs/architecture/desktop.md)

  <details>
  <summary><b>点击展开 AmphionLive-VoiceControl 演示视频</b></summary>

  请打开下方视频的声音，听听演示中的语音指令。

  https://github.com/user-attachments/assets/a4d69598-b428-4d7f-ab30-f1c5948c143d

  </details>

> [!WARNING]
> 这是用于展示低延迟语音操控的研究预览版。我们仅在 Chrome 中测试了完整的演示流程。
> 模型可能听错指令，建议保留**手动批准**，执行前逐项确认。
> 在其他应用或场景中使用时，可能需要自行[调整提示词](docs/get-started/hosts/desktop.md#customize-the-prompt)。

- **2026-12-09** 我们的 [AmphionLive 技术报告][report-link]已在 arXiv 发布。报告介绍了 EmiliaDuplex 数据集、全双工模型的训练与评测，以及语音智能体如何在对话过程中将任务交给后端智能体。
  我们也改进了[在线演示][live-link]的体验。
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

**1. 安装**：在 Linux x64、macOS arm64 或启用 WSLg 的 WSL 2 中使用 Node.js 22.19+ 或 24+。原生 Windows x64 请按 [DSH 手动安装指南](docs/get-started/from-source.md#1-system-packages) 操作。

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive
./scripts/install.sh                    # 安装依赖并构建；加 --dry-run 先看会执行哪些步骤
export PATH="$HOME/.local/bin:$PATH"     # 让当前 shell 找到 amphionlive 命令
```

- **只装一个客户端：** 运行 `./scripts/install.sh --host pi`，也可将 `pi` 换成 `claude`、`codex`、`dsh` 或 `web`。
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
安装脚本的 --dry-run，再完成安装（国内网络请加 --mirror cn）。需要 sudo 或修改 shell
启动配置时，先问我。

如果要委派任务，请沿用我的编程智能体当前的模型和账号。如果还没配置，
告诉我在哪里登录或填写服务商的 API key。如果我只用浏览器语音问答，跳过这一步。

检查插件是否已加载，或浏览器页面能否打开。DSH 是桌面程序：请让我
完全退出并重新打开 DSH，在它的插件页确认，不要去操作它的窗口。
语音模型方面，如果在 DSH 中使用，可以引导我在「设置 → AmphionLive」、
桌宠右键菜单或 /live model 中切换托管 AmphionLive-1.0、千问等模型；
如果要用ChatGPT 语音登录，请先确认是否已安装 codex CLI
（未安装需先 npm install -g @openai/codex）。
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

[源码安装指南](docs/get-started/from-source.md)包含各客户端的配置和验证步骤。

</details>

**2. 选择语音模型。** 插件默认使用 AmphionLive-1.0。

| 方式 | 需要 | 指南 |
| --- | --- | --- |
| AmphionLive-1.0，使用 FourHz 免费 API | 在[在线演示][live-link]领取免费密钥，无需自备 GPU。 | [分步配置免费 API](docs/get-started/fourhz.md) |
| AmphionLive-1.0，部署在你的 GPU 服务器 | 可通过 SSH 连接的 Linux 服务器，配一张 NVIDIA GPU。单路通话时，空闲显存 16 GiB 可选 1.7B + NF4 Talker，24 GiB 可选 4B BF16，32 GiB 可选 9B BF16。 | [按空闲显存选配置](model_serving/README.md#choose-settings-for-your-gpu) · [部署指南](model_serving/README.md#quick-start) |
| AmphionLive-1.0，跑在你的 Mac 上 | Apple Silicon、macOS 14+、至少 16 GB 统一内存。推荐使用 9B 搭配 Kokoro。 | [Mac](mac/README.md) |
| 私有 AmphionLive 服务 | 向服务管理员获取 WebSocket 地址和所需的密钥。 | [在本机网页端连接](docs/get-started/hosts/web.md#connect-a-model) |
| 云端 Realtime 模型（仅限智能体插件） | OpenAI 或 DashScope 的 API Key，或 ChatGPT 语音登录 | [语音前端](docs/user-guide/voice-frontends.md) |

- [Trio Engine 部署指南](https://github.com/triody-ai/trio-engine/blob/main/docs/cookbook/amphionlive.md) — 在单张 NVIDIA GPU 上用 9B BF16 同时处理多路通话。[单卡 A100 实测结果](https://github.com/triody-ai/trio-engine/tree/main/bench/results/amphionlive-9b/stream)
- [SGLang-Omni 部署指南](https://sgl-project.github.io/sglang-omni/cookbook/amphionlive.html) — 通过 `/v1/realtime` 提供 1.7B、4B、9B 或 9B FP8 推理服务。

**3. 开始对话。**

| 集成方式 | 一次性设置 | 开始 / 结束语音 |
| --- | --- | --- |
| [浏览器](docs/get-started/hosts/web.md) | [连接语音模型](docs/get-started/hosts/web.md#connect-a-model) | 运行 `amphionlive`，点击「开始对话」或「结束」 |
| [macOS 桌面端](docs/get-started/hosts/desktop.md) | 构建应用并[配置语音连接](docs/get-started/hosts/desktop.md#start-a-voice-session) | 点击「开始语音」，结束时点击「断开连接」 |
| [Pi](docs/get-started/hosts/pi.md) | [连接 Pi](docs/get-started/coding-agents.md#pi) | `/live` 或 **Ctrl+Shift+L** |
| [Claude Code](docs/get-started/hosts/claude-code.md) | [连接 Claude Code](docs/get-started/coding-agents.md#claude-code) | `/live` |
| [Codex CLI](docs/get-started/hosts/codex-cli.md) | [连接 Codex CLI 并检查 hooks](docs/get-started/coding-agents.md#codex-cli) | `$live` |
| [DeepSeek Harness (DSH)](docs/get-started/hosts/dsh.md) | [连接 DSH](docs/get-started/coding-agents.md#dsh) | 点击桌宠、麦克风按钮，或 `/live` |

> [!NOTE]
> macOS 桌面端用于**语音控制研究预览**。如需用语音操控 Chrome，请参阅 [macOS 图文指南](docs/get-started/hosts/desktop.md)。

## 模型

| 模型 | 快速体验 | 基座文本模型 | NVIDIA GPU 显存 | Mac 权重包 | 适合 |
| --- | --- | --- | --- | --- | --- |
| [AmphionLive-VoiceControl-9B][voicecontrol-9b] | [原生服务](model_serving/voice_control/README.md) | MiMo-V2.6-Distill-Qwen-9B | BF16，约 22.5 GiB，无 Talker | [MLX 4-bit](mac/README.md#amphionlive-voicecontrol-9b-mlx-4bit) | [桌面语音操控](docs/get-started/hosts/desktop.md)，输出文字和工具调用 |
| [AmphionLive-1.0-9B][model-9b] | [Colab](https://colab.research.google.com/drive/1Ihn_uanQWoD81HnuVD_qUwmzSpUUW55_) | MiMo-V2.6-Distill-Qwen-9B | 28.4 / 26.5 GiB | [MLX 4-bit][mlx-9b]，约 7.1 GiB。**Mac 推荐使用 9B。** | 工具调用和编程智能体效果最好 |
| [AmphionLive-1.0-4B][model-4b] | [Colab](https://colab.research.google.com/drive/1fzNZduHP3t6Z640t57lbKBrcDPOoqgi_) | Qwen3-4B | 19.9 / 18.0 GiB | [MLX 4-bit][mlx-4b]，约 4.4 GiB | 对话能力接近 9B，更轻 |
| [AmphionLive-1.0-1.7B][model-1.7b] | [Colab](https://colab.research.google.com/drive/12WR3Sp4XUrDkDps-bx4hMyFxkatzjX2B) | Qwen3-1.7B | 15.2 / 13.3 GiB | [MLX 4-bit][mlx-1.7b]，约 3.2 GiB | 在小显卡和 Mac 上做语音聊天 |
| [AmphionLive-1.0-0.6B][model-0.6b] | [Colab](https://colab.research.google.com/drive/1Ctn2kKpNwNw8SevvAV_IpPmnAfleW3Nd) | Qwen3-0.6B | 尚未验证 | 仅 GPU | 模型规模与消融研究 |

- **VoiceControl** 演示使用 BF16 权重。显存取自单卡 A100 [语音回放测试](harness/hosts/desktop/Tests/README.md#replay-the-desktop-comparison)的最高采样值，每 0.5 秒采样一次。另有 [FP8 权重][vc-fp8]。
- **AmphionLive-1.0** 的两项显存数值分别对应 BF16 和 NF4 Talker。我们在一张 80 GB A100 上记录了从启动服务到完成一次流式语音回复的显存峰值。两组都使用 BF16 Thinker，后一组将 Talker 的注意力层和 MLP 权重量化为 4-bit NF4。表中未列出原生服务的 FP16 或 FP8 数据。[按空闲显存选配置](model_serving/README.md#choose-settings-for-your-gpu)
- **Mac** 上的三个 AmphionLive-1.0 MLX 版本均默认使用 Kokoro 合成语音。表中为 24 GB M4 上短回复的 MLX 峰值内存。使用 9B 生成一段 84 秒的长回复时，整个进程的内存占用峰值约为 11.1 GiB。安装及离线下载步骤见 [Mac 快速上手](mac/README.md#quick-start)。
- **AmphionLive-1.0 的四个尺寸**共用 [AmphionLive-1.0-Talker][talker-link]。编程插件通过 `amphionlive-1` 将任务委派给你的智能体。只想语音问答时，请使用[网页端](docs/get-started/hosts/web.md#run-it)。

## 架构

仓库包含两个部分：

- **交互框架**（[`harness/`](harness/)）包含编程智能体插件、Rust 音频引擎、浏览器客户端、本机配置页和 macOS 应用。
- **模型服务**（[`model_serving/`](model_serving/)）支持 AmphionLive-1.0 和 [AmphionLive-VoiceControl-9B](model_serving/voice_control/README.md)。可以通过 [SSH 隧道](model_serving/README.md#5-the-ssh-tunnel)连接远程 GPU 进行推理。

更多细节见[架构总览](docs/architecture/overview.md)。

## 文档

- **使用：** [安装](docs/get-started/install.md) · [语音使用](docs/user-guide/voice.md) · [交互开关](docs/user-guide/switches.md)（按键说话、文字输入等） · [故障排查](docs/get-started/troubleshooting.md)
- **配置：** [语音前端](docs/user-guide/voice-frontends.md) · [配置参考](docs/reference/configuration.md)
- **基于它开发：** [架构总览](docs/architecture/overview.md) · [宿主](docs/architecture/hosts.md) · [前端](docs/architecture/frontends.md) · [研究指南](docs/research/README.md)
- **贡献：** [贡献指南](.github/CONTRIBUTING.md) · [开发指南](docs/contributing/development.md) · [测试](docs/contributing/testing.md)
- **查找文档：** [文档地图](docs/README.md)

## 基于 AmphionLive 的研究

- **[Trio Engine](https://github.com/triody-ai/trio-engine/blob/main/docs/cookbook/amphionlive.md)**：在单张 NVIDIA GPU 上并发处理多路 AmphionLive 1.0 9B 语音通话。
- **[AmphionLive Browser](https://github.com/AmphionTeam/amphionLive-browser)**：使用 AmphionLive 进行全双工语音对话的 Chrome 扩展，支持用语音操作当前网页。
- **[具身全双工语音操控桥接（`Fast-RUA`）](examples/embodied_fast_rua/README.md)**：将 AmphionLive-1.0（`80 ms` 全双工语音委派与流式局部 ASR 紧急制动）接入 [Fast-RUA](https://github.com/roboterax/Fast-RUA)（`Qwen3.8-27B` + `DFlash2` + `SAM3`），在 `LIBERO-PRO` 中实现可随时语音打断、空中换标与夹持锁爪急停的 3D 机械臂操控。
- **[AmphionLive × 宇树 Go2](examples/embodied_go2/README.md#deploy-the-web-simulator)** 在本机运行 MuJoCo 仿真器和语音网关，接入自己部署的 AmphionLive 服务，即可在运动中用语音打断、调速和改向。

欢迎在 `examples/<project>/` 下分享基于 AmphionLive 的独立研究项目或集成示例。请在同一个 PR 中为本节添加一段简介，附上示例链接和论文链接（如有）。[研究指南](docs/research/README.md)还介绍了如何改进 Harness 和模型。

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
[x-link]: https://x.com/realamphion
[x-shield]: https://img.shields.io/badge/AmphionTeam-000000?style=flat-square&logo=x&logoColor=white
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
