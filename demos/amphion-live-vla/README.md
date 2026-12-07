# Amphion live VLA

展示名称：Amphion live VLA。底层模型：FlexiSLM-7B ＋ UniVLA。

静态展示页面：真实操作记录回放、场景问答脚本与语音介入入口。**不是已连通的实时机器人控制 Demo**——页面在 `GET /api/runtime/status` 明确返回 `runtime_connected:false`，未连接模型后端、未连接 GPU3。

## 本地打开

```bash
cd demos/amphion-live-vla
python3 serve.py --port 8770
```

浏览器访问 http://127.0.0.1:8770/ 。服务只监听本机。端口被占用时退出，不终止其他进程。

无需构建、无需安装依赖：`serve.py` 只用 Python 标准库，页面为原生 ES Module。

## 页面内容

- 右上角支持「中文 / English」切换：首次默认中文，记住语言选择；支持 `?lang=zh` 和 `?lang=en` 分享链接。切换时保留任务、回放帧、音轨与控件状态。原始录音和报告不随界面语言改变。
- 首页以真实机械臂画面为中心，默认选择「打开上层抽屉并放入碗」。
- 两段真实操作记录：先播放对应任务录音，录音结束后自动播放机械臂操作。支持暂停录音/回放、重置、逐帧拖动、回放倍率、首末帧对照、画面放大、下载报告。回放倍率只影响画面，不变速语音。
- 「操作与问答 / 停止介入」两幕展示脚本，明确区分脚本与模型输出。
- 现场交互入口：真实后端未连接时不显示旧录像、假时钟、问答或取消事件。
- 浏览器按住录音、松开结束，可本地试听与下载；最长 10 秒。录音只留在浏览器，不上传、不识别、不控制机器人。失焦或切换模式停止并丢弃正在录制的内容。

## 能力边界

这是一版可操作的静态展示页面，没有连接 GPU3、训练或运行仿真。

素材来自仓库中 2026-11-03 的两次真实操作记录。GIF 每动作块保存一帧；`assets/frames/` 仅提取已有帧，不插值、不补帧。`assets/playback.json` 保留原 GIF SHA256 和原报告。回放速度不是模型推理速度，逐帧时间戳缺失，不能换算实际仿真或墙钟时间。在线 VQA 与停止事件未附在这些记录中。

前置音频复用本地 v2 归档中的 ELLSA 同任务录音（`t000_native.wav` 2.44 秒，`t003_native.wav` 3.08 秒），文件 SHA256 已与 v2 计划核对。`assets/audio/provenance.json` 记录官方资产路径、哈希、对应任务及来源。历史操作报告没有保存音频哈希，因此标注为「同任务指令录音」，不宣称与当次轨迹原始音频完全一致，也不宣称原始同步录制。没有生成 TTS、没有运行 ASR。

首版现场路线使用原始音频 → FlexiSLM 内部表示 → UniVLA 动作；不引入外置 ASR。当前 `GET /api/runtime/status` 明确返回 `runtime_connected:false`；模型和执行类请求返回 503，不接受客户端伪造为已连接。

## 文件结构

```text
demos/amphion-live-vla/
├── index.html          # 页面骨架与文案
├── style.css           # 样式
├── app.js              # 交互逻辑（回放状态机、语言切换、现场模式）
├── player.mjs          # 回放状态机与播放清单校验
├── evidence.js         # 展示脚本与问答证据文案
├── serve.py            # 本地静态服务（Python 标准库）
├── assets/             # 原始资产：GIF、首末帧、关键帧、报告与评测 JSON、指令录音
│   ├── audio/          # 两段同任务指令录音 + provenance.json（哈希与来源）
│   ├── frames/         # 由原 GIF 直接提取的关键帧（不插值）
│   └── playback.json   # 回放清单：原 GIF SHA256、任务与帧映射
├── scripts/
│   └── extract_frames.py   # 素材再生成（开发用，需 Pillow；浏览页面不需要）
├── tests/              # node --test 单元测试（播放清单校验、状态机、i18n）
├── LOCAL_CHECKS.md     # 本地交付检查记录（已查项与未验证范围）
└── README.md
```

## 测试

```bash
cd demos/amphion-live-vla
node --test tests/*.test.mjs
```

8 项测试覆盖：英文文案与无障碍标签不改变中文原文、动态帧/提示/错误文案翻译、回放停在录制末帧不虚构观测、现场模式丢弃回放与对照状态、拖动与对照暂停播放、播单拒绝篡改来源类型与不安全路径、音频必须匹配所选录制任务。

## 素材再生成（可选）

```bash
python3 scripts/extract_frames.py   # 需要 Pillow
```

从 `assets/*.gif` 重新提取关键帧到 `assets/frames/`，不插值、不补帧。

## 接入顺序

真实联合动作后端与执行历史提交 → 当前仿真画面 → 当前帧问答 → FlexiSLM 停止意图与执行取消 → 连续现场录屏。

保持原权重，后端未接通的功能不以模板答案代替。上层抽屉与已有底层抽屉问答数据不同，离线成绩不直接继承。
